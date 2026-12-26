// R1 Tauri commands: caller identity. R4B adds the
// Normal Save command (`save_document`) on top of the approved save core.
// R4C adds the Open + New identity commands (`open_document`, `commit_open`,
// `abort_open`, `clear_active`) on top of `open.rs` / `new.rs`.
//
// ARCHITECTURE.md §4 / §8: privileged commands derive the caller from the
// Tauri `WebviewWindow` context. `identity` takes no window id/label argument -
// it returns the label of the `WebviewWindow` that invoked it, which is the
// only proof of caller identity the renderer can never forge.
// `save_document` derives its caller the same way and never accepts a
// renderer-supplied label/path/baseline (FILE_SAFETY.md §9). The Open/New
// commands derive caller identity from the invoking `WebviewWindow` too; the
// native Open dialog runs here on the privileged side and the renderer never
// supplies a path (DOCUMENT_LIFECYCLE.md §8, §10).
// R4D2 adds the Save As commands (`save_as_document`, `commit_save_as`,
// `abort_save_as`) on top of the approved R4D1 core: the native Save dialog
// is parented to the invoking `WebviewWindow` and the renderer sends ONLY
// Markdown - never a writable path (DOCUMENT_LIFECYCLE.md §9). A canceled
// dialog returns the typed `canceled` outcome without changing identity.
// R6A adds the folder inspection commands (`folder_snapshot`,
// `list_folder_children`, `prepare_open_folder_entry`) on top of `folder.rs`:
// entry ids are relative navigation ids that
// Rust re-resolves and re-validates under the caller window's canonical
// FolderContext at action time (R6_FOLDER_SIDEBAR.md §4-6).
// R8A2 adds the unified bootstrap and window navigation commands
// (`ensure_main`, `go_to_workspace`, `route_new_document`, `report_window_ready`,
// `report_bootstrap_failure`) on top of `bootstrap.rs`.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, FilePath, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

use crate::bootstrap::{
    ensure_main_core, parse_window_bootstrap_generation, EnsureMainResult,
    BOOTSTRAP_GENERATION_QUERY_KEY, INITIAL_MAIN_GENERATION,
};
use crate::error::{CommandError, CommandResult};
use crate::files::canonicalize_existing;
use crate::folder::{
    folder_snapshot_core, prepare_folder_entry_core, FolderListing, FolderSnapshot,
    FolderSnapshotError, ListFolderChildrenError, ListFolderChildrenResult, PrepareFolderEntryError,
};
#[cfg(feature = "e2e")]
use crate::folder::{open_folder_core, OpenFolderError, OpenFolderResult};
use crate::locale::UiLanguage;
use crate::materialize::{
    materialize_untitled_flow, MaterializeUntitledError, MaterializeUntitledResult,
};
use crate::mutation::{
    create_folder_core, create_markdown_file_core, move_entry_with_image_warning, rename_entry_core,
    reveal_entry_core, trash_entry_core, ActiveMoveMarkdown, CreateOutcome, FilesMutationError,
    MoveAttempt, MoveImageWarning, MutationOutcome, RevealOutcome, TrashOutcome,
};
use crate::new::{clear_active_core, ClearActiveError, ClearActiveResult};
use crate::open::{
    commit_open_core, OpenDocumentError, OpenDocumentResult,
};
use crate::preferences::{PreferencesError, PreferencesSnapshot, PreferencesUpdate};
use crate::recent::RecentFileDto;
use crate::recovery::{
    checkpoint_recovery_flow, clear_recovery_flow, list_recovery_candidates_flow,
    read_recovery_flow, CheckpointRecoveryResult, ClearRecoveryResult, ReadRecoveryResult,
    RecoveryCandidate, RecoveryError,
};
use crate::router::{route_target, GlobalOpenError, GlobalOpenResult, OpenRoutingIntent};
use crate::save::{save_document_core, SaveDocumentError, SaveDocumentResult};
use crate::save_as::{
    abort_save_as_core, commit_save_as_core, save_as_default_file_name, save_as_flow,
    AbortSaveAsResult, SaveAsCommitResult, SaveAsDocumentError, SaveAsDocumentResult,
};
use crate::state::AppState;
use crate::workspace::WorkspaceRuntimeSnapshot;

/// Helper to convert UI/window errors to CommandError::WindowCreate.
fn to_command_error(err: impl std::fmt::Display) -> CommandError {
    CommandError::window_create(err.to_string())
}

/// Serialized `ensure_main` flow.
///
/// Ensures the `main` window exists, is unminimized, shown, and focused.
/// If `main` does not exist, it is recreated with the immutable current-process
/// `effective_root` Workspace FolderContext and waits for renderer bootstrap readiness.
pub async fn ensure_main_flow<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
) -> CommandResult<EnsureMainResult> {
    ensure_main_core(
        state,
        |gen| build_editor_window(app, "main", Some(gen)),
        |w: &WebviewWindow<R>| {
            w.show().map_err(to_command_error)?;
            w.set_focus().map_err(to_command_error)?;
            Ok(())
        },
        || {
            if let Some(main_window) = app.get_webview_window("main") {
                if main_window.is_minimized().map_err(to_command_error)? {
                    main_window.unminimize().map_err(to_command_error)?;
                }
                main_window.show().map_err(to_command_error)?;
                main_window.set_focus().map_err(to_command_error)?;
                Ok(true)
            } else {
                Ok(false)
            }
        },
        |w: WebviewWindow<R>| w.destroy().map_err(to_command_error),
    )
    .await
}

/// Serialized `ensure_main_hidden` flow for cold Workspace open.
///
/// Prepares `main` hidden and awaits renderer readiness, but leaves `main` hidden
/// until the target open commits successfully.
pub async fn ensure_main_hidden_flow<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
) -> CommandResult<EnsureMainResult> {
    crate::bootstrap::ensure_main_hidden_core(
        state,
        |gen| build_editor_window(app, "main", Some(gen)),
        || {
            if let Some(main_window) = app.get_webview_window("main") {
                if main_window.is_minimized().map_err(to_command_error)? {
                    main_window.unminimize().map_err(to_command_error)?;
                }
                main_window.show().map_err(to_command_error)?;
                main_window.set_focus().map_err(to_command_error)?;
                Ok(true)
            } else {
                Ok(false)
            }
        },
        |w: WebviewWindow<R>| w.destroy().map_err(to_command_error),
    )
    .await
}

/// Authoritative intentional abandonment flow for a held bootstrapping main window.
///
/// 1. Validates that main has not acquired document authority (no session / no pending ops).
/// 2. Transitions coordinator to `Destroying { generation }` and sends `RetryAfterAbandon` to concurrent waiters.
/// 3. Destroys the native window. If native destroy fails, records `DestroyFailed` and returns error without deleting Documents.
/// 4. Awaits authoritative `WindowEvent::Destroyed` cleanup completion.
pub async fn abandon_held_bootstrapping_main_flow<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    expected_generation: u64,
) -> CommandResult<()> {
    // 1. Verify no document authority has been acquired
    {
        let docs = state.lock_documents().map_err(|_| {
            CommandError::window_create("Documents lock poisoned during abandon check")
        })?;
        if let Some(ws) = docs.window(&"main".to_string()) {
            if ws.active.is_some()
                || docs.pending_ops_for_window(&"main".to_string()).next().is_some()
            {
                return Err(CommandError::window_create(
                    "cannot abandon main: window has acquired active or pending document authority",
                ));
            }
        }
    }

    // 2. Transition coordinator to Destroying and get destroy completion receiver
    let mut destroy_rx = state
        .coordinator()
        .begin_abandon_held_bootstrapping_main(expected_generation)?;

    // 3. Native destroy
    if let Some(main_win) = app.get_webview_window("main") {
        if let Err(err) = main_win.destroy() {
            let cmd_err = CommandError::window_create(format!(
                "native destroy failed for main window generation {expected_generation}: {err}"
            ));
            state
                .coordinator()
                .on_destroy_failed(expected_generation, format!("{cmd_err:?}"));
            return Err(cmd_err);
        }
    }

    // 4. Wait for authoritative WindowEvent::Destroyed to complete cleanup and Absent transition
    let _ = destroy_rx.recv().await;
    state.external_open().wake_drain();
    Ok(())
}

/// Report from renderer that the window identity is known and the editor lifecycle is ready.
#[tauri::command]
pub async fn report_window_ready(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> CommandResult<()> {
    let label = window.label();
    if label == "main" {
        let ticket = parse_window_bootstrap_generation(&window)?;
        if !state.coordinator().report_ready(ticket) {
            return Err(CommandError::window_create(format!(
                "stale or mismatched bootstrap ticket {ticket} for main window readiness"
            )));
        }
        // Single ownership: ensure_main_core owns showing and focusing the main window.
        Ok(())
    } else {
        // Check if secondary window has a registered bootstrap waiter
        if state.coordinator().report_secondary_ready(label) {
            // Secondary bootstrap driver will coordinate target open and show/focus
            Ok(())
        } else {
            // Fallback for uncoordinated secondary windows
            window.show().map_err(to_command_error)?;
            window.set_focus().map_err(to_command_error)?;
            Ok(())
        }
    }
}

pub(crate) fn report_main_bootstrap_failure_core(
    state: &AppState,
    generation: u64,
    error_msg: String,
) {
    let cmd_err = CommandError::window_create(error_msg);
    if let Some(ext_id) = state.coordinator().fail_bootstrap(generation, cmd_err).1 {
        state.external_open().abort_in_flight_request(ext_id);
    }
}

/// Renderer explicitly signals bootstrap failure.
#[tauri::command]
pub async fn report_bootstrap_failure(
    state: State<'_, AppState>,
    window: WebviewWindow,
    reason: Option<String>,
) -> CommandResult<()> {
    let label = window.label();
    let error_msg = reason.unwrap_or_else(|| "renderer bootstrap failed".to_string());
    if label == "main" {
        let ticket = parse_window_bootstrap_generation(&window)?;
        report_main_bootstrap_failure_core(&state, ticket, error_msg);
    } else {
        if state
            .coordinator()
            .unregister_secondary_failure(label)
            .is_none()
        {
            window.destroy().map_err(to_command_error)?;
        }
    }
    state.external_open().wake_drain();
    Ok(())
}

/// Present and focus a held hidden bootstrapping `main` window (R8C3 presentation seam).
///
/// Caller identity is derived from the invoking `WebviewWindow`.
/// Only accepted when the caller is `main` and its bootstrap generation matches
/// current `MainBootstrapStatus::Bootstrapping { generation }`.
/// Performs native `show` + `set_focus`, and only after both succeed transitions
/// coordinator status to `Ready` via `complete_bootstrap(generation)`.
/// Returns `Ok(true)` if bootstrap was completed, or `Ok(false)` if already `Ready`.
#[tauri::command]
pub async fn present_bootstrapping_main(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> CommandResult<bool> {
    let label = window.label();
    if label != "main" {
        return Err(CommandError::window_create(
            "only main window can present bootstrapping main",
        ));
    }
    let generation = parse_window_bootstrap_generation(&window)?;
    let status = state.coordinator().status();
    match status {
        crate::bootstrap::MainBootstrapStatus::Bootstrapping { generation: g } if g == generation => {
            window.show().map_err(to_command_error)?;
            window.set_focus().map_err(to_command_error)?;
            if !state.coordinator().complete_bootstrap(generation) {
                return Err(CommandError::window_create(format!(
                    "failed to complete bootstrap for main generation {generation}"
                )));
            }
            state.external_open().wake_drain();
            Ok(true)
        }
        crate::bootstrap::MainBootstrapStatus::Ready { generation: g } if g == generation => {
            // Already presented and ready
            Ok(false)
        }
        _ => Err(CommandError::window_create(format!(
            "main window bootstrap status {status:?} does not match expected Bootstrapping generation {generation}"
        ))),
    }
}

/// Payload sent in `new-document-requested` (§4.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewDocumentRequestedPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route_admission_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_window_instance: Option<crate::quit::WindowInstanceId>,
}

/// Ensure the `main` window is present, restored, brought to front, and focused.
#[tauri::command]
pub async fn ensure_main(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<EnsureMainResult> {
    let lease = state
        .app_quit()
        .acquire_route_lease()
        .map_err(|e| CommandError::quitting(e.reason))?;
    let res = ensure_main_flow(&app, &state).await;
    match res {
        Ok(result) => {
            lease.release_direct();
            Ok(result)
        }
        Err(err) => {
            lease.release_after_failure();
            Err(err)
        }
    }
}

/// Go to Workspace: semantic command from secondary windows to return to Home (`main`).
/// The invoking secondary window remains completely unchanged.
#[tauri::command]
pub async fn go_to_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<EnsureMainResult> {
    let lease = state
        .app_quit()
        .acquire_route_lease()
        .map_err(|e| CommandError::quitting(e.reason))?;
    let res = ensure_main_flow(&app, &state).await;
    match res {
        Ok(result) => {
            lease.release_direct();
            Ok(result)
        }
        Err(err) => {
            lease.release_after_failure();
            Err(err)
        }
    }
}

/// New Document routing: ensures `main` is present/focused, and runs the semantic
/// New Document lifecycle on `main` (both when recreated and when already running).
#[tauri::command]
pub async fn route_new_document(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<EnsureMainResult> {
    let lease = state
        .app_quit()
        .acquire_route_lease()
        .map_err(|e| CommandError::quitting(e.reason))?;
    let result = match ensure_main_flow(&app, &state).await {
        Ok(res) => res,
        Err(err) => {
            lease.release_after_failure();
            return Err(err);
        }
    };
    let main = match app.get_webview_window("main") {
        Some(m) => m,
        None => {
            lease.release_after_failure();
            return Err(CommandError::window_create("main window not found"));
        }
    };
    let gen = match crate::bootstrap::parse_window_bootstrap_generation(&main) {
        Ok(g) => g,
        Err(e) => {
            lease.release_after_failure();
            return Err(e);
        }
    };
    let dest_instance = crate::quit::WindowInstanceId::main(gen);
    lease.bind_destination(dest_instance.clone());
    let (admission_id, admission_rx) = match lease.handoff_for_admission(dest_instance.clone()) {
        Ok(res) => res,
        Err(e) => {
            lease.release_after_failure();
            return Err(CommandError::quitting(e.reason));
        }
    };
    let payload = NewDocumentRequestedPayload {
        route_admission_id: Some(admission_id),
        expected_window_instance: Some(dest_instance),
    };
    if let Err(err) = main.emit("new-document-requested", &payload) {
        lease.release_after_failure();
        return Err(CommandError::window_create(format!(
            "failed to route New Document to main: {err}"
        )));
    }
    match admission_rx.await {
        Ok(crate::quit::RouteAdmissionOutcome::Admitted) => Ok(result),
        Ok(crate::quit::RouteAdmissionOutcome::Rejected { actual }) => {
            state.app_quit().finish_lease_failure(lease.lease_id());
            Err(CommandError::quitting(format!(
                "main window rejected new document admission (actual: {actual:?})"
            )))
        }
        Ok(crate::quit::RouteAdmissionOutcome::Destroyed) => {
            Err(CommandError::window_create(
                "main window destroyed before new document admission",
            ))
        }
        Err(_) => {
            state.app_quit().finish_lease_failure(lease.lease_id());
            Err(CommandError::quitting(
                "admission receiver dropped before route acknowledgement",
            ))
        }
    }
}

/// Result of `identity`: the real label and optional bootstrap ticket of the calling `WebviewWindow`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowIdentity {
    pub label: String,
    pub bootstrap_ticket: Option<u64>,
}

/// Return the label of the `WebviewWindow` that invoked this command.

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRevealPlan {
    pub target_id: String,
    pub ancestor_ids: Vec<String>,
}

#[tauri::command]
pub async fn show_in_workspace<R: tauri::Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, AppState>,
) -> CommandResult<Option<WorkspaceRevealPlan>> {
    let label = window.label();

    // Rust infers canonical target from active FileSession
    let canonical_target = {
        let docs = state
            .lock_documents()
            .map_err(|_| crate::error::CommandError::window_create("poisoned"))?;
        let window_state = docs
            .window(&label.to_string())
            .ok_or_else(|| crate::error::CommandError::window_create("no window"))?;
        match &window_state.active {
            Some(session) => session.canonical_path.clone(),
            None => return Ok(None),
        }
    };

    let workspace_root = state.workspace_runtime().effective_root();

    // Only available if target is inside the effective workspace
    if !canonical_target.starts_with(workspace_root) || canonical_target == *workspace_root {
        return Ok(None);
    }

    // Generate Workspace-relative opaque reveal plan
    // In R8C1, we just return the IDs. The frontend tree will use them.
    let mut ancestor_ids = Vec::new();
    let mut current = canonical_target.parent();
    while let Some(parent) = current {
        if parent == workspace_root {
            break;
        }
        if !parent.starts_with(workspace_root) {
            break;
        }
        let id = crate::folder::relative_id(workspace_root, parent);
        ancestor_ids.push(id);
        current = parent.parent();
    }
    // Reverse so it's top-down
    ancestor_ids.reverse();

    let target_id = crate::folder::relative_id(workspace_root, &canonical_target);

    let plan = WorkspaceRevealPlan {
        target_id,
        ancestor_ids,
    };

    let lease = state
        .app_quit()
        .acquire_route_lease()
        .map_err(|e| CommandError::quitting(e.reason))?;

    // ensure/focus main
    let res = ensure_main_flow(&app, &state).await;
    if let Err(err) = res {
        lease.release_after_failure();
        return Err(crate::error::CommandError::window_create(format!("{err:?}")));
    }

    // Emit reveal plan to main window
    let emit_res = app.emit_to("main", "workspace-reveal-requested", &plan);
    if let Err(err) = emit_res {
        lease.release_after_failure();
        return Err(crate::error::CommandError::window_create(format!(
            "failed to emit: {err}"
        )));
    }

    lease.release_direct();
    Ok(Some(plan))
}

#[tauri::command]
pub fn identity(window: WebviewWindow) -> CommandResult<WindowIdentity> {
    let label = window.label().to_owned();
    let bootstrap_ticket = if label == "main" {
        Some(parse_window_bootstrap_generation(&window)?)
    } else {
        None
    };
    Ok(WindowIdentity {
        label,
        bootstrap_ticket,
    })
}

/// Open a Markdown file through the native Open dialog and prepare the
/// two-phase identity transition.
///
/// The dialog runs on the privileged Rust side; the renderer never supplies a
/// path (DOCUMENT_LIFECYCLE.md §8). Cancel returns `canceled` without any
/// state change; already-owned targets return `already-open` with the owner
/// window; conflicting pending reservations return `busy`; otherwise the
/// result carries `opId` + prepared Markdown + `displayPath` for the renderer
/// to replace editor content and then commit.
#[tauri::command]
pub async fn open_document(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<OpenDocumentResult, OpenDocumentError> {
    if state.app_quit().route_admission_gate() == crate::quit::WindowRouteAdmission::Closed {
        return Ok(OpenDocumentResult::Canceled);
    }

    let calling_instance = if window.label() == "main" {
        let gen = crate::bootstrap::parse_window_bootstrap_generation(&window)
            .map_err(|e| OpenDocumentError::read_failed_message(format!("{e:?}")))?;
        crate::quit::WindowInstanceId::main(gen)
    } else {
        crate::quit::WindowInstanceId::editor(window.label())
    };

    let picked = pick_open_target(
        &window,
        &app,
        state.preferences().get().language.effective(),
    )
    .await?;
    let Some(selected) = picked else {
        return Ok(OpenDocumentResult::Canceled);
    };

    if state.app_quit().route_admission_gate() == crate::quit::WindowRouteAdmission::Closed {
        return Ok(OpenDocumentResult::Canceled);
    }
    if calling_instance.label == "main" {
        if state.coordinator().generation() != calling_instance.generation.unwrap_or(0) {
            return Ok(OpenDocumentResult::Canceled);
        }
    }
    if app.get_webview_window(&calling_instance.label).is_none() {
        return Ok(OpenDocumentResult::Canceled);
    }

    let canonical = match canonicalize_existing(&selected) {
        Ok(c) => c,
        Err(err) => return Err(OpenDocumentError::read_failed_message(err.to_string())),
    };

    if !canonical.is_file() {
        return Err(OpenDocumentError::read_failed_message(
            "selected path is not a file",
        ));
    }

    let route_result = route_target(
        &app,
        &state,
        Some(&window),
        &canonical,
        OpenRoutingIntent::Global,
    )
    .await;

    match route_result {
        Ok(GlobalOpenResult::FocusedOwner {
            window: owner,
            display_path,
        }) => Ok(OpenDocumentResult::AlreadyOpen {
            window: owner,
            display_path,
        }),
        Ok(GlobalOpenResult::Dispatched { .. }) 
        | Ok(GlobalOpenResult::RecoveryPending { .. }) => {
            // Asynchronously opened in destination window; current window cancels local open
            Ok(OpenDocumentResult::Canceled)
        }
        Ok(GlobalOpenResult::Canceled) => Ok(OpenDocumentResult::Canceled),
        Err(GlobalOpenError::Busy { display_path }) => {
            Ok(OpenDocumentResult::Busy { display_path })
        }
        Err(GlobalOpenError::Unavailable { message }) => {
            Err(OpenDocumentError::read_failed_message(message))
        }
        Err(GlobalOpenError::ReadFailed { message }) => {
            Err(OpenDocumentError::read_failed_message(message))
        }
        Err(GlobalOpenError::WindowCreate { message }) => {
            Err(OpenDocumentError::read_failed_message(message))
        }
        Err(GlobalOpenError::RecoveryError { message }) => {
            Err(OpenDocumentError::recovery_error(message))
        }
        Err(GlobalOpenError::Quitting { message }) => {
            Err(OpenDocumentError::quitting(message))
        }
    }
}

/// Commit a Prepared Open: attach the new `FileSession`, move path ownership,
/// increment the epoch, record to Recent, and remove the pending op.

#[tauri::command]
pub async fn prepare_routed_open(
    _app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    op_id: Uuid,
) -> Result<crate::open::OpenDocumentResult, crate::open::OpenDocumentError> {
    let label = window.label().to_string();
    match crate::open::prepare_routed_open_core(&state, &label, op_id) {
        Ok(res) => Ok(res),
        Err(err) => {
            if label != "main" && state.coordinator().is_coordinated_secondary(&label) {
                if let Err(destroy_err) = window.destroy() {
                    eprintln!(
                        "[alizarin] failed to destroy secondary window {label} on prepare error: {destroy_err}"
                    );
                    return Err(OpenDocumentError::recovery_error(format!(
                        "failed to destroy secondary window {label} on prepare error: {destroy_err}"
                    )));
                }
            }
            Err(err)
        }
    }
}

#[tauri::command]
pub async fn commit_open(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    op_id: Uuid,
) -> Result<crate::open::OpenCommitResult, OpenDocumentError> {
    let window_label = window.label().to_owned();

    let result = commit_open_core(&state, window.label(), op_id)?;

    if window_label == "main" {
        if let Ok(gen) = parse_window_bootstrap_generation(&window) {
            if state.coordinator().status()
                == (crate::bootstrap::MainBootstrapStatus::Bootstrapping { generation: gen })
            {
                window.show().map_err(|e| {
                    OpenDocumentError::recovery_error(format!("main window show failed: {e}"))
                })?;
                window.set_focus().map_err(|e| {
                    OpenDocumentError::recovery_error(format!("main window set_focus failed: {e}"))
                })?;
                if !state.coordinator().complete_bootstrap(gen) {
                    return Err(OpenDocumentError::recovery_error(format!(
                        "failed to complete main bootstrap for generation {gen}"
                    )));
                }
            }
        }
    } else if state.coordinator().is_coordinated_secondary(&window_label) {
        if window.show().is_err() || window.set_focus().is_err() {
            if let Err(destroy_err) = window.destroy() {
                eprintln!(
                    "[alizarin] failed to destroy secondary window {window_label} after presentation failure: {destroy_err}"
                );
                return Err(OpenDocumentError::recovery_error(format!(
                    "secondary window presentation failed and destroy failed: {destroy_err}"
                )));
            }
            return Err(OpenDocumentError::recovery_error(
                "secondary window presentation failed",
            ));
        }
        let _ = state.coordinator().report_secondary_commit_success(&window_label);
    }
    if let Some(canonical_path) = {
        let docs = state.lock_documents().ok();
        docs.and_then(|d| {
            d.window(&window.label().to_string())
                .and_then(|w| w.active.as_ref().map(|s| s.canonical_path.clone()))
        })
    } {
        let _ = state.recent().record(&app, &canonical_path).await;
        let _ = crate::menu::refresh_app_menu(&app);
    }
    state.external_open().wake_drain();
    Ok(result)
}

/// Abort the caller's own pending Open op. Idempotent.
#[tauri::command]
pub fn abort_open(
    window: WebviewWindow,
    state: State<'_, AppState>,
    op_id: Uuid,
) -> Result<crate::open::AbortOpenResult, crate::open::OpenDocumentError> {
    let label = window.label().to_string();
    let res = crate::open::abort_open_core(&state, &label, op_id);
    if label != "main" && state.coordinator().is_coordinated_secondary(&label) {
        if let Err(destroy_err) = window.destroy() {
            return Err(OpenDocumentError::recovery_error(format!(
                "failed to destroy aborted secondary window {label}: {destroy_err}"
            )));
        }
    }
    state.external_open().wake_drain();
    res
}

/// Check the current named document by Rust-issued session id. The renderer
/// supplies neither a target path nor a disk baseline.
#[tauri::command]
pub async fn prepare_document_reload(
    window: WebviewWindow,
    session_id: Uuid,
    allow_reload: bool,
) -> Result<crate::open::DocumentReloadResult, OpenDocumentError> {
    let Ok(caller) = crate::directory_search::window_instance(&window) else {
        return Ok(crate::open::DocumentReloadResult::Superseded);
    };
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::open::prepare_document_reload_core(
            &app.state::<AppState>(),
            &caller,
            session_id,
            allow_reload,
        )
    })
    .await
    .map_err(|error| {
        OpenDocumentError::recovery_error(format!("document reload worker failed: {error}"))
    })?
}

/// Install the same-file candidate through the existing file-session commit
/// core. Reload does not present windows or record a Recent document.
#[tauri::command]
pub async fn commit_document_reload(
    window: WebviewWindow,
    op_id: Uuid,
) -> Result<crate::open::OpenCommitResult, OpenDocumentError> {
    let caller = crate::directory_search::window_instance(&window)
        .map_err(|_| OpenDocumentError::Superseded { op_id: op_id.to_string() })?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::open::commit_document_reload_core(&app.state::<AppState>(), &caller, op_id)
    })
    .await
    .map_err(|error| {
        OpenDocumentError::recovery_error(format!("document reload commit worker failed: {error}"))
    })?
}

#[tauri::command]
pub fn abort_document_reload(
    window: WebviewWindow,
    state: State<'_, AppState>,
    op_id: Uuid,
) -> Result<crate::open::AbortOpenResult, OpenDocumentError> {
    let caller = crate::directory_search::window_instance(&window)
        .map_err(|_| OpenDocumentError::Superseded { op_id: op_id.to_string() })?;
    crate::open::abort_document_reload_core(&state, &caller, op_id)
}

/// Lazy immediate-children listing inside the caller window's authoritative
/// `FolderContext`.
///
/// `parent_entry_id` is an optional relative navigation id (`None` = the
/// canonical root). Rust re-resolves and re-validates every id under the
/// canonical root at action time: only real directories and `.md` /
/// `.markdown` regular files are returned, symlinks are never traversed and
/// containment is enforced (R6_FOLDER_SIDEBAR.md §4-5).
#[tauri::command]
pub async fn list_folder_children(
    window: WebviewWindow,
    state: State<'_, AppState>,
    parent_entry_id: Option<String>,
) -> Result<ListFolderChildrenResult, ListFolderChildrenError> {
    let caller = crate::directory_search::window_instance(&window)
        .map_err(|_| ListFolderChildrenError::NoFolderContext)?;
    let listing = FolderListing::admit(&state, &caller)?;
    tauri::async_runtime::spawn_blocking(move || listing.list(parent_entry_id.as_deref()))
        .await
        .map_err(|error| ListFolderChildrenError::ReadFailed {
            message: format!("folder listing worker failed: {error}"),
        })?
}

/// Return the caller window's folder/active-file presentation snapshot.
///
/// Pure state read: no filesystem work and no mutation. `none` when the
/// window has no `FolderContext`; otherwise the display name plus the active
/// document's relative entry id when its canonical path is inside the folder
/// root (`null` otherwise). Absolute paths are never exposed
/// (R6_FOLDER_SIDEBAR.md §3-4).
#[tauri::command]
pub fn folder_snapshot(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<FolderSnapshot, FolderSnapshotError> {
    folder_snapshot_core(&state, window.label())
}

/// Prepare an Open identity transition for a folder entry by delegating into
/// the existing Open preparation authority.
///
/// The renderer passes only the Rust-issued relative entry id - never an
/// absolute writable path. The entry is re-resolved and re-validated against
/// the caller's canonical `FolderContext` (containment, no symlink
/// component, existing regular `.md` / `.markdown` file) and then handed to
/// the exact same Open core native Open uses, preserving `prepared` /
/// `already-open` / `busy` / `read-failed` semantics
/// (R6_FOLDER_SIDEBAR.md §6).
#[tauri::command]
pub fn prepare_open_folder_entry(
    window: WebviewWindow,
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<OpenDocumentResult, PrepareFolderEntryError> {
    prepare_folder_entry_core(&state, window.label(), &entry_id)
}

/// New Markdown File beneath the destination parent (relative entry id,
/// `None` = FolderContext root). No-clobber; returns the Rust-issued
/// relative entry id of the created file. B1 performs no automatic Open.
#[tauri::command]
pub fn create_markdown_file(
    window: WebviewWindow,
    state: State<'_, AppState>,
    parent_entry_id: Option<String>,
    file_name: String,
) -> Result<CreateOutcome, FilesMutationError> {
    create_markdown_file_core(
        &state,
        window.label(),
        parent_entry_id.as_deref(),
        &file_name,
    )
}

/// New Folder beneath the destination parent (relative entry id, `None` =
/// FolderContext root). No-clobber; returns the Rust-issued relative entry id.
#[tauri::command]
pub fn create_folder(
    window: WebviewWindow,
    state: State<'_, AppState>,
    parent_entry_id: Option<String>,
    folder_name: String,
) -> Result<CreateOutcome, FilesMutationError> {
    create_folder_core(
        &state,
        window.label(),
        parent_entry_id.as_deref(),
        &folder_name,
    )
}

/// Rename a Files entry: same parent, new basename, through the shared
/// rename/move core. The renderer passes only the Rust-issued relative
/// entry id and the new name.
#[tauri::command]
pub fn rename_entry(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    source_entry_id: String,
    new_basename: String,
) -> Result<MutationOutcome, FilesMutationError> {
    let outcome = rename_entry_core(&state, window.label(), &source_entry_id, &new_basename)?;
    let _ = crate::menu::refresh_app_menu(&app);
    Ok(outcome)
}

/// Drag-to-move a Files entry to a destination parent/root, through the
/// shared rename/move core. The renderer passes only Rust-issued relative
/// entry ids and an optional readonly draft snapshot for image link updates.
/// Only Markdown references change. An updated document is published without
/// replacing any destination before removing its original entry.
#[tauri::command]
pub async fn move_entry(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    source_entry_id: String,
    destination_parent_entry_id: Option<String>,
    active: Option<ActiveMoveMarkdown>,
) -> Result<MutationOutcome, FilesMutationError> {
    let instance = crate::directory_search::window_instance(&window).map_err(|error| {
        FilesMutationError::EntryUnavailable {
            message: format!("{error:?}"),
        }
    })?;
    let run_move = |approved| {
        move_entry_with_image_warning(
            &state,
            &instance,
            &source_entry_id,
            destination_parent_entry_id.as_deref(),
            active.as_ref(),
            approved,
        )
    };
    let attempt = match run_move(None)? {
        MoveAttempt::ConfirmImages(approval) => {
            let language = state.preferences().get().language.effective();
            let action = match approval.reason {
                MoveImageWarning::UnresolvedLinks => RelativeImageAction::Move,
                MoveImageWarning::PreserveMetadata => RelativeImageAction::MoveKeepingMetadata,
            };
            if !confirm_relative_image_effect(&window, &app, language, action) {
                return Ok(MutationOutcome::Canceled);
            }
            run_move(Some(&approval))?
        }
        completed => completed,
    };
    let MoveAttempt::Completed(outcome) = attempt else {
        return Err(FilesMutationError::EntryUnavailable {
            message: "Move confirmation no longer applies".into(),
        });
    };
    let _ = crate::menu::refresh_app_menu(&app);
    Ok(outcome)
}

/// Move a Files entry to the system Trash / Recycle Bin.
///
/// For an active Markdown file, the renderer DocumentLifecycleController owns
/// quiet protection for the exact latest revision while readonly; `expected_session_id`
/// is passed strictly as a stale-session consistency guard to verify the caller's
/// active FileSession identity has not changed before filesystem mutation.
/// Rust-side system Trash only, never a permanent delete.
#[tauri::command]
pub fn trash_entry(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    entry_id: String,
    expected_session_id: Option<Uuid>,
) -> Result<TrashOutcome, FilesMutationError> {
    let outcome = trash_entry_core(&state, window.label(), &entry_id, expected_session_id)?;
    let _ = crate::menu::refresh_app_menu(&app);
    Ok(outcome)
}


/// Show in Finder / File Explorer: system reveal side effect only. Rust
/// derives the real path from the caller's FolderContext + entry id through
/// the official opener plugin; no Documents / epoch / ownership / dirty
/// state changes.
#[tauri::command]
pub fn reveal_entry(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<RevealOutcome, FilesMutationError> {
    let resolved = reveal_entry_core(&state, window.label(), &entry_id)?;
    app.opener()
        .reveal_item_in_dir(&resolved)
        .map_err(|err| FilesMutationError::RevealFailed {
            message: format!("cannot reveal {} in its folder: {err}", resolved.display()),
        })?;
    Ok(RevealOutcome::Revealed)
}

/// New: clear the caller's active identity (session + path owner), making the
/// window Untitled and advancing its epoch. The renderer replaces the editor
/// content before/after this core; Rust never receives or stores Markdown.
#[tauri::command]
pub fn clear_active(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<ClearActiveResult, ClearActiveError> {
    clear_active_core(&state, window.label())
}

/// Normal Save for the caller's active document.
///
/// The renderer sends ONLY the Rust-issued `sessionId` and logical Markdown.
/// The writable path and conflict baseline come from authoritative Rust state
/// (`FileSession`), never from the renderer. Caller identity is the invoking
/// `WebviewWindow`; `window.label()` is proof of identity, not an input.
///
/// Returns `saved` / `conflict`, or a stable semantic error
/// (`invalid-session`, `read-failed`, `write-failed`, `recovery-error`).
#[tauri::command]
pub async fn save_document(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    session_id: Uuid,
    markdown: String,
) -> Result<SaveDocumentResult, SaveDocumentError> {
    let result = save_document_core(&state, window.label(), session_id, &markdown)?;
    if let SaveDocumentResult::Saved = &result {
        if let Some(canonical_path) = {
            let docs = state.lock_documents().ok();
            docs.and_then(|d| {
                d.window(&window.label().to_string())
                    .and_then(|w| w.active.as_ref().map(|s| s.canonical_path.clone()))
            })
        } {
            let _ = state.recent().record(&app, &canonical_path).await;
            let _ = crate::menu::refresh_app_menu(&app);
        }
    }
    Ok(result)
}

/// Materialize a pristine Untitled document into a real safe Markdown file in
/// the default workspace on first real content edit (R6_5_QUIET_PERSISTENCE.md §6).
///
/// Caller identity is derived from the invoking `WebviewWindow`; the renderer
/// sends ONLY logical Markdown. Rust derives the default workspace directory,
/// allocates the safe `Untitled N.md` filename without clobbering existing files,
/// writes the default envelope, canonicalizes the created file, attaches the
/// `FileSession` and increments the window epoch.
#[tauri::command]
pub async fn materialize_untitled(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    markdown: String,
    image_import_token: Option<Uuid>,
) -> Result<MaterializeUntitledResult, MaterializeUntitledError> {
    let image_import = match image_import_token {
        Some(token) => {
            let instance = crate::directory_search::window_instance(&window)
                .map_err(MaterializeUntitledError::read_failed)?;
            let Some(epoch) = crate::attachment::draft_epoch(&state, &instance, token) else {
                return Ok(MaterializeUntitledResult::Superseded);
            };
            Some((instance, token, epoch))
        }
        None => None,
    };
    let result = materialize_untitled_flow(
        &state, &app, window.label(), &markdown, image_import.as_ref().map(|(_, _, epoch)| *epoch),
    )?;
    if let MaterializeUntitledResult::Materialized { session_id, .. } = &result {
        if let Some((instance, token, _)) = image_import {
            crate::attachment::did_materialize(&state, &instance, token, *session_id);
        }
        if let Some(canonical_path) = {
            let docs = state.lock_documents().ok();
            docs.and_then(|d| {
                d.window(&window.label().to_string())
                    .and_then(|w| w.active.as_ref().map(|s| s.canonical_path.clone()))
            })
        } {
            let _ = state.recent().record(&app, &canonical_path).await;
            let _ = crate::menu::refresh_app_menu(&app);
        }
    }
    Ok(result)
}

/// Checkpoint the current document revision into the app-private Recovery Journal
/// (R6_5B2_RECOVERY_JOURNAL.md §5.1).
///
/// Caller identity is derived from the invoking `WebviewWindow`; the renderer
/// sends ONLY `recoveryId` (null for a new lineage), `editRevision`, and `markdown`.
/// Rust captures active `FileSession` provenance (or untitled), serializes the record,
/// and atomically writes it to `<app-local-data>/recovery/v1/<recoveryId>.json`.
#[tauri::command]
pub async fn checkpoint_recovery(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    recovery_id: Option<Uuid>,
    edit_revision: u64,
    markdown: String,
) -> Result<CheckpointRecoveryResult, RecoveryError> {
    checkpoint_recovery_flow(
        &state,
        &app,
        window.label(),
        recovery_id,
        edit_revision,
        &markdown,
    )
}

/// Clear a durable recovery record from the app-private Recovery Journal
/// (R6_5B2_RECOVERY_JOURNAL.md §5.2).
///
/// Caller identity is derived from the invoking `WebviewWindow`; the renderer
/// sends ONLY `recoveryId`. Idempotent: missing records return `cleared`.
/// Never deletes or modifies user/source Markdown.
#[tauri::command]
pub async fn clear_recovery(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    recovery_id: Uuid,
) -> Result<ClearRecoveryResult, RecoveryError> {
    clear_recovery_flow(&state, &app, window.label(), recovery_id)
}

/// List recovery candidates from app-private Recovery Journal (R6_5D1 §3).
///
/// Caller identity is derived from the invoking `WebviewWindow`.
/// Returns metadata for discovered recovery records, newest-first.
/// Missing recovery directory returns empty list.
#[tauri::command]
pub async fn list_recovery_candidates(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<RecoveryCandidate>, RecoveryError> {
    list_recovery_candidates_flow(&state, &app, window.label())
}

/// Read a recovery record by recoveryId (R6_5D1 §3).
///
/// Caller identity is derived from the invoking `WebviewWindow`.
/// Returns logical Markdown and presentation metadata only.
/// Preserves the record on disk.
#[tauri::command]
pub async fn read_recovery(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    recovery_id: Uuid,
) -> Result<ReadRecoveryResult, RecoveryError> {
    read_recovery_flow(&state, &app, window.label(), recovery_id)
}

/// E2E-only failure injection: poison `AppState.documents` so the next normal
/// product command (e.g. Save / New) surfaces `recovery-error` and the
/// renderer enters fail-closed recovery. Compiled only under the `e2e` Cargo
/// feature; never part of normal/release builds. It does not set renderer
/// lifecycle state and does not show the recovery banner by itself.
#[cfg(feature = "e2e")]
#[tauri::command]
pub fn poison_documents(state: State<'_, AppState>) -> Result<(), String> {
    state.poison_documents()
}

/// E2E-only dialog bypass: prepare an Open identity transition for a real
/// file path without the native Open dialog.
///
/// Compiled only under the `e2e` Cargo feature; never part of normal/release
/// builds. It delegates to the unchanged `open_flow` core (caller identity is
/// still derived from the invoking `WebviewWindow`, the exact single-read
/// snapshot baseline and all owner/reservation checks stay authoritative), so
/// it is a test harness seam - the same category as `poison_documents` - not
/// a second Open authority and not a renderer-controllable writable path.
/// The R5C conflict E2E uses it to open a real fixture file, then drives the
/// real `commit_open` command and renderer identity adoption from the spec.
#[cfg(feature = "e2e")]
#[tauri::command]
pub fn open_file_for_e2e(
    window: WebviewWindow,
    state: State<'_, AppState>,
    path: String,
) -> Result<OpenDocumentResult, OpenDocumentError> {
    crate::open::open_flow(&state, window.label(), Some(PathBuf::from(path)))
}

/// E2E-only folder setup: establish the caller window's `FolderContext` for a
/// real fixture directory without the native folder picker.
///
/// Compiled only under the `e2e` Cargo feature; never part of normal/release
/// builds. It delegates to the unchanged `open_folder_core` (canonical root,
/// deterministic immediate-children listing and per-window context update all
/// stay authoritative), so it is a test-harness seam - the same category as
/// `open_file_for_e2e` / `poison_documents` - not a production generic
/// filesystem/path API (R6_FOLDER_SIDEBAR.md §4, IMPLEMENTATION_PLAN.md §8).
#[cfg(feature = "e2e")]
#[tauri::command]
pub fn open_folder_for_e2e(
    window: WebviewWindow,
    state: State<'_, AppState>,
    path: String,
) -> Result<OpenFolderResult, OpenFolderError> {
    let result = open_folder_core(&state, window.label(), &PathBuf::from(path))?;
    let _ = window.emit_to(window.label(), "directory-search-scope-changed", ());
    Ok(result)
}

/// E2E-only window creation: creates a secondary `editor-*` window to drive multi-window acceptance tests.
#[cfg(feature = "e2e")]
#[tauri::command]
pub fn create_editor_window_for_e2e(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let label = state.next_editor_label();
    state
        .lock_documents()
        .map_err(|_| "documents lock poisoned".to_string())?
        .register_window(label.clone())
        .map_err(|e| format!("window registration failed: {e:?}"))?;

    if let Err(e) = build_editor_window(&app, &label, None) {
        let _ = state
            .lock_documents()
            .map(|mut docs| docs.remove_window(&label));
        return Err(format!("{e:?}"));
    }
    Ok(label)
}

/// E2E-only window destruction: cleanly destroys the specified window.
#[cfg(feature = "e2e")]
#[tauri::command]
pub fn destroy_window_for_e2e(app: AppHandle, label: String) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(&label) {
        w.destroy().map_err(|e| format!("{e:?}"))?;
    }
    Ok(())
}

/// E2E-only window epoch reader: returns the authoritative Documents WindowState.epoch for the specified window.
#[cfg(feature = "e2e")]
#[tauri::command]
pub fn get_window_epoch_for_e2e(state: State<'_, AppState>, label: String) -> Result<u64, String> {
    let docs = state
        .lock_documents()
        .map_err(|_| "documents lock poisoned".to_string())?;
    let window = docs
        .window(&label)
        .ok_or_else(|| format!("window not found: {label}"))?;
    Ok(window.epoch)
}

/// Save As for the caller's document through the native Save dialog.
///
/// The dialog runs on the privileged Rust side and is parented to the
/// invoking `WebviewWindow`, matching the native multi-window product model
/// (ARCHITECTURE.md §10.1). The renderer sends ONLY logical Markdown - never
/// a writable path, baseline or op (DOCUMENT_LIFECYCLE.md §9). Cancel
/// returns `canceled` without any state change; a selected target is handed
/// to the unchanged R4D1 `save_as_core`, and `written` carries the op the
/// renderer commits with `commit_save_as`.
#[tauri::command]
pub async fn save_as_document(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    markdown: String,
) -> Result<SaveAsDocumentResult, SaveAsDocumentError> {
    let caller = crate::directory_search::window_instance(&window)
        .map_err(|_| SaveAsDocumentError::Superseded)?;
    let window_is_current = || {
        app.get_webview_window(window.label())
            .and_then(|current| crate::directory_search::window_instance(&current).ok())
            .is_some_and(|current| caller.matches(&current))
    };
    let picked = pick_save_target(&window, &app, &state).await?;
    if picked.is_some() && !window_is_current() {
        return Err(SaveAsDocumentError::Superseded);
    }
    let result = save_as_flow(&state, window.label(), picked, &markdown, || {
        let language = state.preferences().get().language.effective();
        let proceed =
            confirm_relative_image_effect(&window, &app, language, RelativeImageAction::SaveAs);
        if proceed && !window_is_current() {
            return Err(SaveAsDocumentError::Superseded);
        }
        Ok(proceed)
    })?;
    if let SaveAsDocumentResult::SavedCurrent { .. } = &result {
        crate::recent::handle_saved_current_recent_record(&app, &state, window.label()).await;
    }
    Ok(result)
}

enum RelativeImageAction {
    SaveAs,
    Move,
    MoveKeepingMetadata,
}

fn confirm_relative_image_effect(
    window: &WebviewWindow,
    app: &AppHandle,
    language: UiLanguage,
    action: RelativeImageAction,
) -> bool {
    let (message, proceed) = match action {
        RelativeImageAction::SaveAs => (
            "Some image links cannot be updated for the chosen folder. Choose Cancel to keep editing, or save a copy with the existing links.",
            "Save Anyway",
        ),
        RelativeImageAction::Move => (
            "Some image links cannot be updated for the chosen folder. Choose Cancel to leave the document in place, or move it with the existing links.",
            "Move Anyway",
        ),
        RelativeImageAction::MoveKeepingMetadata => (
            "Updating the image links would change file properties the system cannot preserve. Choose Cancel to leave the document in place, or move it with its existing links and file properties.",
            "Move Anyway",
        ),
    };
    app.dialog()
        .message(language.text(message))
        .title(language.text("Some Image Links Cannot Be Updated"))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            language.text(proceed).into(),
            language.text("Cancel").into(),
        ))
        .parent(window)
        .blocking_show()
}

/// Commit a Written Save As: attach the new `FileSession`, move path
/// ownership, increment the window epoch and remove the pending op. Only the
/// caller's own Save As op can be committed; a written file is never deleted
/// on failure.
#[tauri::command]
pub async fn commit_save_as(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    op_id: Uuid,
) -> Result<SaveAsCommitResult, SaveAsDocumentError> {
    let result = commit_save_as_core(&state, window.label(), op_id)?;
    if let SaveAsCommitResult::Committed { .. } = &result {
        if let Some(canonical_path) =
            crate::recent::get_window_active_canonical_path(&state, window.label())
        {
            let _ = state.recent().record(&app, &canonical_path).await;
            let _ = crate::menu::refresh_app_menu(&app);
        }
    }
    state.external_open().wake_drain();
    Ok(result)
}

/// Abort the caller's own pending Save As op. Idempotent; a foreign op or a
/// same-window non-SaveAs op is never removed, and a written file is never
/// deleted.
#[tauri::command]
pub fn abort_save_as(
    window: WebviewWindow,
    state: State<'_, AppState>,
    op_id: Uuid,
) -> Result<AbortSaveAsResult, SaveAsDocumentError> {
    let res = abort_save_as_core(&state, window.label(), op_id);
    state.external_open().wake_drain();
    res
}

/// Export HTML file command (R8D1).
///
/// Parents the native Save dialog to the invoking `WebviewWindow`,
/// prompts for a target with default name derived from active document,
/// and writes the HTML bytes atomically. Does not mutate FileSession or Documents.
#[tauri::command]
pub async fn export_html_file(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    html_content: String,
) -> Result<crate::export::ExportHtmlResult, crate::export::ExportHtmlError> {
    let language = state.preferences().get().language.effective();
    let default_file_name = crate::export::export_default_file_name(&state, window.label());
    let picked = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(language.text("Export as HTML"))
        .set_file_name(default_file_name)
        .add_filter(language.text("HTML Document"), &["html", "htm"])
        .blocking_save_file();

    let picked_path = match picked {
        Some(FilePath::Path(path)) => Some(path),
        Some(FilePath::Url(url)) => {
            return Err(crate::export::ExportHtmlError::DialogFailed {
                message: format!("native Save dialog returned non-file result: {url}"),
            })
        }
        None => None,
    };

    crate::export::export_html_core(&state, picked_path, &html_content)
}

#[tauri::command]
pub async fn read_document_image(
    window: WebviewWindow,
    session_id: Uuid,
    source: String,
) -> Option<String> {
    let app = window.app_handle().clone();
    let caller = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        crate::document_image::read_document_image(
            &app.state::<AppState>(),
            &caller,
            session_id,
            &source,
        )
    })
    .await
    .ok()
    .flatten()
}

/// Complete an active external open request after the destination window renderer finishes `openRouted`.
///
/// Caller identity is derived strictly from the invoking `WebviewWindow`; renderer passes only `requestId`.
/// Rust validates `requestId` and verifies caller window matches the active request destination.
#[tauri::command]
pub fn complete_external_open(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request_id: u64,
) -> CommandResult<bool> {
    let caller_label = window.label();
    let accepted = state.external_open().complete_request(request_id, caller_label);
    Ok(accepted)
}

/// Recovery request payload emitted by Rust to renderer (§4.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryRequestPayload {
    pub request_id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route_admission_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_window_instance: Option<crate::quit::WindowInstanceId>,
}

/// Complete a pending main recovery request, restoring readiness.
pub(crate) fn complete_main_recovery_core<P>(
    state: &AppState,
    caller_label: &str,
    caller_generation: u64,
    request_id: u64,
    presentation_fn: P,
) -> CommandResult<()>
where
    P: FnOnce() -> Result<(), CommandError>,
{
    if caller_label != "main" {
        return Err(CommandError::window_create(
            "only main window can complete main recovery",
        ));
    }
    
    let (mode, external_req_id) = state
        .coordinator()
        .inspect_main_recovery(request_id, caller_generation)?;

    if let crate::bootstrap::MainRecoveryMode::HeldBootstrapping { generation } = mode {
        if let Err(pres_err) = presentation_fn() {
            let _ = state.coordinator().cancel_main_recovery(request_id);
            state.coordinator().on_bootstrap_failed(
                generation,
                format!("presentation failed during recovery: {pres_err:?}"),
            );
            if let Some(ext_id) = external_req_id {
                state.external_open().abort_in_flight_request(ext_id);
            }
            return Err(CommandError::window_create(format!(
                "presentation failed during recovery: {pres_err:?}"
            )));
        }
    }

    let _commit_ext_id = state
        .coordinator()
        .commit_main_recovery(request_id, caller_generation)?;
        
    if let Some(ext_id) = external_req_id {
        if !state.external_open().complete_recovery(ext_id, request_id, caller_label) {
            state.external_open().abort_in_flight_request(ext_id);
            return Err(CommandError::window_create(
                "failed to complete external recovery: invalid state or tuple mismatch",
            ));
        }
    }
    
    Ok(())
}

/// Complete a pending main recovery request, restoring readiness (§4.3).
#[tauri::command]
pub async fn complete_main_recovery(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request_id: u64,
    route_admission_id: Option<u64>,
) -> CommandResult<()> {
    let caller_label = window.label().to_string();
    let caller_generation = crate::bootstrap::parse_window_bootstrap_generation(&window)?;
    
    let res = complete_main_recovery_core(
        &state,
        &caller_label,
        caller_generation,
        request_id,
        || {
            if window.is_minimized().map_err(|e| CommandError::window_create(format!("{e}")))? {
                window.unminimize().map_err(|e| CommandError::window_create(format!("{e}")))?;
            }
            window.show().map_err(|e| CommandError::window_create(format!("{e}")))?;
            window.set_focus().map_err(|e| CommandError::window_create(format!("{e}")))?;
            Ok(())
        }
    );

    if let Some(admission_id) = route_admission_id {
        let caller_instance = crate::quit::WindowInstanceId {
            label: caller_label,
            generation: Some(caller_generation),
        };
        if res.is_ok() {
            let _ = state.app_quit().report_window_route_admitted(admission_id, &caller_instance);
        } else {
            let _ = state.app_quit().report_window_route_rejected(admission_id, &caller_instance);
        }
    }

    res
}

/// Cancel a pending main recovery request.
#[tauri::command]
pub async fn cancel_main_recovery(
    window: WebviewWindow,
    state: State<'_, AppState>,
    request_id: u64,
) -> CommandResult<()> {
    let caller_label = window.label();
    if caller_label != "main" {
        return Err(CommandError::window_create(
            "only main window can cancel main recovery",
        ));
    }
    
    // Attempt to cancel the recovery in the bootstrap coordinator
    let (_mode, external_req_id) = state
        .coordinator()
        .cancel_main_recovery(request_id)?;
        
    // If there was an associated external open request, abort it
    if let Some(ext_id) = external_req_id {
        state.external_open().abort_in_flight_request(ext_id);
    }
    
    Ok(())
}

/// Resolve the native Open dialog to a filesystem path.
///
/// `None` means the user canceled. Only file paths are accepted; a URL result
/// (possible on some platforms for scoped/storage flows) is a typed read
/// failure - Alizarin opens regular files only. The dialog is parented to the
/// invoking `WebviewWindow`, matching the native multi-window product model
/// (ARCHITECTURE.md §10.1) and how Tauri's own desktop dialog commands do it.
async fn pick_open_target(
    window: &WebviewWindow,
    app: &AppHandle,
    language: UiLanguage,
) -> Result<Option<PathBuf>, OpenDocumentError> {
    let picked = app
        .dialog()
        .file()
        .set_parent(window)
        .set_title(language.text("Open Markdown"))
        .add_filter("Markdown", &["md", "markdown"])
        .blocking_pick_file();
    match picked {
        Some(FilePath::Path(path)) => Ok(Some(path)),
        Some(FilePath::Url(url)) => Err(OpenDocumentError::read_failed_message(format!(
            "native Open dialog returned a non-file result: {url}"
        ))),
        None => Ok(None),
    }
}

/// Resolve the native Save dialog to a filesystem path.
///
/// The dialog is parented to the invoking `WebviewWindow` (same model as the
/// Open dialog), titled for Save As, filtered to Markdown (`md` /
/// `markdown`) and pre-filled with the active document's file name
/// (`Untitled.md` for Untitled windows). `None` means the user canceled.
/// Only file paths are accepted; a URL result (possible on some platforms
/// for scoped/storage flows) is a typed read failure - Alizarin writes
/// regular files only. The resolved path never crosses the renderer
/// boundary: it is passed straight to the R4D1 `save_as_core` on this side.
async fn pick_save_target(
    window: &WebviewWindow,
    app: &AppHandle,
    state: &State<'_, AppState>,
) -> Result<Option<PathBuf>, SaveAsDocumentError> {
    let language = state.preferences().get().language.effective();
    let default_file_name = save_as_default_file_name(state, window.label())?;
    let picked = app
        .dialog()
        .file()
        .set_parent(window)
        .set_title(language.text("Save Markdown As"))
        .set_file_name(default_file_name)
        .add_filter("Markdown", &["md", "markdown"])
        .blocking_save_file();
    match picked {
        Some(FilePath::Path(path)) => Ok(Some(path)),
        Some(FilePath::Url(url)) => Err(SaveAsDocumentError::read_failed_message(format!(
            "native Save dialog returned a non-file result: {url}"
        ))),
        None => Ok(None),
    }
}

/// Build an editor `WebviewWindow` dynamically for zero-static-window startup.
pub(crate) fn build_editor_window<R: tauri::Runtime>(
    app: &AppHandle<R>,
    label: &str,
    generation: Option<u64>,
) -> Result<WebviewWindow<R>, CommandError> {
    let url = if label == "main" {
        let gen = generation.unwrap_or(INITIAL_MAIN_GENERATION);
        tauri::WebviewUrl::App(
            format!("index.html?{}={}", BOOTSTRAP_GENERATION_QUERY_KEY, gen).into(),
        )
    } else {
        tauri::WebviewUrl::App("index.html".into())
    };

    let builder = WebviewWindowBuilder::new(app, label, url)
        .title("Alizarin")
        .inner_size(1000.0, 700.0)
        .min_inner_size(720.0, 480.0)
        .visible(false)
        .decorations(true);

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    let window = builder.build().map_err(|err| {
        CommandError::window_create(format!("failed to build editor window {label}: {err}"))
    })?;
    #[cfg(target_os = "macos")]
    crate::macos_chrome::align_traffic_lights(&window);

    let exact_window = window.clone();
    window.on_window_event(move |event| {
        match event {
            tauri::WindowEvent::DragDrop(drop) => {
                crate::attachment::on_window_drop(&exact_window, drop);
            }
            #[cfg(target_os = "macos")]
            tauri::WindowEvent::Resized(_)
            | tauri::WindowEvent::ScaleFactorChanged { .. }
            | tauri::WindowEvent::Focused(_) => {
                crate::macos_chrome::align_traffic_lights(&exact_window);
            }
            _ => {}
        }
    });
    Ok(window)
}

/// Typed outcome of `choose_workspace_folder`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum ChooseWorkspaceFolderResult {
    Selected {
        path: String,
        preferences: PreferencesSnapshot,
    },
    Canceled,
}

/// Retrieve current application preferences. Pure in-memory read.
#[tauri::command]
pub fn get_preferences(state: State<'_, AppState>) -> PreferencesSnapshot {
    state.preferences().get().into()
}

/// Update application preferences, persist asynchronously to store, and emit `preferences-changed`.
#[tauri::command]
pub async fn update_preferences(
    app: AppHandle,
    state: State<'_, AppState>,
    update: PreferencesUpdate,
) -> Result<PreferencesSnapshot, PreferencesError> {
    state
        .preferences()
        .update(&app, update)
        .await
        .map(Into::into)
}

/// Retrieve immutable current-process workspace runtime snapshot. Pure in-memory read.
#[tauri::command]
pub fn get_workspace_runtime(state: State<'_, AppState>) -> WorkspaceRuntimeSnapshot {
    state.workspace_runtime().snapshot()
}

/// Open native folder picker to select next-launch Default Workspace.
///
/// Current process `effective_root` remains strictly unchanged until restart.
#[tauri::command]
pub async fn choose_workspace_folder(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ChooseWorkspaceFolderResult, PreferencesError> {
    let picked = pick_workspace_folder_target(
        &window,
        &app,
        state.preferences().get().language.effective(),
    )
    .await?;
    match picked {
        Some(path) => {
            let canonical_path = canonicalize_existing(&path).map_err(|err| {
                PreferencesError::invalid_path(format!(
                    "cannot canonicalize selected workspace directory: {err}"
                ))
            })?;
            if !canonical_path.is_dir() {
                return Err(PreferencesError::invalid_path(
                    "selected path is not a directory",
                ));
            }

            let updated_prefs = state
                .preferences()
                .set_workspace_folder(&app, Some(canonical_path.clone()))
                .await?;

            Ok(ChooseWorkspaceFolderResult::Selected {
                path: canonical_path.to_string_lossy().to_string(),
                preferences: updated_prefs.into(),
            })
        }
        None => Ok(ChooseWorkspaceFolderResult::Canceled),
    }
}

/// Open a file in a new secondary window from Files sidebar context menu.
#[tauri::command]
pub async fn open_in_new_window(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    entry_id: String,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    let root = {
        let docs = state
            .lock_documents()
            .map_err(|_| GlobalOpenError::RecoveryError {
                message: "documents lock poisoned".to_string(),
            })?;
        let window_state = docs.window(&window.label().to_string()).ok_or_else(|| {
            GlobalOpenError::RecoveryError {
                message: "caller window not registered".to_string(),
            }
        })?;
        let folder = window_state
            .folder
            .as_ref()
            .ok_or_else(|| GlobalOpenError::Unavailable {
                message: "caller window has no folder context".to_string(),
            })?;
        folder.canonical_root.clone()
    };

    let (resolved, meta) = crate::folder::resolve_entry(&root, &entry_id)
        .map_err(|err| GlobalOpenError::Unavailable { message: err })?;

    if !meta.file_type().is_file() || !crate::folder::is_markdown_file(&resolved) {
        return Err(GlobalOpenError::Unavailable {
            message: "entry is not a Markdown file".to_string(),
        });
    }

    let canonical = crate::files::canonicalize_existing(&resolved).map_err(|err| {
        GlobalOpenError::Unavailable {
            message: err.to_string(),
        }
    })?;

    route_target(
        &app,
        &state,
        Some(&window),
        &canonical,
        OpenRoutingIntent::OpenInNewWindow,
    )
    .await
}

/// Open a recent file by its opaque id through the global router flow.
pub(crate) async fn open_recent_flow<R: tauri::Runtime>(
    app: &AppHandle<R>,
    window: Option<&WebviewWindow<R>>,
    state: &AppState,
    id: &str,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    let canonical = match state.recent().get_canonical_path(id) {
        Some(path) => path,
        None => {
            return Err(GlobalOpenError::Unavailable {
                message: "recent file entry not found".to_string(),
            });
        }
    };

    if !canonical.exists() || !canonical.is_file() {
        let _ = state.recent().remove_by_id(app, id).await;
        let _ = crate::menu::refresh_app_menu(app);
        return Err(GlobalOpenError::Unavailable {
            message: "recent file no longer exists".to_string(),
        });
    }

    route_target(
        app,
        state,
        window,
        &canonical,
        OpenRoutingIntent::Global,
    )
    .await
}

/// Open a recent file by its opaque id through the global router.
#[tauri::command]
pub async fn open_recent(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    id: String,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    open_recent_flow(&app, Some(&window), &state, &id).await
}

/// Retrieve the list of recent files (opaque id + display name only). Pure in-memory read.
#[tauri::command]
pub fn list_recent(state: State<'_, AppState>) -> Vec<RecentFileDto> {
    state.recent().list()
}

/// Clear recent files history metadata.
#[tauri::command]
pub async fn clear_recent(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), PreferencesError> {
    state
        .recent()
        .clear(&app)
        .await
        .map_err(|err| PreferencesError::store_error(err.to_string()))?;
    let _ = crate::menu::refresh_app_menu(&app);
    Ok(())
}

/// Retrieve workspace capabilities for the calling window (main vs secondary, go to workspace, show in workspace).
#[tauri::command]
pub fn get_window_workspace_capabilities(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> crate::menu::WindowWorkspaceCapabilities {
    crate::menu::get_window_workspace_capabilities(&state, window.label())
}


/// Resolve native folder picker for choose_workspace_folder.
async fn pick_workspace_folder_target(
    window: &WebviewWindow,
    app: &AppHandle,
    language: UiLanguage,
) -> Result<Option<PathBuf>, PreferencesError> {
    let picked = app
        .dialog()
        .file()
        .set_parent(window)
        .set_title(language.text("Choose Workspace Folder"))
        .blocking_pick_folder();
    match picked {
        Some(FilePath::Path(path)) => Ok(Some(path)),
        Some(FilePath::Url(url)) => Err(PreferencesError::invalid_path(format!(
            "native folder picker returned a non-file result: {url}"
        ))),
        None => Ok(None),
    }
}

/// Report that the renderer synchronously admitted the routed operation (§4.3).
#[tauri::command]
pub fn report_window_route_admitted(
    window: WebviewWindow,
    state: State<'_, AppState>,
    route_admission_id: u64,
) -> CommandResult<()> {
    let caller_label = window.label().to_string();
    let caller_gen = if caller_label == "main" {
        Some(crate::bootstrap::parse_window_bootstrap_generation(&window)?)
    } else {
        None
    };
    let caller_instance = crate::quit::WindowInstanceId {
        label: caller_label,
        generation: caller_gen,
    };
    state
        .app_quit()
        .report_window_route_admitted(route_admission_id, &caller_instance)
        .map_err(|e| CommandError::quitting(e.reason))
}

/// Report that the renderer rejected the routed operation (§4.3).
#[tauri::command]
pub fn report_window_route_rejected(
    window: WebviewWindow,
    state: State<'_, AppState>,
    route_admission_id: u64,
) -> CommandResult<()> {
    let caller_label = window.label().to_string();
    let caller_gen = if caller_label == "main" {
        Some(crate::bootstrap::parse_window_bootstrap_generation(&window)?)
    } else {
        None
    };
    let caller_instance = crate::quit::WindowInstanceId {
        label: caller_label,
        generation: caller_gen,
    };
    state
        .app_quit()
        .report_window_route_rejected(route_admission_id, &caller_instance)
        .map_err(|e| CommandError::quitting(e.reason))
}

/// Report that a participant window has prepared for quit (§9).
#[tauri::command]
pub fn report_app_quit_prepared<R: tauri::Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, AppState>,
    token: u64,
) -> CommandResult<()> {
    let label = window.label();
    let res = state.app_quit().report_app_quit_prepared(token, label);
    crate::quit::handle_prepare_evaluation(&app, &state, res, token);
    Ok(())
}

/// Report that a participant window has rejected quit preparation (§9).
#[tauri::command]
pub fn report_app_quit_rejected<R: tauri::Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, AppState>,
    token: u64,
) -> CommandResult<()> {
    let label = window.label();
    let res = state.app_quit().report_app_quit_rejected(token, label);
    crate::quit::handle_prepare_evaluation(&app, &state, res, token);
    Ok(())
}

/// Report that a participant window has aborted quit (§10).
#[tauri::command]
pub fn report_app_quit_aborted<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, AppState>,
    token: u64,
) -> CommandResult<()> {
    let label = window.label();
    let res = state.app_quit().report_app_quit_aborted(token, label);
    if res == crate::quit::AbortEvaluationResult::CompletedIdle {
        crate::quit::finish_abort_complete(&state, token);
    }
    Ok(())
}

/// Request app-wide quit from UI or native action (§11).
#[tauri::command]
pub async fn request_app_quit<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> CommandResult<()> {
    crate::quit::begin_app_quit_flow(&app, &state).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::preferences::{PreferencesState, PreferencesV1};
    use crate::workspace::WorkspaceRuntime;

    #[test]
    fn main_registration_attaches_effective_root_folder_context() {
        let temp_dir =
            std::env::temp_dir().join(format!("alizarin-test-cmd-ws-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_dir);
        let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

        let runtime = WorkspaceRuntime::new(canonical.clone(), None);
        let state = AppState::with_runtime_and_preferences(
            runtime,
            PreferencesState::new(PreferencesV1::default()),
        );

        // Initial setup registration:
        let folder_context = state.workspace_runtime().create_folder_context();
        state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("main".to_string(), Some(folder_context))
            .expect("register main");

        // Verify folder snapshot for main returns Ready with effective root display name
        let snapshot = folder_snapshot_core(&state, "main").expect("snapshot");
        match snapshot {
            FolderSnapshot::Ready {
                display_name,
                active_entry_id,
            } => {
                assert_eq!(display_name, crate::folder::display_name(&canonical));
                assert_eq!(active_entry_id, None);
            }
            FolderSnapshot::None => panic!("main must have FolderContext"),
        }

        // Simulating main close (destruction cleanup)
        {
            let mut docs = state.lock_documents().unwrap();
            docs.remove_window(&"main".to_string());
            assert!(!docs.contains_window(&"main".to_string()));
        }

        // Recreating main uses the exact same current-process effective_root
        let folder_context_recreated = state.workspace_runtime().create_folder_context();
        state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("main".to_string(), Some(folder_context_recreated))
            .expect("re-register main");

        let snapshot_recreated =
            folder_snapshot_core(&state, "main").expect("snapshot after recreation");
        match snapshot_recreated {
            FolderSnapshot::Ready {
                display_name,
                active_entry_id,
            } => {
                assert_eq!(display_name, crate::folder::display_name(&canonical));
                assert_eq!(active_entry_id, None);
            }
            FolderSnapshot::None => panic!("recreated main must have FolderContext"),
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn secondary_window_folder_context_remains_independent_and_unaffected_by_main_recreation() {
        let temp_dir_main =
            std::env::temp_dir().join(format!("alizarin-test-main-{}", uuid::Uuid::new_v4()));
        let temp_dir_sec =
            std::env::temp_dir().join(format!("alizarin-test-sec-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_dir_main);
        let _ = std::fs::create_dir_all(&temp_dir_sec);
        let canonical_main = canonicalize_existing(&temp_dir_main).expect("canonicalize main");
        let canonical_sec = canonicalize_existing(&temp_dir_sec).expect("canonicalize sec");

        let runtime = WorkspaceRuntime::new(canonical_main.clone(), None);
        let state = AppState::with_runtime_and_preferences(
            runtime,
            PreferencesState::new(PreferencesV1::default()),
        );

        // Register main
        let main_fc = state.workspace_runtime().create_folder_context();
        state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("main".to_string(), Some(main_fc))
            .unwrap();

        // Register secondary window with its own parent directory
        let sec_fc = crate::documents::FolderContext {
            canonical_root: canonical_sec.clone(),
            display_name: crate::folder::display_name(&canonical_sec),
        };
        state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("editor-1".to_string(), Some(sec_fc))
            .unwrap();

        // Check secondary snapshot
        let sec_snap = folder_snapshot_core(&state, "editor-1").unwrap();
        match sec_snap {
            FolderSnapshot::Ready { display_name, .. } => {
                assert_eq!(display_name, crate::folder::display_name(&canonical_sec));
            }
            FolderSnapshot::None => panic!("editor-1 must have folder context"),
        }

        // Close and recreate main
        {
            let mut docs = state.lock_documents().unwrap();
            docs.remove_window(&"main".to_string());
        }
        let main_fc_new = state.workspace_runtime().create_folder_context();
        state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("main".to_string(), Some(main_fc_new))
            .unwrap();

        // Secondary window is strictly untouched
        let sec_snap_after = folder_snapshot_core(&state, "editor-1").unwrap();
        match sec_snap_after {
            FolderSnapshot::Ready { display_name, .. } => {
                assert_eq!(display_name, crate::folder::display_name(&canonical_sec));
            }
            FolderSnapshot::None => panic!("editor-1 must stay untouched"),
        }

        let _ = std::fs::remove_dir_all(&temp_dir_main);
        let _ = std::fs::remove_dir_all(&temp_dir_sec);
    }

    #[test]
    fn show_in_workspace_plan_generation() {
        let temp_dir = std::env::temp_dir().join(format!("alizarin-reveal-test-{}", uuid::Uuid::new_v4()));
        let sub_dir = temp_dir.join("nested");
        std::fs::create_dir_all(&sub_dir).unwrap();
        let canonical_root = crate::files::canonicalize_existing(&temp_dir).unwrap();
        let canonical_nested = crate::files::canonicalize_existing(&sub_dir).unwrap();
        let root_file = canonical_root.join("root.md");
        let nested_file = canonical_nested.join("deep.md");
        std::fs::write(&root_file, "# root\n").unwrap();
        std::fs::write(&nested_file, "# deep\n").unwrap();
        let canonical_root_file = crate::files::canonicalize_existing(&root_file).unwrap();
        let canonical_nested_file = crate::files::canonicalize_existing(&nested_file).unwrap();

        // 1. Root-level file reveal plan: ancestor_ids is empty, target_id is relative
        let root_plan_target_id = crate::folder::relative_id(&canonical_root, &canonical_root_file);
        assert_eq!(root_plan_target_id, "root.md");

        // 2. Nested file reveal plan: ancestor_ids contains parent folder
        let nested_plan_target_id = crate::folder::relative_id(&canonical_root, &canonical_nested_file);
        assert_eq!(
            nested_plan_target_id,
            ["nested", "deep.md"].join(std::path::MAIN_SEPARATOR_STR)
        );

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    use crate::bootstrap::{MainRecoveryMode, MainBootstrapStatus};
    use std::sync::Arc;

    fn setup_test_state() -> Arc<AppState> {
        let temp_dir = std::env::temp_dir().join(format!("alizarin-test-cmd-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_dir);
        let runtime = WorkspaceRuntime::new(temp_dir, None);
        Arc::new(AppState::with_runtime_and_preferences(
            runtime,
            PreferencesState::new(PreferencesV1::default()),
        ))
    }

    #[test]
    fn test_complete_main_recovery_held_success() {
        let state = setup_test_state();
        let _ = state.coordinator().prepare_ensure_main();
        assert_eq!(state.coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 1 });
        
        let path = PathBuf::from("/test");
        state.external_open().commit_startup_barrier();
        state.external_open().enqueue(path.clone());
        let ext_req = state.external_open().take_next_for_drain().unwrap();
        let rec_id = state.coordinator().begin_main_recovery(MainRecoveryMode::HeldBootstrapping { generation: 1 }, Some(ext_req.id)).unwrap();
        state.external_open().mark_recovering(ext_req.id, "main".to_string(), path, rec_id);
        
        let mut presented = false;
        let res = complete_main_recovery_core(
            &state,
            "main",
            1,
            rec_id,
            || {
                assert_eq!(state.coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 1 });
                presented = true;
                Ok(())
            }
        );
        
        assert!(res.is_ok(), "res failed: {:?}", res.err());
        assert!(presented);
        
        assert!(!state.coordinator().has_pending_recovery());
        assert!(state.external_open().in_flight_state().is_none());
        
        // After committing recovery, we can report Ready
        
        
        assert_eq!(state.coordinator().status(), MainBootstrapStatus::Ready { generation: 1 });
    }

    #[test]
    fn test_complete_main_recovery_held_presentation_failure() {
        let state = setup_test_state();
        let _ = state.coordinator().prepare_ensure_main();
        
        let path = PathBuf::from("/test");
        state.external_open().commit_startup_barrier();
        state.external_open().enqueue(path.clone());
        let ext_req = state.external_open().take_next_for_drain().unwrap();
        let rec_id = state.coordinator().begin_main_recovery(MainRecoveryMode::HeldBootstrapping { generation: 1 }, Some(ext_req.id)).unwrap();
        state.external_open().mark_recovering(ext_req.id, "main".to_string(), path, rec_id);
        
        let res = complete_main_recovery_core(
            &state,
            "main",
            1,
            rec_id,
            || {
                Err(CommandError::window_create("mock fail"))
            }
        );
        
        assert!(res.is_err());
        
        assert!(!state.coordinator().has_pending_recovery());
        assert!(state.external_open().in_flight_state().is_none());
        assert!(matches!(state.coordinator().status(), MainBootstrapStatus::BootstrapFailed { .. }));
        
        // Subsequent completion stale rejected
        assert!(!state.coordinator().report_ready(1));
        assert!(!state.coordinator().complete_bootstrap(1));
    }

    #[test]
    fn test_complete_main_recovery_running_ready() {
        let state = setup_test_state();
        let _ = state.coordinator().prepare_ensure_main();
        assert!(state.coordinator().report_ready(1));
        assert!(state.coordinator().complete_bootstrap(1));
        
        
        
        let path = PathBuf::from("/test");
        state.external_open().commit_startup_barrier();
        state.external_open().enqueue(path.clone());
        let ext_req = state.external_open().take_next_for_drain().unwrap();
        let rec_id = state.coordinator().begin_main_recovery(MainRecoveryMode::RunningReady { generation: 1 }, Some(ext_req.id)).unwrap();
        state.external_open().mark_recovering(ext_req.id, "main".to_string(), path, rec_id);
        
        let mut presented = false;
        let res = complete_main_recovery_core(
            &state,
            "main",
            1,
            rec_id,
            || {
                presented = true;
                Ok(())
            }
        );
        
        assert!(res.is_ok(), "res failed: {:?}", res.err());
        assert!(!presented); // 0 calls to presentation
        
        assert_eq!(state.coordinator().status(), MainBootstrapStatus::Ready { generation: 1 });
        assert!(!state.coordinator().has_pending_recovery());
        assert!(state.external_open().in_flight_state().is_none());
    }

    #[test]
    fn test_bootstrap_failure_cleanup_during_held_recovery() {
        let state = setup_test_state();
        let _ = state.coordinator().prepare_ensure_main();
        
        let path = PathBuf::from("/test");
        state.external_open().commit_startup_barrier();
        state.external_open().enqueue(path.clone());
        let ext_req = state.external_open().take_next_for_drain().unwrap();
        let _rec_id = state.coordinator().begin_main_recovery(MainRecoveryMode::HeldBootstrapping { generation: 1 }, Some(ext_req.id)).unwrap();
        state.external_open().mark_recovering(ext_req.id, "main".to_string(), path, _rec_id);
        
        // Fail bootstrap using the production core seam
        report_main_bootstrap_failure_core(&state, 1, "test error".to_string());
        
        assert!(!state.coordinator().has_pending_recovery());
        assert!(state.external_open().in_flight_state().is_none());
    }
    #[test]
    fn test_complete_main_recovery_mismatched_external_tuple_cleanup() {
        let state = setup_test_state();
        let _ = state.coordinator().prepare_ensure_main();
        
        let path1 = PathBuf::from("/test1");
        let path2 = PathBuf::from("/test2");
        state.external_open().commit_startup_barrier();
        state.external_open().enqueue(path1.clone());
        state.external_open().enqueue(path2.clone());
        
        let ext_req1 = state.external_open().take_next_for_drain().unwrap();
        let rec_id = state.coordinator().begin_main_recovery(MainRecoveryMode::HeldBootstrapping { generation: 1 }, Some(ext_req1.id)).unwrap();
        
        // Deliberately create a mismatched tuple: "other_window" instead of "main"
        state.external_open().mark_recovering(ext_req1.id, "other_window".to_string(), path1, rec_id);
        
        // This will commit the main recovery but fail the external recovery due to caller_label mismatch ("main" != "other_window")
        let res = complete_main_recovery_core(
            &state,
            "main",
            1,
            rec_id,
            || Ok(())
        );
        
        assert!(res.is_err());
        assert!(!state.coordinator().has_pending_recovery());
        assert!(state.external_open().in_flight_state().is_none());
        
        // Next FIFO can drain
        let ext_req2 = state.external_open().take_next_for_drain().unwrap();
        assert_eq!(ext_req2.path, path2);
        
        // No second terminalization succeeds
        assert!(!state.external_open().complete_recovery(ext_req1.id, rec_id, "other_window"));
    }
}
