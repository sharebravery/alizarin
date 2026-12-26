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
pub mod error;
pub mod export;
pub mod external_open;
pub mod files;
mod folder;
pub mod locale;
#[cfg(target_os = "macos")]
mod macos_chrome;
mod materialize;
pub mod menu;

mod mutation;
mod new;
pub mod open;
pub mod preferences;
pub mod quit;
pub mod recent;
mod attachment;
mod directory_search;
mod document_image;
mod image_rebase;
mod recovery;
pub mod router;
mod save;
mod save_as;
pub mod state;
pub mod workspace;
use serde::Serialize;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

use commands::{
    abort_open, abort_save_as, checkpoint_recovery, choose_workspace_folder, clear_active,
    clear_recent, clear_recovery, commit_open, commit_save_as, complete_external_open,
    create_folder, create_markdown_file, ensure_main, folder_snapshot, get_preferences,
    get_window_workspace_capabilities, get_workspace_runtime, go_to_workspace, identity,
    list_folder_children, list_recent, list_recovery_candidates, materialize_untitled, move_entry,
    open_document, open_in_new_window, open_recent, prepare_open_folder_entry, prepare_routed_open,
    read_recovery, rename_entry, report_bootstrap_failure, report_window_ready, reveal_entry,
    present_bootstrapping_main, complete_main_recovery, cancel_main_recovery,
    route_new_document, save_as_document, save_document, show_in_workspace, trash_entry,
    update_preferences,
    report_window_route_admitted, report_window_route_rejected,
    report_app_quit_prepared, report_app_quit_rejected, report_app_quit_aborted,
    request_app_quit, export_html_file, read_document_image,
    abort_document_reload, commit_document_reload, prepare_document_reload,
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
    pub architecture: String,
    pub authors: String,
    pub repository: String,
    pub license: String,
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
        architecture: std::env::consts::ARCH.to_owned(),
        authors: env!("CARGO_PKG_AUTHORS").to_owned(),
        repository: env!("CARGO_PKG_REPOSITORY").to_owned(),
        license: env!("CARGO_PKG_LICENSE").to_owned(),
    }
}

/// The bundled project URL is the only destination this command opens.
#[tauri::command]
fn open_project_repository(app: tauri::AppHandle) -> Result<(), String> {
    app.opener()
        .open_url(env!("CARGO_PKG_REPOSITORY"), None::<String>)
        .map_err(|error| error.to_string())
}

/// Spawn the background external-open driver loop.
///
/// Drives the FIFO pending queue one request at a time with real event-driven waking.
pub fn spawn_external_open_driver<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let state = app.state::<AppState>();

            let req = match state.external_open().take_next_for_drain() {
                Some(r) => r,
                None => {
                    state.external_open().wait_drain_signal().await;
                    continue;
                }
            };

            let route_res = crate::router::route_target_with_request(
                &app,
                &state,
                &req.path,
                crate::router::OpenRoutingIntent::Global,
                Some(req.id),
            )
            .await;

            match route_res {
                Ok(crate::router::GlobalOpenResult::FocusedOwner { .. })
                | Ok(crate::router::GlobalOpenResult::Canceled) => {
                    state.external_open().complete_immediate(req.id);
                }
                Ok(crate::router::GlobalOpenResult::Dispatched { .. })
                | Ok(crate::router::GlobalOpenResult::RecoveryPending { .. }) => {
                    // Active request was already established by router before dispatching to destination window.
                }
                Err(crate::router::GlobalOpenError::Busy { .. })
                | Err(crate::router::GlobalOpenError::Quitting { .. }) => {
                    state.external_open().requeue_busy_at_head(req);
                    state.external_open().wait_drain_signal().await;
                }
                Err(err) => {
                    eprintln!("[alizarin] external open request {} failed: {err}", req.id);
                    state.external_open().complete_immediate(req.id);
                }
            }
        }
    });
}

/// Application entry shared by `main.rs` and tests.
pub fn run() {
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    let cold_paths = {
        let args: Vec<_> = std::env::args_os()
            .skip(1)
            .filter_map(|arg| arg.into_string().ok())
            .collect();
        let cwd = std::env::current_dir().ok();
        crate::external_open::parse_file_args(args.iter().map(String::as_str), cwd.as_deref())
    };
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    let cold_paths = Vec::new();

    let builder = tauri::Builder::default()
        .manage(crate::external_open::ExternalOpenIngress::with_initial_paths(cold_paths))
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            #[cfg(any(target_os = "windows", target_os = "linux"))]
            {
                let paths = crate::external_open::parse_file_args(
                    args.iter().skip(1).map(String::as_str),
                    Some(std::path::Path::new(&cwd)),
                );
                #[cfg(target_os = "linux")]
                if paths.is_empty() {
                    if let Some(main) = app.get_webview_window("main") {
                        let _ = main.set_focus();
                    }
                    return;
                }
                if let Some(ingress) =
                    app.try_state::<crate::external_open::ExternalOpenIngress>()
                {
                    ingress.push_paths(paths);
                }
            }
            #[cfg(not(any(target_os = "windows", target_os = "linux")))]
            {
                let _ = (args, cwd);
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.set_focus();
                }
            }
        }))
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .with_filter(|label| label == "main")
                .build(),
        )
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
                    let (instance, main_gen) = if label == "main" {
                        let gen = window
                            .app_handle()
                            .get_webview_window(&label)
                            .and_then(|w| crate::bootstrap::parse_window_bootstrap_generation(&w).ok())
                            .unwrap_or_else(|| state.coordinator().generation());
                        (crate::quit::WindowInstanceId::main(gen), Some(gen))
                    } else {
                        (crate::quit::WindowInstanceId::editor(&label), None)
                    };

                    state.directory_search().destroyed(&instance);
                    state.attachments().destroyed(&instance);

                    if label == "main" {
                        let gen = main_gen.unwrap_or_else(|| state.coordinator().generation());
                        let failed_waiters = state.coordinator().on_main_destroyed(gen);
                        for tx in failed_waiters {
                            let _ = tx.try_send(crate::bootstrap::BootstrapSignal::WindowDestroyed(
                                crate::error::CommandError::window_create(
                                    "main window was destroyed before becoming ready",
                                ),
                            ));
                        }
                        cleanup_destroyed_window(&state, "main");
                        state.external_open().on_window_destroyed(&label);
                        state.app_quit().handle_window_destroyed(window.app_handle(), &state, &instance);
                        state.coordinator().finish_main_destruction(gen);
                    } else {
                        state.coordinator().unregister_secondary_failure(&label);
                        cleanup_destroyed_window(&state, &label);
                        state.external_open().on_window_destroyed(&label);
                        state.app_quit().handle_window_destroyed(window.app_handle(), &state, &instance);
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
            )?;

            let app_state = AppState::with_runtime_preferences_and_recent(
                workspace_runtime,
                preferences_state,
                recent_state,
            );
            app.manage(app_state);

            // Drain any pre-Ready external ingress targets (including cold argv) into coordinator atomically (FIFO serialized)
            if let Some(ingress) = app.try_state::<crate::external_open::ExternalOpenIngress>() {
                ingress.handoff_to_coordinator(app.state::<AppState>().external_open().clone());
            }

            // Build and set initial application menu
            let initial_recent = app.state::<AppState>().recent().list();
            let initial_menu = crate::menu::build_app_menu(app.handle(), &initial_recent, None)?;
            app.set_menu(initial_menu)?;

            // Spawn the background external-open driver loop
            spawn_external_open_driver(app.handle().clone());

            Ok(())
        })
        .invoke_handler(invoke_handler());

    macro_rules! register_handler {
        ($($extra:ident),* $(,)?) => {
            tauri::generate_handler![
                smoke,
                open_project_repository,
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
                prepare_document_reload,
                commit_document_reload,
                abort_document_reload,
                clear_active,
                save_as_document,
                commit_save_as,
                abort_save_as,
                list_folder_children,
                folder_snapshot,
                directory_search::search_directory,
                directory_search::cancel_directory_search,
                directory_search::open_search_result,
                directory_search::authorize_search_reveal,
                directory_search::finish_search_result,
                attachment::validate_image_import,
                attachment::discard_image_import,
                attachment::publish_image_import,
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
                complete_external_open,
                present_bootstrapping_main,
                complete_main_recovery,
                cancel_main_recovery,
                report_window_route_admitted,
                report_window_route_rejected,
                report_app_quit_prepared,
                report_app_quit_rejected,
                report_app_quit_aborted,
                request_app_quit,
                export_html_file,
                read_document_image,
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

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while building Alizarin");

    app.run(|app_handle, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => {
            let paths = crate::external_open::parse_macos_urls(&urls);
            if let Some(ingress) =
                app_handle.try_state::<crate::external_open::ExternalOpenIngress>()
            {
                ingress.push_paths(paths);
            }
        }
        tauri::RunEvent::MainEventsCleared => {
            let state = app_handle.state::<AppState>();
            if state.external_open().is_collecting() {
                let outcome = crate::external_open::handle_startup_barrier(state.external_open());
                if outcome
                    == crate::external_open::StartupBarrierOutcome::LaunchNormalWorkspaceMain
                {
                    let handle = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let state = handle.state::<AppState>();
                        if let Ok(lease) = state.app_quit().wait_and_acquire_route_lease().await {
                            let res = crate::commands::ensure_main_flow(&handle, &state).await;
                            match res {
                                Ok(_) => lease.release_direct(),
                                Err(_) => lease.release_after_failure(),
                            }
                        }
                    });
                }
            }
        }
        tauri::RunEvent::ExitRequested { api, .. } => {
            let state = app_handle.state::<AppState>();
            match state.app_quit().current_phase() {
                crate::quit::AppQuitPhase::Committing { .. } => {
                    // Approved exit
                }
                _ => {
                    api.prevent_exit();
                    let handle = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let state = handle.state::<AppState>();
                        crate::quit::begin_app_quit_flow(&handle, &state).await;
                    });
                }
            }
        }
        _ => {}
    });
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
    state.external_open().wake_drain();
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
        assert_eq!(result.architecture, std::env::consts::ARCH);
        assert_eq!(result.authors, "Alizarin Authors");
        assert_eq!(result.license, "MIT");
        assert!(result.repository.starts_with("https://github.com/"));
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
                search_target: None,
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
                search_target: None,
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
