// Alizarin - Tauri 2 desktop core.
//
// Phase R0 keeps Rust intentionally thin. The only command here is a
// side-effect-free `smoke` command proving the renderer -> src/platform ->
// Tauri invoke -> Rust -> typed result path. File lifecycle, FileSession,
// PathLanes, windows, preferences and dialogs all arrive in later phases
// (see ARCHITECTURE.md, STATE_AND_LIFECYCLE.md, IMPLEMENTATION_PLAN.md).
//
// Do not add a generic filesystem bridge, a command dispatcher, or coordinator
// services here in R0.

use serde::Serialize;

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
/// The WebdriverIO plugins are compiled and registered ONLY with the `e2e`
/// Cargo feature (see Cargo.toml). A normal `tauri build` (no feature) links
/// zero WDIO code. The embedded WebDriver server (`tauri-plugin-wdio-webdriver`)
/// is what lets the WebdriverIO harness drive the app; `tauri-plugin-wdio`
/// provides the execute/mock API used by E2E tests.
pub fn run() {
    let builder = tauri::Builder::default().invoke_handler(tauri::generate_handler![smoke]);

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
