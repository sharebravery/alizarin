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

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, State, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, FilePath};
use uuid::Uuid;

use crate::error::{CommandError, CommandResult};
use crate::new::{clear_active_core, ClearActiveError, ClearActiveResult};
use crate::open::{
    abort_open_core, commit_open_core, open_flow, AbortOpenResult, OpenCommitResult,
    OpenDocumentError, OpenDocumentResult,
};
use crate::save::{save_document_core, SaveDocumentError, SaveDocumentResult};
use crate::state::AppState;

/// Result of `new_window`: the label Rust assigned to the freshly created
/// editor window.
#[derive(Debug, Serialize)]
pub struct NewWindowResult {
    pub label: String,
}

/// Result of `identity`: the real label of the calling `WebviewWindow`.
#[derive(Debug, Serialize)]
pub struct WindowIdentity {
    pub label: String,
}

/// Create a new editor window.
///
/// Rust allocates a unique monotonic label and builds the window; the renderer
/// passes no label of its own. The label is registered in `Documents` BEFORE
/// the window is built, so a live editor window never exists without its
/// `WindowState`; a failed build rolls the registration back best-effort.
#[tauri::command]
pub async fn new_window(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<NewWindowResult> {
    let label = state.next_editor_label();
    {
        let mut documents = state.lock_documents().map_err(|_| {
            CommandError::window_create(
                "Documents lock is poisoned while registering a new editor window",
            )
        })?;
        documents.register_window(label.clone()).map_err(|err| {
            CommandError::window_create(format!(
                "failed to register editor window {label}: {err:?}"
            ))
        })?;
    }
    // The Documents lock is released before any window work, so no global
    // state is held across the build.
    if let Err(err) = build_editor_window(&app, &label) {
        // Roll back the registration: a registered label without a window is
        // a ghost WindowState, and a live window must never lack one.
        if let Ok(mut documents) = state.lock_documents() {
            documents.remove_window(&label);
        }
        return Err(err);
    }
    Ok(NewWindowResult { label })
}

/// Return the label of the `WebviewWindow` that invoked this command.
///
/// The caller passes nothing; identity comes from the Tauri window context, so
/// a renderer cannot act as an arbitrary different window.
#[tauri::command]
pub fn identity(window: WebviewWindow) -> WindowIdentity {
    WindowIdentity {
        label: window.label().to_owned(),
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
