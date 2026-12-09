// R8A1 Preferences authority and persistence (R8_ARCHITECTURE.md §6, R8_IMPLEMENTATION_PLAN.md §4).
//
// PreferencesV1 is Rust-owned application-wide preference state.
// Persisted via official `tauri-plugin-store`.
//
// Invariants:
// - PreferencesState is an independent lock domain; it never holds Documents lock.
// - Preferences updates are strictly serialized (candidate mutation -> disk persist -> in-memory commit).
// - If persistence fails, in-memory state remains untouched; no lost updates under concurrency.
// - Events are emitted ONLY after successful persistence and in-memory commit.
// - PreferencesV1 contains zero Markdown, FileSession or canonical ownership state.
// - Missing, corrupt, or incompatible/unsupported schema version safely fall back to defaults.
// - Clamping: editor_text_size (13..=24, default 16), sidebar_seed.preferred_width (200..=360, default 232).
// - workspace_folder represents the next-launch configuration directory only.
//   Renderer cannot submit arbitrary workspace_folder via generic updatePreferences;
//   it is only configurable via privileged chooseWorkspaceFolder.
//   Modifying workspace_folder during the current run NEVER changes current WorkspaceRuntime.effective_root.

use std::path::PathBuf;
use std::sync::RwLock;

use serde::{Deserialize, Serialize};
use tauri::async_runtime::Mutex as AsyncMutex;
use tauri::{AppHandle, Emitter, Runtime};
use tauri_plugin_store::StoreExt;

use crate::locale::{LanguagePreference, UiLanguage};

pub const STORE_FILENAME: &str = "preferences.json";
pub const PREFERENCES_KEY: &str = "preferences";
pub const CURRENT_SCHEMA_VERSION: u32 = 1;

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
    pub language: LanguagePreference,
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
    /// Note: workspace_folder cannot be modified via generic PreferencesUpdate.
    pub fn apply_update(&mut self, update: PreferencesUpdate) {
        if let Some(language) = update.language {
            self.language = language;
        }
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
        self.sanitize();
    }
}

impl Default for PreferencesV1 {
    fn default() -> Self {
        Self {
            language: LanguagePreference::System,
            theme: Theme::Pure,
            editor_text_size: Self::DEFAULT_TEXT_SIZE,
            show_word_count: false,
            remember_sidebar_state: true,
            sidebar_seed: SidebarSeed::default(),
            workspace_folder: None,
        }
    }
}

/// Renderer projection. The effective language is derived in Rust and never persisted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferencesSnapshot {
    #[serde(flatten)]
    pub preferences: PreferencesV1,
    pub effective_language: UiLanguage,
}

impl From<PreferencesV1> for PreferencesSnapshot {
    fn from(preferences: PreferencesV1) -> Self {
        Self {
            effective_language: preferences.language.effective(),
            preferences,
        }
    }
}

/// Versioned persistence envelope for persisted preferences.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferencesEnvelopeV1 {
    pub schema_version: u32,
    pub preferences: PreferencesV1,
}

impl PreferencesEnvelopeV1 {
    pub fn new(preferences: PreferencesV1) -> Self {
        Self {
            schema_version: CURRENT_SCHEMA_VERSION,
            preferences,
        }
    }
}

/// Partial update payload from renderer.
/// Does NOT contain workspace_folder: renderer cannot submit arbitrary workspace paths.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferencesUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<LanguagePreference>,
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
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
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

/// Parse and validate preferences envelope from json value.
/// Safely falls back to defaults on incompatible schema version or corrupt payload.
pub fn parse_preferences_envelope(val: &serde_json::Value) -> PreferencesV1 {
    match serde_json::from_value::<PreferencesEnvelopeV1>(val.clone()) {
        Ok(mut envelope) => {
            if envelope.schema_version == CURRENT_SCHEMA_VERSION {
                envelope.preferences.sanitize();
                envelope.preferences
            } else {
                eprintln!(
                    "[preferences] Unsupported schema version: {}; falling back to defaults",
                    envelope.schema_version
                );
                PreferencesV1::default()
            }
        }
        Err(err) => {
            eprintln!("[preferences] Failed to deserialize preferences envelope ({err}); falling back to default");
            PreferencesV1::default()
        }
    }
}

/// Load PreferencesV1 from the store, safely falling back to defaults on
/// missing file, corrupted JSON, or schema mismatch.
pub fn load_from_store<R: Runtime>(app: &AppHandle<R>) -> PreferencesV1 {
    match app.store(STORE_FILENAME) {
        Ok(store) => {
            if let Some(val) = store.get(PREFERENCES_KEY) {
                parse_preferences_envelope(&val)
            } else {
                PreferencesV1::default()
            }
        }
        Err(err) => {
            eprintln!(
                "[preferences] Failed to open preferences store ({err}); falling back to default"
            );
            PreferencesV1::default()
        }
    }
}

/// Persist PreferencesV1 to the store wrapped in versioned envelope.
pub fn persist_to_store<R: Runtime>(
    app: &AppHandle<R>,
    preferences: &PreferencesV1,
) -> Result<(), PreferencesError> {
    let store = app
        .store(STORE_FILENAME)
        .map_err(|err| PreferencesError::store_error(format!("cannot open store: {err}")))?;

    let envelope = PreferencesEnvelopeV1::new(preferences.clone());
    let val = serde_json::to_value(&envelope).map_err(|err| {
        PreferencesError::store_error(format!("cannot serialize preferences: {err}"))
    })?;

    store.set(PREFERENCES_KEY, val);
    store
        .save()
        .map_err(|err| PreferencesError::store_error(format!("cannot save store: {err}")))?;

    Ok(())
}

/// AppState managed container for application preferences.
pub struct PreferencesState {
    inner: RwLock<PreferencesV1>,
    update_lock: AsyncMutex<()>,
}

impl PreferencesState {
    pub fn new(initial: PreferencesV1) -> Self {
        Self {
            inner: RwLock::new(initial),
            update_lock: AsyncMutex::new(()),
        }
    }

    /// Read current preferences snapshot. Fast in-memory synchronous read.
    pub fn get(&self) -> PreferencesV1 {
        self.inner.read().expect("preferences read lock").clone()
    }

    /// Low-level serialized mutation pipeline with customizable disk persister and emitter.
    ///
    /// Sequence (strictly under `update_lock`):
    /// 1. Acquire async update lock (serializes concurrent mutations and event emissions).
    /// 2. Read in-memory state and build candidate.
    /// 3. Execute persister with candidate.
    /// 4. If persister fails, return Err; in-memory state is UNTOUCHED.
    /// 5. If persister succeeds, commit candidate to in-memory state.
    /// 6. Call emitter with committed candidate BEFORE releasing update_lock.
    /// 7. Release update_lock.
    pub async fn update_with_pipeline<F, E>(
        &self,
        update: PreferencesUpdate,
        persister: F,
        emitter: E,
    ) -> Result<PreferencesV1, PreferencesError>
    where
        F: FnOnce(&PreferencesV1) -> Result<(), PreferencesError>,
        E: FnOnce(&PreferencesV1),
    {
        let _guard = self.update_lock.lock().await;

        let current = self.get();
        let mut candidate = current;
        candidate.apply_update(update);

        // 1. Persist to disk BEFORE mutating authoritative in-memory state
        persister(&candidate)?;

        // 2. Commit candidate to memory only after successful persistence
        {
            let mut inner = self.inner.write().expect("preferences write lock");
            *inner = candidate.clone();
        }

        // 3. Emit event under the EXACT same update_lock serialization BEFORE releasing lock
        emitter(&candidate);

        Ok(candidate)
    }

    /// Low-level serialized workspace folder mutation pipeline with customizable disk persister and emitter.
    pub async fn set_workspace_folder_with_pipeline<F, E>(
        &self,
        folder: Option<PathBuf>,
        persister: F,
        emitter: E,
    ) -> Result<PreferencesV1, PreferencesError>
    where
        F: FnOnce(&PreferencesV1) -> Result<(), PreferencesError>,
        E: FnOnce(&PreferencesV1),
    {
        let _guard = self.update_lock.lock().await;

        let mut candidate = self.get();
        candidate.workspace_folder = folder;
        candidate.sanitize();

        // 1. Persist to disk BEFORE mutating authoritative in-memory state
        persister(&candidate)?;

        // 2. Commit candidate to memory only after successful persistence
        {
            let mut inner = self.inner.write().expect("preferences write lock");
            *inner = candidate.clone();
        }

        // 3. Emit event under the EXACT same update_lock serialization BEFORE releasing lock
        emitter(&candidate);

        Ok(candidate)
    }

    /// Helper for testing with custom persister only.
    pub async fn update_with_persister<F>(
        &self,
        update: PreferencesUpdate,
        persister: F,
    ) -> Result<PreferencesV1, PreferencesError>
    where
        F: FnOnce(&PreferencesV1) -> Result<(), PreferencesError>,
    {
        self.update_with_pipeline(update, persister, |_| {}).await
    }

    /// Helper for testing with custom persister only.
    pub async fn set_workspace_folder_with_persister<F>(
        &self,
        folder: Option<PathBuf>,
        persister: F,
    ) -> Result<PreferencesV1, PreferencesError>
    where
        F: FnOnce(&PreferencesV1) -> Result<(), PreferencesError>,
    {
        self.set_workspace_folder_with_pipeline(folder, persister, |_| {})
            .await
    }

    /// Apply an update, persist it asynchronously to disk, and emit `preferences-changed`
    /// under the serialized update lock.
    pub async fn update<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        update: PreferencesUpdate,
    ) -> Result<PreferencesV1, PreferencesError> {
        let update_menu = update.language.is_some();
        self.update_with_pipeline(
            update,
            |cand| persist_to_store(app, cand),
            |cand| {
                let _ = app.emit("preferences-changed", PreferencesSnapshot::from(cand.clone()));
                if update_menu {
                    let _ = crate::menu::refresh_app_menu(app);
                }
            },
        )
        .await
    }

    /// Helper to update next-launch workspace folder. Emits under serialized update lock.
    pub async fn set_workspace_folder<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        folder: Option<PathBuf>,
    ) -> Result<PreferencesV1, PreferencesError> {
        self.set_workspace_folder_with_pipeline(
            folder,
            |cand| persist_to_store(app, cand),
            |cand| {
                let _ = app.emit("preferences-changed", PreferencesSnapshot::from(cand.clone()));
            },
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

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
            language: Some(LanguagePreference::SimplifiedChinese),
            theme: Some(Theme::Pompon),
            editor_text_size: Some(20),
            show_word_count: Some(true),
            remember_sidebar_state: Some(false),
            sidebar_seed: Some(SidebarSeedUpdate {
                open: Some(true),
                preferred_width: Some(300),
                view: Some(SidebarView::Outline),
            }),
        });

        assert_eq!(prefs.language, LanguagePreference::SimplifiedChinese);
        assert_eq!(prefs.theme, Theme::Pompon);
        assert_eq!(prefs.editor_text_size, 20);
        assert_eq!(prefs.show_word_count, true);
        assert_eq!(prefs.remember_sidebar_state, false);
        assert_eq!(prefs.sidebar_seed.open, true);
        assert_eq!(prefs.sidebar_seed.preferred_width, 300);
        assert_eq!(prefs.sidebar_seed.view, SidebarView::Outline);
    }

    #[test]
    fn valid_v1_envelope_loads_correctly() {
        let json_v1 = r#"{
            "schemaVersion": 1,
            "preferences": {
                "theme": "dark",
                "editorTextSize": 18,
                "showWordCount": true,
                "rememberSidebarState": false,
                "sidebarSeed": {
                    "open": true,
                    "preferredWidth": 250,
                    "view": "outline"
                },
                "workspaceFolder": "/custom/path"
            }
        }"#;

        let val: serde_json::Value = serde_json::from_str(json_v1).unwrap();
        let loaded = parse_preferences_envelope(&val);

        assert_eq!(loaded.language, LanguagePreference::System);
        assert_eq!(loaded.theme, Theme::Dark);
        assert_eq!(loaded.editor_text_size, 18);
        assert_eq!(loaded.show_word_count, true);
        assert_eq!(loaded.remember_sidebar_state, false);
        assert_eq!(loaded.sidebar_seed.open, true);
        assert_eq!(loaded.sidebar_seed.preferred_width, 250);
        assert_eq!(loaded.sidebar_seed.view, SidebarView::Outline);
        assert_eq!(loaded.workspace_folder, Some(PathBuf::from("/custom/path")));
    }

    #[test]
    fn unsupported_schema_version_falls_back_to_defaults() {
        let json_unsupported_version = r#"{
            "schemaVersion": 99,
            "preferences": {
                "theme": "dark"
            }
        }"#;

        let val: serde_json::Value = serde_json::from_str(json_unsupported_version).unwrap();
        let loaded = parse_preferences_envelope(&val);
        assert_eq!(loaded, PreferencesV1::default());
    }

    #[test]
    fn corrupted_json_envelope_fallback() {
        let json_corrupted =
            r#"{"schemaVersion": 1, "preferences": {"theme": "invalid_theme_name"}}"#;
        let val: serde_json::Value = serde_json::from_str(json_corrupted).unwrap();
        let loaded = parse_preferences_envelope(&val);
        assert_eq!(loaded, PreferencesV1::default());
    }

    #[test]
    fn preferences_state_get_returns_copy() {
        let state = PreferencesState::new(PreferencesV1::default());
        let prefs = state.get();
        assert_eq!(prefs, PreferencesV1::default());
    }

    #[test]
    fn persistence_failure_does_not_change_in_memory_authority() {
        tauri::async_runtime::block_on(async {
            let initial_prefs = PreferencesV1::default();
            let state = PreferencesState::new(initial_prefs.clone());

            // Attempt update with a failing persister
            let result = state
                .update_with_persister(
                    PreferencesUpdate {
                        theme: Some(Theme::Dark),
                        editor_text_size: Some(22),
                        ..Default::default()
                    },
                    |_cand| Err(PreferencesError::store_error("disk write error")),
                )
                .await;

            assert!(result.is_err());
            // In-memory state MUST remain the initial default!
            assert_eq!(state.get(), initial_prefs);
        });
    }

    #[test]
    fn successful_persistence_updates_in_memory_authority() {
        tauri::async_runtime::block_on(async {
            let state = PreferencesState::new(PreferencesV1::default());

            let persisted_value = Arc::new(Mutex::new(None));
            let persisted_value_clone = Arc::clone(&persisted_value);

            let result = state
                .update_with_persister(
                    PreferencesUpdate {
                        theme: Some(Theme::Paper),
                        editor_text_size: Some(18),
                        ..Default::default()
                    },
                    move |cand| {
                        *persisted_value_clone.lock().unwrap() = Some(cand.clone());
                        Ok(())
                    },
                )
                .await;

            assert!(result.is_ok());
            let in_memory = state.get();
            assert_eq!(in_memory.theme, Theme::Paper);
            assert_eq!(in_memory.editor_text_size, 18);

            // Memory and store are consistent
            let stored = persisted_value.lock().unwrap().clone().unwrap();
            assert_eq!(in_memory, stored);
        });
    }

    #[test]
    fn concurrent_independent_preference_updates_and_events_are_strictly_ordered() {
        tauri::async_runtime::block_on(async {
            let state = Arc::new(PreferencesState::new(PreferencesV1::default()));
            let store = Arc::new(Mutex::new(PreferencesV1::default()));
            let last_emitted = Arc::new(Mutex::new(PreferencesV1::default()));

            let task_count = 10;
            let mut handles = Vec::new();

            for i in 0..task_count {
                let state_clone = Arc::clone(&state);
                let store_clone = Arc::clone(&store);
                let emitted_clone = Arc::clone(&last_emitted);
                handles.push(tauri::async_runtime::spawn(async move {
                    if i % 2 == 0 {
                        state_clone
                            .update_with_pipeline(
                                PreferencesUpdate {
                                    editor_text_size: Some(14 + (i as u32 % 8)),
                                    ..Default::default()
                                },
                                |cand| {
                                    *store_clone.lock().unwrap() = cand.clone();
                                    Ok(())
                                },
                                |cand| {
                                    *emitted_clone.lock().unwrap() = cand.clone();
                                },
                            )
                            .await
                            .unwrap();
                    } else {
                        state_clone
                            .update_with_pipeline(
                                PreferencesUpdate {
                                    show_word_count: Some(true),
                                    ..Default::default()
                                },
                                |cand| {
                                    *store_clone.lock().unwrap() = cand.clone();
                                    Ok(())
                                },
                                |cand| {
                                    *emitted_clone.lock().unwrap() = cand.clone();
                                },
                            )
                            .await
                            .unwrap();
                    }
                }));
            }

            for handle in handles {
                handle.await.unwrap();
            }

            let final_memory = state.get();
            let final_store = store.lock().unwrap().clone();
            let final_emitted = last_emitted.lock().unwrap().clone();

            // All three projections MUST strictly match under serialized execution:
            // 1. in-memory authority
            // 2. durable store persistence
            // 3. latest emitted live-sync event
            assert_eq!(final_memory, final_store);
            assert_eq!(final_memory, final_emitted);
            assert_eq!(final_memory.show_word_count, true);
        });
    }
}
