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

use crate::bootstrap::BootstrapSignal;
use crate::commands::{build_editor_window, ensure_main_flow};
use crate::documents::FolderContext;
use crate::files::canonicalize_existing;
use crate::open::{abort_open_core, display_path, open_prepare_core, OpenDocumentResult};
use crate::state::AppState;

/// Payload emitted to renderer when routing a document open request.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoutedOpenPayload {
    pub kind: &'static str, // "routed"
    pub op_id: Uuid,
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
}

impl GlobalOpenError {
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
        }
    }
}

impl std::error::Error for GlobalOpenError {}

/// Focus and restore an existing window.
pub fn focus_existing_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
) -> Result<(), GlobalOpenError> {
    if let Some(window) = app.get_webview_window(label) {
        if window
            .is_minimized()
            .map_err(|err| GlobalOpenError::window_create(err.to_string()))?
        {
            window
                .unminimize()
                .map_err(|err| GlobalOpenError::window_create(err.to_string()))?;
        }
        window
            .show()
            .map_err(|err| GlobalOpenError::window_create(err.to_string()))?;
        window
            .set_focus()
            .map_err(|err| GlobalOpenError::window_create(err.to_string()))?;
        Ok(())
    } else {
        Err(GlobalOpenError::window_create(format!(
            "existing window {label} not found in app"
        )))
    }
}

/// Core global target routing logic.
///
/// Ensures owner-first priority, canonical workspace membership determination,
/// fail-safe concurrency (preventing duplicate window creation for the same target),
/// hidden secondary bootstrap + failure destruction, and main recovery semantics.
pub async fn route_target<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    caller_window: Option<&WebviewWindow<R>>,
    target: &Path,
    intent: OpenRoutingIntent,
) -> Result<GlobalOpenResult, GlobalOpenError> {
    // 1. Canonicalize target
    let canonical_target = canonicalize_existing(target)
        .map_err(|err| GlobalOpenError::unavailable(err.to_string()))?;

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
                Some(Ok(owner.clone()))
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
        Some(Ok(owner_label)) => {
            focus_existing_window(app, &owner_label)?;
            return Ok(GlobalOpenResult::FocusedOwner {
                window: owner_label,
                display_path: disp_path,
            });
        }
        Some(Err(err)) => return Err(err),
        None => {}
    }

    // 4 & 5. Ensure main flow if routing to main
    if route_to_main {
        let _ensure_res = crate::commands::ensure_main_flow(app, state)
            .await
            .map_err(|err| GlobalOpenError::window_create(format!("{err:?}")))?;
    }

    // 6. Post-ensure revalidation + op insertion
    let (dest_window, op_id) =
        match reserve_routed_open(state, &canonical_target, route_to_main, &disp_path)? {
            RoutedReservation::FocusedOwner {
                window: owner_label,
                display_path,
            } => {
                focus_existing_window(app, &owner_label)?;
                return Ok(GlobalOpenResult::FocusedOwner {
                    window: owner_label,
                    display_path,
                });
            }
            RoutedReservation::Reserved {
                dest_window,
                op_id,
            } => (dest_window, op_id),
        };

    if route_to_main {
        let payload = RoutedOpenPayload {
            kind: "routed",
            op_id,
        };

        if let Err(err) = app.emit_to(&dest_window, "open-routed-requested", payload) {
            if let Err(abort_err) = crate::open::abort_open_core(state, &dest_window, op_id) {
                return Err(GlobalOpenError::recovery_error(format!(
                    "failed to emit open-routed to main ({err}) and abort failed: {abort_err:?}"
                )));
            }
            return Err(GlobalOpenError::window_create(format!(
                "failed to emit open-routed to main: {err}"
            )));
        }

        Ok(GlobalOpenResult::Dispatched {
            window: dest_window,
            display_path: disp_path,
        })
    } else {
        // Secondary window hidden bootstrap
        let mut ready_rx = state
            .coordinator()
            .register_secondary(&dest_window, &op_id.to_string());

        let window = match crate::commands::build_editor_window(app, &dest_window, None) {
            Ok(w) => w,
            Err(err) => {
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
                let payload = RoutedOpenPayload {
                    kind: "routed",
                    op_id,
                };

                if let Err(err) = app.emit_to(&dest_window, "open-routed-requested", payload) {
                    if let Err(destroy_err) = window.destroy() {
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
                    window: dest_window,
                    display_path: disp_path,
                })
            }
            _ => {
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

#[derive(Debug)]
pub(crate) enum RoutedReservation {
    FocusedOwner { window: String, display_path: String },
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
        return Ok(RoutedReservation::FocusedOwner {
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
    use crate::documents::{FileSession, FolderContext};
    use crate::files::{DiskSnapshot, TextEnvelope};
    use crate::preferences::{PreferencesState, PreferencesV1};
    use crate::recent::RecentFilesState;
    use crate::workspace::WorkspaceRuntime;
    use std::fs;

    struct TestContext {
        temp_dir: std::path::PathBuf,
        workspace_dir: std::path::PathBuf,
        external_dir: std::path::PathBuf,
        state: AppState,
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
                state,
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
}
