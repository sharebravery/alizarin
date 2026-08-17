// R1 Tauri commands: multi-window creation + caller identity. R4B adds the
// Normal Save command (`save_document`) on top of the approved save core.
// R4C adds the Open + New identity commands (`open_document`, `commit_open`,
// `abort_open`, `clear_active`) on top of `open.rs` / `new.rs`.
//
// ARCHITECTURE.md §4 / §8: privileged commands derive the caller from the
// Tauri `WebviewWindow` context. `identity` takes no window id/label argument -
// it returns the label of the `WebviewWindow` that invoked it, which is the
// only proof of caller identity the renderer can never forge. `new_window`
// is an async Tauri command that allocates a fresh editor label from
// `AppState`, builds a new Alizarin `WebviewWindow` from the configured `main`
// window config (ARCHITECTURE.md §12) and registers the label as a document
// window. `save_document` derives its caller the same way and never accepts a
// renderer-supplied label/path/baseline (FILE_SAFETY.md §9). The Open/New
// commands derive caller identity from the invoking `WebviewWindow` too; the
// native Open dialog runs here on the privileged side and the renderer never
// supplies a path (DOCUMENT_LIFECYCLE.md §8, §10).
// R4D2 adds the Save As commands (`save_as_document`, `commit_save_as`,
// `abort_save_as`) on top of the approved R4D1 core: the native Save dialog
// is parented to the invoking `WebviewWindow` and the renderer sends ONLY
// Markdown - never a writable path (DOCUMENT_LIFECYCLE.md §9). A canceled
// dialog returns the typed `canceled` outcome without changing identity.
// R6A adds the narrow folder commands (`open_folder`,
// `list_folder_children`, `prepare_open_folder_entry`) on top of `folder.rs`:
// the native Open Folder picker runs here on the privileged side and the
// renderer never supplies a path; entry ids are relative navigation ids that
// Rust re-resolves and re-validates under the caller window's canonical
// FolderContext at action time (R6_FOLDER_SIDEBAR.md §4-6).

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, FilePath};
use uuid::Uuid;

use crate::error::{CommandError, CommandResult};
use crate::files::canonicalize_existing;
use crate::folder::{
    folder_snapshot_core, list_folder_children_core, prepare_folder_entry_core,
    FolderSnapshot, FolderSnapshotError, ListFolderChildrenError, ListFolderChildrenResult,
    PrepareFolderEntryError,
};
#[cfg(feature = "e2e")]
use crate::folder::{open_folder_core, OpenFolderError, OpenFolderResult};
use crate::materialize::{
    materialize_untitled_flow, MaterializeUntitledError, MaterializeUntitledResult,
};
use crate::new::{clear_active_core, ClearActiveError, ClearActiveResult};
use crate::open::{
    abort_open_core, commit_open_core, open_flow, AbortOpenResult, OpenCommitResult,
    OpenDocumentError, OpenDocumentResult,
};
use crate::preferences::{PreferencesError, PreferencesUpdate, PreferencesV1};
use crate::recovery::{
    checkpoint_recovery_flow, clear_recovery_flow, list_recovery_candidates_flow,
    read_recovery_flow, CheckpointRecoveryResult, ClearRecoveryResult, ReadRecoveryResult,
    RecoveryCandidate, RecoveryError,
};
use crate::save::{save_document_core, SaveDocumentError, SaveDocumentResult};
use crate::save_as::{
    abort_save_as_core, commit_save_as_core, save_as_default_file_name, save_as_flow,
    AbortSaveAsResult, SaveAsCommitResult, SaveAsDocumentError, SaveAsDocumentResult,
};
use crate::state::{AppState, EnsureMainDecision};
use crate::workspace::WorkspaceRuntimeSnapshot;

/// Helper to convert UI/window errors to CommandError::WindowCreate.
fn to_command_error(err: impl std::fmt::Display) -> CommandError {
    CommandError::window_create(err.to_string())
}

/// Zero-dependency asynchronous yield helper.
struct YieldNow(bool);
impl std::future::Future for YieldNow {
    type Output = ();
    fn poll(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<()> {
        if self.0 {
            std::task::Poll::Ready(())
        } else {
            self.0 = true;
            cx.waker().wake_by_ref();
            std::task::Poll::Pending
        }
    }
}

pub async fn yield_now() {
    YieldNow(false).await;
}

/// Result of `ensure_main` / `go_to_workspace` / `route_new_document`: the label of the
/// `main` window and whether it was recreated.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnsureMainResult {
    pub label: String,
    pub recreated: bool,
}

/// Core production bootstrap state-machine executor.
///
/// Drives the `MainBootstrapCoordinator` decisions without holding any locks across awaits.
pub async fn ensure_main_core<W, FBuild, FShowFocus, FFocusExisting, FDestroy>(
    state: &AppState,
    build_window: FBuild,
    show_and_focus: FShowFocus,
    focus_existing: FFocusExisting,
    destroy_window: FDestroy,
) -> CommandResult<EnsureMainResult>
where
    FBuild: Fn() -> CommandResult<W>,
    FShowFocus: Fn(&W) -> CommandResult<()>,
    FFocusExisting: Fn() -> CommandResult<bool>,
    FDestroy: Fn(W) -> CommandResult<()>,
{
    loop {
        let decision = state.main_coordinator().prepare_ensure_main();
        match decision {
            EnsureMainDecision::FocusReady { generation: _ } => {
                if focus_existing()? {
                    return Ok(EnsureMainResult {
                        label: "main".to_string(),
                        recreated: false,
                    });
                }
                yield_now().await;
            }
            EnsureMainDecision::WaitForBootstrap { generation: _, mut rx } => {
                match rx.recv().await {
                    Some(Ok(())) => {
                        if focus_existing()? {
                            return Ok(EnsureMainResult {
                                label: "main".to_string(),
                                recreated: false,
                            });
                        }
                        yield_now().await;
                    }
                    Some(Err(err)) => return Err(err),
                    None => {
                        yield_now().await;
                    }
                }
            }
            EnsureMainDecision::WaitForDestroy { mut rx } => {
                let _ = rx.recv().await;
            }
            EnsureMainDecision::BeginBootstrap {
                generation,
                mut ready_rx,
            } => {
                let folder_context = state.workspace_runtime().create_folder_context();

                let reg_res = {
                    let mut documents = state.lock_documents().map_err(|_| {
                        CommandError::window_create(
                            "Documents lock is poisoned while registering main window",
                        )
                    })?;
                    documents.register_window_with_folder("main".to_string(), Some(folder_context))
                };

                if let Err(err) = reg_res {
                    let cmd_err = CommandError::window_create(format!(
                        "failed to register main window: {err:?}"
                    ));
                    state.main_coordinator().rollback_bootstrap(generation, cmd_err.clone());
                    return Err(cmd_err);
                }

                let window = match build_window() {
                    Ok(w) => w,
                    Err(err) => {
                        if let Ok(mut documents) = state.lock_documents() {
                            documents.remove_window(&"main".to_string());
                        }
                        state.main_coordinator().rollback_bootstrap(generation, err.clone());
                        return Err(err);
                    }
                };

                // Real window exists from here. Post-build failure must trigger window destruction
                // and allow WindowEvent::Destroyed to execute authoritative Documents cleanup and Absent transition.
                let failure_err = match ready_rx.recv().await {
                    Some(Ok(())) => {
                        match show_and_focus(&window) {
                            Ok(()) => {
                                return Ok(EnsureMainResult {
                                    label: "main".to_string(),
                                    recreated: true,
                                });
                            }
                            Err(err) => err,
                        }
                    }
                    Some(Err(err)) => err,
                    None => CommandError::window_create("main window closed before reporting ready"),
                };

                // Mark coordinator destroying and fail any remaining waiters
                let failed_waiters = state.main_coordinator().on_main_destroyed();
                for tx in failed_waiters {
                    let _ = tx.try_send(Err(failure_err.clone()));
                }

                // Attempt to destroy the live window
                if let Err(destroy_err) = destroy_window(window) {
                    // Destroy failed: do not remove Documents (preserve authority under live window)
                    return Err(destroy_err);
                }

                return Err(failure_err);
            }
        }
    }
}

/// Serialized `ensure_main` flow.
///
/// Ensures the `main` window exists, is unminimized, shown, and focused.
/// If `main` does not exist, it is recreated with the immutable current-process
/// `effective_root` Workspace FolderContext and waits for renderer bootstrap readiness.
pub async fn ensure_main_flow(
    app: &AppHandle,
    state: &AppState,
) -> CommandResult<EnsureMainResult> {
    ensure_main_core(
        state,
        || build_editor_window(app, "main"),
        |w: &WebviewWindow| {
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
        |w: WebviewWindow| w.destroy().map_err(to_command_error),
    )
    .await
}

/// Report from renderer that the window identity is known and the editor lifecycle is ready.
#[tauri::command]
pub async fn report_window_ready(
    state: State<'_, AppState>,
    window: WebviewWindow,
    bootstrap_ticket: Option<u64>,
) -> CommandResult<()> {
    let label = window.label();
    if label == "main" {
        let ticket = bootstrap_ticket.ok_or_else(|| {
            CommandError::window_create("missing bootstrap ticket for main window readiness")
        })?;
        if !state.main_coordinator().report_ready(Some(ticket)) {
            return Err(CommandError::window_create(format!(
                "stale or mismatched bootstrap ticket {ticket} for main window readiness"
            )));
        }
    }
    window.show().map_err(to_command_error)?;
    window.set_focus().map_err(to_command_error)?;
    Ok(())
}

/// Report renderer bootstrap failure (identity resolution or early initialization error).
#[tauri::command]
pub async fn report_bootstrap_failure(
    state: State<'_, AppState>,
    window: WebviewWindow,
    bootstrap_ticket: Option<u64>,
    reason: Option<String>,
) -> CommandResult<()> {
    let label = window.label();
    if label == "main" {
        let error_msg = reason.unwrap_or_else(|| "renderer bootstrap failed".to_string());
        let _ = state.main_coordinator().fail_bootstrap(
            bootstrap_ticket,
            CommandError::window_create(error_msg),
        );
    }
    let _ = window.destroy();
    Ok(())
}

/// Ensure the `main` window is present, restored, brought to front, and focused.
#[tauri::command]
pub async fn ensure_main(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<EnsureMainResult> {
    ensure_main_flow(&app, &state).await
}

/// Go to Workspace: semantic command from secondary windows to return to Home (`main`).
/// The invoking secondary window remains completely unchanged.
#[tauri::command]
pub async fn go_to_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<EnsureMainResult> {
    ensure_main_flow(&app, &state).await
}

/// New Document routing: ensures `main` is present/focused, and if `main` was already
/// running, tells `main` to run its New Document lifecycle.
#[tauri::command]
pub async fn route_new_document(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<EnsureMainResult> {
    let result = ensure_main_flow(&app, &state).await?;
    if !result.recreated {
        let _ = app.emit_to("main", "new-document-requested", ());
    }
    Ok(result)
}

/// Result of `identity`: the real label and optional bootstrap ticket of the calling `WebviewWindow`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowIdentity {
    pub label: String,
    pub bootstrap_ticket: Option<u64>,
}

/// Return the label of the `WebviewWindow` that invoked this command.
#[tauri::command]
pub fn identity(state: State<'_, AppState>, window: WebviewWindow) -> WindowIdentity {
    let label = window.label().to_owned();
    let bootstrap_ticket = if label == "main" {
        Some(state.main_coordinator().generation())
    } else {
        None
    };
    WindowIdentity {
        label,
        bootstrap_ticket,
    }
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
    let picked = pick_open_target(&window, &app).await?;
    open_flow(&state, window.label(), picked)
}

/// Commit a Prepared Open: attach the new `FileSession`, move path ownership,
/// increment the epoch and remove the pending op.
#[tauri::command]
pub fn commit_open(
    window: WebviewWindow,
    state: State<'_, AppState>,
    op_id: Uuid,
) -> Result<OpenCommitResult, OpenDocumentError> {
    commit_open_core(&state, window.label(), op_id)
}

/// Abort the caller's own pending Open op. Idempotent.
#[tauri::command]
pub fn abort_open(
    window: WebviewWindow,
    state: State<'_, AppState>,
    op_id: Uuid,
) -> Result<AbortOpenResult, OpenDocumentError> {
    abort_open_core(&state, window.label(), op_id)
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
pub fn list_folder_children(
    window: WebviewWindow,
    state: State<'_, AppState>,
    parent_entry_id: Option<String>,
) -> Result<ListFolderChildrenResult, ListFolderChildrenError> {
    list_folder_children_core(&state, window.label(), parent_entry_id.as_deref())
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
    window: WebviewWindow,
    state: State<'_, AppState>,
    session_id: Uuid,
    markdown: String,
) -> Result<SaveDocumentResult, SaveDocumentError> {
    save_document_core(&state, window.label(), session_id, &markdown)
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
) -> Result<MaterializeUntitledResult, MaterializeUntitledError> {
    materialize_untitled_flow(&state, &app, window.label(), &markdown)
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
    open_flow(&state, window.label(), Some(PathBuf::from(path)))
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
    open_folder_core(&state, window.label(), &PathBuf::from(path))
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
    let picked = pick_save_target(&window, &app, &state).await?;
    save_as_flow(&state, window.label(), picked, &markdown)
}

/// Commit a Written Save As: attach the new `FileSession`, move path
/// ownership, increment the window epoch and remove the pending op. Only the
/// caller's own Save As op can be committed; a written file is never deleted
/// on failure.
#[tauri::command]
pub fn commit_save_as(
    window: WebviewWindow,
    state: State<'_, AppState>,
    op_id: Uuid,
) -> Result<SaveAsCommitResult, SaveAsDocumentError> {
    commit_save_as_core(&state, window.label(), op_id)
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
    abort_save_as_core(&state, window.label(), op_id)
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
) -> Result<Option<PathBuf>, OpenDocumentError> {
    let picked = app
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Open Markdown")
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
    let default_file_name = save_as_default_file_name(state, window.label())?;
    let picked = app
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Save Markdown As")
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

/// Build an editor `WebviewWindow` from the configured `main` window.
///
/// The dynamic window clones `app.windows[0]` (`tauri.conf.json`) and only
/// replaces the label, so geometry/titlebar policy is configured once instead
/// of being restated per-platform in Rust. `WebviewWindowBuilder::from_config`
/// is the supported cross-platform Tauri API; it keeps macOS-only titlebar
/// options out of shared code (ARCHITECTURE.md §12).
fn build_editor_window(app: &AppHandle, label: &str) -> Result<WebviewWindow, CommandError> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .cloned()
        .ok_or_else(|| CommandError::window_create("configured `main` window not found"))?;
    config.label = label.to_owned();

    WebviewWindowBuilder::from_config(app, &config)
        .and_then(|builder| builder.build())
        .map_err(|err| {
            CommandError::window_create(format!("failed to build editor window {label}: {err}"))
        })
}

/// Typed outcome of `choose_workspace_folder`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum ChooseWorkspaceFolderResult {
    Selected {
        path: String,
        preferences: PreferencesV1,
    },
    Canceled,
}

/// Retrieve current application preferences. Pure in-memory read.
#[tauri::command]
pub fn get_preferences(state: State<'_, AppState>) -> PreferencesV1 {
    state.preferences().get()
}

/// Update application preferences, persist asynchronously to store, and emit `preferences-changed`.
#[tauri::command]
pub async fn update_preferences(
    app: AppHandle,
    state: State<'_, AppState>,
    update: PreferencesUpdate,
) -> Result<PreferencesV1, PreferencesError> {
    state.preferences().update(&app, update).await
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
    let picked = pick_workspace_folder_target(&window, &app).await?;
    match picked {
        Some(path) => {
            let canonical_path = canonicalize_existing(&path)
                .map_err(|err| PreferencesError::invalid_path(format!("cannot canonicalize selected workspace directory: {err}")))?;
            if !canonical_path.is_dir() {
                return Err(PreferencesError::invalid_path("selected path is not a directory"));
            }

            let updated_prefs = state
                .preferences()
                .set_workspace_folder(&app, Some(canonical_path.clone()))
                .await?;

            Ok(ChooseWorkspaceFolderResult::Selected {
                path: canonical_path.to_string_lossy().to_string(),
                preferences: updated_prefs,
            })
        }
        None => Ok(ChooseWorkspaceFolderResult::Canceled),
    }
}

/// Resolve native folder picker for choose_workspace_folder.
async fn pick_workspace_folder_target(
    window: &WebviewWindow,
    app: &AppHandle,
) -> Result<Option<PathBuf>, PreferencesError> {
    let picked = app
        .dialog()
        .file()
        .set_parent(window)
        .set_title("Choose Workspace Folder")
        .blocking_pick_folder();
    match picked {
        Some(FilePath::Path(path)) => Ok(Some(path)),
        Some(FilePath::Url(url)) => Err(PreferencesError::invalid_path(format!(
            "native folder picker returned a non-file result: {url}"
        ))),
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;
    use crate::cleanup_destroyed_window;
    use crate::preferences::PreferencesState;
    use crate::state::MainBootstrapStatus;
    use crate::workspace::WorkspaceRuntime;

    #[test]
    fn main_registration_attaches_effective_root_folder_context() {
        let temp_dir = std::env::temp_dir().join(format!("alizarin-test-cmd-ws-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_dir);
        let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

        let runtime = WorkspaceRuntime::new(canonical.clone(), None);
        let state = AppState::with_runtime_and_preferences(runtime, PreferencesState::new(PreferencesV1::default()));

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
            FolderSnapshot::Ready { display_name, active_entry_id } => {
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

        let snapshot_recreated = folder_snapshot_core(&state, "main").expect("snapshot after recreation");
        match snapshot_recreated {
            FolderSnapshot::Ready { display_name, active_entry_id } => {
                assert_eq!(display_name, crate::folder::display_name(&canonical));
                assert_eq!(active_entry_id, None);
            }
            FolderSnapshot::None => panic!("recreated main must have FolderContext"),
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn secondary_window_folder_context_remains_independent_and_unaffected_by_main_recreation() {
        let temp_dir_main = std::env::temp_dir().join(format!("alizarin-test-main-{}", uuid::Uuid::new_v4()));
        let temp_dir_sec = std::env::temp_dir().join(format!("alizarin-test-sec-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_dir_main);
        let _ = std::fs::create_dir_all(&temp_dir_sec);
        let canonical_main = canonicalize_existing(&temp_dir_main).expect("canonicalize main");
        let canonical_sec = canonicalize_existing(&temp_dir_sec).expect("canonicalize sec");

        let runtime = WorkspaceRuntime::new(canonical_main.clone(), None);
        let state = AppState::with_runtime_and_preferences(runtime, PreferencesState::new(PreferencesV1::default()));

        // Register main
        let main_fc = state.workspace_runtime().create_folder_context();
        state.lock_documents().unwrap().register_window_with_folder("main".to_string(), Some(main_fc)).unwrap();

        // Register secondary window with its own parent directory
        let sec_fc = crate::documents::FolderContext {
            canonical_root: canonical_sec.clone(),
            display_name: crate::folder::display_name(&canonical_sec),
        };
        state.lock_documents().unwrap().register_window_with_folder("editor-1".to_string(), Some(sec_fc)).unwrap();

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
        state.lock_documents().unwrap().register_window_with_folder("main".to_string(), Some(main_fc_new)).unwrap();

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
    fn concurrent_ensure_main_bootstrap_callers_converge_on_single_main() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-concurrent-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            // Transition out of initial bootstrapping to Absent so ensure_main initiates recreation
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let mut handles = Vec::new();
            for _ in 0..10 {
                let state_clone = std::sync::Arc::clone(&state);
                handles.push(tauri::async_runtime::spawn(async move {
                    ensure_main_core(
                        &state_clone,
                        || {
                            // Mock building window and simulate renderer reporting ready with ticket
                            let coordinator = state_clone.main_coordinator();
                            let ticket = coordinator.generation();
                            assert!(coordinator.report_ready(Some(ticket)));
                            Ok(())
                        },
                        |_| Ok(()),
                        || Ok(true),
                        |_| Ok(()),
                    )
                    .await
                }));
            }

            let mut results = Vec::new();
            for handle in handles {
                results.push(handle.await.unwrap().expect("ensure_main must succeed"));
            }

            // Exactly one caller recreated; other 9 converged on the single ready main
            let recreated_count = results.iter().filter(|r| r.recreated).count();
            let reused_count = results.iter().filter(|r| !r.recreated).count();
            assert_eq!(recreated_count, 1, "Exactly one caller must recreate main");
            assert_eq!(reused_count, 9, "Remaining 9 callers must reuse the ready main");

            // Documents contains exactly 1 window (main) with Workspace FolderContext
            {
                let docs = state.lock_documents().unwrap();
                assert_eq!(docs.windows.len(), 1, "Documents must contain exactly one window");
                assert!(docs.contains_window(&"main".to_string()), "Documents must contain main");
            }

            let snapshot = folder_snapshot_core(&state, "main").expect("snapshot");
            match snapshot {
                FolderSnapshot::Ready { display_name, active_entry_id } => {
                    assert_eq!(display_name, crate::folder::display_name(&canonical));
                    assert_eq!(active_entry_id, None);
                }
                FolderSnapshot::None => panic!("main must have effective Workspace FolderContext"),
            }

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn existing_hidden_bootstrapping_main_waits_and_does_not_show_early() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-bootstrapping-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            // State starts in Bootstrapping { generation: 1 }
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 1 });

            let shown_early = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let shown_early_clone = std::sync::Arc::clone(&shown_early);

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || -> CommandResult<()> { panic!("must not build a new window while bootstrapping") },
                    |_: &()| Ok(()),
                    || {
                        shown_early_clone.store(true, Ordering::SeqCst);
                        Ok(true)
                    },
                    |_: ()| Ok(()),
                )
                .await
            });

            // Yield multiple times; ensure_main_core must wait on receiver and not focus early
            for _ in 0..10 {
                yield_now().await;
            }
            assert!(!shown_early.load(Ordering::SeqCst), "must not show/focus window early while bootstrapping");

            // Now simulate renderer ready with exact generation ticket
            assert!(state.main_coordinator().report_ready(Some(1)));

            let result = handle.await.unwrap().expect("ensure_main must succeed after ready");
            assert_eq!(result, EnsureMainResult { label: "main".to_string(), recreated: false });
            assert!(shown_early.load(Ordering::SeqCst), "must focus window after ready");

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn destroy_before_ready_fails_waiters_without_deadlock_or_ghost_state() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-destroy-ready-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || Ok(()),
                    |_| Ok(()),
                    || Ok(true),
                    |_| Ok(()),
                )
                .await
            });

            // Wait until ensure_main_core enters BeginBootstrap and registers in Documents
            loop {
                if matches!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { .. }) {
                    let docs = state.lock_documents().unwrap();
                    if docs.contains_window(&"main".to_string()) {
                        break;
                    }
                }
                yield_now().await;
            }

            // Simulate window destroyed before ready (lib.rs WindowEvent::Destroyed flow)
            let failed_waiters = state.main_coordinator().on_main_destroyed();
            for tx in failed_waiters {
                let _ = tx.try_send(Err(CommandError::window_create(
                    "main window was destroyed before becoming ready",
                )));
            }
            cleanup_destroyed_window(&state, "main");
            state.main_coordinator().finish_main_destruction();

            let res = handle.await.unwrap();
            assert!(res.is_err(), "ensure_main must fail when window destroyed before ready");

            // Documents is left completely clean (no ghost WindowState)
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn old_main_destroyed_racing_ensure_main_recreates_cleanly() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-old-race-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            // Initial main registration & ready
            let fc = state.workspace_runtime().create_folder_context();
            state
                .lock_documents()
                .unwrap()
                .register_window_with_folder("main".to_string(), Some(fc))
                .unwrap();
            assert!(state.main_coordinator().report_ready(Some(1)));

            // 1. Old main begins destruction -> Destroying { generation: 1 }
            let _failed = state.main_coordinator().on_main_destroyed();

            // 2. Caller invokes ensure_main while in Destroying state
            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || {
                        let ticket = state_clone.main_coordinator().generation();
                        assert!(state_clone.main_coordinator().report_ready(Some(ticket)));
                        Ok(())
                    },
                    |_| Ok(()),
                    || Ok(true),
                    |_| Ok(()),
                )
                .await
            });

            // Yield; caller should be waiting in WaitForDestroy
            for _ in 0..5 {
                yield_now().await;
            }

            // 3. Authoritative cleanup finishes and transitions to Absent
            cleanup_destroyed_window(&state, "main");
            state.main_coordinator().finish_main_destruction();

            // 4. Recreation succeeds deterministically with exactly one main + one matching WindowState
            let result = handle.await.unwrap().expect("recreation must succeed");
            assert_eq!(result, EnsureMainResult { label: "main".to_string(), recreated: true });

            {
                let docs = state.lock_documents().unwrap();
                assert_eq!(docs.windows.len(), 1);
                assert!(docs.contains_window(&"main".to_string()));
            }

            let snapshot = folder_snapshot_core(&state, "main").expect("snapshot");
            match snapshot {
                FolderSnapshot::Ready { display_name, active_entry_id } => {
                    assert_eq!(display_name, crate::folder::display_name(&canonical));
                    assert_eq!(active_entry_id, None);
                }
                FolderSnapshot::None => panic!("recreated main must have effective Workspace FolderContext"),
            }

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn stale_generation_ready_ticket_is_rejected() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-stale-ticket-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));

            // Generation 1 is destroyed
            state.main_coordinator().on_main_destroyed();
            cleanup_destroyed_window(&state, "main");
            state.main_coordinator().finish_main_destruction();
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Absent);

            // Generation 2 begins via prepare_ensure_main
            let decision = state.main_coordinator().prepare_ensure_main();
            let mut rx = match decision {
                EnsureMainDecision::BeginBootstrap { generation, ready_rx } => {
                    assert_eq!(generation, 2);
                    ready_rx
                }
                other => panic!("expected BeginBootstrap, got {other:?}"),
            };
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 2 });

            // 1. A late ready from generation 1 arrives: must be rejected
            assert!(!state.main_coordinator().report_ready(Some(1)));
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 2 });

            // 2. None ticket must also be rejected
            assert!(!state.main_coordinator().report_ready(None));
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { generation: 2 });

            // 3. Valid ready ticket (generation 2) completes the bootstrap
            assert!(state.main_coordinator().report_ready(Some(2)));
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Ready { generation: 2 });
            assert!(rx.recv().await.unwrap().is_ok());

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn post_build_show_focus_failure_with_destroy_failure_preserves_documents_state() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-post-build-fail-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || Ok("mock-window"),
                    |_| Err(CommandError::window_create("show/focus failed")),
                    || Ok(true),
                    |_| Err(CommandError::window_create("mock destroy failed")),
                )
                .await
            });

            // Wait for BeginBootstrap
            loop {
                if matches!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { .. }) {
                    break;
                }
                yield_now().await;
            }

            // Report ready to trigger show_and_focus failure path
            let ticket = state.main_coordinator().generation();
            assert!(state.main_coordinator().report_ready(Some(ticket)));

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(res.unwrap_err(), CommandError::window_create("mock destroy failed"));

            // Documents authority is preserved because window destroy failed (live mock window still exists)
            assert!(state.lock_documents().unwrap().contains_window(&"main".to_string()));

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn post_build_show_focus_failure_with_destroy_success_cleans_up_via_destroyed() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-post-build-succ-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || Ok("mock-window"),
                    |_| Err(CommandError::window_create("show/focus failed")),
                    || Ok(true),
                    |_| {
                        // Mock destroy succeeding: triggers WindowEvent::Destroyed flow
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.main_coordinator().finish_main_destruction();
                        Ok(())
                    },
                )
                .await
            });

            // Wait for BeginBootstrap
            loop {
                if matches!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { .. }) {
                    break;
                }
                yield_now().await;
            }

            // Report ready to trigger show_and_focus failure path
            let ticket = state.main_coordinator().generation();
            assert!(state.main_coordinator().report_ready(Some(ticket)));

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(res.unwrap_err(), CommandError::window_create("show/focus failed"));

            // Destroyed cleanup ran and reached Absent with clean Documents
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }

    #[test]
    fn report_bootstrap_failure_unblocks_waiters_and_cleans_up() {
        tauri::async_runtime::block_on(async {
            let temp_dir = std::env::temp_dir().join(format!("alizarin-test-bootstrap-fail-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_dir);
            let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

            let runtime = WorkspaceRuntime::new(canonical.clone(), None);
            let state = std::sync::Arc::new(AppState::with_runtime_and_preferences(
                runtime,
                PreferencesState::new(PreferencesV1::default()),
            ));
            state.main_coordinator().on_main_destroyed();
            state.main_coordinator().finish_main_destruction();

            let state_clone = std::sync::Arc::clone(&state);
            let handle = tauri::async_runtime::spawn(async move {
                ensure_main_core(
                    &state_clone,
                    || Ok("mock-window"),
                    |_| Ok(()),
                    || Ok(true),
                    |_| {
                        // Window destroyed -> WindowEvent::Destroyed flow
                        cleanup_destroyed_window(&state_clone, "main");
                        state_clone.main_coordinator().finish_main_destruction();
                        Ok(())
                    },
                )
                .await
            });

            // Wait for BeginBootstrap
            loop {
                if matches!(state.main_coordinator().status(), MainBootstrapStatus::Bootstrapping { .. }) {
                    break;
                }
                yield_now().await;
            }

            // Renderer reports bootstrap failure with current ticket
            let ticket = state.main_coordinator().generation();
            assert!(state.main_coordinator().fail_bootstrap(
                Some(ticket),
                CommandError::window_create("identity resolution failed"),
            ));

            let res = handle.await.unwrap();
            assert!(res.is_err());
            assert_eq!(res.unwrap_err(), CommandError::window_create("identity resolution failed"));

            // Cleanup completed to Absent
            assert_eq!(state.lock_documents().unwrap().windows.len(), 0);
            assert_eq!(state.main_coordinator().status(), MainBootstrapStatus::Absent);

            let _ = std::fs::remove_dir_all(&temp_dir);
        });
    }
}
