// R8A1 Workspace Runtime authority (R8_ARCHITECTURE.md §3, R8_IMPLEMENTATION_PLAN.md §4).
//
// WorkspaceRuntime stores the current process's immutable `effective_root`.
// Resolved once at startup.
//
// Invariants:
// - WorkspaceRuntime is routing configuration only; never document/session authority.
// - Resolves default system Documents/Alizarin directory or configured directory.
// - If configured directory is unavailable/inaccessible, safely falls back to default
//   workspace directory and records a typed `WorkspaceFallbackNotice`.
// - `effective_root` is strictly immutable during the process lifetime.
// - Changing preferences `workspace_folder` during the current process NEVER mutates
//   `effective_root`.
// - Single directory resolver shared across quiet materialization, bootstrap, and routing.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use crate::files::canonicalize_existing;

#[cfg(feature = "e2e")]
static E2E_WORKSPACE_ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Notice emitted when a configured workspace folder cannot be used and
/// the runtime safely fell back to the default workspace directory.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFallbackNotice {
    pub configured_path: String,
    pub reason: String,
}

/// Renderer-facing projection snapshot of the workspace runtime.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRuntimeSnapshot {
    pub effective_root: String,
    pub fallback_notice: Option<WorkspaceFallbackNotice>,
}

/// Errors occurring during workspace directory resolution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum WorkspaceError {
    DirectoryCreationFailed { message: String },
    ResolutionFailed { message: String },
}

impl WorkspaceError {
    pub fn creation_failed(msg: impl Into<String>) -> Self {
        Self::DirectoryCreationFailed {
            message: msg.into(),
        }
    }
    pub fn resolution_failed(msg: impl Into<String>) -> Self {
        Self::ResolutionFailed {
            message: msg.into(),
        }
    }
}

impl std::fmt::Display for WorkspaceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::DirectoryCreationFailed { message } => {
                write!(f, "cannot create workspace directory: {message}")
            }
            Self::ResolutionFailed { message } => {
                write!(f, "cannot resolve workspace directory: {message}")
            }
        }
    }
}

impl std::error::Error for WorkspaceError {}

/// Immutable current-process workspace runtime state.
#[derive(Debug, Clone)]
pub struct WorkspaceRuntime {
    effective_root: PathBuf,
    fallback_notice: Option<WorkspaceFallbackNotice>,
}

impl WorkspaceRuntime {
    pub fn new(effective_root: PathBuf, fallback_notice: Option<WorkspaceFallbackNotice>) -> Self {
        Self {
            effective_root,
            fallback_notice,
        }
    }

    /// Read the immutable effective root path.
    pub fn effective_root(&self) -> &Path {
        &self.effective_root
    }

    /// Read fallback notice if a fallback occurred during startup.
    pub fn fallback_notice(&self) -> Option<&WorkspaceFallbackNotice> {
        self.fallback_notice.as_ref()
    }

    /// Create snapshot projection for renderer.
    pub fn snapshot(&self) -> WorkspaceRuntimeSnapshot {
        WorkspaceRuntimeSnapshot {
            effective_root: self.effective_root.to_string_lossy().to_string(),
            fallback_notice: self.fallback_notice.clone(),
        }
    }

    /// Default test workspace constructor.
    pub fn default_for_test() -> Self {
        let temp_dir = std::env::temp_dir().join("alizarin-test-workspace");
        let _ = std::fs::create_dir_all(&temp_dir);
        let canonical = canonicalize_existing(&temp_dir).unwrap_or(temp_dir);
        Self {
            effective_root: canonical,
            fallback_notice: None,
        }
    }

    /// Construct a default Workspace `FolderContext` for this `WorkspaceRuntime`.
    pub fn create_folder_context(&self) -> crate::documents::FolderContext {
        let canonical_root = self.effective_root.clone();
        let display_name = crate::folder::display_name(&canonical_root);
        crate::documents::FolderContext {
            canonical_root,
            display_name,
        }
    }
}

/// Resolve the default workspace root directory (`~/Documents/Alizarin`).
/// Under `e2e` feature, uses a process-scoped temp root to prevent polluting `~/Documents/Alizarin`.
#[cfg(feature = "e2e")]
pub fn resolve_default_workspace_dir<R: Runtime>(
    _app: &AppHandle<R>,
) -> Result<PathBuf, WorkspaceError> {
    let root = E2E_WORKSPACE_ROOT.get_or_init(|| {
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("alizarin-e2e-workspace-{pid}"));
        let _ = std::fs::create_dir_all(&dir);
        dir
    });
    resolve_default_workspace_dir_at(root)
}

/// Resolve the default workspace root directory using Tauri's official Path API.
#[cfg(all(not(feature = "e2e"), not(target_os = "linux")))]
pub fn resolve_default_workspace_dir<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<PathBuf, WorkspaceError> {
    let documents = app.path().document_dir().map_err(|err| {
        WorkspaceError::resolution_failed(format!("cannot resolve document directory: {err}"))
    });
    resolve_documents_or_home_workspace(documents, || {
        app.path().home_dir().map_err(|err| {
            WorkspaceError::resolution_failed(format!("cannot resolve home directory: {err}"))
        })
    })
}

#[cfg(any(test, all(not(feature = "e2e"), not(target_os = "linux"))))]
fn resolve_documents_or_home_workspace(
    documents: Result<PathBuf, WorkspaceError>,
    home: impl FnOnce() -> Result<PathBuf, WorkspaceError>,
) -> Result<PathBuf, WorkspaceError> {
    let resolve = |directory: PathBuf| {
        if !directory.is_absolute() {
            return Err(WorkspaceError::resolution_failed(format!(
                "system directory is not absolute: {}",
                directory.display()
            )));
        }
        resolve_default_workspace_dir_at(&directory)
    };
    let documents_error = match documents.and_then(resolve) {
        Ok(root) => return Ok(root),
        Err(error) => error,
    };

    home().and_then(resolve).map_err(|home_error| {
        WorkspaceError::resolution_failed(format!(
            "Documents/Alizarin is unavailable ({documents_error}). Home/Alizarin is unavailable ({home_error})."
        ))
    })
}

#[cfg(all(not(feature = "e2e"), target_os = "linux"))]
pub fn resolve_default_workspace_dir<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<PathBuf, WorkspaceError> {
    let documents = app.path().document_dir().ok();
    let home = app.path().home_dir().ok();
    resolve_linux_default_workspace(documents.as_deref(), home.as_deref())
}

#[cfg(all(target_os = "linux", any(not(feature = "e2e"), test)))]
fn resolve_linux_default_workspace(
    documents: Option<&Path>,
    home: Option<&Path>,
) -> Result<PathBuf, WorkspaceError> {
    let conventional_documents = home.map(|path| path.join("Documents"));
    let documents = documents
        .filter(|path| path.is_absolute())
        .or_else(|| conventional_documents.as_deref().filter(|path| path.is_dir()));
    let mut documents_error = None;
    if let Some(path) = documents {
        match resolve_writable_workspace_under(path) {
            Ok(root) => return Ok(root),
            Err(error) => documents_error = Some(error),
        }
    }
    let home = home.filter(|path| path.is_absolute()).ok_or_else(|| {
        documents_error.unwrap_or_else(|| {
            WorkspaceError::resolution_failed("cannot resolve home directory")
        })
    })?;
    resolve_writable_workspace_under(home)
}

#[cfg(all(target_os = "linux", any(not(feature = "e2e"), test)))]
fn resolve_writable_workspace_under(base: &Path) -> Result<PathBuf, WorkspaceError> {
    let root = resolve_default_workspace_dir_at(base)?;
    if linux_workspace_is_accessible(&root) {
        Ok(root)
    } else {
        Err(WorkspaceError::resolution_failed(format!(
            "workspace directory is inaccessible or not writable: {}",
            root.display()
        )))
    }
}

#[cfg(target_os = "linux")]
fn linux_workspace_is_accessible(path: &Path) -> bool {
    use rustix::fs::{accessat, Access, AtFlags, CWD};
    accessat(
        CWD,
        path,
        Access::READ_OK | Access::WRITE_OK | Access::EXEC_OK,
        AtFlags::EACCESS,
    )
    .is_ok()
}

/// Core directory creation and canonicalization given a base documents directory.
pub fn resolve_default_workspace_dir_at(base_dir: &Path) -> Result<PathBuf, WorkspaceError> {
    let target_dir = base_dir.join("Alizarin");
    std::fs::create_dir_all(&target_dir).map_err(|err| {
        WorkspaceError::creation_failed(format!("cannot create default workspace directory: {err}"))
    })?;
    canonicalize_existing(&target_dir).map_err(|err| {
        WorkspaceError::resolution_failed(format!(
            "cannot canonicalize default workspace directory: {err}"
        ))
    })
}

/// Startup resolution algorithm:
/// If `configured_folder` is set and valid/accessible, canonicalize and use it as `effective_root`.
/// Otherwise (or if configured path is missing/inaccessible), fall back to default workspace directory.
pub fn resolve_workspace_runtime<R: Runtime>(
    app: &AppHandle<R>,
    configured_folder: Option<&Path>,
) -> Result<WorkspaceRuntime, WorkspaceError> {
    resolve_workspace(configured_folder, || resolve_default_workspace_dir(app))
}

/// Pure filesystem startup resolution given base documents dir (for testing).
pub fn resolve_workspace_runtime_at(
    base_documents_dir: &Path,
    configured_folder: Option<&Path>,
) -> Result<WorkspaceRuntime, WorkspaceError> {
    resolve_workspace(configured_folder, || {
        resolve_default_workspace_dir_at(base_documents_dir)
    })
}

fn resolve_workspace(
    configured_folder: Option<&Path>,
    default_root: impl FnOnce() -> Result<PathBuf, WorkspaceError>,
) -> Result<WorkspaceRuntime, WorkspaceError> {
    if let Some(configured_path) = configured_folder {
        if configured_path.is_dir() {
            if let Ok(canonical) = canonicalize_existing(configured_path) {
                #[cfg(not(target_os = "linux"))]
                return Ok(WorkspaceRuntime::new(canonical, None));
                #[cfg(target_os = "linux")]
                if linux_workspace_is_accessible(&canonical) {
                    return Ok(WorkspaceRuntime::new(canonical, None));
                }
            }
        }
        // Configured directory unavailable: fall back to default workspace with notice
        let notice = WorkspaceFallbackNotice {
            configured_path: configured_path.to_string_lossy().to_string(),
            reason: "Configured workspace directory is unavailable, using default workspace."
                .to_string(),
        };
        return Ok(WorkspaceRuntime::new(default_root()?, Some(notice)));
    }

    Ok(WorkspaceRuntime::new(default_root()?, None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_default_uses_documents_when_available_and_home_when_missing() {
        let home = std::env::temp_dir().join(format!("alizarin-home-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&home).unwrap();
        let home = canonicalize_existing(&home).unwrap();
        assert_eq!(
            resolve_linux_default_workspace(None, Some(&home)).unwrap(),
            home.join("Alizarin")
        );
        assert!(!home.join("Documents").exists());
        let documents = home.join("文档");
        assert_eq!(
            resolve_linux_default_workspace(Some(&documents), Some(&home)).unwrap(),
            documents.join("Alizarin")
        );
        std::fs::rename(&documents, home.join("Documents")).unwrap();
        assert_eq!(
            resolve_linux_default_workspace(None, Some(&home)).unwrap(),
            home.join("Documents/Alizarin")
        );
        std::fs::remove_dir_all(&home).unwrap();
    }

    fn test_home() -> PathBuf {
        let home = std::env::temp_dir().join(format!("alizarin-home-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&home).unwrap();
        canonicalize_existing(&home).unwrap()
    }

    #[test]
    fn default_workspace_prefers_documents_without_resolving_home() {
        let home = test_home();
        let documents = home.join("Documents");
        std::fs::create_dir(&documents).unwrap();
        let root = resolve_documents_or_home_workspace(Ok(documents.clone()), || {
            panic!("home must not be resolved when Documents is usable")
        })
        .unwrap();

        assert_eq!(root, documents.join("Alizarin"));
        assert!(root.is_dir());
        assert!(!home.join("Alizarin").exists());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn default_workspace_falls_back_without_replacing_an_existing_file() {
        let home = test_home();
        let documents = home.join("Documents");
        std::fs::create_dir(&documents).unwrap();
        let collision = documents.join("Alizarin");
        std::fs::write(&collision, b"existing file").unwrap();
        let root = resolve_documents_or_home_workspace(Ok(documents), || Ok(home.clone())).unwrap();

        assert_eq!(root, home.join("Alizarin"));
        assert!(root.is_dir());
        assert_eq!(std::fs::read(collision).unwrap(), b"existing file");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn default_workspace_falls_back_when_documents_lookup_fails() {
        let home = test_home();
        let documents = Err(WorkspaceError::resolution_failed(
            "no system document directory",
        ));
        let root = resolve_documents_or_home_workspace(documents, || Ok(home.clone())).unwrap();

        assert_eq!(root, home.join("Alizarin"));
        assert!(root.is_dir());
        assert!(!home.join("Documents").exists());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn default_workspace_reports_when_no_candidate_can_be_used() {
        let home = test_home();
        let documents = home.join("Documents");
        std::fs::create_dir(&documents).unwrap();
        let documents_file = documents.join("Alizarin");
        let home_file = home.join("Alizarin");
        std::fs::write(&documents_file, b"documents file").unwrap();
        std::fs::write(&home_file, b"home file").unwrap();

        let error = resolve_documents_or_home_workspace(Ok(documents), || Ok(home.clone()))
            .unwrap_err()
            .to_string();
        assert!(error.contains("Documents/Alizarin is unavailable"));
        assert!(error.contains("Home/Alizarin is unavailable"));
        assert_eq!(std::fs::read(documents_file).unwrap(), b"documents file");
        assert_eq!(std::fs::read(home_file).unwrap(), b"home file");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn resolve_default_workspace_at_path() {
        let temp_dir =
            std::env::temp_dir().join(format!("alizarin-test-ws-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_dir);

        let ws = resolve_workspace_runtime_at(&temp_dir, None).expect("resolve default");
        assert!(ws.fallback_notice().is_none());
        assert!(ws.effective_root().ends_with("Alizarin"));
        assert!(ws.effective_root().is_dir());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn resolve_valid_configured_workspace() {
        let temp_base =
            std::env::temp_dir().join(format!("alizarin-test-base-{}", uuid::Uuid::new_v4()));
        let custom_dir =
            std::env::temp_dir().join(format!("alizarin-custom-ws-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_base);
        let _ = std::fs::create_dir_all(&custom_dir);

        let canonical_custom = canonicalize_existing(&custom_dir).expect("canonicalize custom");

        let ws =
            resolve_workspace_runtime_at(&temp_base, Some(&custom_dir)).expect("resolve custom");
        assert!(ws.fallback_notice().is_none());
        assert_eq!(ws.effective_root(), canonical_custom);

        let _ = std::fs::remove_dir_all(&temp_base);
        let _ = std::fs::remove_dir_all(&custom_dir);
    }

    #[test]
    fn fallback_when_configured_workspace_missing() {
        let temp_base =
            std::env::temp_dir().join(format!("alizarin-test-base-{}", uuid::Uuid::new_v4()));
        let non_existent =
            std::env::temp_dir().join(format!("alizarin-missing-ws-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_base);

        let ws = resolve_workspace_runtime_at(&temp_base, Some(&non_existent))
            .expect("resolve fallback");
        assert!(ws.fallback_notice().is_some());
        let notice = ws.fallback_notice().unwrap();
        assert_eq!(
            notice.configured_path,
            non_existent.to_string_lossy().to_string()
        );
        assert!(ws.effective_root().ends_with("Alizarin"));
        assert!(ws.effective_root().is_dir());

        let _ = std::fs::remove_dir_all(&temp_base);
    }

    #[test]
    fn snapshot_matches_runtime() {
        let temp_dir =
            std::env::temp_dir().join(format!("alizarin-test-snap-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_dir);

        let ws = resolve_workspace_runtime_at(&temp_dir, None).expect("resolve default");
        let snapshot = ws.snapshot();
        assert_eq!(
            snapshot.effective_root,
            ws.effective_root().to_string_lossy().to_string()
        );
        assert!(snapshot.fallback_notice.is_none());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn modifying_preferences_workspace_folder_leaves_effective_root_unchanged() {
        tauri::async_runtime::block_on(async {
            use crate::preferences::{PreferencesState, PreferencesV1};

            let temp_base =
                std::env::temp_dir().join(format!("alizarin-test-base-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&temp_base);

            // Process 1 startup: resolves initial default effective root
            let initial_prefs = PreferencesV1::default();
            let ws =
                resolve_workspace_runtime_at(&temp_base, initial_prefs.workspace_folder.as_deref())
                    .expect("resolve initial");
            let effective_root_1 = ws.effective_root().to_path_buf();

            let prefs_state = PreferencesState::new(initial_prefs);

            // Modify preferences workspace_folder (simulating privileged folder picker during runtime)
            let custom_dir = std::env::temp_dir()
                .join(format!("alizarin-next-launch-ws-{}", uuid::Uuid::new_v4()));
            let _ = std::fs::create_dir_all(&custom_dir);

            let updated_prefs = prefs_state
                .set_workspace_folder_with_persister(Some(custom_dir.clone()), |_cand| Ok(()))
                .await
                .expect("set workspace folder");

            // Current runtime effective root is IMMUTABLE: remains effective_root_1
            assert_eq!(ws.effective_root(), effective_root_1);
            assert_ne!(ws.effective_root(), custom_dir);

            // Process 2 (next launch) startup: resolves with new persisted workspace_folder
            let canonical_custom = canonicalize_existing(&custom_dir).expect("canonicalize custom");
            let ws_next_launch =
                resolve_workspace_runtime_at(&temp_base, updated_prefs.workspace_folder.as_deref())
                    .expect("resolve next launch");
            assert_eq!(ws_next_launch.effective_root(), canonical_custom);

            let _ = std::fs::remove_dir_all(&temp_base);
            let _ = std::fs::remove_dir_all(&custom_dir);
        });
    }

    #[test]
    fn create_folder_context_derives_correct_root_and_display_name() {
        let temp_dir =
            std::env::temp_dir().join(format!("alizarin-test-fc-{}", uuid::Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&temp_dir);
        let canonical = canonicalize_existing(&temp_dir).expect("canonicalize");

        let runtime = WorkspaceRuntime::new(canonical.clone(), None);
        let folder_context = runtime.create_folder_context();

        assert_eq!(folder_context.canonical_root, canonical);
        assert_eq!(
            folder_context.display_name,
            crate::folder::display_name(&canonical)
        );

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
