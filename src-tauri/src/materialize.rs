// R6.5B1 Default workspace first-edit materialization (R6_5_QUIET_PERSISTENCE.md §5-8).
//
// This module implements the Rust core for materializing a pristine Untitled
// document into a safe Markdown file in the default workspace on first real
// edit:
//
// ```text
// short Documents lock
// → validate caller exists
// → require caller has no active FileSession
// → capture caller epoch
// → release Documents
//
// resolve/create/canonicalize default workspace root
// → acquire canonical-parent resolution lane
// → choose first available Untitled N.md using create_new/no-clobber semantics
// → encode Markdown with TextEnvelope::new_default()
// → write all bytes + sync file
// → canonicalize created file
// → verify final canonical parent is default workspace root
// → acquire final file PathLane
// → construct baseline DiskSnapshot outside Documents lock
//
// short Documents lock while final lane held
// → revalidate same caller epoch
// → require active FileSession is still None
// → require final canonical path not owned by another Alizarin window
// → attach_session
// → increment window epoch
// → release Documents
//
// return sessionId + displayPath
// ```
//
// Safety rules:
// - Never hold `Documents` across filesystem I/O or lane waits;
// - Final file identity is canonical existing path;
// - `path_owners` remains the only reverse ownership map;
// - No new session registry or Markdown store in Rust state;
// - Materialization never overwrites an existing file;
// - Once `create_new` succeeds, do not perform unconditional path-based
//   deletion on later failure (a path could have been replaced externally);
// - If post-write caller/epoch revalidation is stale, return `superseded` and
//   do NOT delete the created file (orphan draft is safer than data loss).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::MutexGuard;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

use crate::documents::{Documents, FileSession};
use crate::files::{canonicalize_existing, DiskSnapshot, TextEnvelope};
use crate::state::AppState;

/// Typed outcome of `materialize_untitled` (R6_5_QUIET_PERSISTENCE.md §6).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum MaterializeUntitledResult {
    /// The document was safely materialized as a new Markdown file, attached
    /// as the window's active `FileSession`, and the window epoch was incremented.
    Materialized {
        session_id: Uuid,
        display_path: String,
    },
    /// The materialization was superseded by a newer identity transition or
    /// active session on the same caller window.
    Superseded,
}

/// Stable semantic errors of `materialize_untitled`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum MaterializeUntitledError {
    /// The default workspace root or target could not be resolved or snapshotted.
    ReadFailed { message: String },
    /// The directory or file could not be created / written.
    WriteFailed { message: String },
    /// Authoritative document state cannot be trusted (poisoned lock or
    /// unregistered caller). Fail closed; never silently recover.
    RecoveryError { message: String },
}

impl MaterializeUntitledError {
    pub(crate) fn read_failed(err: impl std::fmt::Display) -> Self {
        MaterializeUntitledError::ReadFailed {
            message: err.to_string(),
        }
    }

    pub(crate) fn write_failed(err: impl std::fmt::Display) -> Self {
        MaterializeUntitledError::WriteFailed {
            message: err.to_string(),
        }
    }

    pub(crate) fn recovery_error(message: impl Into<String>) -> Self {
        MaterializeUntitledError::RecoveryError {
            message: message.into(),
        }
    }
}

#[cfg(feature = "e2e")]
static E2E_WORKSPACE_ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Resolve the default workspace root directory.
/// Under `e2e` feature, uses a process-scoped temp root to prevent polluting `~/Documents/Alizarin`.
#[cfg(feature = "e2e")]
pub fn resolve_default_workspace_dir(_app: &AppHandle) -> Result<PathBuf, MaterializeUntitledError> {
    let root = E2E_WORKSPACE_ROOT.get_or_init(|| {
        let pid = std::process::id();
        let dir = std::env::temp_dir().join(format!("alizarin-e2e-workspace-{pid}"));
        let _ = std::fs::create_dir_all(&dir);
        dir
    });
    resolve_default_workspace_dir_at(root)
}

/// Resolve the default workspace root directory using Tauri's official Path API.
///
/// Derived under `app.path().document_dir() / "Alizarin"`.
/// Created lazily on first materialization.
#[cfg(not(feature = "e2e"))]
pub fn resolve_default_workspace_dir(app: &AppHandle) -> Result<PathBuf, MaterializeUntitledError> {
    let doc_dir = app
        .path()
        .document_dir()
        .map_err(|err| MaterializeUntitledError::read_failed(format!("cannot resolve document directory: {err}")))?;
    resolve_default_workspace_dir_at(&doc_dir)
}

/// Core directory creation and canonicalization given a base documents directory.
pub fn resolve_default_workspace_dir_at(base_dir: &Path) -> Result<PathBuf, MaterializeUntitledError> {
    let target_dir = base_dir.join("Alizarin");
    std::fs::create_dir_all(&target_dir)
        .map_err(|err| MaterializeUntitledError::write_failed(format!("cannot create default workspace directory: {err}")))?;
    canonicalize_existing(&target_dir)
        .map_err(|err| MaterializeUntitledError::read_failed(format!("cannot canonicalize default workspace directory: {err}")))
}

/// Full flow for the Tauri command: validates caller under Documents lock before
/// triggering any filesystem side effects, then resolves default workspace path
/// and delegates to the core algorithm.
pub fn materialize_untitled_flow(
    state: &AppState,
    app: &AppHandle,
    caller: &str,
    markdown: &str,
) -> Result<MaterializeUntitledResult, MaterializeUntitledError> {
    // Step 1: short Documents lock - validate caller exists and require no active FileSession
    // BEFORE creating or resolving directories on disk.
    let captured_epoch = {
        let docs = lock_documents(state)?;
        let window = docs.window(&caller.to_owned()).ok_or_else(|| {
            MaterializeUntitledError::recovery_error("caller window is not registered")
        })?;
        if window.active.is_some() {
            return Ok(MaterializeUntitledResult::Superseded);
        }
        window.epoch
    };

    let default_root = resolve_default_workspace_dir(app)?;
    materialize_untitled_core_with_captured_epoch(state, caller, captured_epoch, &default_root, markdown)
}

/// Core materialization algorithm (R6_5_QUIET_PERSISTENCE.md §8).
///
/// `caller` is the real label of the invoking `WebviewWindow`.
/// `default_root` is the canonical default workspace directory.
/// `markdown` is the logical editor text.
#[allow(dead_code)]
pub fn materialize_untitled_core(
    state: &AppState,
    caller: &str,
    default_root: &Path,
    markdown: &str,
) -> Result<MaterializeUntitledResult, MaterializeUntitledError> {
    // Step 1: short Documents lock - validate caller exists, require no active
    // FileSession, and capture the caller epoch.
    let captured_epoch = {
        let docs = lock_documents(state)?;
        let window = docs.window(&caller.to_owned()).ok_or_else(|| {
            MaterializeUntitledError::recovery_error("caller window is not registered")
        })?;
        if window.active.is_some() {
            return Ok(MaterializeUntitledResult::Superseded);
        }
        window.epoch
    };

    materialize_untitled_core_with_captured_epoch(state, caller, captured_epoch, default_root, markdown)
}

/// Core materialization logic executing after caller validation and epoch capture.
pub fn materialize_untitled_core_with_captured_epoch(
    state: &AppState,
    caller: &str,
    captured_epoch: u64,
    default_root: &Path,
    markdown: &str,
) -> Result<MaterializeUntitledResult, MaterializeUntitledError> {
    // Step 2: acquire canonical-parent resolution lane for the default root.
    let parent_lane_guard = state.path_lanes().acquire(default_root);
    let _parent_lane = parent_lane_guard.lock();

    // Re-check default root while the parent lane is held.
    let root_recheck = canonicalize_existing(default_root).map_err(MaterializeUntitledError::read_failed)?;
    if root_recheck != *default_root {
        return Err(MaterializeUntitledError::read_failed(
            "default workspace directory identity changed while holding the resolution lane",
        ));
    }

    // Step 3: choose first available Untitled N.md using create_new / no-clobber semantics.
    let envelope = TextEnvelope::new_default();
    let encoded = envelope.encode(markdown);

    let mut candidate_file_and_path = None;
    for i in 1..=100_000 {
        let name = if i == 1 {
            "Untitled.md".to_owned()
        } else {
            format!("Untitled {i}.md")
        };
        let candidate_path = default_root.join(name);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate_path)
        {
            Ok(file) => {
                candidate_file_and_path = Some((file, candidate_path));
                break;
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                continue;
            }
            Err(err) => {
                return Err(MaterializeUntitledError::write_failed(format!(
                    "failed to reserve candidate untitled file {}: {err}",
                    candidate_path.display()
                )));
            }
        }
    }

    let (mut file, candidate_path) = match candidate_file_and_path {
        Some(pair) => pair,
        None => {
            return Err(MaterializeUntitledError::write_failed(
                "exhausted candidate untitled file names",
            ));
        }
    };

    // Step 4: write all bytes + sync file.
    // Once create_new succeeds, do not perform path-based deletion on failure
    // (a path could have been replaced externally). Retain orphan draft.
    let write_result = (|| -> std::io::Result<()> {
        file.write_all(&encoded)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_result {
        drop(file);
        return Err(MaterializeUntitledError::write_failed(format!(
            "failed to write untitled file content: {err}"
        )));
    }
    drop(file);

    // Step 5: canonicalize created file.
    let final_canonical = canonicalize_existing(&candidate_path)
        .map_err(MaterializeUntitledError::read_failed)?;

    // Verify final canonical parent is strictly the canonical default workspace root.
    if final_canonical.parent() != Some(default_root) {
        return Err(MaterializeUntitledError::read_failed(
            "canonical file is not a direct child of the default workspace directory",
        ));
    }

    // Step 6: acquire final file PathLane while the parent lane is still held.
    let file_lane_guard = state.path_lanes().acquire(&final_canonical);
    let _file_lane = file_lane_guard.lock();

    // Construct baseline DiskSnapshot OUTSIDE the Documents lock.
    let baseline = DiskSnapshot::from_written_bytes(&final_canonical, &encoded)
        .map_err(MaterializeUntitledError::read_failed)?;

    // Step 7: short Documents lock while final lane held (pure in-memory revalidation and attach).
    commit_materialization_under_documents(
        state,
        caller,
        captured_epoch,
        final_canonical,
        baseline,
        envelope,
    )
}

/// Helper performing pure in-memory revalidation and session attachment under
/// the short Documents lock (no filesystem I/O).
pub(crate) fn commit_materialization_under_documents(
    state: &AppState,
    caller: &str,
    captured_epoch: u64,
    final_canonical: PathBuf,
    baseline: DiskSnapshot,
    envelope: TextEnvelope,
) -> Result<MaterializeUntitledResult, MaterializeUntitledError> {
    let mut docs = lock_documents(state)?;
    let window = match docs.window(&caller.to_owned()) {
        Some(w) => w,
        None => {
            // Stale caller: do NOT delete the created file. Leave orphan draft.
            return Ok(MaterializeUntitledResult::Superseded);
        }
    };

    if window.epoch != captured_epoch || window.active.is_some() {
        // Stale epoch or already has active session: return superseded without deleting file.
        return Ok(MaterializeUntitledResult::Superseded);
    }

    if let Some(owner) = docs.owner_of(&final_canonical) {
        if owner != caller {
            return Ok(MaterializeUntitledResult::Superseded);
        }
    }

    let session_id = Uuid::new_v4();
    let session = FileSession {
        id: session_id,
        canonical_path: final_canonical.clone(),
        baseline,
        envelope,
    };

    if let Err(_err) = docs.attach_session(&caller.to_owned(), session) {
        return Ok(MaterializeUntitledResult::Superseded);
    }

    docs.window_mut(&caller.to_owned())
        .expect("checked above")
        .epoch += 1;

    let display_path = final_canonical
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| final_canonical.to_string_lossy().into_owned());

    Ok(MaterializeUntitledResult::Materialized {
        session_id,
        display_path,
    })
}

/// Lock `Documents`, surfacing poisoning as `recovery-error` instead of
/// silently recovering the authoritative state domain.
fn lock_documents<'a>(
    state: &'a AppState,
) -> Result<MutexGuard<'a, Documents>, MaterializeUntitledError> {
    state.lock_documents().map_err(|_| {
        MaterializeUntitledError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::FolderContext;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, OnceLock};
    use std::thread;

    static SCRATCH: OnceLock<PathBuf> = OnceLock::new();

    fn scratch_dir() -> &'static Path {
        SCRATCH.get_or_init(|| {
            let pid = std::process::id();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock before epoch")
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("alizarin-r6-5b1-materialize-{pid}-{nanos}"));
            fs::create_dir_all(&dir).expect("create scratch dir");
            dir
        })
    }

    fn test_dir(name: &str) -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let dir = scratch_dir().join(format!(
            "{name}-{}",
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).expect("create test dir");
        dir
    }

    fn register(state: &AppState, label: &str) {
        state
            .lock_documents()
            .expect("fresh Documents lock")
            .register_window(label.to_owned())
            .expect("register window");
    }

    #[test]
    fn default_root_derived_and_created_lazily() {
        let base = test_dir("lazy-root");
        let alizarin_dir = base.join("Alizarin");
        assert!(!alizarin_dir.exists(), "must not exist before resolution");

        let resolved = resolve_default_workspace_dir_at(&base).expect("resolve default workspace");
        assert!(resolved.exists(), "directory must be created lazily");
        assert_eq!(resolved, canonicalize_existing(&alizarin_dir).unwrap());
    }

    #[test]
    fn first_materialization_creates_untitled_md() {
        let state = AppState::new();
        register(&state, "editor-1");
        let default_root = test_dir("first-materialize");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        let result = materialize_untitled_core(
            &state,
            "editor-1",
            &default_root_canonical,
            "# My First Doc\n\nHello world",
        )
        .expect("materialize must succeed");

        let expected_file = default_root_canonical.join("Untitled.md");
        assert!(expected_file.exists(), "Untitled.md must be created");

        let on_disk_bytes = fs::read(&expected_file).expect("read created file");
        let envelope = TextEnvelope::new_default();
        assert_eq!(
            on_disk_bytes,
            envelope.encode("# My First Doc\n\nHello world"),
            "content must match default text envelope encoding"
        );

        match result {
            MaterializeUntitledResult::Materialized {
                session_id,
                display_path,
            } => {
                assert_eq!(display_path, "Untitled.md");

                let docs = state.lock_documents().expect("lock docs");
                let window = docs.window(&"editor-1".to_owned()).expect("window exists");
                assert_eq!(window.epoch, 1, "epoch must increment to 1");

                let session = window.active.as_ref().expect("active session attached");
                assert_eq!(session.id, session_id);
                assert_eq!(session.canonical_path, expected_file);
                assert_eq!(session.envelope, TextEnvelope::new_default());
                assert!(session.baseline.exists);
                assert_eq!(
                    session.baseline.raw_fingerprint,
                    Some(DiskSnapshot::raw_fingerprint(&on_disk_bytes))
                );

                assert_eq!(
                    docs.owner_of(&expected_file),
                    Some(&"editor-1".to_owned()),
                    "path_owners must map to editor-1"
                );
            }
            MaterializeUntitledResult::Superseded => panic!("unexpected superseded result"),
        }
    }

    #[test]
    fn collision_creates_untitled_2_md_without_overwrite() {
        let state = AppState::new();
        register(&state, "editor-1");
        let default_root = test_dir("collision");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        let existing_untitled = default_root_canonical.join("Untitled.md");
        fs::write(&existing_untitled, b"# Existing File\n").unwrap();

        let result = materialize_untitled_core(
            &state,
            "editor-1",
            &default_root_canonical,
            "# New Untitled 2\n",
        )
        .expect("materialize must succeed");

        assert_eq!(
            fs::read(&existing_untitled).unwrap(),
            b"# Existing File\n",
            "existing Untitled.md must never be overwritten"
        );

        let expected_file_2 = default_root_canonical.join("Untitled 2.md");
        assert!(expected_file_2.exists(), "Untitled 2.md must be created");

        match result {
            MaterializeUntitledResult::Materialized {
                session_id: _,
                display_path,
            } => {
                assert_eq!(display_path, "Untitled 2.md");
            }
            MaterializeUntitledResult::Superseded => panic!("unexpected superseded result"),
        }

        // Subsequent collision creates Untitled 3.md
        register(&state, "editor-2");
        let result_3 = materialize_untitled_core(
            &state,
            "editor-2",
            &default_root_canonical,
            "# New Untitled 3\n",
        )
        .expect("materialize must succeed");

        let expected_file_3 = default_root_canonical.join("Untitled 3.md");
        assert!(expected_file_3.exists(), "Untitled 3.md must be created");

        match result_3 {
            MaterializeUntitledResult::Materialized {
                session_id: _,
                display_path,
            } => {
                assert_eq!(display_path, "Untitled 3.md");
            }
            MaterializeUntitledResult::Superseded => panic!("unexpected superseded result"),
        }
    }

    #[test]
    fn case_collision_relies_on_create_new_filesystem() {
        let state = AppState::new();
        register(&state, "editor-1");
        let default_root = test_dir("case-collision");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        // Create lowercase `untitled.md`
        let lowercase = default_root_canonical.join("untitled.md");
        fs::write(&lowercase, b"# Lowercase\n").unwrap();

        let result = materialize_untitled_core(
            &state,
            "editor-1",
            &default_root_canonical,
            "# Content\n",
        )
        .expect("materialize must succeed");

        // The pre-existing file must not be modified
        assert_eq!(fs::read(&lowercase).unwrap(), b"# Lowercase\n");

        match result {
            MaterializeUntitledResult::Materialized { display_path, .. } => {
                // On case-insensitive filesystems (macOS APFS / Windows NTFS),
                // `create_new` for "Untitled.md" errors with AlreadyExists, allocating "Untitled 2.md".
                // On case-sensitive filesystems, "Untitled.md" is created.
                // Both are safe and standard: the filesystem's `create_new` decides without string hacks.
                assert!(display_path == "Untitled.md" || display_path == "Untitled 2.md");
            }
            MaterializeUntitledResult::Superseded => panic!("unexpected superseded"),
        }
    }

    #[test]
    fn two_windows_cannot_allocate_the_same_target() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        register(&state, "editor-2");
        let default_root = test_dir("concurrent-alloc");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        let s1 = Arc::clone(&state);
        let root1 = default_root_canonical.clone();
        let t1 = thread::spawn(move || {
            materialize_untitled_core(&s1, "editor-1", &root1, "Content 1")
        });

        let s2 = Arc::clone(&state);
        let root2 = default_root_canonical.clone();
        let t2 = thread::spawn(move || {
            materialize_untitled_core(&s2, "editor-2", &root2, "Content 2")
        });

        let r1 = t1.join().unwrap().expect("t1 succeed");
        let r2 = t2.join().unwrap().expect("t2 succeed");

        let p1 = match r1 {
            MaterializeUntitledResult::Materialized { display_path, .. } => display_path,
            _ => panic!("t1 not materialized"),
        };
        let p2 = match r2 {
            MaterializeUntitledResult::Materialized { display_path, .. } => display_path,
            _ => panic!("t2 not materialized"),
        };

        assert_ne!(p1, p2, "two windows must never allocate the same file target");
        let valid_paths = vec!["Untitled.md".to_owned(), "Untitled 2.md".to_owned()];
        assert!(valid_paths.contains(&p1));
        assert!(valid_paths.contains(&p2));
    }

    #[test]
    fn active_session_returns_superseded_and_does_not_mutate() {
        let state = AppState::new();
        register(&state, "editor-1");
        let default_root = test_dir("active-session");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        // Attach an active session first
        let active_file = default_root_canonical.join("other.md");
        fs::write(&active_file, b"other").unwrap();
        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonicalize_existing(&active_file).unwrap(),
            baseline: DiskSnapshot::from_path(&active_file).unwrap(),
            envelope: TextEnvelope::new_default(),
        };
        state
            .lock_documents()
            .unwrap()
            .attach_session(&"editor-1".to_owned(), session)
            .unwrap();

        let result = materialize_untitled_core(
            &state,
            "editor-1",
            &default_root_canonical,
            "# Should Not Materialize\n",
        )
        .expect("call should succeed");

        assert_eq!(result, MaterializeUntitledResult::Superseded);
        assert!(!default_root_canonical.join("Untitled.md").exists());
    }

    #[test]
    fn stale_epoch_returns_superseded_and_preserves_orphan_draft() {
        let state = AppState::new();
        register(&state, "editor-1");
        let default_root = test_dir("stale-epoch");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        // 1. Capture initial epoch (0)
        let captured_epoch = {
            let docs = state.lock_documents().unwrap();
            let window = docs.window(&"editor-1".to_owned()).unwrap();
            assert_eq!(window.epoch, 0);
            assert!(window.active.is_none());
            window.epoch
        };

        // 2. Perform write / create file on disk and construct baseline
        let candidate_path = default_root_canonical.join("Untitled.md");
        let envelope = TextEnvelope::new_default();
        let encoded = envelope.encode("# Draft Content\n");
        fs::write(&candidate_path, &encoded).unwrap();
        let final_canonical = canonicalize_existing(&candidate_path).unwrap();
        let baseline = DiskSnapshot::from_written_bytes(&final_canonical, &encoded).unwrap();

        // 3. Mutate window epoch in Documents lock (simulating another identity transition completing during I/O)
        {
            let mut docs = state.lock_documents().unwrap();
            docs.window_mut(&"editor-1".to_owned()).unwrap().epoch += 1;
        }

        // 4. Call commit helper with the captured epoch (0)
        let result = commit_materialization_under_documents(
            &state,
            "editor-1",
            captured_epoch,
            final_canonical.clone(),
            baseline,
            envelope,
        )
        .expect("commit helper call should not fail closed");

        // 5. Assert superseded, no session attached, no path owner, and created file preserved
        assert_eq!(result, MaterializeUntitledResult::Superseded);

        let docs = state.lock_documents().unwrap();
        let window = docs.window(&"editor-1".to_owned()).unwrap();
        assert!(window.active.is_none(), "session must NOT be attached on stale epoch");
        assert_eq!(docs.owner_of(&final_canonical), None, "no path owner registered");
        assert!(candidate_path.exists(), "written orphan draft file must be preserved");
    }

    #[cfg(unix)]
    #[test]
    fn write_failure_leaves_no_session_and_cleans_temp_file() {
        use std::os::unix::fs::PermissionsExt;

        let state = AppState::new();
        register(&state, "editor-1");
        let default_root = test_dir("readonly-root");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        // Make root directory read-only
        fs::set_permissions(&default_root_canonical, fs::Permissions::from_mode(0o555)).unwrap();

        let result = materialize_untitled_core(
            &state,
            "editor-1",
            &default_root_canonical,
            "# Content",
        );

        // Restore permissions for cleanup
        fs::set_permissions(&default_root_canonical, fs::Permissions::from_mode(0o755)).unwrap();

        assert!(matches!(result, Err(MaterializeUntitledError::WriteFailed { .. })));

        let docs = state.lock_documents().unwrap();
        let window = docs.window(&"editor-1".to_owned()).unwrap();
        assert!(window.active.is_none(), "no session attached on write failure");
        assert_eq!(docs.path_owners.len(), 0, "no path owner registered");
    }

    #[test]
    fn unregistered_caller_fails_closed_as_recovery_error() {
        let state = AppState::new();
        let default_root = test_dir("unregistered");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        let result = materialize_untitled_core(
            &state,
            "editor-99",
            &default_root_canonical,
            "# Content",
        );

        assert!(matches!(result, Err(MaterializeUntitledError::RecoveryError { .. })));
    }

    #[test]
    fn documents_lock_poisoning_fails_closed_as_recovery_error() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let default_root = test_dir("poison-test");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic.lock_documents().expect("fresh lock");
            panic!("holder panics while holding documents");
        });
        assert!(handle.join().is_err());

        let result = materialize_untitled_core(
            &state,
            "editor-1",
            &default_root_canonical,
            "# Content",
        );

        assert!(matches!(result, Err(MaterializeUntitledError::RecoveryError { .. })));
    }

    #[test]
    fn folder_context_is_untouched() {
        let state = AppState::new();
        register(&state, "editor-1");
        let default_root = test_dir("folder-ctx");
        let default_root_canonical = canonicalize_existing(&default_root).unwrap();

        let browse_folder = test_dir("browse-target");
        let browse_folder_canonical = canonicalize_existing(&browse_folder).unwrap();

        // Set a FolderContext on the window
        {
            let mut docs = state.lock_documents().unwrap();
            let window = docs.window_mut(&"editor-1".to_owned()).unwrap();
            window.folder = Some(FolderContext {
                canonical_root: browse_folder_canonical.clone(),
                display_name: "browse-target".to_owned(),
            });
        }

        let result = materialize_untitled_core(
            &state,
            "editor-1",
            &default_root_canonical,
            "# Doc with folder open\n",
        )
        .expect("materialize must succeed");

        assert!(matches!(result, MaterializeUntitledResult::Materialized { .. }));

        // FolderContext must be 100% identical before and after
        let docs = state.lock_documents().unwrap();
        let window = docs.window(&"editor-1".to_owned()).unwrap();
        let folder = window.folder.as_ref().expect("folder context present");
        assert_eq!(folder.canonical_root, browse_folder_canonical);
        assert_eq!(folder.display_name, "browse-target");
    }

    #[test]
    fn results_and_errors_serialize_with_stable_kinds() {
        let id = Uuid::new_v4();
        let serialized_mat = serde_json::to_string(&MaterializeUntitledResult::Materialized {
            session_id: id,
            display_path: "Untitled.md".to_owned(),
        })
        .unwrap();
        assert_eq!(
            serialized_mat,
            format!(r#"{{"kind":"materialized","sessionId":"{id}","displayPath":"Untitled.md"}}"#)
        );

        let serialized_sup =
            serde_json::to_string(&MaterializeUntitledResult::Superseded).unwrap();
        assert_eq!(serialized_sup, r#"{"kind":"superseded"}"#);

        let serialized_rf = serde_json::to_string(&MaterializeUntitledError::ReadFailed {
            message: "read err".to_owned(),
        })
        .unwrap();
        assert_eq!(serialized_rf, r#"{"kind":"read-failed","message":"read err"}"#);

        let serialized_wf = serde_json::to_string(&MaterializeUntitledError::WriteFailed {
            message: "write err".to_owned(),
        })
        .unwrap();
        assert_eq!(serialized_wf, r#"{"kind":"write-failed","message":"write err"}"#);

        let serialized_rec = serde_json::to_string(&MaterializeUntitledError::RecoveryError {
            message: "rec err".to_owned(),
        })
        .unwrap();
        assert_eq!(serialized_rec, r#"{"kind":"recovery-error","message":"rec err"}"#);
    }
}
