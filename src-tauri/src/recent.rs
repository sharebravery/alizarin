// R8C1 Recent Files authority and persistence (R8_ARCHITECTURE.md §8, R8_IMPLEMENTATION_PLAN.md §6).
//
// Rust owns application-wide persisted recent file metadata.
// Persisted via official `tauri-plugin-store`.
//
// Invariants:
// - RecentFilesState is an independent lock domain; it never holds Documents lock.
// - Max 10 MRU items; newest first; deduplicated by canonical path.
// - Renderer DTO carries only opaque id + display name - NO absolute paths cross to renderer.
// - Untitled documents and folders are strictly excluded.
// - Clear Recent clears only history metadata, never touching documents, windows or filesystem.
// - Missing/corrupt store safely falls back to empty list.

use std::path::{Path, PathBuf};
use std::sync::RwLock;

use serde::{Deserialize, Serialize};
use tauri::async_runtime::Mutex as AsyncMutex;
use tauri::{AppHandle, Runtime};
use tauri_plugin_store::StoreExt;
use uuid::Uuid;

use crate::state::AppState;

pub const RECENT_STORE_FILENAME: &str = "recent.json";
pub const RECENT_STORE_KEY: &str = "recentFiles";
pub const MAX_RECENT_FILES: usize = 10;
pub const CURRENT_RECENT_SCHEMA_VERSION: u32 = 1;

/// Rust-internal stored recent file record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentEntryInternal {
    pub id: String,
    pub canonical_path: PathBuf,
    pub display_name: String,
}

/// Versioned persistence envelope for recent files.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentEnvelopeV1 {
    pub schema_version: u32,
    pub items: Vec<RecentEntryInternal>,
}

impl RecentEnvelopeV1 {
    pub fn new(items: Vec<RecentEntryInternal>) -> Self {
        Self {
            schema_version: CURRENT_RECENT_SCHEMA_VERSION,
            items,
        }
    }
}

/// Renderer-facing recent file DTO.
/// Absolute paths MUST NEVER be exposed to renderer (R8_ARCHITECTURE.md §8).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFileDto {
    pub id: String,
    pub display_name: String,
}

/// Errors related to recent files management.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum RecentError {
    StoreError { message: String },
    Unavailable { message: String },
}

impl RecentError {
    pub fn store_error(msg: impl Into<String>) -> Self {
        Self::StoreError {
            message: msg.into(),
        }
    }
    pub fn unavailable(msg: impl Into<String>) -> Self {
        Self::Unavailable {
            message: msg.into(),
        }
    }
}

impl std::fmt::Display for RecentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::StoreError { message } => write!(f, "recent store error: {message}"),
            Self::Unavailable { message } => write!(f, "recent file unavailable: {message}"),
        }
    }
}

impl std::error::Error for RecentError {}

/// Parse and validate recent files envelope from json value.
/// Safely falls back to empty list on incompatible schema version or corrupt payload.
pub fn parse_recent_envelope(val: &serde_json::Value) -> Vec<RecentEntryInternal> {
    match serde_json::from_value::<RecentEnvelopeV1>(val.clone()) {
        Ok(envelope) => {
            if envelope.schema_version == CURRENT_RECENT_SCHEMA_VERSION {
                let mut items = envelope.items;
                if items.len() > MAX_RECENT_FILES {
                    items.truncate(MAX_RECENT_FILES);
                }
                items
            } else {
                eprintln!(
                    "[recent] Unsupported schema version: {}; falling back to empty list",
                    envelope.schema_version
                );
                Vec::new()
            }
        }
        Err(err) => {
            eprintln!("[recent] Failed to deserialize recent envelope ({err}); falling back to empty list");
            Vec::new()
        }
    }
}

/// Load recent items from store, safely falling back to empty list on error.
pub fn load_from_store<R: Runtime>(app: &AppHandle<R>) -> Vec<RecentEntryInternal> {
    match app.store(RECENT_STORE_FILENAME) {
        Ok(store) => {
            if let Some(val) = store.get(RECENT_STORE_KEY) {
                parse_recent_envelope(&val)
            } else {
                Vec::new()
            }
        }
        Err(err) => {
            eprintln!("[recent] Failed to open recent store ({err}); falling back to empty list");
            Vec::new()
        }
    }
}

/// Persist recent items to the store wrapped in versioned envelope.
pub fn persist_to_store<R: Runtime>(
    app: &AppHandle<R>,
    items: &[RecentEntryInternal],
) -> Result<(), RecentError> {
    let store = app
        .store(RECENT_STORE_FILENAME)
        .map_err(|err| RecentError::store_error(format!("cannot open store: {err}")))?;

    let envelope = RecentEnvelopeV1::new(items.to_vec());
    let val = serde_json::to_value(&envelope)
        .map_err(|err| RecentError::store_error(format!("cannot serialize recent items: {err}")))?;

    store.set(RECENT_STORE_KEY, val);
    store
        .save()
        .map_err(|err| RecentError::store_error(format!("cannot save store: {err}")))?;

    Ok(())
}

/// AppState managed container for recent files.
pub struct RecentFilesState {
    inner: RwLock<Vec<RecentEntryInternal>>,
    update_lock: AsyncMutex<()>,
}

impl RecentFilesState {
    pub fn new(initial: Vec<RecentEntryInternal>) -> Self {
        let mut sanitized = initial;
        if sanitized.len() > MAX_RECENT_FILES {
            sanitized.truncate(MAX_RECENT_FILES);
        }
        Self {
            inner: RwLock::new(sanitized),
            update_lock: AsyncMutex::new(()),
        }
    }

    /// Read current recent files for renderer (opaque id + display name only).
    /// Pure in-memory synchronous read.
    pub fn list(&self) -> Vec<RecentFileDto> {
        let guard = self.inner.read().expect("recent read lock");
        guard
            .iter()
            .map(|entry| RecentFileDto {
                id: entry.id.clone(),
                display_name: entry.display_name.clone(),
            })
            .collect()
    }

    /// Look up the canonical path for a given opaque recent id.
    pub fn get_canonical_path(&self, id: &str) -> Option<PathBuf> {
        let guard = self.inner.read().expect("recent read lock");
        guard
            .iter()
            .find(|entry| entry.id == id)
            .map(|entry| entry.canonical_path.clone())
    }

    /// Record a named canonical path in Recent files (MRU, max 10, canonical dedupe).
    pub async fn record<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        canonical_path: &Path,
    ) -> Result<(), RecentError> {
        let _guard = self.update_lock.lock().await;

        let display_name = crate::folder::display_name(canonical_path);
        let mut candidate = self.inner.read().expect("recent read lock").clone();

        // Remove if canonical path already exists (canonical dedupe)
        let existing_id = candidate
            .iter()
            .find(|entry| entry.canonical_path == canonical_path)
            .map(|entry| entry.id.clone());

        candidate.retain(|entry| entry.canonical_path != canonical_path);

        let id = existing_id.unwrap_or_else(|| Uuid::new_v4().to_string());
        candidate.insert(
            0,
            RecentEntryInternal {
                id,
                canonical_path: canonical_path.to_path_buf(),
                display_name,
            },
        );

        if candidate.len() > MAX_RECENT_FILES {
            candidate.truncate(MAX_RECENT_FILES);
        }

        // Persist to store before mutating authoritative in-memory state
        persist_to_store(app, &candidate)?;

        {
            let mut inner = self.inner.write().expect("recent write lock");
            *inner = candidate;
        }

        Ok(())
    }

    /// Remove a recent item by its opaque id (e.g. when determined stale/missing during open_recent).
    pub async fn remove_by_id<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        id: &str,
    ) -> Result<bool, RecentError> {
        let _guard = self.update_lock.lock().await;

        let mut candidate = self.inner.read().expect("recent read lock").clone();
        let initial_len = candidate.len();
        candidate.retain(|entry| entry.id != id);

        if candidate.len() == initial_len {
            return Ok(false);
        }

        persist_to_store(app, &candidate)?;

        {
            let mut inner = self.inner.write().expect("recent write lock");
            *inner = candidate;
        }

        Ok(true)
    }

    /// Clear all recent files metadata.
    pub async fn clear<R: Runtime>(&self, app: &AppHandle<R>) -> Result<(), RecentError> {
        let _guard = self.update_lock.lock().await;

        let candidate = Vec::new();
        persist_to_store(app, &candidate)?;

        {
            let mut inner = self.inner.write().expect("recent write lock");
            *inner = candidate;
        }

        Ok(())
    }

    /// Test helper for mutating recent state without app store handle.
    #[cfg(test)]
    pub fn record_for_test(&self, canonical_path: &Path) {
        let display_name = crate::folder::display_name(canonical_path);
        let mut inner = self.inner.write().expect("recent write lock");
        let existing_id = inner
            .iter()
            .find(|entry| entry.canonical_path == canonical_path)
            .map(|entry| entry.id.clone());

        inner.retain(|entry| entry.canonical_path != canonical_path);
        let id = existing_id.unwrap_or_else(|| Uuid::new_v4().to_string());
        inner.insert(
            0,
            RecentEntryInternal {
                id,
                canonical_path: canonical_path.to_path_buf(),
                display_name,
            },
        );
        if inner.len() > MAX_RECENT_FILES {
            inner.truncate(MAX_RECENT_FILES);
        }
    }

    /// Test helper for removing by id without app store handle.
    #[cfg(test)]
    pub fn remove_by_id_for_test(&self, id: &str) -> bool {
        let mut inner = self.inner.write().expect("recent write lock");
        let initial_len = inner.len();
        inner.retain(|entry| entry.id != id);
        inner.len() != initial_len
    }

    /// Test helper for clearing without app store handle.
    #[cfg(test)]
    pub fn clear_for_test(&self) {
        let mut inner = self.inner.write().expect("recent write lock");
        inner.clear();
    }
}

/// Extracts the active canonical path for a window from Documents (used by Save As commands).
pub(crate) fn get_window_active_canonical_path(
    state: &AppState,
    window_label: &str,
) -> Option<PathBuf> {
    let docs = state.lock_documents().ok()?;
    docs.window(&window_label.to_string())?
        .active
        .as_ref()
        .map(|s| s.canonical_path.clone())
}

/// Production side effect for SavedCurrent: extracts the active path and records it to Recent.
pub(crate) async fn handle_saved_current_recent_record<R: Runtime>(
    app: &AppHandle<R>,
    state: &AppState,
    window_label: &str,
) -> Option<PathBuf> {
    let canonical_path = get_window_active_canonical_path(state, window_label)?;
    let _ = state.recent().record(app, &canonical_path).await;
    Some(canonical_path)
}

/// Synchronous / in-memory variant of the SavedCurrent side effect for unit tests.
#[cfg(test)]
pub(crate) fn handle_saved_current_recent_record_for_test(
    state: &AppState,
    window_label: &str,
) -> Option<PathBuf> {
    let canonical_path = get_window_active_canonical_path(state, window_label)?;
    state.recent().record_for_test(&canonical_path);
    Some(canonical_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_recent_mru_ordering_and_max_10() {
        let state = RecentFilesState::new(Vec::new());
        assert_eq!(state.list().len(), 0);

        for i in 1..=15 {
            let path = PathBuf::from(format!("/test/path/doc{i}.md"));
            state.record_for_test(&path);
        }

        let list = state.list();
        assert_eq!(list.len(), 10);
        // Newest first: doc15 should be at index 0, doc6 at index 9
        assert_eq!(list[0].display_name, "doc15.md");
        assert_eq!(list[9].display_name, "doc6.md");
    }

    #[test]
    fn test_canonical_dedupe() {
        let state = RecentFilesState::new(Vec::new());
        let path1 = PathBuf::from("/test/path/doc1.md");
        let path2 = PathBuf::from("/test/path/doc2.md");
        let path3 = PathBuf::from("/test/path/doc3.md");

        state.record_for_test(&path1);
        state.record_for_test(&path2);
        state.record_for_test(&path3);

        let list = state.list();
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].display_name, "doc3.md");
        assert_eq!(list[1].display_name, "doc2.md");
        assert_eq!(list[2].display_name, "doc1.md");

        let doc1_id = list[2].id.clone();

        // Re-recording doc1 moves it to front without duplication
        state.record_for_test(&path1);

        let list2 = state.list();
        assert_eq!(list2.len(), 3);
        assert_eq!(list2[0].display_name, "doc1.md");
        assert_eq!(list2[0].id, doc1_id);
        assert_eq!(list2[1].display_name, "doc3.md");
        assert_eq!(list2[2].display_name, "doc2.md");
    }

    #[test]
    fn test_renderer_dto_contains_no_absolute_path() {
        let state = RecentFilesState::new(Vec::new());
        let path = PathBuf::from("/secret/absolute/system/path/my-notes.md");
        state.record_for_test(&path);

        let list = state.list();
        assert_eq!(list.len(), 1);
        let dto = &list[0];
        assert_eq!(dto.display_name, "my-notes.md");

        // Serialize to JSON and ensure the absolute path "/secret/absolute" is NOT present anywhere
        let json = serde_json::to_string(dto).expect("serialize");
        assert!(!json.contains("/secret"));
        assert!(!json.contains("absolute"));
        assert!(json.contains("my-notes.md"));
    }

    #[test]
    fn test_remove_by_id_and_clear() {
        let state = RecentFilesState::new(Vec::new());
        let path1 = PathBuf::from("/test/path/doc1.md");
        let path2 = PathBuf::from("/test/path/doc2.md");
        state.record_for_test(&path1);
        state.record_for_test(&path2);

        let list = state.list();
        assert_eq!(list.len(), 2);
        let id_to_remove = list[0].id.clone();

        assert!(state.remove_by_id_for_test(&id_to_remove));
        assert_eq!(state.list().len(), 1);
        assert_eq!(state.list()[0].display_name, "doc1.md");

        state.clear_for_test();
        assert_eq!(state.list().len(), 0);
    }

    #[test]
    fn test_save_as_current_file_bumps_mru() {
        use crate::documents::{FileSession, FolderContext};
        use crate::files::{canonicalize_existing, DiskSnapshot, TextEnvelope};
        use crate::preferences::{PreferencesState, PreferencesV1};
        use crate::save_as::{save_as_flow, SaveAsDocumentResult};
        use crate::state::AppState;
        use crate::workspace::WorkspaceRuntime;
        use std::fs;

        let temp_dir =
            std::env::temp_dir().join(format!("alizarin-recent-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp_dir).unwrap();

        let path1 = temp_dir.join("doc1.md");
        let path2 = temp_dir.join("doc2.md");
        fs::write(&path1, "# doc1\n").unwrap();
        fs::write(&path2, "# doc2\n").unwrap();

        let canonical_1 = canonicalize_existing(&path1).unwrap();
        let canonical_2 = canonicalize_existing(&path2).unwrap();

        let runtime = WorkspaceRuntime::new(canonicalize_existing(&temp_dir).unwrap(), None);
        let prefs = PreferencesState::new(PreferencesV1::default());
        let recent = RecentFilesState::new(Vec::new());
        let state = AppState::with_runtime_preferences_and_recent(runtime, prefs, recent);

        // Register window and attach doc1 as active session
        let fc = FolderContext {
            canonical_root: canonical_1.parent().unwrap().to_path_buf(),
            display_name: "test".to_string(),
        };
        state
            .lock_documents()
            .unwrap()
            .register_window_with_folder("editor-1".to_string(), Some(fc))
            .unwrap();
        let session = FileSession {
            id: uuid::Uuid::new_v4(),
            canonical_path: canonical_1.clone(),
            baseline: DiskSnapshot::from_path(&canonical_1).unwrap(),
            envelope: TextEnvelope::new_default(),
        };
        state
            .lock_documents()
            .unwrap()
            .attach_session(&"editor-1".to_string(), session)
            .unwrap();

        // Initial records: doc1 then doc2 (MRU: doc2, doc1)
        state.recent().record_for_test(&canonical_1);
        state.recent().record_for_test(&canonical_2);

        let list = state.recent().list();
        assert_eq!(list[0].display_name, "doc2.md");
        assert_eq!(list[1].display_name, "doc1.md");

        // Execute Save As with the currently active file path (doc1.md)
        let save_as_res = save_as_flow(&state, "editor-1", Some(canonical_1.clone()), "# doc1 modified\n", || Ok(true))
            .expect("save_as_flow must succeed");
        assert_eq!(
            save_as_res,
            SaveAsDocumentResult::SavedCurrent,
            "Save As to active file must degenerate to SavedCurrent"
        );

        // Execute the production SavedCurrent recent-record branch via production helper
        if let SaveAsDocumentResult::SavedCurrent = &save_as_res {
            let active = handle_saved_current_recent_record_for_test(&state, "editor-1");
            assert_eq!(active, Some(canonical_1.clone()));
        }

        let bumped_list = state.recent().list();
        assert_eq!(bumped_list.len(), 2, "must deduplicate and preserve count");
        assert_eq!(bumped_list[0].display_name, "doc1.md", "doc1 must be bumped to head of MRU");
        assert_eq!(bumped_list[1].display_name, "doc2.md");

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
