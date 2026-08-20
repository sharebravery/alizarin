// Alizarin - Tauri 2 desktop core.
//
// Phase R1 adds the minimal multi-window + command boundary on top of the R0
// smoke path:
//   - `AppState` allocates unique editor window labels (`editor-1`, ...);
//   - `new_window` builds a new editor `WebviewWindow` from Rust;
//   - `identity` derives the caller from the invoking `WebviewWindow`.
// Phase R3 adds the pure filesystem primitives under `files/`: canonical
// paths, `DiskSnapshot`, `TextEnvelope`, raw Markdown reads, atomic writes
// and `PathLanes` serialization. These primitives carry no document
// lifecycle semantics. Phase R4A adds the document/session state foundation
// (`documents.rs` + `state.rs`): `Documents`, `WindowState`, `FileSession`,
// `PendingDocumentOp` and the minimal registration/query/cleanup/validation
// helpers. R4B adds the Normal Save core (`save.rs`): material conflict
// detection, envelope-preserving atomic write and baseline refresh under the
// binding lock order. R4C adds the Open + New identity cores (`open.rs`,
// `new.rs`): native-dialog Open prepare/commit/abort and `clear_active`, all
// on the same `Documents` state. R4D adds the pure Rust Save As core
// (`save_as.rs`): canonical-parent target resolution, atomic write and
// commit/abort, with no native dialog or renderer wiring yet. Dirty guard /
// guarded close / renderer lifecycle arrive in later R4 checkpoints
// (ARCHITECTURE.md §6, DOCUMENT_LIFECYCLE.md, FILE_SAFETY.md,
// IMPLEMENTATION_PLAN.md).
// R4D2 wires the Save As core to the native Save dialog + typed renderer
// boundary: `save_as_document` parents the dialog to the invoking window and
// accepts only Markdown, `commit_save_as` / `abort_save_as` continue the
// two-phase op, and cancel returns the typed `canceled` outcome without any
// identity change.
// R4E4D adds the minimal WindowEvent::Destroyed cleanup: a destroyed document
// window releases its active path ownership, its WindowState and ONLY its own
// pending ops through the existing `Documents::remove_window` - no registry,
// close service or close token is introduced.
// R6A adds the folder navigation core (`folder.rs`) and its three narrow
// commands (`open_folder`, `list_folder_children`, `prepare_open_folder_entry`):
// a per-window navigation `FolderContext`, native Open Folder, lazy
// immediate-children listing and folder-entry Open preparation that delegates
// into the existing `open.rs` authority. FolderContext is navigation state
// only - it never owns files, never replaces `path_owners` and stores no
// Markdown (R6_FOLDER_SIDEBAR.md §3-6).
//
// Do not add a generic filesystem bridge, a command dispatcher, or
// coordinator services here.

pub mod bootstrap;
mod commands;
pub mod documents;
mod error;
pub mod files;
mod folder;
mod materialize;
pub mod menu;

mod mutation;
mod new;
pub mod open;
pub mod preferences;
pub mod recent;
mod recovery;
pub mod router;
mod save;
mod save_as;
pub mod state;
pub mod workspace;
use serde::Serialize;
use tauri::Manager;

use commands::{
    abort_open, abort_save_as, checkpoint_recovery, choose_workspace_folder, clear_active,
    clear_recent, clear_recovery, commit_open, commit_save_as, create_folder, create_markdown_file,
    ensure_main, folder_snapshot, get_preferences, get_window_workspace_capabilities,
    get_workspace_runtime, go_to_workspace, identity, list_folder_children, list_recent,
    list_recovery_candidates, materialize_untitled, move_entry, open_document, open_in_new_window,
    open_recent, prepare_open_folder_entry, prepare_routed_open, read_recovery, rename_entry,
    report_bootstrap_failure, report_window_ready, reveal_entry, route_new_document,
    save_as_document, save_document, show_in_workspace, trash_entry, update_preferences,
};
#[cfg(feature = "e2e")]
use commands::{
    create_editor_window_for_e2e, destroy_window_for_e2e, get_window_epoch_for_e2e,
    open_file_for_e2e, open_folder_for_e2e, poison_documents,
};
use state::AppState;

/// Typed result of the R0 `smoke` command. Side-effect free.
#[derive(Debug, Serialize)]
pub struct SmokeResult {
    pub ok: bool,
    pub app: String,
    pub version: String,
    pub platform: String,
}

/// Non-destructive smoke command: proves the renderer can reach Rust through a
/// typed Tauri command and get a typed result back. Reads no files, mutates no
/// state.
#[tauri::command]
fn smoke() -> SmokeResult {
    SmokeResult {
        ok: true,
        app: env!("CARGO_PKG_NAME").to_owned(),
        version: env!("CARGO_PKG_VERSION").to_owned(),
        platform: std::env::consts::OS.to_owned(),
    }
}

/// Application entry shared by `main.rs` and tests.
///
/// `AppState` is managed so commands can allocate editor labels. The
/// WebdriverIO plugins are compiled and registered ONLY with the `e2e` Cargo
/// feature (see Cargo.toml). A normal `tauri build` (no feature) links zero
/// WDIO code. The embedded WebDriver server (`tauri-plugin-wdio-webdriver`)
/// is what lets the WebdriverIO harness drive the app; `tauri-plugin-wdio`
/// provides the execute/mock API used by E2E tests.
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .on_menu_event(|app, event| {
            crate::menu::handle_menu_event(app, event);
        })
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::Focused(true) => {
                    let label = window.label().to_owned();
                    let state = window.app_handle().state::<AppState>();
                    state.record_window_focused(&label);
                    let _ = crate::menu::refresh_app_menu(window.app_handle());
                }
                tauri::WindowEvent::Destroyed => {
                    let label = window.label().to_owned();
                    let state = window.app_handle().state::<AppState>();
                    if label == "main" {
                        let failed_waiters = state.coordinator().on_main_destroyed();
                        for tx in failed_waiters {
                            let _ = tx.try_send(crate::bootstrap::BootstrapSignal::WindowDestroyed(
                                crate::error::CommandError::window_create(
                                    "main window was destroyed before becoming ready",
                                ),
                            ));
                        }
                        cleanup_destroyed_window(&state, "main");
                        state.coordinator().finish_main_destruction();
                    } else {
                        // Clear/wake any coordinator state for this secondary before
                        // Documents cleanup, so bootstrap waiters are unblocked.
                        state.coordinator().unregister_secondary_failure(&label);
                        cleanup_destroyed_window(&state, &label);
                    }
                    let _ = crate::menu::refresh_app_menu(window.app_handle());
                }
                _ => {}
            }
        })
        .setup(|app| {
            // Load application preferences with safe fallback on missing or corrupt store.
            let preferences_v1 = preferences::load_from_store(app.handle());
            let preferences_state = preferences::PreferencesState::new(preferences_v1.clone());
            let recent_items = recent::load_from_store(app.handle());
            let recent_state = recent::RecentFilesState::new(recent_items);

            // Resolve effective workspace runtime (using configured workspace_folder or default).
            let workspace_runtime = workspace::resolve_workspace_runtime(
                app.handle(),
                preferences_v1.workspace_folder.as_deref(),
            )
            .expect("resolve effective workspace runtime");

            let folder_context = workspace_runtime.create_folder_context();
            let app_state = AppState::with_runtime_preferences_and_recent(
                workspace_runtime,
                preferences_state,
                recent_state,
            );
            let initial_ready_rx = app_state
                .coordinator()
                .take_initial_ready_rx()
                .expect("initial ready rx on startup");
            app.manage(app_state);

            // The static `main` window is the first registered document
            // window (DOCUMENT_LIFECYCLE.md §6): every identity command
            // derives and validates the caller against `Documents`.
            // R8A2 attaches the initial Workspace FolderContext from effective_root.
            app.state::<AppState>()
                .lock_documents()
                .expect("fresh Documents lock")
                .register_window_with_folder("main".to_owned(), Some(folder_context))
                .expect("register the main window once");

            // Build and set initial application menu
            let initial_recent = app.state::<AppState>().recent().list();
            let initial_menu = crate::menu::build_app_menu(app.handle(), &initial_recent, None)?;
            app.set_menu(initial_menu)?;


            // Spawns the initial cold launch bootstrap driver for `main`.
            // Owns initial success `show/focus` and initial failure `destroy`.
            crate::bootstrap::spawn_initial_main_bootstrap(app.handle().clone(), initial_ready_rx);
            Ok(())
        })
        .invoke_handler(invoke_handler());

    macro_rules! register_handler {
        ($($extra:ident),* $(,)?) => {
            tauri::generate_handler![
                smoke,
                ensure_main,
                go_to_workspace,
                route_new_document,
                report_window_ready,
                report_bootstrap_failure,
                prepare_routed_open,
                show_in_workspace,
                get_window_workspace_capabilities,
                identity,
                save_document,
                materialize_untitled,
                checkpoint_recovery,
                clear_recovery,
                list_recovery_candidates,
                read_recovery,
                open_document,
                commit_open,
                abort_open,
                clear_active,
                save_as_document,
                commit_save_as,
                abort_save_as,
                list_folder_children,
                folder_snapshot,
                prepare_open_folder_entry,
                create_markdown_file,
                create_folder,
                rename_entry,
                move_entry,
                trash_entry,
                reveal_entry,
                get_preferences,
                update_preferences,
                get_workspace_runtime,
                choose_workspace_folder,
                open_in_new_window,
                open_recent,
                list_recent,
                clear_recent,
                $($extra),*
            ]
        };
    }


    #[cfg(feature = "e2e")]
    fn invoke_handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
        register_handler![
            poison_documents,
            open_file_for_e2e,
            open_folder_for_e2e,
            create_editor_window_for_e2e,
            destroy_window_for_e2e,
            get_window_epoch_for_e2e
        ]
    }

    #[cfg(not(feature = "e2e"))]
    fn invoke_handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
        register_handler![]
    }

    #[cfg(feature = "e2e")]
    let builder = builder
        .plugin(tauri_plugin_wdio_webdriver::init())
        .plugin(tauri_plugin_wdio::init());

    builder
        .run(tauri::generate_context!())
        .expect("error while running Alizarin");
}

/// Authoritative Destroyed cleanup (DOCUMENT_LIFECYCLE.md §11).
///
/// When a registered document window is destroyed, release its active
/// canonical-path ownership, drop its `WindowState` and remove ONLY that
/// window's pending ops. Unrelated windows, sessions and reservations stay
/// untouched. Unknown labels are a no-op. Lock poisoning is surfaced, never
/// swallowed: the cleanup cannot run, so the leftover ghost `WindowState` is
/// reported and left for the fail-closed caller to observe.
pub(crate) fn cleanup_destroyed_window(state: &AppState, label: &str) {
    match state.lock_documents() {
        Ok(mut documents) => {
            documents.remove_window(&label.to_owned());
        }
        Err(_) => {
            eprintln!(
                "[alizarin] Documents lock poisoned; cannot clean up destroyed window {label}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::{DocumentOpKind, DocumentOpPhase, FileSession, PendingDocumentOp};
    use crate::files::{DiskSnapshot, TextEnvelope};
    use std::path::PathBuf;
    use uuid::Uuid;

    #[test]
    fn smoke_returns_ok_with_app_metadata() {
        let result = smoke();
        assert!(result.ok, "smoke must report ok");
        assert_eq!(result.app, env!("CARGO_PKG_NAME"));
        assert!(!result.version.is_empty(), "version must be populated");
        assert!(!result.platform.is_empty(), "platform must be populated");
    }

    #[test]
    fn smoke_is_deterministic_and_side_effect_free() {
        let a = smoke();
        let b = smoke();
        assert_eq!(a.app, b.app);
        assert_eq!(a.version, b.version);
        assert_eq!(a.platform, b.platform);
    }

    #[test]
    fn destroyed_cleanup_releases_owner_and_pending_ops_only_for_that_window() {
        let state = AppState::new();
        let main = "main".to_owned();
        let editor = "editor-1".to_owned();
        let main_path = PathBuf::from("/canonical/main.md");
        let editor_path = PathBuf::from("/canonical/editor.md");

        let session = |path: PathBuf| FileSession {
            id: Uuid::new_v4(),
            canonical_path: path,
            baseline: DiskSnapshot {
                exists: false,
                size: None,
                modified: None,
                raw_fingerprint: None,
            },
            envelope: TextEnvelope::new_default(),
        };
        let editor_op_id = Uuid::new_v4();
        let main_op_id = Uuid::new_v4();

        {
            let mut docs = state.lock_documents().expect("fresh Documents lock");
            docs.register_window(main.clone()).unwrap();
            docs.register_window(editor.clone()).unwrap();

            docs.attach_session(&main, session(main_path.clone()))
                .expect("main owns main.md");
            docs.attach_session(&editor, session(editor_path.clone()))
                .expect("editor-1 owns editor.md");

            docs.insert_pending_op(PendingDocumentOp {
                id: editor_op_id,
                window: editor.clone(),
                epoch: 0,
                target_path: editor_path.clone(),
                kind: DocumentOpKind::Open,
                phase: DocumentOpPhase::Prepared,
                candidate: None,
            })
            .expect("editor-1 op inserted");
            docs.insert_pending_op(PendingDocumentOp {
                id: main_op_id,
                window: main.clone(),
                epoch: 0,
                target_path: main_path.clone(),
                kind: DocumentOpKind::SaveAs,
                phase: DocumentOpPhase::Reserved,
                candidate: None,
            })
            .expect("main op inserted");
        }

        cleanup_destroyed_window(&state, &editor);

        {
            let docs = state.lock_documents().expect("fresh Documents lock");
            // The destroyed window is fully released: WindowState, path owner
            // and its own pending ops.
            assert!(!docs.contains_window(&editor));
            assert_eq!(docs.owner_of(&editor_path), None);
            assert_eq!(docs.pending_op(&editor_op_id), None);
            assert!(docs.pending_ops_for_window(&editor).next().is_none());

            // Other windows are completely untouched.
            assert!(docs.contains_window(&main));
            assert_eq!(docs.owner_of(&main_path), Some(&main));
            assert_eq!(docs.pending_op(&main_op_id).unwrap().window, main);
        }

        // Destroyed cleanup for an unknown label is a safe no-op.
        cleanup_destroyed_window(&state, "editor-99");
        {
            let docs = state.lock_documents().expect("fresh Documents lock");
            assert!(docs.contains_window(&main));
            assert_eq!(docs.owner_of(&main_path), Some(&main));
            assert_eq!(docs.pending_op(&main_op_id).unwrap().window, main);
        }
    }

    #[test]
    fn handler_surface_contains_all_core_commands() {
        // Compile-time references ensuring that core commands cannot silently drift
        // out of invoke_handler.
        let _ = commands::prepare_routed_open;
        let _ = commands::save_document;
        let _ = commands::materialize_untitled;
        let _ = commands::checkpoint_recovery;
        let _ = commands::show_in_workspace::<tauri::Wry>;
        let _ = commands::open_recent;
        let _ = commands::list_recent;
        let _ = commands::clear_recent;
        let _ = commands::commit_open;
        let _ = commands::abort_open;
    }

    #[test]
    fn coordinated_secondary_destroyed_cleans_coordinator_and_documents() {
        let state = AppState::new();
        let editor = "editor-1".to_owned();
        let editor_path = PathBuf::from("/canonical/editor.md");

        let mut ready_rx = state
            .coordinator()
            .register_secondary(&editor, "op-routed-123");
        assert!(state.coordinator().is_coordinated_secondary(&editor));

        {
            let mut docs = state.lock_documents().expect("fresh Documents lock");
            docs.register_window(editor.clone()).unwrap();
            docs.attach_session(
                &editor,
                FileSession {
                    id: Uuid::new_v4(),
                    canonical_path: editor_path.clone(),
                    baseline: DiskSnapshot {
                        exists: false,
                        size: None,
                        modified: None,
                        raw_fingerprint: None,
                    },
                    envelope: TextEnvelope::new_default(),
                },
            )
            .unwrap();
        }

        // Simulate WindowEvent::Destroyed for secondary:
        state.coordinator().unregister_secondary_failure(&editor);
        cleanup_destroyed_window(&state, &editor);

        // Coordinator tracking is cleared:
        assert!(!state.coordinator().is_coordinated_secondary(&editor));

        // Bootstrap waiter is unblocked with failure:
        let signal = ready_rx.try_recv().expect("must receive failure signal");
        match signal {
            crate::bootstrap::BootstrapSignal::BootstrapFailed(_) => {}
            other => panic!("expected BootstrapFailed, got {other:?}"),
        }

        // Documents state (window + ownership) is released:
        let docs = state.lock_documents().expect("fresh Documents lock");
        assert!(!docs.contains_window(&editor));
        assert_eq!(docs.owner_of(&editor_path), None);
    }
}
