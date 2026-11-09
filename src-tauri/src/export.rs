// Alizarin - Ephemeral HTML Export Core (R8D1)
//
// Translates logical editor Markdown into neutral, standalone HTML and saves
// it atomically to user-selected path via native Save dialog.
//
// Invariants (R8_ARCHITECTURE_RECONCILIATION §R8D):
// - Ephemeral output only: never mutates `Documents`, `FileSession`, active identity,
//   dirty state, recent items, or recovery lineage.
// - Atomic file write via `crate::files::atomic_write`.
// - User cancel or write failure leaves active document state untouched.

use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};

use crate::files::atomic_write;
use crate::state::AppState;

/// Result of an HTML export operation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ExportHtmlResult {
    Exported,
    Canceled,
}

/// Typed error for HTML export operations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ExportHtmlError {
    WriteFailed { message: String },
    DialogFailed { message: String },
}

impl std::fmt::Display for ExportHtmlError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::WriteFailed { message } => write!(f, "write failed: {message}"),
            Self::DialogFailed { message } => write!(f, "dialog failed: {message}"),
        }
    }
}

impl std::error::Error for ExportHtmlError {}

/// Compute the default filename for the HTML export dialog.
/// If active document is `notes.md`, returns `notes.html`.
/// If untitled or extensionless, appends `.html`.
pub fn export_default_file_name(state: &AppState, caller: &str) -> String {
    let docs = match state.lock_documents() {
        Ok(d) => d,
        Err(_) => return "Untitled.html".to_string(),
    };

    let session_filename = docs
        .window(&caller.to_string())
        .and_then(|w| w.active.as_ref())
        .and_then(|s| s.canonical_path.file_name())
        .map(|name| name.to_string_lossy().into_owned());

    match session_filename {
        Some(name) => {
            let path = Path::new(&name);
            let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Untitled");
            format!("{stem}.html")
        }
        None => "Untitled.html".to_string(),
    }
}

fn canonicalize_export_target(path: &Path) -> Result<PathBuf, String> {
    if path.exists() {
        crate::files::canonicalize_existing(path).map_err(|e| e.to_string())
    } else {
        let parent = path
            .parent()
            .ok_or_else(|| "target path has no parent directory".to_string())?;
        let canonical_parent =
            crate::files::canonicalize_existing(parent).map_err(|e| e.to_string())?;
        let filename = path
            .file_name()
            .ok_or_else(|| "target path has no filename".to_string())?;
        Ok(canonical_parent.join(filename))
    }
}

/// Core HTML export logic decoupled from native UI dialog.
/// Writes HTML bytes atomically to the target path if selected.
pub fn export_html_core(
    state: &AppState,
    picked: Option<PathBuf>,
    html_content: &str,
) -> Result<ExportHtmlResult, ExportHtmlError> {
    let target = match picked {
        Some(path) => path,
        None => return Ok(ExportHtmlResult::Canceled),
    };

    let canonical_target =
        canonicalize_export_target(&target).map_err(|e| ExportHtmlError::WriteFailed {
            message: format!("failed to resolve export target path: {e}"),
        })?;

    // 1. Path lane acquisition for file I/O serialization
    let lane_guard = state.path_lanes().acquire(&canonical_target);
    let _lane_lock = lane_guard.lock();

    // 2. Reject if target is currently an active FileSession or owned path in Documents
    {
        let docs = state.lock_documents().map_err(|_| ExportHtmlError::WriteFailed {
            message: "documents lock poisoned".to_string(),
        })?;
        if docs.owner_of(&canonical_target).is_some()
            || docs.pending_op_targeting(&canonical_target).is_some()
        {
            return Err(ExportHtmlError::WriteFailed {
                message: "cannot export HTML over an active document file".to_string(),
            });
        }
    }

    // 3. Atomic file write
    atomic_write(&canonical_target, html_content.as_bytes()).map_err(|e| {
        ExportHtmlError::WriteFailed {
            message: e.to_string(),
        }
    })?;

    Ok(ExportHtmlResult::Exported)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};
    use crate::documents::FileSession;
    use crate::files::{canonicalize_existing, DiskSnapshot, TextEnvelope};
    use uuid::Uuid;

    fn test_dir(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "alizarin-export-test-{name}-{}",
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test dir");
        dir
    }

    #[test]
    fn default_filename_uses_active_document_stem() {
        let state = AppState::new();
        state
            .lock_documents()
            .unwrap()
            .register_window("editor-1".to_string())
            .unwrap();

        let dir = test_dir("default-stem");
        let file_path = dir.join("my-article.markdown");
        fs::write(&file_path, "# Test").unwrap();
        let canonical = canonicalize_existing(&file_path).unwrap();

        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical,
            baseline: DiskSnapshot {
                exists: true,
                size: Some(6),
                modified: None,
                raw_fingerprint: None,
            },
            envelope: TextEnvelope::new_default(),
        };

        state
            .lock_documents()
            .unwrap()
            .attach_session(&"editor-1".to_string(), session)
            .unwrap();

        let default_name = export_default_file_name(&state, "editor-1");
        assert_eq!(default_name, "my-article.html");
    }

    #[test]
    fn default_filename_falls_back_to_untitled_when_no_session() {
        let state = AppState::new();
        state
            .lock_documents()
            .unwrap()
            .register_window("editor-1".to_string())
            .unwrap();

        let default_name = export_default_file_name(&state, "editor-1");
        assert_eq!(default_name, "Untitled.html");
    }

    #[test]
    fn export_html_core_canceled_returns_canceled_without_io() {
        let state = AppState::new();
        let result = export_html_core(&state, None, "<html>hello</html>").expect("core run");
        assert_eq!(result, ExportHtmlResult::Canceled);
    }

    #[test]
    fn export_html_core_writes_atomically_and_preserves_content() {
        let state = AppState::new();
        let dir = test_dir("atomic-write");
        let target = dir.join("exported.html");
        let html = "<!DOCTYPE html><html><body><h1>Hello</h1></body></html>";

        let result = export_html_core(&state, Some(target.clone()), html).expect("export success");
        assert_eq!(result, ExportHtmlResult::Exported);

        let written = fs::read_to_string(&target).expect("read written file");
        assert_eq!(written, html);
    }

    #[test]
    fn export_html_core_returns_typed_failure_for_unwritable_path() {
        let state = AppState::new();
        let dir = test_dir("unwritable");
        // Pointing into a non-existent parent directory will fail atomic_write
        let target = dir.join("non_existent_subdir").join("export.html");

        let err = export_html_core(&state, Some(target), "content").unwrap_err();
        match err {
            ExportHtmlError::WriteFailed { .. } => {}
            other => panic!("expected WriteFailed, got: {:?}", other),
        }
    }

    #[test]
    fn export_html_core_rejects_active_document_path() {
        let state = AppState::new();
        let dir = test_dir("active-doc-guard");
        let doc_file = dir.join("active.md");
        fs::write(&doc_file, "# Active Doc").unwrap();
        let canonical = canonicalize_existing(&doc_file).unwrap();

        state
            .lock_documents()
            .unwrap()
            .register_window("editor-1".to_string())
            .unwrap();

        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical.clone(),
            baseline: DiskSnapshot {
                exists: true,
                size: Some(12),
                modified: None,
                raw_fingerprint: None,
            },
            envelope: TextEnvelope::new_default(),
        };

        state
            .lock_documents()
            .unwrap()
            .attach_session(&"editor-1".to_string(), session)
            .unwrap();

        let err = export_html_core(&state, Some(canonical), "<html>hacked</html>").unwrap_err();
        assert!(matches!(err, ExportHtmlError::WriteFailed { .. }));
        assert_eq!(fs::read_to_string(&doc_file).unwrap(), "# Active Doc");
    }

    #[cfg(unix)]
    #[test]
    fn export_html_core_rejects_symlink_pointing_to_active_document() {
        use std::os::unix::fs::symlink;
        let state = AppState::new();
        let dir = test_dir("active-symlink-guard");
        let doc_file = dir.join("active.md");
        fs::write(&doc_file, "# Active Doc").unwrap();
        let canonical = canonicalize_existing(&doc_file).unwrap();

        state
            .lock_documents()
            .unwrap()
            .register_window("editor-1".to_string())
            .unwrap();

        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical.clone(),
            baseline: DiskSnapshot {
                exists: true,
                size: Some(12),
                modified: None,
                raw_fingerprint: None,
            },
            envelope: TextEnvelope::new_default(),
        };

        state
            .lock_documents()
            .unwrap()
            .attach_session(&"editor-1".to_string(), session)
            .unwrap();

        // Create symlink pointing to active.md
        let symlink_file = dir.join("alias.html");
        symlink(&doc_file, &symlink_file).unwrap();

        // Attempt export through the symlink path
        let err = export_html_core(&state, Some(symlink_file), "<html>hacked</html>").unwrap_err();
        assert!(matches!(err, ExportHtmlError::WriteFailed { .. }));
        assert_eq!(fs::read_to_string(&doc_file).unwrap(), "# Active Doc");
    }
}
