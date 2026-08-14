// R1 Tauri commands: multi-window creation + caller identity.
//
// ARCHITECTURE.md §4 / §8: privileged commands derive the caller from the
// Tauri `WebviewWindow` context. `identity` takes no window id/label argument -
// it returns the label of the `WebviewWindow` that invoked it, which is the
// only proof of caller identity the renderer can never forge. `new_window`
// allocates a fresh editor label from `AppState` and builds a new Alizarin
// `WebviewWindow` that loads the same application shell as `main`.

use serde::Serialize;
use tauri::{
    AppHandle, State, TitleBarStyle, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use crate::error::{CommandError, CommandResult};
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
pub fn new_window(app: AppHandle, state: State<'_, AppState>) -> CommandResult<NewWindowResult> {
    let label = state.next_editor_label();
    build_editor_window(&app, &label).map_err(|err| {
        CommandError::window_create(format!("failed to build editor window {label}: {err}"))
    })?;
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

/// Build an editor `WebviewWindow` mirroring the statically configured `main`
/// window. Tauri offers no "clone main config" path for dynamically created
/// windows, so geometry/titlebar are restated here - keep them in sync with
/// `app.windows[0]` in `tauri.conf.json`.
fn build_editor_window(app: &AppHandle, label: &str) -> Result<WebviewWindow, tauri::Error> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("Alizarin")
        .inner_size(1260.0, 824.0)
        .min_inner_size(720.0, 480.0)
        .decorations(true)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .build()
}
