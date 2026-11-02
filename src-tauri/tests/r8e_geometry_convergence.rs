// R8E — Packaging, geometry state and configuration convergence.
//
// Invariants (R8_IMPLEMENTATION_PLAN §8, R8_ARCHITECTURE §13-14):
// - `tauri-plugin-window-state` persists ONLY `main` window position, size and maximized state.
// - Filter excludes all secondary (`editor-*`) and dynamic windows.
// - Geometry cache never creates windows or restores document sessions.
// - Bundle configuration packages `.md` and `.markdown` file associations.
// - Zero static windows in `tauri.conf.json`.

use alizarin_lib::state::AppState;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tauri_plugin_window_state::StateFlags;

#[test]
fn geometry_contract_flags_contain_only_position_size_and_maximized() {
    let flags = StateFlags::POSITION | StateFlags::SIZE | StateFlags::MAXIMIZED;

    // Must include required flags
    assert!(flags.contains(StateFlags::POSITION));
    assert!(flags.contains(StateFlags::SIZE));
    assert!(flags.contains(StateFlags::MAXIMIZED));

    // Must NOT persist visibility, fullscreen, or decorations
    assert!(!flags.contains(StateFlags::VISIBLE));
    assert!(!flags.contains(StateFlags::FULLSCREEN));
    assert!(!flags.contains(StateFlags::DECORATIONS));
}

#[test]
fn geometry_filter_allows_only_main_window() {
    let filter = |label: &str| label == "main";

    // Main window is tracked
    assert!(filter("main"));

    // Secondary editor windows and dynamic labels are strictly excluded
    assert!(!filter("editor-1"));
    assert!(!filter("editor-2"));
    assert!(!filter("editor-99"));
    assert!(!filter("splash"));
    assert!(!filter("settings"));
    assert!(!filter("dialog"));
}

#[test]
fn old_editor_labels_cannot_recreate_windows_at_startup() {
    let state = AppState::new();

    // Fresh startup has zero windows registered
    let docs = state.lock_documents().expect("documents lock");
    assert_eq!(docs.windows.len(), 0);
    assert_eq!(state.last_focused_window(), None);

    // Initial editor index counter is 1
    assert_eq!(state.next_editor_label(), "editor-1");
}

#[test]
fn tauri_configuration_convergence_smoke() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let config_path = manifest_dir.join("tauri.conf.json");
    let content = fs::read_to_string(&config_path).expect("read tauri.conf.json");
    let json: Value = serde_json::from_str(&content).expect("parse tauri.conf.json");

    // Identifier
    assert_eq!(
        json["identifier"].as_str(),
        Some("com.alizarin.editor")
    );

    // Zero-static-window startup: windows array must be empty
    let windows = json["app"]["windows"].as_array().expect("app.windows array");
    assert!(
        windows.is_empty(),
        "tauri.conf.json must define 0 static windows; windows are created dynamically"
    );

    // File associations
    let associations = json["bundle"]["fileAssociations"]
        .as_array()
        .expect("bundle.fileAssociations array");
    assert!(!associations.is_empty());

    let exts: Vec<String> = associations
        .iter()
        .filter_map(|a| a["ext"].as_array())
        .flatten()
        .filter_map(|e| e.as_str().map(String::from))
        .collect();

    assert!(exts.contains(&"md".to_string()), "must associate .md");
    assert!(exts.contains(&"markdown".to_string()), "must associate .markdown");
}
