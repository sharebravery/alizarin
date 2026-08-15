// R1 Tauri commands: multi-window creation + caller identity. R4B adds the
// Normal Save command (`save_document`) on top of the approved save core.
//
// ARCHITECTURE.md §4 / §8: privileged commands derive the caller from the
// Tauri `WebviewWindow` context. `identity` takes no window id/label argument -
// it returns the label of the `WebviewWindow` that invoked it, which is the
// only proof of caller identity the renderer can never forge. `new_window`
// is an async Tauri command that allocates a fresh editor label from `AppState`
// and builds a new Alizarin `WebviewWindow` from the configured `main` window
// config (ARCHITECTURE.md §12). `save_document` derives its caller the same
// way and never accepts a renderer-supplied label/path/baseline
// (FILE_SAFETY.md §9).

use serde::Serialize;
use tauri::{AppHandle, State, WebviewWindow, WebviewWindowBuilder};
use uuid::Uuid;

use crate::error::{CommandError, CommandResult};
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
/// passes no label of its own. Each editor window coexists independently and
/// loads the same shell as `main`.
#[tauri::command]
pub async fn new_window(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<NewWindowResult> {
    let label = state.next_editor_label();
    build_editor_window(&app, &label)?;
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
