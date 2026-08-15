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
//
// Do not add a generic filesystem bridge, a command dispatcher, or
// coordinator services here.

mod commands;
pub mod documents;
mod error;
pub mod files;
mod new;
mod open;
mod save;
mod save_as;
pub mod state;

use serde::Serialize;
use tauri::Manager;

use commands::{
    abort_open, abort_save_as, clear_active, commit_open, commit_save_as, identity, new_window,
    open_document, save_as_document, save_document,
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
        .manage(AppState::new())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // The static `main` window is the first registered document
            // window (DOCUMENT_LIFECYCLE.md §6): every identity command
            // derives and validates the caller against `Documents`.
            app.state::<AppState>()
                .lock_documents()
                .expect("fresh Documents lock")
                .register_window("main".to_owned())
                .expect("register the main window once");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            smoke,
            new_window,
            identity,
            save_document,
            open_document,
            commit_open,
            abort_open,
            clear_active,
            save_as_document,
            commit_save_as,
            abort_save_as
        ]);

    #[cfg(feature = "e2e")]
    let builder = builder
        .plugin(tauri_plugin_wdio_webdriver::init())
        .plugin(tauri_plugin_wdio::init());

    builder
        .run(tauri::generate_context!())
        .expect("error while running Alizarin");
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
