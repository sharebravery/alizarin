// R8C1 Global File Router (R8_ARCHITECTURE.md §4, R8_IMPLEMENTATION_PLAN.md §6).
//
// The single privileged Rust router for all global file opening actions:
// - App-level Open File dialog
// - Open Recent
// - Open in New Window (from Files sidebar)
//
// Routing algorithm:
// 1. Canonicalize target.
// 2. Ownership lookup in Documents.path_owners:
//    - If owner exists: focus existing owner window, stop (never duplicate authority).
// 3. Unowned target:
//    - If explicit OpenInNewWindow intent OR target is outside Workspace:
//      create editor-* with FolderContext = target.parent(), run unified hidden bootstrap + target open.
//    - If Global intent AND target is inside Workspace:
//      ensure main exists & is focused, open target in main through standard lifecycle.

use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow};
use uuid::Uuid;

use crate::error::CommandError;
use crate::files::canonicalize_existing;
use crate::open::display_path;
use crate::state::AppState;

/// Payload emitted to renderer when routing a document open request.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutedOpenPayload {
    pub kind: &'static str, // "routed"
    pub op_id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub external_request_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route_admission_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_window_instance: Option<crate::quit::WindowInstanceId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search: Option<crate::directory_search::SearchDestination>,
}

/// Intent of the open routing request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenRoutingIntent {
    /// Standard app-level open (Open File..., Open Recent):
    /// routes to main if inside Workspace, or secondary if outside Workspace.
    Global,
    /// Explicit Open in New Window (Files sidebar context menu):
    /// always creates editor-* even if target is inside Workspace.
    OpenInNewWindow,
}

/// Typed outcome of global file routing.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum GlobalOpenResult {
    /// Target is actively owned by an existing window; that window was focused.
    FocusedOwner {
        window: String,
        display_path: String,
    },
    /// Routed to a destination window, but the target open lifecycle is still in progress.
    Dispatched {
        window: String,
        display_path: String,
    },
    /// Routed to a destination window, but encountered an error and is awaiting recovery.
    RecoveryPending {
        window: String,
        display_path: String,
    },
    /// Dialog or action was canceled.
    Canceled,
}

/// Typed error from global file routing.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum GlobalOpenError {
    Unavailable { message: String },
    ReadFailed { message: String },
    Busy { display_path: String },
    WindowCreate { message: String },
    RecoveryError { message: String },
    Quitting { message: String },
}

impl GlobalOpenError {
    pub fn quitting(msg: impl Into<String>) -> Self {
        Self::Quitting {
            message: msg.into(),
        }
    }
    pub fn unavailable(msg: impl Into<String>) -> Self {
        Self::Unavailable {
            message: msg.into(),
        }
    }
    pub fn read_failed(msg: impl Into<String>) -> Self {
        Self::ReadFailed {
            message: msg.into(),
        }
    }
    pub fn window_create(msg: impl Into<String>) -> Self {
        Self::WindowCreate {
            message: msg.into(),
        }
    }
    pub fn recovery_error(msg: impl Into<String>) -> Self {
        Self::RecoveryError {
            message: msg.into(),
        }
    }
}

impl std::fmt::Display for GlobalOpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unavailable { message } => write!(f, "target unavailable: {message}"),
            Self::ReadFailed { message } => write!(f, "read failed: {message}"),
            Self::Busy { display_path } => write!(f, "target busy: {display_path}"),
            Self::WindowCreate { message } => write!(f, "window creation failed: {message}"),
            Self::RecoveryError { message } => write!(f, "recovery error: {message}"),
            Self::Quitting { message } => write!(f, "quitting: {message}"),
        }
    }
}

impl std::error::Error for GlobalOpenError {}

/// Focus and restore an existing window.
pub fn focus_existing_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
) -> Result<(), GlobalOpenError> {
    let window = app.get_webview_window(label).ok_or_else(|| {
        GlobalOpenError::window_create(format!("existing window {label} not found in app"))
    })?;
    focus_window(&window)
}

pub(crate) fn focus_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<(), GlobalOpenError> {
    if window.is_minimized().map_err(|error| GlobalOpenError::window_create(error.to_string()))? {
        window.unminimize().map_err(|error| GlobalOpenError::window_create(error.to_string()))?;
    }
    window.show().map_err(|error| GlobalOpenError::window_create(error.to_string()))?;
    window.set_focus().map_err(|error| GlobalOpenError::window_create(error.to_string()))
}

/// Core global target routing logic.
///
/// Ensures owner-first priority, canonical workspace membership determination,
/// fail-safe concurrency (preventing duplicate window creation for the same target),
/// hidden secondary bootstrap + failure destruction, and main recovery semantics.
pub async fn route_target<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    _caller_window: Option<&WebviewWindow<R>>,
    target: &Path,
    intent: OpenRoutingIntent,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    route_target_with_request(app, state, target, intent, None).await
}

/// Core global target routing logic with optional external open request ID.
pub async fn route_target_with_request<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    target: &Path,
    intent: OpenRoutingIntent,
    external_request_id: Option<u64>,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    route_target_with_request_and_emitter(
        app,
        state,
        target,
        intent,
        external_request_id,
        |app, dest, ev, payload| app.emit_to(dest, ev, payload).map_err(|e| format!("{e}")),
    )
    .await
}

/// Core global target routing logic with custom emitter seam for injectable production testing.
pub async fn route_target_with_request_and_emitter<
    R: Runtime,
    F: Fn(&AppHandle<R>, &str, &str, RoutedOpenPayload) -> Result<(), String>,
>(
    app: &AppHandle<R>,
    state: &AppState,
    target: &Path,
    intent: OpenRoutingIntent,
    external_request_id: Option<u64>,
    emit_fn: F,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    route_target_core(app, state, target, intent, external_request_id, None, emit_fn).await
}

pub(crate) async fn route_search(
    app: &AppHandle, state: &AppState, target: &Path, token: Uuid,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    route_target_core(
        app, state, target, OpenRoutingIntent::Global, None, Some(token),
        |app, label, event, mut payload| {
            let instance = payload.expected_window_instance.clone().ok_or("missing destination instance")?;
            let window = app.get_webview_window(label).ok_or("search destination closed")?;
            if crate::directory_search::window_instance(&window).map_err(|error| error.to_string())? != instance {
                return Err("search destination instance changed".to_owned());
            }
            payload.search = Some(crate::directory_search::bind_destination(
                state, token, instance, None, Some(payload.op_id),
            ).map_err(|error| error.to_string())?);
            window.emit(event, payload).map_err(|error| error.to_string())
        },
    ).await
}

async fn route_target_core<
    R: Runtime,
    F: Fn(&AppHandle<R>, &str, &str, RoutedOpenPayload) -> Result<(), String>,
>(
    app: &AppHandle<R>,
    state: &AppState,
    target: &Path,
    intent: OpenRoutingIntent,
    external_request_id: Option<u64>,
    search_token: Option<Uuid>,
    emit_fn: F,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    // 1. Canonicalize target
    let canonical_target = canonicalize_existing(target)
        .map_err(|err| GlobalOpenError::unavailable(err.to_string()))?;

    if search_token.is_some() && canonical_target != target {
        return Err(GlobalOpenError::unavailable("search target changed"));
    }

    if !canonical_target.is_file() {
        return Err(GlobalOpenError::unavailable(format!(
            "target is not a regular file: {}",
            canonical_target.display()
        )));
    }

    let disp_path = display_path(&canonical_target);

    let is_workspace_member = canonical_target
        .starts_with(state.workspace_runtime().effective_root())
        && canonical_target != *state.workspace_runtime().effective_root();

    let route_to_main = intent == OpenRoutingIntent::Global && is_workspace_member;

    let focus_owner = |owner: &str, session_id: Uuid| {
        if let Some(token) = search_token {
            crate::directory_search::focus_owner(app, state, owner, session_id, &canonical_target, token)
        } else {
            focus_existing_window(app, owner)
        }
    };

    // 3. Initial owner/busy pre-check
    let initial_check = {
        let documents = state
            .lock_documents()
            .map_err(|_| GlobalOpenError::recovery_error("documents lock poisoned"))?;

        if let Some(owner) = documents.owner_of(&canonical_target) {
            if state.coordinator().is_coordinated_secondary(owner) {
                // Secondary is still in hidden bootstrap (e.g. WaitingForCommit) or failed presentation:
                // must NOT focus/show a hidden secondary!
                Some(Err(GlobalOpenError::Busy {
                    display_path: disp_path.clone(),
                }))
            } else {
                let session = documents.window(owner).and_then(|window| window.active.as_ref())
                    .ok_or_else(|| GlobalOpenError::recovery_error("path owner has no active session"))?;
                Some(Ok((owner.clone(), session.id)))
            }
        } else if documents.pending_op_targeting(&canonical_target).is_some() {
            // Do NOT focus busy/pending window, as it might be a hidden secondary!
            Some(Err(GlobalOpenError::Busy {
                display_path: disp_path.clone(),
            }))
        } else if route_to_main
            && documents
                .pending_ops_for_window(&"main".to_string())
                .next()
                .is_some()
        {
            Some(Err(GlobalOpenError::Busy {
                display_path: disp_path.clone(),
            }))
        } else {
            None
        }
    };

    match initial_check {
        Some(Ok((owner_label, session_id))) => {
            focus_owner(&owner_label, session_id)?;
            return Ok(GlobalOpenResult::FocusedOwner {
                window: owner_label,
                display_path: disp_path,
            });
        }
        Some(Err(err)) => return Err(err),
        None => {}
    }

    // 4 & 5. Ensure main flow if routing to main
    let lease = state
        .app_quit()
        .acquire_route_lease()
        .map_err(|e| GlobalOpenError::quitting(e.reason))?;

    let created_hidden_main_gen: Option<u64> = if route_to_main {
        if state.coordinator().status() == crate::bootstrap::MainBootstrapStatus::Absent {
            let _ensure_res = match crate::commands::ensure_main_hidden_flow(app, state).await {
                Ok(r) => r,
                Err(err) => {
                    lease.release_after_failure();
                    return Err(GlobalOpenError::window_create(format!("{err:?}")));
                }
            };
            if let crate::bootstrap::MainBootstrapStatus::Bootstrapping { generation } =
                state.coordinator().status()
            {
                Some(generation)
            } else {
                None
            }
        } else {
            let _ensure_res = match crate::commands::ensure_main_flow(app, state).await {
                Ok(r) => r,
                Err(err) => {
                    lease.release_after_failure();
                    return Err(GlobalOpenError::window_create(format!("{err:?}")));
                }
            };
            None
        }
    } else {
        None
    };

    // 6. Post-ensure revalidation + op insertion
    let reservation_res = reserve_routed_open(state, &canonical_target, route_to_main, &disp_path);
    let (dest_window, op_id) = match reservation_res {
        Ok(RoutedReservation::FocusedOwner {
            window: owner_label,
            display_path,
            session_id,
        }) => {
            if let Some(gen) = created_hidden_main_gen {
                crate::commands::abandon_held_bootstrapping_main_flow(app, state, gen)
                    .await
                    .map_err(|abandon_err| {
                        GlobalOpenError::recovery_error(format!(
                            "failed to abandon held main on FocusedOwner convergence for generation {gen}: {abandon_err:?}"
                        ))
                    })?;
            }
            lease.release_direct();
            focus_owner(&owner_label, session_id)?;
            return Ok(GlobalOpenResult::FocusedOwner {
                window: owner_label,
                display_path,
            });
        }
        Ok(RoutedReservation::Reserved {
            dest_window,
            op_id,
        }) => (dest_window, op_id),
        Err(err) => {
            if let Some(gen) = created_hidden_main_gen {
                crate::commands::abandon_held_bootstrapping_main_flow(app, state, gen)
                    .await
                    .map_err(|abandon_err| {
                        GlobalOpenError::recovery_error(format!(
                            "failed to abandon held main on reserve failure ({err:?}) for generation {gen}: {abandon_err:?}"
                        ))
                    })?;
            }
            lease.release_after_failure();
            return Err(err);
        }
    };

    if route_to_main {
        let dest_instance = crate::quit::WindowInstanceId::main(
            created_hidden_main_gen
                .unwrap_or_else(|| state.coordinator().generation()),
        );
        lease.bind_destination(dest_instance.clone());
        let (admission_id, admission_rx) = match lease.handoff_for_admission(dest_instance.clone()) {
            Ok(res) => res,
            Err(e) => {
                lease.release_after_failure();
                return Err(GlobalOpenError::quitting(e.reason));
            }
        };

        let admission_id_clone = admission_id;
        let dest_instance_clone = dest_instance.clone();
        let dispatch_res = dispatch_routed_open_to_main(
            state,
            &dest_window,
            op_id,
            external_request_id,
            created_hidden_main_gen,
            &canonical_target,
            disp_path.clone(),
            Some(admission_id),
            |dest, ev, payload| emit_fn(app, dest, ev, payload),
            |_state, gen| default_present_bootstrapping_main(app, state, gen),
            move |dest, req_id| {
                app.emit_to(
                    dest,
                    "recovery-error-requested",
                    crate::commands::RecoveryRequestPayload {
                        request_id: req_id,
                        route_admission_id: Some(admission_id_clone),
                        expected_window_instance: Some(dest_instance_clone.clone()),
                    },
                )
                .map_err(|e| e.to_string())
            },
        ).await;
        if let Err(err) = dispatch_res {
            lease.release_after_failure();
            return Err(err);
        }

        match admission_rx.await {
            Ok(crate::quit::RouteAdmissionOutcome::Admitted) => {
                Ok(GlobalOpenResult::Dispatched {
                    window: dest_window,
                    display_path: disp_path,
                })
            }
            Ok(crate::quit::RouteAdmissionOutcome::Rejected { actual }) => {
                let _ = crate::open::abort_open_core(state, &dest_window, op_id);
                if let Some(req_id) = external_request_id {
                    state.external_open().abort_in_flight_request(req_id);
                }
                state.app_quit().finish_lease_failure(lease.lease_id());
                Err(GlobalOpenError::quitting(format!(
                    "main window rejected route admission (actual: {actual:?})"
                )))
            }
            Ok(crate::quit::RouteAdmissionOutcome::Destroyed) => {
                let _ = crate::open::abort_open_core(state, &dest_window, op_id);
                if let Some(req_id) = external_request_id {
                    state.external_open().abort_in_flight_request(req_id);
                }
                Err(GlobalOpenError::window_create(
                    "main window destroyed before route admission",
                ))
            }
            Err(_) => {
                let _ = crate::open::abort_open_core(state, &dest_window, op_id);
                if let Some(req_id) = external_request_id {
                    state.external_open().abort_in_flight_request(req_id);
                }
                state.app_quit().finish_lease_failure(lease.lease_id());
                Err(GlobalOpenError::quitting(
                    "admission receiver dropped before route acknowledgement",
                ))
            }
        }
    } else {
        let dest_instance = crate::quit::WindowInstanceId::editor(&dest_window);
        lease.bind_destination(dest_instance.clone());
        let (admission_id, admission_rx) = match lease.handoff_for_admission(dest_instance.clone()) {
            Ok(res) => res,
            Err(e) => {
                lease.release_after_failure();
                return Err(GlobalOpenError::quitting(e.reason));
            }
        };

        // Secondary window hidden bootstrap
        let mut ready_rx = state
            .coordinator()
            .register_secondary(&dest_window, &op_id.to_string());

        let window = match crate::commands::build_editor_window(app, &dest_window, None) {
            Ok(w) => w,
            Err(err) => {
                lease.release_after_failure();
                if let Some(req_id) = external_request_id {
                    state.external_open().abort_in_flight_request(req_id);
                }
                return Err(handle_pre_window_build_failure(
                    state,
                    &dest_window,
                    op_id,
                    &format!("{err:?}"),
                ));
            }
        };

        let signal = ready_rx.recv().await;

        match signal {
            Some(crate::bootstrap::BootstrapSignal::Ready) => {
                let res = dispatch_routed_open_to_secondary(
                    state,
                    &dest_window,
                    op_id,
                    external_request_id,
                    &canonical_target,
                    disp_path.clone(),
                    Some(admission_id),
                    |dest, ev, payload| emit_fn(app, dest, ev, payload),
                    |_dest| window.destroy().map_err(|e| e.to_string()),
                );
                if let Err(err) = res {
                    lease.release_after_failure();
                    return Err(err);
                }

                match admission_rx.await {
                    Ok(crate::quit::RouteAdmissionOutcome::Admitted) => {
                        Ok(GlobalOpenResult::Dispatched {
                            window: dest_window,
                            display_path: disp_path,
                        })
                    }
                    Ok(crate::quit::RouteAdmissionOutcome::Rejected { actual }) => {
                        let _ = crate::open::abort_open_core(state, &dest_window, op_id);
                        if let Some(req_id) = external_request_id {
                            state.external_open().abort_in_flight_request(req_id);
                        }
                        let _ = window.destroy();
                        state.app_quit().finish_lease_failure(lease.lease_id());
                        Err(GlobalOpenError::quitting(format!(
                            "secondary window rejected route admission (actual: {actual:?})"
                        )))
                    }
                    Ok(crate::quit::RouteAdmissionOutcome::Destroyed) => {
                        let _ = crate::open::abort_open_core(state, &dest_window, op_id);
                        if let Some(req_id) = external_request_id {
                            state.external_open().abort_in_flight_request(req_id);
                        }
                        Err(GlobalOpenError::window_create(
                            "secondary window destroyed before route admission",
                        ))
                    }
                    Err(_) => {
                        let _ = crate::open::abort_open_core(state, &dest_window, op_id);
                        if let Some(req_id) = external_request_id {
                            state.external_open().abort_in_flight_request(req_id);
                        }
                        let _ = window.destroy();
                        state.app_quit().finish_lease_failure(lease.lease_id());
                        Err(GlobalOpenError::quitting(
                            "admission receiver dropped before route acknowledgement",
                        ))
                    }
                }
            }
            _ => {
                lease.release_after_failure();
                if let Some(req_id) = external_request_id {
                    state.external_open().abort_in_flight_request(req_id);
                }
                if let Err(destroy_err) = window.destroy() {
                    eprintln!(
                        "[alizarin] failed to destroy secondary window {dest_window} on bootstrap failure: {destroy_err}"
                    );
                    return Err(GlobalOpenError::recovery_error(format!(
                        "secondary window {dest_window} bootstrap failed and window destroy failed: {destroy_err}"
                    )));
                }

                Err(GlobalOpenError::window_create(format!(
                    "secondary window {dest_window} bootstrap failed; shell destroyed"
                )))
            }
        }
    }
}

/// Default presentation logic for bootstrapping main window.
fn default_present_bootstrapping_main<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    generation: u64,
) -> Result<(), CommandError> {
    let main_win = app.get_webview_window("main").ok_or_else(|| {
        CommandError::window_create("held main window not found on emit failure fallback")
    })?;
    if main_win
        .is_minimized()
        .map_err(|e| CommandError::window_create(format!("{e}")))?
    {
        main_win
            .unminimize()
            .map_err(|e| CommandError::window_create(format!("{e}")))?;
    }
    main_win
        .show()
        .map_err(|e| CommandError::window_create(format!("{e}")))?;
    main_win
        .set_focus()
        .map_err(|e| CommandError::window_create(format!("{e}")))?;
    if !state.coordinator().complete_bootstrap(generation) {
        return Err(CommandError::window_create(
            "failed to complete bootstrap on emit failure fallback",
        ));
    }
    Ok(())
}

/// Helper to trigger main window recovery after an authority failure.
fn begin_main_recovery_after_authority_failure(
    state: &AppState,
    dest_window: &str,
    external_request_id: Option<u64>,
    created_hidden_main_gen: Option<u64>,
    canonical_target: &Path,
    failure_message: String,
) -> Result<(u64, GlobalOpenError), GlobalOpenError> {
    let rec_mode = if let Some(gen) = created_hidden_main_gen {
        crate::bootstrap::MainRecoveryMode::HeldBootstrapping { generation: gen }
    } else {
        let current_gen = state.coordinator().generation();
        crate::bootstrap::MainRecoveryMode::RunningReady {
            generation: current_gen,
        }
    };

    let rec_id = state
        .coordinator()
        .begin_main_recovery(rec_mode, external_request_id)
        .map_err(|e| GlobalOpenError::recovery_error(format!("{e:?}")))?;

    if let Some(req_id) = external_request_id {
        if !state.external_open().mark_recovering(
            req_id,
            dest_window.to_string(),
            canonical_target.to_path_buf(),
            rec_id,
        ) {
            let _ = state.coordinator().cancel_main_recovery(rec_id);
            return Err(GlobalOpenError::recovery_error(format!(
                "failed to transition external open request {req_id} to Recovering"
            )));
        }
    }

    Ok((rec_id, GlobalOpenError::recovery_error(failure_message)))
}

/// Dispatch routed open to `main` window with explicit injectable presentation, recovery notification, and emit seams.
pub async fn dispatch_routed_open_to_main<
    F: Fn(&str, &str, RoutedOpenPayload) -> Result<(), String>,
    P: Fn(&AppState, u64) -> Result<(), CommandError>,
    N: Fn(&str, u64) -> Result<(), String>,
>(
    state: &AppState,
    dest_window: &str,
    op_id: Uuid,
    external_request_id: Option<u64>,
    created_hidden_main_gen: Option<u64>,
    canonical_target: &Path,
    disp_path: String,
    route_admission_id: Option<u64>,
    emit_fn: F,
    present_main_fn: P,
    notify_recovery_fn: N,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    if let Some(req_id) = external_request_id {
        if !state.external_open().mark_dispatched(
            req_id,
            dest_window.to_string(),
            canonical_target.to_path_buf(),
        ) {
            let abort_res = crate::open::abort_open_core(state, dest_window, op_id);
            if let Some(gen) = created_hidden_main_gen {
                if abort_res.is_ok() {
                    if let Err(pres_err) = present_main_fn(state, gen) {
                        state.coordinator().on_bootstrap_failed(
                            gen,
                            format!("presentation fallback failed: {pres_err:?}"),
                        );
                    }
                } else {
                    let (rec_id, rec_err) = begin_main_recovery_after_authority_failure(
                        state,
                        dest_window,
                        external_request_id,
                        created_hidden_main_gen,
                        canonical_target,
                        format!("mark_dispatched failed for request {req_id} and abort failed: {abort_res:?}"),
                    )?;
                    if let Err(notify_err) = notify_recovery_fn(dest_window, rec_id) {
                        let _ = state.coordinator().cancel_main_recovery(rec_id);
                        if let Some(req_id) = external_request_id {
                            state.external_open().abort_in_flight_request(req_id);
                        }
                        return Err(GlobalOpenError::recovery_error(format!(
                            "mark_dispatched failed for request {req_id}, abort failed: {abort_res:?}, and recovery notify failed: {notify_err}"
                        )));
                    }
                    if external_request_id.is_some() {
                        return Ok(GlobalOpenResult::RecoveryPending {
                            window: dest_window.to_string(),
                            display_path: disp_path.clone(),
                        });
                    }
                    return Err(rec_err);
                }
            } else if abort_res.is_err() {
                let (rec_id, rec_err) = begin_main_recovery_after_authority_failure(
                    state,
                    dest_window,
                    external_request_id,
                    created_hidden_main_gen,
                    canonical_target,
                    format!("mark_dispatched failed for request {req_id} and abort failed: {abort_res:?}"),
                )?;
                if let Err(notify_err) = notify_recovery_fn(dest_window, rec_id) {
                    let _ = state.coordinator().cancel_main_recovery(rec_id);
                    if let Some(req_id) = external_request_id {
                        state.external_open().abort_in_flight_request(req_id);
                    }
                    return Err(GlobalOpenError::recovery_error(format!(
                        "mark_dispatched failed for request {req_id}, abort failed: {abort_res:?}, and recovery notify failed: {notify_err}"
                    )));
                }
                if external_request_id.is_some() {
                    return Ok(GlobalOpenResult::RecoveryPending {
                        window: dest_window.to_string(),
                        display_path: disp_path.clone(),
                    });
                }
                return Err(rec_err);
            }

            state.external_open().abort_in_flight_request(req_id);
            return Err(GlobalOpenError::recovery_error(format!(
                "failed to transition external open request {req_id} to Dispatched (state mismatch)"
            )));
        }
    }

    let dest_instance = crate::quit::WindowInstanceId::main(
        created_hidden_main_gen
            .unwrap_or_else(|| state.coordinator().generation()),
    );

    let payload = RoutedOpenPayload {
        kind: "routed",
        op_id,
        external_request_id,
        route_admission_id,
        expected_window_instance: Some(dest_instance),
        search: None,
    };

    if let Err(err) = emit_fn(dest_window, "open-routed-requested", payload) {
        let abort_res = crate::open::abort_open_core(state, dest_window, op_id);

        if let Some(gen) = created_hidden_main_gen {
            if abort_res.is_ok() {
                if let Err(pres_err) = present_main_fn(state, gen) {
                    state.coordinator().on_bootstrap_failed(
                        gen,
                        format!("presentation fallback failed: {pres_err:?}"),
                    );
                    if let Some(req_id) = external_request_id {
                        state.external_open().abort_in_flight_request(req_id);
                    }
                    return Err(GlobalOpenError::recovery_error(format!(
                        "failed to emit open-routed to main ({err}) and presentation fallback failed: {pres_err:?}"
                    )));
                }
            } else {
                let (rec_id, rec_err) = begin_main_recovery_after_authority_failure(
                    state,
                    dest_window,
                    external_request_id,
                    created_hidden_main_gen,
                    canonical_target,
                    format!("failed to emit open-routed to main ({err}) and abort failed: {abort_res:?}"),
                )?;
                if let Err(notify_err) = notify_recovery_fn(dest_window, rec_id) {
                    let _ = state.coordinator().cancel_main_recovery(rec_id);
                    if let Some(req_id) = external_request_id {
                        state.external_open().abort_in_flight_request(req_id);
                    }
                    return Err(GlobalOpenError::recovery_error(format!(
                        "failed to emit open-routed to main ({err}), abort failed: {abort_res:?}, and recovery notify failed: {notify_err}"
                    )));
                }
                
                if external_request_id.is_some() {
                    return Ok(GlobalOpenResult::RecoveryPending {
                        window: dest_window.to_string(),
                        display_path: disp_path,
                    });
                }
                return Err(rec_err);
            }
        } else if let Err(abort_err) = abort_res {
            let (rec_id, rec_err) = begin_main_recovery_after_authority_failure(
                state,
                dest_window,
                external_request_id,
                created_hidden_main_gen,
                canonical_target,
                format!("failed to emit open-routed to main ({err}) and abort failed: {abort_err:?}"),
            )?;
            if let Err(notify_err) = notify_recovery_fn(dest_window, rec_id) {
                let _ = state.coordinator().cancel_main_recovery(rec_id);
                if let Some(req_id) = external_request_id {
                    state.external_open().abort_in_flight_request(req_id);
                }
                return Err(GlobalOpenError::recovery_error(format!(
                    "failed to emit open-routed to main ({err}), abort failed: {abort_err:?}, and recovery notify failed: {notify_err}"
                )));
            }
            
            if external_request_id.is_some() {
                return Ok(GlobalOpenResult::RecoveryPending {
                    window: dest_window.to_string(),
                    display_path: disp_path,
                });
            }
            return Err(rec_err);
        }

        if let Some(req_id) = external_request_id {
            state.external_open().abort_in_flight_request(req_id);
        }

        return Err(GlobalOpenError::window_create(format!(
            "failed to emit open-routed to main: {err}"
        )));
    }

    Ok(GlobalOpenResult::Dispatched {
        window: dest_window.to_string(),
        display_path: disp_path,
    })
}

/// Dispatch routed open to a secondary window with explicit injectable destroy and emit seams.
pub fn dispatch_routed_open_to_secondary<
    F: Fn(&str, &str, RoutedOpenPayload) -> Result<(), String>,
    D: Fn(&str) -> Result<(), String>,
>(
    state: &AppState,
    dest_window: &str,
    op_id: Uuid,
    external_request_id: Option<u64>,
    canonical_target: &Path,
    disp_path: String,
    route_admission_id: Option<u64>,
    emit_fn: F,
    destroy_window_fn: D,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    if let Some(req_id) = external_request_id {
        if !state.external_open().mark_dispatched(
            req_id,
            dest_window.to_string(),
            canonical_target.to_path_buf(),
        ) {
            let abort_res = crate::open::abort_open_core(state, dest_window, op_id);
            let destroy_res = destroy_window_fn(dest_window);
            state.external_open().abort_in_flight_request(req_id);
            if let Err(destroy_err) = destroy_res {
                return Err(GlobalOpenError::recovery_error(format!(
                    "mark_dispatched failed for request {req_id} on secondary and window destroy failed: {destroy_err}"
                )));
            }
            if let Err(abort_err) = abort_res {
                return Err(GlobalOpenError::recovery_error(format!(
                    "mark_dispatched failed for request {req_id} on secondary and abort failed: {abort_err:?}"
                )));
            }
            return Err(GlobalOpenError::recovery_error(format!(
                "failed to transition external open request {req_id} to Dispatched on secondary (state mismatch)"
            )));
        }
    }

    let dest_instance = crate::quit::WindowInstanceId::editor(dest_window);

    let payload = RoutedOpenPayload {
        kind: "routed",
        op_id,
        external_request_id,
        route_admission_id,
        expected_window_instance: Some(dest_instance),
        search: None,
    };

    if let Err(err) = emit_fn(dest_window, "open-routed-requested", payload) {
        if let Some(req_id) = external_request_id {
            state.external_open().abort_in_flight_request(req_id);
        }
        if let Err(destroy_err) = destroy_window_fn(dest_window) {
            eprintln!(
                "[alizarin] failed to destroy secondary window {dest_window} on emit error: {destroy_err}"
            );
            return Err(GlobalOpenError::recovery_error(format!(
                "failed to emit open-routed to {dest_window} ({err}) and window destroy failed: {destroy_err}"
            )));
        }
        return Err(GlobalOpenError::window_create(format!(
            "failed to emit open-routed to {dest_window}: {err}"
        )));
    }

    Ok(GlobalOpenResult::Dispatched {
        window: dest_window.to_string(),
        display_path: disp_path,
    })
}

#[derive(Debug)]
pub(crate) enum RoutedReservation {
    FocusedOwner { window: String, display_path: String, session_id: Uuid },
    Reserved { dest_window: String, op_id: Uuid },
}

pub(crate) fn reserve_routed_open(
    state: &AppState,
    canonical_target: &Path,
    route_to_main: bool,
    disp_path: &str,
) -> Result<RoutedReservation, GlobalOpenError> {
    let mut documents = state
        .lock_documents()
        .map_err(|_| GlobalOpenError::recovery_error("documents lock poisoned"))?;

    // Revalidate after ensure_main
    if let Some(owner) = documents.owner_of(canonical_target) {
        if state.coordinator().is_coordinated_secondary(owner) {
            return Err(GlobalOpenError::Busy {
                display_path: disp_path.to_string(),
            });
        }
        let session = documents.window(owner).and_then(|window| window.active.as_ref())
            .ok_or_else(|| GlobalOpenError::recovery_error("path owner has no active session"))?;
        return Ok(RoutedReservation::FocusedOwner {
            session_id: session.id,
            window: owner.clone(),
            display_path: disp_path.to_string(),
        });
    } else if documents.pending_op_targeting(canonical_target).is_some() {
        return Err(GlobalOpenError::Busy {
            display_path: disp_path.to_string(),
        });
    }

    let dest_window = if route_to_main {
        "main".to_string()
    } else {
        let label = state.next_editor_label();
        let target_parent = canonical_target
            .parent()
            .ok_or_else(|| GlobalOpenError::unavailable("target has no parent directory"))?
            .to_path_buf();
        let folder_context = crate::documents::FolderContext {
            canonical_root: target_parent.clone(),
            display_name: crate::folder::display_name(&target_parent),
        };
        documents
            .register_window_with_folder(label.clone(), Some(folder_context))
            .map_err(|err| GlobalOpenError::window_create(format!("{err:?}")))?;
        label
    };

    // Destination identity admission: reject if dest already has an in-flight op
    if documents.pending_ops_for_window(&dest_window).next().is_some() {
        return Err(GlobalOpenError::Busy {
            display_path: disp_path.to_string(),
        });
    }

    let op_id = Uuid::new_v4();
    let epoch = documents.window(&dest_window).map(|w| w.epoch).unwrap_or(0);

    documents
        .insert_pending_op(crate::documents::PendingDocumentOp {
            id: op_id,
            window: dest_window.clone(),
            epoch,
            target_path: canonical_target.to_path_buf(),
            kind: crate::documents::DocumentOpKind::Open,
            phase: crate::documents::DocumentOpPhase::Routed,
            search_target: None,
            candidate: None,
        })
        .map_err(|_| GlobalOpenError::recovery_error("failed to insert routed op"))?;

    Ok(RoutedReservation::Reserved {
        dest_window,
        op_id,
    })
}

pub(crate) fn handle_pre_window_build_failure(
    state: &AppState,
    dest_window: &str,
    op_id: Uuid,
    build_err: &str,
) -> GlobalOpenError {
    state
        .coordinator()
        .unregister_secondary_failure(dest_window);
    let abort_res = crate::open::abort_open_core(state, dest_window, op_id);
    let dest_label = dest_window.to_string();
    let docs_res = state
        .lock_documents()
        .map(|mut docs| docs.remove_window(&dest_label));
    state.external_open().wake_drain();
    if let Err(abort_err) = abort_res {
        return GlobalOpenError::recovery_error(format!(
            "failed to build secondary window {dest_window} ({build_err}) and abort failed: {abort_err:?}"
        ));
    }
    if let Err(docs_err) = docs_res {
        return GlobalOpenError::recovery_error(format!(
            "failed to build secondary window {dest_window} ({build_err}) and documents cleanup failed: {docs_err:?}"
        ));
    }
    GlobalOpenError::window_create(format!(
        "failed to build secondary window {dest_window}: {build_err}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bootstrap::BootstrapSignal;
    use crate::documents::{FileSession, FolderContext};
    use crate::files::{DiskSnapshot, TextEnvelope};
    use crate::open::{open_prepare_core, OpenDocumentResult};
    use crate::preferences::{PreferencesState, PreferencesV1};
    use crate::recent::RecentFilesState;
    use crate::workspace::WorkspaceRuntime;
    use std::fs;
    use std::path::PathBuf;

    struct TestContext {
        temp_dir: std::path::PathBuf,
        workspace_dir: std::path::PathBuf,
        external_dir: std::path::PathBuf,
        state: std::sync::Arc<AppState>,
    }

    impl TestContext {
        fn new() -> Self {
            let temp_dir =
                std::env::temp_dir().join(format!("alizarin-router-test-{}", Uuid::new_v4()));
            let workspace_dir = temp_dir.join("workspace");
            let external_dir = temp_dir.join("external");
            fs::create_dir_all(&workspace_dir).unwrap();
            fs::create_dir_all(&external_dir).unwrap();

            let canonical_ws = canonicalize_existing(&workspace_dir).unwrap();
            let runtime = WorkspaceRuntime::new(canonical_ws.clone(), None);
            let prefs = PreferencesState::new(PreferencesV1::default());
            let recent = RecentFilesState::new(Vec::new());
            let state = AppState::with_runtime_preferences_and_recent(runtime, prefs, recent);

            // Register main window with workspace folder context
            let fc = FolderContext {
                canonical_root: canonical_ws.clone(),
                display_name: crate::folder::display_name(&canonical_ws),
            };
            state
                .lock_documents()
                .unwrap()
                .register_window_with_folder("main".to_string(), Some(fc))
                .unwrap();

            Self {
                temp_dir,
                workspace_dir,
                external_dir,
                state: std::sync::Arc::new(state),
            }
        }
    }

    impl Drop for TestContext {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.temp_dir);
        }
    }

    #[test]
    fn test_existing_owner_priority_over_workspace_membership() {
        let ctx = TestContext::new();
        let file_path = ctx.workspace_dir.join("test.md");
        fs::write(&file_path, "# Workspace Note\n").unwrap();
        let canonical = canonicalize_existing(&file_path).unwrap();

        // Register secondary window editor-1 and assign it ownership of the file
        let sec_fc = FolderContext {
            canonical_root: ctx.external_dir.clone(),
            display_name: "external".to_string(),
        };
        ctx.state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("editor-1".to_string(), Some(sec_fc))
            .unwrap();
        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical.clone(),
            baseline: DiskSnapshot::from_path(&canonical).unwrap(),
            envelope: TextEnvelope::new_default(),
        };
        ctx.state
            .lock_documents()
            .unwrap()
            .attach_session(&"editor-1".to_string(), session)
            .unwrap();

        // Global open routing check: even though file is inside Workspace, existing owner editor-1 wins
        let documents = ctx.state.lock_documents().unwrap();
        let owner = documents.owner_of(&canonical);
        assert_eq!(owner, Some(&"editor-1".to_string()));
    }

    #[test]
    fn test_workspace_unowned_target_routing_decision() {
        let ctx = TestContext::new();
        let file_path = ctx.workspace_dir.join("doc.md");
        fs::write(&file_path, "Hello\n").unwrap();
        let canonical = canonicalize_existing(&file_path).unwrap();

        let is_workspace_member = canonical
            .starts_with(ctx.state.workspace_runtime().effective_root())
            && canonical != *ctx.state.workspace_runtime().effective_root();
        assert!(is_workspace_member);

        // Unowned + Global intent -> routes to main
        let intent = OpenRoutingIntent::Global;
        let route_to_main = intent == OpenRoutingIntent::Global && is_workspace_member;
        assert!(route_to_main);
    }

    #[test]
    fn test_workspace_outside_target_routing_decision() {
        let ctx = TestContext::new();
        let file_path = ctx.external_dir.join("external.md");
        fs::write(&file_path, "External Note\n").unwrap();
        let canonical = canonicalize_existing(&file_path).unwrap();

        let is_workspace_member = canonical
            .starts_with(ctx.state.workspace_runtime().effective_root())
            && canonical != *ctx.state.workspace_runtime().effective_root();
        assert!(!is_workspace_member);

        let intent = OpenRoutingIntent::Global;
        let route_to_main = intent == OpenRoutingIntent::Global && is_workspace_member;
        assert!(
            !route_to_main,
            "external target must route to secondary window"
        );
    }

    #[test]
    fn test_explicit_open_in_new_window_inside_workspace_routes_to_secondary() {
        let ctx = TestContext::new();
        let file_path = ctx.workspace_dir.join("sub").join("nested.md");
        fs::create_dir_all(file_path.parent().unwrap()).unwrap();
        fs::write(&file_path, "Nested\n").unwrap();
        let canonical = canonicalize_existing(&file_path).unwrap();

        let is_workspace_member =
            canonical.starts_with(ctx.state.workspace_runtime().effective_root());
        assert!(is_workspace_member);

        // With OpenInNewWindow intent, it creates secondary window even inside Workspace
        let intent = OpenRoutingIntent::OpenInNewWindow;
        let route_to_main = intent == OpenRoutingIntent::Global && is_workspace_member;
        assert!(
            !route_to_main,
            "explicit Open in New Window must route to secondary"
        );
    }

    #[test]
    fn test_concurrent_same_path_open_reservation_safety() {
        let ctx = TestContext::new();
        let file_path = ctx.external_dir.join("concurrent.md");
        fs::write(&file_path, "Concurrent\n").unwrap();
        let canonical = canonicalize_existing(&file_path).unwrap();

        // Register editor-1 and prepare open
        let sec_fc = FolderContext {
            canonical_root: ctx.external_dir.clone(),
            display_name: "external".to_string(),
        };
        ctx.state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("editor-1".to_string(), Some(sec_fc))
            .unwrap();

        let prep1 = open_prepare_core(&ctx.state, "editor-1", &canonical).unwrap();
        assert!(matches!(prep1, OpenDocumentResult::Prepared { .. }));

        // Second caller attempts to open the same file while editor-1 is pending
        let sec_fc2 = FolderContext {
            canonical_root: ctx.external_dir.clone(),
            display_name: "external".to_string(),
        };
        ctx.state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("editor-2".to_string(), Some(sec_fc2))
            .unwrap();

        let prep2 = open_prepare_core(&ctx.state, "editor-2", &canonical).unwrap();
        // Second caller gets Busy and cannot claim the same path
        assert!(matches!(prep2, OpenDocumentResult::Busy { .. }));
    }

    #[test]
    fn test_concurrent_different_path_routes_proceed_independently() {
        let ctx = TestContext::new();
        let file1 = ctx.external_dir.join("file1.md");
        let file2 = ctx.external_dir.join("file2.md");
        fs::write(&file1, "File 1\n").unwrap();
        fs::write(&file2, "File 2\n").unwrap();
        let canonical1 = canonicalize_existing(&file1).unwrap();
        let canonical2 = canonicalize_existing(&file2).unwrap();

        let sec_fc1 = FolderContext {
            canonical_root: ctx.external_dir.clone(),
            display_name: "external".to_string(),
        };
        let sec_fc2 = FolderContext {
            canonical_root: ctx.external_dir.clone(),
            display_name: "external".to_string(),
        };
        ctx.state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("editor-1".to_string(), Some(sec_fc1))
            .unwrap();
        ctx.state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("editor-2".to_string(), Some(sec_fc2))
            .unwrap();

        let prep1 = open_prepare_core(&ctx.state, "editor-1", &canonical1).unwrap();
        let prep2 = open_prepare_core(&ctx.state, "editor-2", &canonical2).unwrap();

        assert!(matches!(prep1, OpenDocumentResult::Prepared { .. }));
        assert!(matches!(prep2, OpenDocumentResult::Prepared { .. }));
    }

    #[test]
    fn test_secondary_coordinator_registration_and_failure_signal() {
        tauri::async_runtime::block_on(async {
            let coordinator = crate::bootstrap::BootstrapCoordinator::new(true);
            let mut rx = coordinator.register_secondary("editor-1", "op-1");

            let accepted = coordinator.report_secondary_ready("editor-1");
            assert!(accepted);
            assert!(matches!(rx.recv().await.unwrap(), BootstrapSignal::Ready));

            // Failure report unblocks waiter with error
            let mut rx_fail = coordinator.register_secondary("editor-2", "op-2");
            let fail_accepted = coordinator.unregister_secondary_failure("editor-2");
            assert!(fail_accepted.is_some());
            match rx_fail.recv().await.unwrap() {
                BootstrapSignal::BootstrapFailed(err) => {
                    assert!(format!("{err:?}").contains("bootstrap aborted"));
                }
                other => panic!("expected BootstrapFailed, got {other:?}"),
            }
        });
    }

    #[test]
    fn test_concurrent_workspace_routes_destination_admission_busy() {
        let ctx = TestContext::new();
        let file_a = ctx.workspace_dir.join("fileA.md");
        let file_b = ctx.workspace_dir.join("fileB.md");
        fs::write(&file_a, "File A\n").unwrap();
        fs::write(&file_b, "File B\n").unwrap();
        let canonical_a = canonicalize_existing(&file_a).unwrap();
        let canonical_b = canonicalize_existing(&file_b).unwrap();

        // 1. Dispatch routed op A targeting fileA on main via the production reservation helper
        let res_a = reserve_routed_open(&ctx.state, &canonical_a, true, "fileA.md")
            .expect("first route reservation must succeed");
        let op_a = match res_a {
            RoutedReservation::Reserved {
                dest_window,
                op_id,
            } => {
                assert_eq!(dest_window, "main");
                op_id
            }
            RoutedReservation::FocusedOwner { .. } => {
                panic!("expected Reserved, got FocusedOwner")
            }
        };
        {
            let docs = ctx.state.lock_documents().unwrap();
            assert_eq!(docs.pending_ops_for_window(&"main".to_string()).count(), 1);
            assert_eq!(docs.pending_ops.len(), 1);
        }

        // 2. While main has in-flight op A, route different workspace file B to main via production helper
        let res_b = reserve_routed_open(&ctx.state, &canonical_b, true, "fileB.md");
        assert!(
            matches!(res_b, Err(GlobalOpenError::Busy { .. })),
            "destination admission must reject second in-flight routed op for main with Busy, got {res_b:?}"
        );
        {
            let docs = ctx.state.lock_documents().unwrap();
            // Must NOT have inserted a second pending op
            assert_eq!(docs.pending_ops.len(), 1);
            assert_eq!(docs.pending_ops_for_window(&"main".to_string()).count(), 1);
        }

        // 3. Once op A completes (or aborts), destination is admitted again via production helper
        let abort_res = crate::open::abort_open_core(&ctx.state, "main", op_a);
        assert!(abort_res.is_ok());
        {
            let docs = ctx.state.lock_documents().unwrap();
            assert!(docs.pending_ops_for_window(&"main".to_string()).next().is_none());
        }

        // Now op B proceeds cleanly through the production reservation helper
        let res_b_retry = reserve_routed_open(&ctx.state, &canonical_b, true, "fileB.md")
            .expect("second route reservation must succeed after op A finishes");
        match res_b_retry {
            RoutedReservation::Reserved { dest_window, .. } => {
                assert_eq!(dest_window, "main");
            }
            RoutedReservation::FocusedOwner { .. } => {
                panic!("expected Reserved, got FocusedOwner")
            }
        }
        {
            let docs = ctx.state.lock_documents().unwrap();
            assert_eq!(docs.pending_ops_for_window(&"main".to_string()).count(), 1);
            assert_eq!(docs.pending_ops.len(), 1);
        }
    }

    #[test]
    fn test_pre_window_secondary_build_failure_authoritative_cleanup() {
        let ctx = TestContext::new();
        let canonical = ctx.workspace_dir.join("test.md");
        std::fs::write(&canonical, "# content\n").unwrap();
        let canonical_target = crate::files::canonicalize_existing(&canonical).unwrap();
        let dest_window = "editor-99".to_string();

        // 1. Manually prepare state as route_target would before build_editor_window
        {
            let mut docs = ctx.state.lock_documents().unwrap();
            let fc = ctx.state.workspace_runtime().create_folder_context();
            docs.register_window_with_folder(dest_window.clone(), Some(fc)).unwrap();
        }
        let prep = open_prepare_core(&ctx.state, &dest_window, &canonical_target).unwrap();
        let op_id = match prep {
            OpenDocumentResult::Prepared { op_id, .. } => op_id,
            other => panic!("expected Prepared, got {other:?}"),
        };

        // Check that window and op exist in Documents
        {
            let docs = ctx.state.lock_documents().unwrap();
            assert!(docs.window(&dest_window).is_some());
            assert!(docs.pending_ops.contains_key(&op_id));
        }

        // 2. Call production handle_pre_window_build_failure
        let err = handle_pre_window_build_failure(
            &ctx.state,
            &dest_window,
            op_id,
            "mock build window error",
        );
        assert!(matches!(err, GlobalOpenError::WindowCreate { .. }));

        // 3. Confirm all ghost state was cleanly removed
        {
            let docs = ctx.state.lock_documents().unwrap();
            assert!(docs.window(&dest_window).is_none(), "synthetic window must be completely removed");
            assert!(!docs.pending_ops.contains_key(&op_id), "pending op must be removed");
            assert_eq!(docs.path_owners.get(&canonical_target), None, "path ownership must not remain held");
        }

        // 4. Failure injection: if cleanup itself fails (e.g. invalid/corrupt op ID),
        // it must return GlobalOpenError::RecoveryError
        let corrupt_op_id = Uuid::new_v4();
        let recovery_err = handle_pre_window_build_failure(
            &ctx.state,
            "nonexistent-window",
            corrupt_op_id,
            "mock error",
        );
        assert!(
            matches!(recovery_err, GlobalOpenError::RecoveryError { .. }),
            "cleanup failure must yield RecoveryError fail-closed"
        );
    }

    #[test]
    fn test_owner_first_routes_respect_secondary_waiting_for_commit() {
        let ctx = TestContext::new();
        let target_file = ctx.workspace_dir.join("test-secondary-owner.md");
        fs::write(&target_file, "# secondary doc\n").unwrap();
        let canonical_target = canonicalize_existing(&target_file).unwrap();
        let secondary_label = "editor-1";

        // 1. Secondary starts hidden bootstrap in coordinator
        let op_id = Uuid::new_v4();
        let _rx = ctx
            .state
            .coordinator()
            .register_secondary(secondary_label, &op_id.to_string());
        assert!(ctx.state.coordinator().is_coordinated_secondary(secondary_label));

        // 2. Secondary renderer reports ready -> transitions to WaitingForCommit
        assert!(ctx.state.coordinator().report_secondary_ready(secondary_label));
        assert!(ctx.state.coordinator().is_coordinated_secondary(secondary_label));

        // 3. Attach FileSession to secondary in Documents (owner is established before window.show())
        {
            let mut docs = ctx.state.lock_documents().unwrap();
            let fc = ctx.state.workspace_runtime().create_folder_context();
            docs.register_window_with_folder(secondary_label.to_string(), Some(fc)).unwrap();
            let session = crate::documents::FileSession {
                id: Uuid::new_v4(),
                canonical_path: canonical_target.clone(),
                baseline: crate::files::DiskSnapshot::from_path(&canonical_target).unwrap(),
                envelope: crate::files::TextEnvelope::new_default(),
            };
            docs.attach_session(&secondary_label.to_string(), session).unwrap();
            assert_eq!(docs.owner_of(&canonical_target), Some(&secondary_label.to_string()));
        }

        // 4. While secondary is still in WaitingForCommit, route_target / reserve_routed_open
        // must NOT expose/focus the hidden window; it must return Busy
        let res = reserve_routed_open(&ctx.state, &canonical_target, false, "test-secondary-owner.md");
        assert!(
            matches!(res, Err(GlobalOpenError::Busy { .. })),
            "must reject with Busy while owner is a coordinated secondary in WaitingForCommit, got {res:?}"
        );

        // 5. Once commit presentation completes successfully and unregisters secondary tracking:
        assert!(ctx.state.coordinator().report_secondary_commit_success(secondary_label));
        assert!(!ctx.state.coordinator().is_coordinated_secondary(secondary_label));

        // Now owner-first route succeeds and returns FocusedOwner
        let res_after = reserve_routed_open(&ctx.state, &canonical_target, false, "test-secondary-owner.md")
            .expect("must succeed after commit success");
        match res_after {
            RoutedReservation::FocusedOwner { window, .. } => {
                assert_eq!(window, secondary_label);
            }
            RoutedReservation::Reserved { .. } => panic!("expected FocusedOwner, got Reserved"),
        }

        // 6. Fail-closed case: secondary registration with failure
        let failed_secondary = "editor-2";
        let op_id2 = Uuid::new_v4();
        let _rx2 = ctx
            .state
            .coordinator()
            .register_secondary(failed_secondary, &op_id2.to_string());
        ctx.state.coordinator().unregister_secondary_failure(failed_secondary);
        assert!(!ctx.state.coordinator().is_coordinated_secondary(failed_secondary));
    }

    #[test]
    fn test_external_request_active_registration_and_abort_safety() {
        let ctx = TestContext::new();
        let file = ctx.workspace_dir.join("ext-safety.md");
        fs::write(&file, "# ext\n").unwrap();
        let canonical_target = canonicalize_existing(&file).unwrap();

        // 1. Enqueue external request
        ctx.state.external_open().commit_startup_barrier();
        ctx.state.external_open().enqueue(canonical_target.clone());
        let req = ctx.state.external_open().take_next_for_drain().unwrap();
        let req_id = req.id;
        assert_eq!(
            ctx.state.external_open().in_flight_state(),
            Some(crate::external_open::InFlightExternalOpen::Routing {
                id: req_id,
                path: canonical_target.clone()
            })
        );

        // 2. Reserve open for destination
        let reservation = reserve_routed_open(&ctx.state, &canonical_target, false, "ext-safety.md").unwrap();
        let (dest_window, op_id) = match reservation {
            RoutedReservation::Reserved { dest_window, op_id, .. } => (dest_window, op_id),
            other => panic!("expected Reserved, got {other:?}"),
        };
        assert_eq!(dest_window, "editor-1");

        // 3. Transition Routing -> Dispatched BEFORE emit
        assert!(ctx.state.external_open().mark_dispatched(req_id, dest_window.clone(), canonical_target.clone()));
        assert_eq!(
            ctx.state.external_open().in_flight_state(),
            Some(crate::external_open::InFlightExternalOpen::Dispatched {
                id: req_id,
                dest_window: dest_window.clone(),
                path: canonical_target.clone()
            })
        );
        assert!(ctx.state.external_open().has_in_flight());

        // 4. On emit/router failure: abort in-flight request and abort open op
        assert!(ctx.state.external_open().abort_in_flight_request(req_id));
        assert_eq!(ctx.state.external_open().in_flight_state(), None);
        assert!(!ctx.state.external_open().has_in_flight());

        let abort_res = crate::open::abort_open_core(&ctx.state, &dest_window, op_id).unwrap();
        assert_eq!(abort_res, crate::open::AbortOpenResult::Aborted);

        // 5. Verify no orphan in-flight or pending reservation remains
        let docs = ctx.state.lock_documents().unwrap();
        assert!(!docs.pending_ops.contains_key(&op_id));
    }

    #[test]
    fn test_held_main_abandon_and_concurrent_ensure_main_waiter_convergence() {
        let ctx = TestContext::new();

        // 1. External route creates held main (generation 1)
        let decision1 = ctx.state.coordinator().prepare_ensure_main().unwrap();
        let gen1 = match decision1 {
            crate::bootstrap::EnsureMainDecision::BeginBootstrap { generation, .. } => generation,
            other => panic!("expected BeginBootstrap, got {other:?}"),
        };
        assert_eq!(gen1, 1);
        assert_eq!(
            ctx.state.coordinator().status(),
            crate::bootstrap::MainBootstrapStatus::Bootstrapping { generation: 1 }
        );

        // 2. Concurrent semantic caller (e.g. Go to Workspace) waits on generation 1
        let decision2 = ctx.state.coordinator().prepare_ensure_main().unwrap();
        let mut waiter_rx = match decision2 {
            crate::bootstrap::EnsureMainDecision::WaitForBootstrap { generation, rx } => {
                assert_eq!(generation, 1);
                rx
            }
            other => panic!("expected WaitForBootstrap, got {other:?}"),
        };

        // 3. Post-ensure revalidation converges to existing owner or busy -> begin abandon
        let mut destroy_rx = ctx
            .state
            .coordinator()
            .begin_abandon_held_bootstrapping_main(1)
            .expect("begin abandon");
        assert_eq!(
            ctx.state.coordinator().status(),
            crate::bootstrap::MainBootstrapStatus::Destroying { generation: 1 }
        );

        // 4. Concurrent waiter receives RetryAfterAbandon instead of terminal failure!
        let waiter_sig = waiter_rx.try_recv().expect("must receive signal");
        assert!(matches!(waiter_sig, crate::bootstrap::BootstrapSignal::RetryAfterAbandon));

        // 5. Native destruction completes via WindowEvent::Destroyed
        crate::cleanup_destroyed_window(&ctx.state, "main");
        ctx.state.coordinator().finish_main_destruction(1);
        assert_eq!(
            ctx.state.coordinator().status(),
            crate::bootstrap::MainBootstrapStatus::Absent
        );
        assert!(destroy_rx.try_recv().is_ok(), "destroy waiter was notified");

        // 6. Concurrent waiter retries after abandon and seamlessly begins generation 2
        let retry_decision = ctx.state.coordinator().prepare_ensure_main().unwrap();
        let gen2 = match retry_decision {
            crate::bootstrap::EnsureMainDecision::BeginBootstrap { generation, .. } => generation,
            other => panic!("expected BeginBootstrap gen 2, got {other:?}"),
        };
        assert_eq!(gen2, 2);
        assert_eq!(
            ctx.state.coordinator().status(),
            crate::bootstrap::MainBootstrapStatus::Bootstrapping { generation: 2 }
        );

        // 7. Waiter completes bootstrap -> exactly ONE valid main is Ready
        assert!(ctx.state.coordinator().complete_bootstrap(2));
        assert_eq!(
            ctx.state.coordinator().status(),
            crate::bootstrap::MainBootstrapStatus::Ready { generation: 2 }
        );
    }

    #[test]
    fn test_held_main_abandon_preserves_document_authority_and_handles_native_destroy_failure() {
        let ctx = TestContext::new();

        // 1. Setup main in generation 1
        let _ = ctx.state.coordinator().prepare_ensure_main();
        assert_eq!(
            ctx.state.coordinator().status(),
            crate::bootstrap::MainBootstrapStatus::Bootstrapping { generation: 1 }
        );

        // 2. Failure injection: native destroy fails -> transitions to DestroyFailed
        ctx.state
            .coordinator()
            .on_destroy_failed(1, "mock native destroy failure".to_string());
        assert_eq!(
            ctx.state.coordinator().status(),
            crate::bootstrap::MainBootstrapStatus::DestroyFailed {
                generation: 1,
                error: "mock native destroy failure".to_string()
            }
        );

        // 3. Stale abandon call with wrong generation is rejected
        assert!(ctx
            .state
            .coordinator()
            .begin_abandon_held_bootstrapping_main(99)
            .is_err());
    }

    #[test]
    fn test_failed_mark_dispatched_fails_closed_without_renderer_dispatch() {
        let ctx = TestContext::new();
        ctx.state.external_open().commit_startup_barrier();
        ctx.state.external_open().enqueue(PathBuf::from("/doc.md"));

        let req = ctx.state.external_open().take_next_for_drain().unwrap();
        assert_eq!(
            ctx.state.external_open().in_flight_state(),
            Some(crate::external_open::InFlightExternalOpen::Routing {
                id: req.id,
                path: req.path.clone()
            })
        );

        // Attempting mark_dispatched with wrong request ID fails closed
        assert!(!ctx.state.external_open().mark_dispatched(999, "main".to_string(), req.path));
        // State remains in Routing, not Dispatched
        assert_eq!(
            ctx.state.external_open().in_flight_state(),
            Some(crate::external_open::InFlightExternalOpen::Routing {
                id: req.id,
                path: PathBuf::from("/doc.md")
            })
        );
    }

    #[test]
    fn test_busy_progress_wake_on_non_external_route_failure_and_driver_wakeup() {
        tauri::async_runtime::block_on(async {
            let ctx = TestContext::new();
            let file = ctx.workspace_dir.join("busy-wake.md");
            fs::write(&file, "# wake\n").unwrap();
            let canonical_target = canonicalize_existing(&file).unwrap();

            // 1. Non-external route reserves the target for secondary editor-1
            let secondary = "editor-1";
            {
                let mut docs = ctx.state.lock_documents().unwrap();
                let fc = ctx.state.workspace_runtime().create_folder_context();
                docs.register_window_with_folder(secondary.to_string(), Some(fc)).unwrap();
            }
            let prep = open_prepare_core(&ctx.state, secondary, &canonical_target).unwrap();
            let op_id = match prep {
                OpenDocumentResult::Prepared { op_id, .. } => op_id,
                other => panic!("expected Prepared, got {other:?}"),
            };
            let _rx = ctx.state.coordinator().register_secondary(secondary, &op_id.to_string());

            // 2. External request attempts to route -> gets Busy and requeues
            let busy_res = reserve_routed_open(&ctx.state, &canonical_target, false, "busy-wake.md");
            assert!(matches!(busy_res, Err(GlobalOpenError::Busy { .. })));

            // 3. Driver task waits on drain wake signal
            let ext_coord = ctx.state.external_open().clone();
            let wait_handle = tauri::async_runtime::spawn(async move {
                ext_coord.wait_drain_signal().await;
                true
            });

            // 4. Non-external route fails before window build -> handle_pre_window_build_failure cleans up and wakes drain
            let _err = handle_pre_window_build_failure(&ctx.state, secondary, op_id, "window creation failed");

            // 5. Driver waiter actually wakes
            let woke = wait_handle.await.unwrap();
            assert!(woke);

            // 6. Verification: blocker is removed and target can now be reserved
            let unblocked_res = reserve_routed_open(&ctx.state, &canonical_target, false, "busy-wake.md");
            assert!(matches!(unblocked_res, Ok(RoutedReservation::Reserved { .. })));
        });
    }

    #[test]
    fn test_cold_main_emit_failure_coherent_fallback_via_seam() {
        tauri::async_runtime::block_on(async {
            let ctx = TestContext::new();
            let file = ctx.workspace_dir.join("emit-fallback.md");
            fs::write(&file, "# fallback\n").unwrap();
            let canonical_target = canonicalize_existing(&file).unwrap();

            // 1. External request in-flight (Routing)
            ctx.state.external_open().commit_startup_barrier();
            ctx.state.external_open().enqueue(canonical_target.clone());
            let req = ctx.state.external_open().take_next_for_drain().unwrap();
            let req_id = req.id;

            // 2. Prepare main bootstrap for generation 1
            let _ = ctx.state.coordinator().prepare_ensure_main();
            assert_eq!(
                ctx.state.coordinator().status(),
                crate::bootstrap::MainBootstrapStatus::Bootstrapping { generation: 1 }
            );

            // 3. Reserve routed open on main
            let res = reserve_routed_open(&ctx.state, &canonical_target, true, "emit-fallback.md").unwrap();
            let op_id = match res {
                RoutedReservation::Reserved { op_id, .. } => op_id,
                other => panic!("expected Reserved, got {other:?}"),
            };

            // 4. Dispatch with injected emit failure and successful presentation fallback
            let emit_count = std::sync::atomic::AtomicUsize::new(0);
            let outcome = dispatch_routed_open_to_main(
                &ctx.state,
                "main",
                op_id,
                Some(req_id),
                Some(1),
                &canonical_target,
                "emit-fallback.md".to_string(),
                None,
                |_dest, _ev, _payload| {
                    emit_count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    Err("injected emit error".to_string())
                },
                |state, gen| {
                    assert!(state.coordinator().complete_bootstrap(gen));
                    Ok(())
                },
                |_dest, _req_id| Ok(()),
            ).await;

            // 5. Verification:
            // - Emitter was called once
            assert_eq!(emit_count.load(std::sync::atomic::Ordering::SeqCst), 1);
            // - Returns WindowCreate (target open failed, but main is Ready)
            assert!(matches!(outcome, Err(GlobalOpenError::WindowCreate { .. })));
            // - Op was cleanly aborted from Documents
            let docs = ctx.state.lock_documents().unwrap();
            assert!(!docs.pending_ops.contains_key(&op_id));
            drop(docs);
            // - Coordinator is Ready (no ownerless Bootstrapping!)
            assert_eq!(
                ctx.state.coordinator().status(),
                crate::bootstrap::MainBootstrapStatus::Ready { generation: 1 }
            );
            // - In-flight external request was terminalized
            assert!(!ctx.state.external_open().has_in_flight());
            // - Future ensure_main does not deadlock
            let next_decision = ctx.state.coordinator().prepare_ensure_main().unwrap();
            assert!(matches!(
                next_decision,
                crate::bootstrap::EnsureMainDecision::FocusReady { generation: 1 }
            ));
        });
    }

    #[test]
    fn test_cold_main_emit_failure_presentation_failure_terminalizes_to_bootstrap_failed_via_seam() {
        tauri::async_runtime::block_on(async {
            let ctx = TestContext::new();
            let file = ctx.workspace_dir.join("emit-pres-fail.md");
            fs::write(&file, "# pres-fail\n").unwrap();
            let canonical_target = canonicalize_existing(&file).unwrap();

            // 1. External request in-flight
            ctx.state.external_open().commit_startup_barrier();
            ctx.state.external_open().enqueue(canonical_target.clone());
            let req = ctx.state.external_open().take_next_for_drain().unwrap();
            let req_id = req.id;

            // 2. Prepare main bootstrap for generation 1
            let _ = ctx.state.coordinator().prepare_ensure_main();

            // 3. Reserve routed open on main
            let res = reserve_routed_open(&ctx.state, &canonical_target, true, "emit-pres-fail.md").unwrap();
            let op_id = match res {
                RoutedReservation::Reserved { op_id, .. } => op_id,
                other => panic!("expected Reserved, got {other:?}"),
            };

            // 4. Dispatch with injected emit failure AND injected presentation fallback failure
            let outcome = dispatch_routed_open_to_main(
                &ctx.state,
                "main",
                op_id,
                Some(req_id),
                Some(1),
                &canonical_target,
                "emit-pres-fail.md".to_string(),
                None,
                |_dest, _ev, _payload| Err("injected emit error".to_string()),
                |_state, _gen| Err(CommandError::window_create("mock show/focus failed")),
                |_dest, _req_id| Ok(()),
            ).await;

            // 5. Verification:
            // - Fails closed as RecoveryError
            assert!(matches!(outcome, Err(GlobalOpenError::RecoveryError { .. })));
            // - Op was aborted from Documents
            let docs = ctx.state.lock_documents().unwrap();
            assert!(!docs.pending_ops.contains_key(&op_id));
            drop(docs);
            // - Coordinator is in BootstrapFailed (NOT Bootstrapping, NOT Ready, NOT DestroyFailed!)
            assert!(matches!(
                ctx.state.coordinator().status(),
                crate::bootstrap::MainBootstrapStatus::BootstrapFailed { generation: 1, .. }
            ));
            // - In-flight external request was terminalized
            assert!(!ctx.state.external_open().has_in_flight());
            // - Future ensure_main does not deadlock in WaitForBootstrap; fails immediately
            assert!(ctx.state.coordinator().prepare_ensure_main().is_err());
        });
    }

    #[test]
    fn test_cold_main_recovery_handshake_strict_ordering_and_presentation() {
        tauri::async_runtime::block_on(async {
            let ctx = TestContext::new();
            let file = ctx.workspace_dir.join("emit-abort-fail.md");
            fs::write(&file, "# abort-fail\n").unwrap();
            let canonical_target = canonicalize_existing(&file).unwrap();

            // 1. External request in-flight
            ctx.state.external_open().commit_startup_barrier();
            ctx.state.external_open().enqueue(canonical_target.clone());
            let req = ctx.state.external_open().take_next_for_drain().unwrap();
            let req_id = req.id;

            // 2. Prepare main bootstrap for generation 1
            let _ = ctx.state.coordinator().prepare_ensure_main();

            // 3. Insert foreign op so abort fails
            let foreign_op_id = Uuid::new_v4();
            {
                let mut docs = ctx.state.lock_documents().unwrap();
                let fc = ctx.state.workspace_runtime().create_folder_context();
                docs.register_window_with_folder("editor-2".to_string(), Some(fc)).unwrap();
                docs.insert_pending_op(crate::documents::PendingDocumentOp {
                    id: foreign_op_id,
                    window: "editor-2".to_string(),
                    epoch: 0,
                    target_path: canonical_target.clone(),
                    kind: crate::documents::DocumentOpKind::Open,
                    phase: crate::documents::DocumentOpPhase::Routed,
                    search_target: None,
                    candidate: None,
                }).unwrap();
            }

            let (tx_notify, rx_notify) = std::sync::mpsc::channel();
            
            let state_clone = ctx.state.clone();
            let dispatch_handle = tauri::async_runtime::spawn(async move {
                dispatch_routed_open_to_main(
                    &state_clone,
                    "main",
                    foreign_op_id,
                    Some(req_id),
                    Some(1),
                    &canonical_target,
                    "emit-abort-fail.md".to_string(),
                    None,
                    |_dest, _ev, _payload| Err("injected emit error".to_string()),
                    |_state, _gen| {
                        // In the new world, presentation should NOT be called since
                        // recovery is pending and the dispatcher returns early.
                        panic!("should not attempt presentation during active recovery");
                    },
                    move |_dest, rec_id| {
                        let _ = tx_notify.send(rec_id);
                        Ok(()) // Changed to Result<(), String>
                    },
                ).await
            });

            // 4. Verify we got a recovery notification
            let rec_req_id = rx_notify.recv().unwrap();
            assert!(rec_req_id > 0, "must have emitted recovery request with positive ID");

            // 5. Check outcome of dispatch is RecoveryPending
            let outcome = dispatch_handle.await.unwrap();
            assert!(matches!(outcome, Ok(GlobalOpenResult::RecoveryPending { .. })));

            // 6. Complete the recovery
            let ext_id = ctx.state.coordinator().commit_main_recovery(rec_req_id, 1).unwrap();
            assert_eq!(ext_id, Some(req_id));
            
            assert_eq!(
                ctx.state.coordinator().status(),
                crate::bootstrap::MainBootstrapStatus::Ready { generation: 1 }
            );
            
            // External request must be explicitly completed by caller handling the RecoveryPending
            assert!(ctx.state.external_open().complete_recovery(req_id, rec_req_id, "main"));
            assert!(!ctx.state.external_open().has_in_flight());
        });
    }

    #[test]
    fn test_cold_main_recovery_emit_failure_fails_closed_no_ready() {
        tauri::async_runtime::block_on(async {
            let ctx = TestContext::new();
            let file = ctx.workspace_dir.join("emit-rec-fail.md");
            fs::write(&file, "# rec-fail\n").unwrap();
            let canonical_target = canonicalize_existing(&file).unwrap();

            ctx.state.external_open().commit_startup_barrier();
            ctx.state.external_open().enqueue(canonical_target.clone());
            let req = ctx.state.external_open().take_next_for_drain().unwrap();
            let req_id = req.id;

            let _ = ctx.state.coordinator().prepare_ensure_main();

            let foreign_op_id = Uuid::new_v4();
            {
                let mut docs = ctx.state.lock_documents().unwrap();
                let fc = ctx.state.workspace_runtime().create_folder_context();
                docs.register_window_with_folder("editor-2".to_string(), Some(fc)).unwrap();
                docs.insert_pending_op(crate::documents::PendingDocumentOp {
                    id: foreign_op_id,
                    window: "editor-2".to_string(),
                    epoch: 0,
                    target_path: canonical_target.clone(),
                    kind: crate::documents::DocumentOpKind::Open,
                    phase: crate::documents::DocumentOpPhase::Routed,
                    search_target: None,
                    candidate: None,
                }).unwrap();
            }

            let outcome = dispatch_routed_open_to_main(
                &ctx.state,
                "main",
                foreign_op_id,
                Some(req_id),
                Some(1),
                &canonical_target,
                "emit-rec-fail.md".to_string(),
                None,
                |_dest, _ev, _payload| Err("injected emit error".to_string()),
                |state, gen| {
                    assert!(state.coordinator().complete_bootstrap(gen));
                    Ok(())
                },
                |_dest, _rec_id| Err("injected recovery emit failure".to_string()),
            ).await;

            // Fails with recovery error but returns the error instead of pending
            assert!(matches!(outcome, Err(GlobalOpenError::RecoveryError { .. })));
            
            // Must have cancelled the pending recovery and aborted the request
            assert!(!ctx.state.coordinator().has_pending_recovery());
            assert!(ctx.state.external_open().in_flight_state().is_none());
        });
    }



    #[test]
    fn test_cold_main_recovery_presentation_failure_after_ack_terminalizes_to_bootstrap_failed() {
        tauri::async_runtime::block_on(async {
            let ctx = TestContext::new();
            let file = ctx.workspace_dir.join("rec-pres-fail.md");
            fs::write(&file, "# rec-pres-fail\n").unwrap();
            let canonical_target = canonicalize_existing(&file).unwrap();

            ctx.state.external_open().commit_startup_barrier();
            ctx.state.external_open().enqueue(canonical_target.clone());
            let req = ctx.state.external_open().take_next_for_drain().unwrap();
            let req_id = req.id;

            let _ = ctx.state.coordinator().prepare_ensure_main();

            let foreign_op_id = Uuid::new_v4();
            {
                let mut docs = ctx.state.lock_documents().unwrap();
                let fc = ctx.state.workspace_runtime().create_folder_context();
                docs.register_window_with_folder("editor-2".to_string(), Some(fc)).unwrap();
                docs.insert_pending_op(crate::documents::PendingDocumentOp {
                    id: foreign_op_id,
                    window: "editor-2".to_string(),
                    epoch: 0,
                    target_path: canonical_target.clone(),
                    kind: crate::documents::DocumentOpKind::Open,
                    phase: crate::documents::DocumentOpPhase::Routed,
                    search_target: None,
                    candidate: None,
                }).unwrap();
            }

            let (tx_notify, rx_notify) = std::sync::mpsc::channel();

            let state_clone = ctx.state.clone();
            let dispatch_handle = tauri::async_runtime::spawn(async move {
                dispatch_routed_open_to_main(
                    &state_clone,
                    "main",
                    foreign_op_id,
                    Some(req_id),
                    Some(1),
                    &canonical_target,
                    "rec-pres-fail.md".to_string(),
                    None,
                    |_dest, _ev, _payload| Err("injected emit error".to_string()),
                    |_state, _gen| Err(CommandError::window_create("mock show failed after ACK")),
                    move |_dest, rec_id| {
                        let _ = tx_notify.send(rec_id);
                        Ok(())
                    },
                ).await
            });

            let rec_id = rx_notify.recv().unwrap();
            
            let outcome = dispatch_handle.await.unwrap();
            assert!(matches!(outcome, Ok(GlobalOpenResult::RecoveryPending { .. })));

            // Cancel the recovery
            let _ = ctx.state.coordinator().cancel_main_recovery(rec_id);
            ctx.state.external_open().abort_in_flight_request(req_id);

            assert!(matches!(
                ctx.state.coordinator().status(),
                crate::bootstrap::MainBootstrapStatus::BootstrapFailed { generation: 1, .. }
            ));
            assert!(!ctx.state.external_open().has_in_flight());
        });
    }

    #[test]
    fn test_stale_mark_dispatched_fails_closed_zero_renderer_emit_via_seam() {
        tauri::async_runtime::block_on(async {
            let ctx = TestContext::new();
            let file = ctx.workspace_dir.join("stale-dispatch.md");
            fs::write(&file, "# stale\n").unwrap();
            let canonical_target = canonicalize_existing(&file).unwrap();

            // 1. External request in-flight for request ID 1
            ctx.state.external_open().commit_startup_barrier();
            ctx.state.external_open().enqueue(canonical_target.clone());
            let req = ctx.state.external_open().take_next_for_drain().unwrap();
            assert_eq!(req.id, 1);

            // 2. Prepare main bootstrap for generation 1
            let _ = ctx.state.coordinator().prepare_ensure_main();
            let res = reserve_routed_open(&ctx.state, &canonical_target, true, "stale-dispatch.md").unwrap();
            let op_id = match res {
                RoutedReservation::Reserved { op_id, .. } => op_id,
                other => panic!("expected Reserved, got {other:?}"),
            };

            // 3. Dispatch with wrong request ID 999 (state mismatch)
            let emit_count = std::sync::atomic::AtomicUsize::new(0);
            let outcome = dispatch_routed_open_to_main(
                &ctx.state,
                "main",
                op_id,
                Some(999),
                Some(1),
                &canonical_target,
                "stale-dispatch.md".to_string(),
                None,
                |_dest, _ev, _payload| {
                    emit_count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    Ok(())
                },
                |state, gen| {
                    assert!(state.coordinator().complete_bootstrap(gen));
                    Ok(())
                },
                |_dest, _req_id| Ok(()),
            ).await;

            // 4. Verification:
            // - Zero emissions to renderer!
            assert_eq!(emit_count.load(std::sync::atomic::Ordering::SeqCst), 0);
            // - Returns RecoveryError
            assert!(matches!(outcome, Err(GlobalOpenError::RecoveryError { .. })));
            // - Op was aborted from Documents
            let docs = ctx.state.lock_documents().unwrap();
            assert!(!docs.pending_ops.contains_key(&op_id));
            drop(docs);
            // - Main window is retained and presented in Ready state (usable Workspace/Untitled, NOT DestroyFailed!)
            assert_eq!(
                ctx.state.coordinator().status(),
                crate::bootstrap::MainBootstrapStatus::Ready { generation: 1 }
            );
        });
    }

    #[test]
    fn test_secondary_stale_dispatch_destroy_failure_preserves_coordination_via_seam() {
        let ctx = TestContext::new();
        let file = ctx.workspace_dir.join("sec-stale.md");
        fs::write(&file, "# sec-stale\n").unwrap();
        let canonical_target = canonicalize_existing(&file).unwrap();
        let secondary = "editor-1";
        let op_id = Uuid::new_v4();

        // 1. Register secondary in coordinator
        let _rx = ctx.state.coordinator().register_secondary(secondary, &op_id.to_string());
        assert!(ctx.state.coordinator().is_coordinated_secondary(secondary));

        // 2. Dispatch secondary with mismatched request ID 999 and failing destroy closure
        let emit_count = std::sync::atomic::AtomicUsize::new(0);
        let outcome = dispatch_routed_open_to_secondary(
            &ctx.state,
            secondary,
            op_id,
            Some(999),
            &canonical_target,
            "sec-stale.md".to_string(),
            None,
            |_dest, _ev, _payload| {
                emit_count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            },
            |_dest| Err("mock native destroy failure".to_string()),
        );

        // 3. Verification:
        // - Zero emissions to renderer!
        assert_eq!(emit_count.load(std::sync::atomic::Ordering::SeqCst), 0);
        // - Returns RecoveryError
        assert!(matches!(outcome, Err(GlobalOpenError::RecoveryError { .. })));
        // - Coordinated secondary status remains preserved fail-closed!
        assert!(ctx.state.coordinator().is_coordinated_secondary(secondary));
    }

    #[test]
    fn test_router_abandon_failure_propagates_recovery_error() {
        let ctx = TestContext::new();

        // 1. Coordinator is in DestroyFailed (only from actual native destroy failure)
        ctx.state.coordinator().on_destroy_failed(1, "mock failure".to_string());

        // 2. Attempting begin_abandon on failed coordinator returns error
        let abandon_res = ctx.state.coordinator().begin_abandon_held_bootstrapping_main(1);
        assert!(abandon_res.is_err(), "must fail when coordinator is in DestroyFailed");
    }
}
