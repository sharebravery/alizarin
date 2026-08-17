// R8A1 Preferences authority and persistence (R8_ARCHITECTURE.md §6, R8_IMPLEMENTATION_PLAN.md §4).
//
// PreferencesV1 is Rust-owned application-wide preference state.
// Persisted via official `tauri-plugin-store`.
//
// Invariants:
// - PreferencesState is an independent lock domain; it never holds Documents lock.
// - PreferencesV1 contains zero Markdown, FileSession or canonical ownership state.
// - Missing, corrupt, or incompatible persisted preferences safely fall back to defaults.
// - Clamping: editor_text_size (13..=24, default 16), sidebar_seed.preferred_width (200..=360, default 232).
// - workspace_folder represents the next-launch configuration directory only.
//   Modifying workspace_folder during the current run NEVER changes current WorkspaceRuntime.effective_root.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_store::StoreExt;

pub const STORE_FILENAME: &str = "preferences.json";
pub const PREFERENCES_KEY: &str = "preferences";

/// Supported UI visual themes (Pure, Paper, Dark, Pompon).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Theme {
    Pure,
    Paper,
    Dark,
    Pompon,
}

impl Default for Theme {
    fn default() -> Self {
        Self::Pure
    }
}

/// Active sidebar view tab (Files, Outline).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SidebarView {
    Files,
    Outline,
}

impl Default for SidebarView {
    fn default() -> Self {
        Self::Files
    }
}

/// Seed parameters used to initialize sidebar state in future/next windows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarSeed {
    pub open: bool,
    pub preferred_width: u32,
    pub view: SidebarView,
}

impl Default for SidebarSeed {
    fn default() -> Self {
        Self {
            open: false,
            preferred_width: PreferencesV1::DEFAULT_SIDEBAR_WIDTH,
            view: SidebarView::Files,
        }
    }
}

/// Version 1 persisted preferences schema.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferencesV1 {
    #[serde(default)]
    pub theme: Theme,
    #[serde(default = "default_editor_text_size")]
    pub editor_text_size: u32,
    #[serde(default)]
    pub show_word_count: bool,
    #[serde(default = "default_remember_sidebar_state")]
    pub remember_sidebar_state: bool,
    #[serde(default)]
    pub sidebar_seed: SidebarSeed,
    #[serde(default)]
    pub workspace_folder: Option<PathBuf>,
}

fn default_editor_text_size() -> u32 {
    PreferencesV1::DEFAULT_TEXT_SIZE
}

fn default_remember_sidebar_state() -> bool {
    true
}

impl PreferencesV1 {
    pub const MIN_TEXT_SIZE: u32 = 13;
    pub const MAX_TEXT_SIZE: u32 = 24;
    pub const DEFAULT_TEXT_SIZE: u32 = 16;

    pub const MIN_SIDEBAR_WIDTH: u32 = 200;
    pub const MAX_SIDEBAR_WIDTH: u32 = 360;
    pub const DEFAULT_SIDEBAR_WIDTH: u32 = 232;

    /// Ensure numerical parameters stay within approved bounds.
    pub fn sanitize(&mut self) {
        if self.editor_text_size < Self::MIN_TEXT_SIZE {
            self.editor_text_size = Self::MIN_TEXT_SIZE;
        } else if self.editor_text_size > Self::MAX_TEXT_SIZE {
            self.editor_text_size = Self::MAX_TEXT_SIZE;
        }

        if self.sidebar_seed.preferred_width < Self::MIN_SIDEBAR_WIDTH {
            self.sidebar_seed.preferred_width = Self::MIN_SIDEBAR_WIDTH;
        } else if self.sidebar_seed.preferred_width > Self::MAX_SIDEBAR_WIDTH {
            self.sidebar_seed.preferred_width = Self::MAX_SIDEBAR_WIDTH;
        }
    }

    /// Apply partial updates and sanitize bounds.
    pub fn apply_update(&mut self, update: PreferencesUpdate) {
        if let Some(theme) = update.theme {
            self.theme = theme;
        }
        if let Some(size) = update.editor_text_size {
            self.editor_text_size = size;
        }
        if let Some(show_word_count) = update.show_word_count {
            self.show_word_count = show_word_count;
        }
        if let Some(remember) = update.remember_sidebar_state {
            self.remember_sidebar_state = remember;
        }
        if let Some(seed_update) = update.sidebar_seed {
            if let Some(open) = seed_update.open {
                self.sidebar_seed.open = open;
            }
            if let Some(width) = seed_update.preferred_width {
                self.sidebar_seed.preferred_width = width;
            }
            if let Some(view) = seed_update.view {
                self.sidebar_seed.view = view;
            }
        }
        if let Some(workspace_folder) = update.workspace_folder {
            self.workspace_folder = workspace_folder;
        }
        self.sanitize();
    }
}

impl Default for PreferencesV1 {
    fn default() -> Self {
        Self {
            theme: Theme::Pure,
            editor_text_size: Self::DEFAULT_TEXT_SIZE,
            show_word_count: false,
            remember_sidebar_state: true,
            sidebar_seed: SidebarSeed::default(),
            workspace_folder: None,
        }
    }
}

/// Partial update payload from renderer.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferencesUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<Theme>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editor_text_size: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_word_count: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remember_sidebar_state: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_seed: Option<SidebarSeedUpdate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_folder: Option<Option<PathBuf>>,
}

/// Partial sidebar seed update payload.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarSeedUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub open: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<SidebarView>,
}

/// Errors related to preferences management.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum PreferencesError {
    StoreError { message: String },
    InvalidPath { message: String },
}

impl PreferencesError {
    pub fn store_error(msg: impl Into<String>) -> Self {
        Self::StoreError {
            message: msg.into(),
        }
    }
    pub fn invalid_path(msg: impl Into<String>) -> Self {
        Self::InvalidPath {
            message: msg.into(),
        }
    }
}

impl std::fmt::Display for PreferencesError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::StoreError { message } => write!(f, "store error: {message}"),
            Self::InvalidPath { message } => write!(f, "invalid path: {message}"),
        }
    }
}

impl std::error::Error for PreferencesError {}

/// Load PreferencesV1 from the store, safely falling back to defaults on
/// missing file, corrupted JSON, or schema mismatch.
pub fn load_from_store<R: Runtime>(app: &AppHandle<R>) -> PreferencesV1 {
    match app.store(STORE_FILENAME) {
        Ok(store) => {
            if let Some(val) = store.get(PREFERENCES_KEY) {
                match serde_json::from_value::<PreferencesV1>(val.clone()) {
                    Ok(mut prefs) => {
                        prefs.sanitize();
                        prefs
                    }
                    Err(err) => {
                        eprintln!("[preferences] Failed to deserialize preferences ({err}); falling back to default");
                        PreferencesV1::default()
                    }
                }
            } else {
                PreferencesV1::default()
            }
        }
        Err(err) => {
            eprintln!("[preferences] Failed to open preferences store ({err}); falling back to default");
            PreferencesV1::default()
        }
    }
}

/// Persist PreferencesV1 to the store.
pub fn persist_to_store<R: Runtime>(
    app: &AppHandle<R>,
    preferences: &PreferencesV1,
) -> Result<(), PreferencesError> {
    let store = app
        .store(STORE_FILENAME)
        .map_err(|err| PreferencesError::store_error(format!("cannot open store: {err}")))?;

    let val = serde_json::to_value(preferences)
        .map_err(|err| PreferencesError::store_error(format!("cannot serialize preferences: {err}")))?;

    store.set(PREFERENCES_KEY, val);
    store
        .save()
        .map_err(|err| PreferencesError::store_error(format!("cannot save store: {err}")))?;

    Ok(())
}

/// AppState managed container for application preferences.
pub struct PreferencesState {
    inner: Mutex<PreferencesV1>,
}

impl PreferencesState {
    pub fn new(initial: PreferencesV1) -> Self {
        Self {
            inner: Mutex::new(initial),
        }
    }

    /// Read current preferences snapshot. Fast in-memory read.
    pub fn get(&self) -> PreferencesV1 {
        self.inner.lock().expect("preferences lock").clone()
    }

    /// Apply an update, persist it to disk via tauri-plugin-store, and emit `preferences-changed`.
    pub fn update<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        update: PreferencesUpdate,
    ) -> Result<PreferencesV1, PreferencesError> {
        let updated_prefs = {
            let mut guard = self.inner.lock().expect("preferences lock");
            guard.apply_update(update);
            guard.clone()
        };

        // Persist to store without holding any external locks
        persist_to_store(app, &updated_prefs)?;

        // Broadcast change event to all open windows
        let _ = app.emit("preferences-changed", &updated_prefs);

        Ok(updated_prefs)
    }

    /// Helper to update next-launch workspace folder.
    pub fn set_workspace_folder<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        folder: Option<PathBuf>,
    ) -> Result<PreferencesV1, PreferencesError> {
        self.update(
            app,
            PreferencesUpdate {
                workspace_folder: Some(folder),
                ..Default::default()
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preferences_defaults_match_specification() {
        let prefs = PreferencesV1::default();
        assert_eq!(prefs.theme, Theme::Pure);
        assert_eq!(prefs.editor_text_size, 16);
        assert_eq!(prefs.show_word_count, false);
        assert_eq!(prefs.remember_sidebar_state, true);
        assert_eq!(prefs.sidebar_seed.open, false);
        assert_eq!(prefs.sidebar_seed.preferred_width, 232);
        assert_eq!(prefs.sidebar_seed.view, SidebarView::Files);
        assert_eq!(prefs.workspace_folder, None);
    }

    #[test]
    fn editor_text_size_is_clamped() {
        let mut prefs = PreferencesV1 {
            editor_text_size: 10,
            ..Default::default()
        };
        prefs.sanitize();
        assert_eq!(prefs.editor_text_size, 13);

        prefs.editor_text_size = 30;
        prefs.sanitize();
        assert_eq!(prefs.editor_text_size, 24);

        prefs.editor_text_size = 18;
        prefs.sanitize();
        assert_eq!(prefs.editor_text_size, 18);
    }

    #[test]
    fn sidebar_preferred_width_is_clamped() {
        let mut prefs = PreferencesV1::default();
        prefs.sidebar_seed.preferred_width = 150;
        prefs.sanitize();
        assert_eq!(prefs.sidebar_seed.preferred_width, 200);

        prefs.sidebar_seed.preferred_width = 500;
        prefs.sanitize();
        assert_eq!(prefs.sidebar_seed.preferred_width, 360);

        prefs.sidebar_seed.preferred_width = 280;
        prefs.sanitize();
        assert_eq!(prefs.sidebar_seed.preferred_width, 280);
    }

    #[test]
    fn apply_partial_update_works() {
        let mut prefs = PreferencesV1::default();
        prefs.apply_update(PreferencesUpdate {
            theme: Some(Theme::Pompon),
            editor_text_size: Some(20),
            show_word_count: Some(true),
            remember_sidebar_state: Some(false),
            sidebar_seed: Some(SidebarSeedUpdate {
                open: Some(true),
                preferred_width: Some(300),
                view: Some(SidebarView::Outline),
            }),
            workspace_folder: Some(Some(PathBuf::from("/test/path"))),
        });

        assert_eq!(prefs.theme, Theme::Pompon);
        assert_eq!(prefs.editor_text_size, 20);
        assert_eq!(prefs.show_word_count, true);
        assert_eq!(prefs.remember_sidebar_state, false);
        assert_eq!(prefs.sidebar_seed.open, true);
        assert_eq!(prefs.sidebar_seed.preferred_width, 300);
        assert_eq!(prefs.sidebar_seed.view, SidebarView::Outline);
        assert_eq!(prefs.workspace_folder, Some(PathBuf::from("/test/path")));

        // Reset workspace_folder
        prefs.apply_update(PreferencesUpdate {
            workspace_folder: Some(None),
            ..Default::default()
        });
        assert_eq!(prefs.workspace_folder, None);
    }

    #[test]
    fn missing_or_corrupt_json_fallback() {
        // Missing fields safely take defaults
        let json_partial = r#"{"theme": "dark"}"#;
        let parsed: PreferencesV1 = serde_json::from_str(json_partial).expect("deserialize partial");
        assert_eq!(parsed.theme, Theme::Dark);
        assert_eq!(parsed.editor_text_size, 16);
        assert_eq!(parsed.show_word_count, false);
        assert_eq!(parsed.remember_sidebar_state, true);
        assert_eq!(parsed.sidebar_seed.preferred_width, 232);

        // Corrupted JSON returns error on direct deserialize
        let json_corrupted = r#"{"theme": "invalid_theme_name"}"#;
        assert!(serde_json::from_str::<PreferencesV1>(json_corrupted).is_err());
    }

    #[test]
    fn preferences_state_get_returns_copy() {
        let state = PreferencesState::new(PreferencesV1::default());
        let prefs = state.get();
        assert_eq!(prefs, PreferencesV1::default());
    }
}
