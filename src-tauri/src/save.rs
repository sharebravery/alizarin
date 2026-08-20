// R4B Normal Save core (FILE_SAFETY.md §9, DOCUMENT_LIFECYCLE.md §13).
//
// `save_document_core` implements the binding Normal Save algorithm. The
// renderer supplies ONLY the Rust-issued `sessionId` and Markdown; caller
// identity is derived from the invoking `WebviewWindow` by the command layer,
// and the writable path + baseline are resolved entirely from authoritative
// Rust state. There is no renderer-controlled path or baseline anywhere on
// this path.
//
// Binding order (never hold `Documents` while waiting for a lane or doing
// I/O):
//
// ```text
// caller (WebviewWindow identity)
// → short Documents lock: validate caller + active sessionId, clone the
//   final canonical path
// → release Documents
// → acquire final file PathLane
// → short Documents lock while lane held: revalidate same caller/session/
//   path, clone latest baseline + TextEnvelope
// → release Documents
// → current = DiskSnapshot::from_path(path)
// → current.materially_matches(baseline)? no → typed conflict; no write
// → encoded = envelope.encode(markdown)
// → atomic_write(path, encoded)
// → refreshed baseline from the exact written bytes
// → short Documents lock while the same lane is held: revalidate same
//   caller/session/path, update active.baseline ONLY
// → release Documents / lane
// → saved
// ```
//
// `SaveDocumentError::message` fields are Rust/OS diagnostics for logs only -
// never renderer user copy (DOCUMENT_LIFECYCLE.md §13).

use std::sync::MutexGuard;

use serde::Serialize;
use uuid::Uuid;

use crate::documents::{Documents, FileSession};
use crate::files::{atomic_write, DiskSnapshot, FileError};
use crate::state::AppState;

/// Typed result of a Normal Save (DOCUMENT_LIFECYCLE.md §13).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum SaveDocumentResult {
    /// The file was atomically replaced and the active session's baseline
    /// was refreshed to the exact written bytes.
    Saved,
    /// The target's material disk state no longer matches the session
    /// baseline. Nothing was written; the renderer stays dirty.
    Conflict,
}

/// Stable semantic errors of a Normal Save.
///
/// The `kind` values are the renderer's decision inputs
/// (`invalid-session`, `read-failed`, `write-failed`, `recovery-error`).
/// `message` carries Rust/OS diagnostics only and must never be rendered as
/// user-facing copy.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum SaveDocumentError {
    /// The caller window has no active `FileSession` matching `sessionId`
    /// (or the caller window is not registered at all).
    InvalidSession { session_id: String },
    /// The current disk state could not be read for the conflict comparison.
    ReadFailed { message: String },
    /// The encoded bytes could not be written atomically.
    WriteFailed { message: String },
    /// Authoritative document state cannot be trusted (poisoned `Documents`
    /// lock). Fail closed; never silently recover.
    RecoveryError { message: String },
}

impl SaveDocumentError {
    fn invalid_session(session_id: Uuid) -> Self {
        SaveDocumentError::InvalidSession {
            session_id: session_id.to_string(),
        }
    }

    fn read_failed(err: FileError) -> Self {
        SaveDocumentError::ReadFailed {
            message: err.to_string(),
        }
    }

    fn write_failed(err: FileError) -> Self {
        SaveDocumentError::WriteFailed {
            message: err.to_string(),
        }
    }

    fn recovery_error(message: impl Into<String>) -> Self {
        SaveDocumentError::RecoveryError {
            message: message.into(),
        }
    }
}

/// Run the binding Normal Save algorithm (FILE_SAFETY.md §9).
///
/// `caller` is the real label of the invoking `WebviewWindow`, derived by the
/// command layer - never a renderer-supplied label. `session_id` is the
/// Rust-issued id of the window's active session; `markdown` is the logical
/// editor text (LF-normalized, BOM stripped).
pub fn save_document_core(
    state: &AppState,
    caller: &str,
    session_id: Uuid,
    markdown: &str,
) -> Result<SaveDocumentResult, SaveDocumentError> {
    // Step 1: short Documents lock - validate caller + active sessionId and
    // clone the final canonical path. Released before any lane/I/O work.
    let path = {
        let documents = lock_documents(state)?;
        active_session(&documents, caller, session_id)?
            .canonical_path
            .clone()
    };

    // Step 2: acquire the final file lane for the canonical path.
    let lane_guard = state.path_lanes().acquire(&path);
    let _lane = lane_guard.lock();

    // Step 3: short Documents lock while the lane is held - revalidate the
    // same caller/session/path and clone the latest baseline + envelope.
    let (baseline, envelope) = {
        let documents = lock_documents(state)?;
        let session = active_session(&documents, caller, session_id)?;
        if session.canonical_path != path {
            return Err(SaveDocumentError::invalid_session(session_id));
        }
        (session.baseline.clone(), session.envelope)
    };

    // Step 4: capture current disk state and compare material state.
    let current = DiskSnapshot::from_path(&path).map_err(SaveDocumentError::read_failed)?;
    if !current.materially_matches(&baseline) {
        // Conflict: no write, baseline unchanged, renderer stays dirty.
        return Ok(SaveDocumentResult::Conflict);
    }

    // Step 5: encode with the active envelope and replace atomically.
    let encoded = envelope.encode(markdown);
    atomic_write(&path, &encoded).map_err(SaveDocumentError::write_failed)?;

    // Step 6: refreshed baseline from the exact written bytes - never from a
    // second independent read that could absorb an external race.
    let refreshed = DiskSnapshot::from_written_bytes(&path, &encoded)
        .map_err(SaveDocumentError::read_failed)?;

    // Step 7: short Documents lock while the same lane is held - revalidate
    // again and update ONLY the active session baseline.
    {
        let mut documents = lock_documents(state)?;
        let session = active_session_mut(&mut documents, caller, session_id)?;
        if session.canonical_path != path {
            return Err(SaveDocumentError::invalid_session(session_id));
        }
        session.baseline = refreshed;
    }

    Ok(SaveDocumentResult::Saved)
}

/// Lock `Documents`, surfacing poisoning as `recovery-error` instead of
/// silently recovering the authoritative state domain.
fn lock_documents<'a>(state: &'a AppState) -> Result<MutexGuard<'a, Documents>, SaveDocumentError> {
    state.lock_documents().map_err(|_| {
        SaveDocumentError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    })
}

/// The caller's active session matching `session_id`, or `invalid-session`.
fn active_session<'a>(
    documents: &'a Documents,
    caller: &str,
    session_id: Uuid,
) -> Result<&'a FileSession, SaveDocumentError> {
    let window = documents
        .window(&caller.to_owned())
        .ok_or_else(|| SaveDocumentError::invalid_session(session_id))?;
    window
        .active
        .as_ref()
        .filter(|session| session.id == session_id)
        .ok_or_else(|| SaveDocumentError::invalid_session(session_id))
}

/// Mutable counterpart of [`active_session`] for the post-write baseline
/// refresh.
fn active_session_mut<'a>(
    documents: &'a mut Documents,
    caller: &str,
    session_id: Uuid,
) -> Result<&'a mut FileSession, SaveDocumentError> {
    let window = documents
        .window_mut(&caller.to_owned())
        .ok_or_else(|| SaveDocumentError::invalid_session(session_id))?;
    window
        .active
        .as_mut()
        .filter(|session| session.id == session_id)
        .ok_or_else(|| SaveDocumentError::invalid_session(session_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::canonicalize_existing;
    use crate::files::TextEnvelope;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, OnceLock};
    use std::thread;
    use std::time::Duration;

    static SCRATCH: OnceLock<PathBuf> = OnceLock::new();

    fn scratch_dir() -> &'static Path {
        SCRATCH.get_or_init(|| {
            let pid = std::process::id();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock before epoch")
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("alizarin-r4b-save-{pid}-{nanos}"));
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

    /// Write `raw` to a fresh fixture file, canonicalize it, and attach a
    /// session whose baseline/envelope describe exactly those raw bytes -
    /// mirroring an Open baseline derived from one read
    /// (FILE_SAFETY.md §5).
    fn attach(state: &AppState, label: &str, raw: &[u8]) -> (Uuid, PathBuf) {
        let dir = test_dir("session");
        let file = dir.join(format!("{label}.md"));
        fs::write(&file, raw).expect("write fixture file");
        let canonical = canonicalize_existing(&file).expect("canonicalize fixture");
        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical.clone(),
            baseline: DiskSnapshot::from_path(&canonical).expect("baseline"),
            envelope: TextEnvelope::detect(raw),
        };
        let id = session.id;
        state
            .lock_documents()
            .expect("fresh Documents lock")
            .attach_session(&label.to_owned(), session)
            .expect("attach session");
        (id, canonical)
    }

    fn active_baseline(state: &AppState, label: &str) -> DiskSnapshot {
        state
            .lock_documents()
            .expect("lock Documents")
            .window(&label.to_owned())
            .expect("window")
            .active
            .as_ref()
            .expect("active session")
            .baseline
            .clone()
    }

    #[test]
    fn normal_save_writes_encoded_markdown_and_returns_saved() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"# title\n\nold body\n");

        let result = save_document_core(&state, "editor-1", sid, "# title\n\nnew body\n");
        assert_eq!(result, Ok(SaveDocumentResult::Saved));
        assert_eq!(
            fs::read(&path).expect("read target"),
            b"# title\n\nnew body\n",
            "the file must contain the envelope-encoded markdown"
        );
    }

    #[test]
    fn save_refreshes_only_the_active_baseline() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"one");
        let before = active_baseline(&state, "editor-1");

        let result = save_document_core(&state, "editor-1", sid, "# two");
        assert_eq!(result, Ok(SaveDocumentResult::Saved));

        let after = active_baseline(&state, "editor-1");
        assert!(after.exists);
        assert_eq!(after.size, Some(5));
        assert_eq!(
            after.raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"# two"))
        );
        assert_ne!(before.raw_fingerprint, after.raw_fingerprint);

        // ONLY the baseline changes: identity, canonical path and envelope
        // survive the save untouched.
        let documents = state.lock_documents().expect("lock Documents");
        let session = documents
            .window(&"editor-1".to_owned())
            .expect("window")
            .active
            .as_ref()
            .expect("session");
        assert_eq!(session.id, sid);
        assert_eq!(session.canonical_path, path);
        assert_eq!(session.envelope, TextEnvelope::detect(b"one"));
    }

    #[test]
    fn two_consecutive_saves_both_succeed() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"original");

        assert_eq!(
            save_document_core(&state, "editor-1", sid, "first save"),
            Ok(SaveDocumentResult::Saved)
        );
        assert_eq!(
            save_document_core(&state, "editor-1", sid, "second save"),
            Ok(SaveDocumentResult::Saved)
        );
        assert_eq!(fs::read(&path).unwrap(), b"second save");
    }

    #[test]
    fn second_save_uses_the_baseline_refreshed_by_the_first() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"original bytes");

        assert_eq!(
            save_document_core(&state, "editor-1", sid, "first save content"),
            Ok(SaveDocumentResult::Saved)
        );

        // An external process restores the ORIGINAL bytes after the first
        // save. A save still using the pre-save baseline would see "no
        // change" and overwrite; the refreshed baseline must see a conflict.
        fs::write(&path, b"original bytes").unwrap();

        let result = save_document_core(&state, "editor-1", sid, "second save content");
        assert_eq!(result, Ok(SaveDocumentResult::Conflict));
        assert_eq!(
            fs::read(&path).unwrap(),
            b"original bytes",
            "conflict must not overwrite the external state"
        );
        assert_eq!(
            active_baseline(&state, "editor-1").raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"first save content")),
            "the conflict must leave the refreshed baseline untouched"
        );
    }

    #[test]
    fn external_content_change_conflicts_without_overwrite() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"original");

        fs::write(&path, b"external overwrite").unwrap();
        let result = save_document_core(&state, "editor-1", sid, "my edit");

        assert_eq!(result, Ok(SaveDocumentResult::Conflict));
        assert_eq!(fs::read(&path).unwrap(), b"external overwrite");
        assert_eq!(
            active_baseline(&state, "editor-1").raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"original")),
            "Rust baseline must remain unchanged on conflict"
        );
    }

    #[test]
    fn conflict_stays_conflict_on_repeated_save_without_write() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"original");

        fs::write(&path, b"external overwrite").unwrap();

        assert_eq!(
            save_document_core(&state, "editor-1", sid, "my edit"),
            Ok(SaveDocumentResult::Conflict)
        );
        // Dismissing the conflict in the renderer changes nothing on this
        // side: the baseline is untouched, so a second Save must conflict
        // again instead of absorbing the external state (R5C §3A).
        assert_eq!(
            save_document_core(&state, "editor-1", sid, "my edit again"),
            Ok(SaveDocumentResult::Conflict),
            "a repeated Save without resolving the external change must still conflict"
        );
        assert_eq!(
            fs::read(&path).unwrap(),
            b"external overwrite",
            "repeated conflicts must never write the target"
        );
        assert_eq!(
            active_baseline(&state, "editor-1").raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"original")),
            "repeated conflicts must never mutate the authoritative baseline"
        );
    }

    #[test]
    fn raw_byte_changes_with_equivalent_logical_text_are_conflicts() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"# title\n");

        // Every candidate decodes to the same logical Markdown as the
        // baseline, but differs in raw bytes (BOM, CRLF, extra trailing
        // newline). FILE_SAFETY.md §4: raw-byte change conflicts even when
        // decoded logical text would be equivalent - exact disk bytes are
        // the material authority, never normalized text.
        for (label, raw) in [
            ("BOM added", &b"\xEF\xBB\xBF# title\n"[..]),
            ("CRLF line ending", &b"# title\r\n"[..]),
            ("extra final newline", &b"# title\n\n"[..]),
        ] {
            fs::write(&path, raw).expect("external rewrite");
            let result = save_document_core(&state, "editor-1", sid, "# title\n");
            assert_eq!(
                result,
                Ok(SaveDocumentResult::Conflict),
                "{label} must conflict"
            );
            assert_eq!(
                fs::read(&path).unwrap(),
                raw,
                "{label} must not be overwritten"
            );
            assert_eq!(
                active_baseline(&state, "editor-1").raw_fingerprint,
                Some(DiskSnapshot::raw_fingerprint(b"# title\n")),
                "{label} must leave the baseline untouched"
            );
        }

        // Symmetric direction: a BOM + CRLF baseline replaced by the
        // logically-equivalent plain LF bytes must also conflict.
        register(&state, "editor-2");
        let (sid2, path2) = attach(&state, "editor-2", b"\xEF\xBB\xBF# title\r\n");
        fs::write(&path2, b"# title\n").unwrap();
        assert_eq!(
            save_document_core(&state, "editor-2", sid2, "# title\n"),
            Ok(SaveDocumentResult::Conflict),
            "plain-LF replacement of a BOM + CRLF baseline is still a raw-byte change"
        );
        assert_eq!(fs::read(&path2).unwrap(), b"# title\n");
    }

    #[test]
    fn deleted_file_conflicts_without_recreate() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"original");

        fs::remove_file(&path).expect("delete target");
        let result = save_document_core(&state, "editor-1", sid, "my edit");

        assert_eq!(result, Ok(SaveDocumentResult::Conflict));
        assert!(!path.exists(), "a deleted file must not be recreated");
        assert!(active_baseline(&state, "editor-1").exists);
    }

    #[test]
    fn mtime_only_change_is_not_a_conflict() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"same bytes");
        let baseline = active_baseline(&state, "editor-1");

        // External process rewrites identical bytes and forces a different
        // mtime. Open with read + write: a read-only handle denies
        // set_times on Windows ("Access is denied").
        fs::write(&path, b"same bytes").unwrap();
        let handle = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .expect("open target for read + write");
        handle
            .set_times(
                fs::FileTimes::new()
                    .set_modified(std::time::SystemTime::now() + Duration::from_secs(60)),
            )
            .expect("set mtime");
        drop(handle);

        let current = DiskSnapshot::from_path(&path).expect("current snapshot");
        assert_ne!(
            current.modified, baseline.modified,
            "test setup must actually change the mtime"
        );
        assert!(
            current.materially_matches(&baseline),
            "identical bytes with a different mtime are the same material state"
        );

        let result = save_document_core(&state, "editor-1", sid, "new content");
        assert_eq!(result, Ok(SaveDocumentResult::Saved));
        assert_eq!(fs::read(&path).unwrap(), b"new content");
    }

    #[test]
    fn wrong_session_id_is_invalid_session_and_does_not_write() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (_sid, path) = attach(&state, "editor-1", b"original");
        let wrong = Uuid::new_v4();

        let result = save_document_core(&state, "editor-1", wrong, "my edit");
        assert_eq!(
            result,
            Err(SaveDocumentError::InvalidSession {
                session_id: wrong.to_string()
            })
        );
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }

    #[test]
    fn unregistered_caller_is_invalid_session() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"original");

        let result = save_document_core(&state, "editor-99", sid, "my edit");
        assert!(matches!(
            result,
            Err(SaveDocumentError::InvalidSession { .. })
        ));
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }

    #[test]
    fn another_windows_session_id_is_invalid_session() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let (sid, path) = attach(&state, "editor-1", b"original");
        let (other_sid, other_path) = attach(&state, "editor-2", b"other window");

        // editor-2 has its own session; editor-1's id is not valid for it.
        let result = save_document_core(&state, "editor-2", sid, "my edit");
        assert!(matches!(
            result,
            Err(SaveDocumentError::InvalidSession { .. })
        ));
        assert_eq!(fs::read(&path).unwrap(), b"original");

        // And editor-1 cannot use editor-2's id.
        let result = save_document_core(&state, "editor-1", other_sid, "my edit");
        assert!(matches!(
            result,
            Err(SaveDocumentError::InvalidSession { .. })
        ));
        assert_eq!(fs::read(&other_path).unwrap(), b"other window");
    }

    #[test]
    fn bom_is_preserved() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"\xEF\xBB\xBF# title\n");

        let result = save_document_core(&state, "editor-1", sid, "# title\n\nnew body\n");
        assert_eq!(result, Ok(SaveDocumentResult::Saved));
        assert_eq!(
            fs::read(&path).unwrap(),
            b"\xEF\xBB\xBF# title\n\nnew body\n",
            "the active envelope's BOM must survive the save"
        );
    }

    #[test]
    fn crlf_is_preserved() {
        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"line one\r\nline two\r\n");

        let result = save_document_core(&state, "editor-1", sid, "line one\nline two\nline three");
        assert_eq!(result, Ok(SaveDocumentResult::Saved));
        assert_eq!(
            fs::read(&path).unwrap(),
            b"line one\r\nline two\r\nline three\r\n",
            "the active envelope's CRLF ending must survive the save"
        );
    }

    #[test]
    fn final_newline_policy_is_preserved() {
        let state = AppState::new();
        register(&state, "editor-1");

        // File without final newline; editor text with one. The envelope wins.
        let (sid, path) = attach(&state, "editor-1", b"# no newline");
        assert_eq!(
            save_document_core(&state, "editor-1", sid, "# no newline\n"),
            Ok(SaveDocumentResult::Saved)
        );
        assert_eq!(
            fs::read(&path).unwrap(),
            b"# no newline",
            "a final-newline-less file must stay final-newline-less"
        );

        // File with final newline; editor text without one. Still preserved.
        let (sid, path) = attach(&state, "editor-1", b"# with newline\n");
        assert_eq!(
            save_document_core(&state, "editor-1", sid, "# with newline"),
            Ok(SaveDocumentResult::Saved)
        );
        assert_eq!(
            fs::read(&path).unwrap(),
            b"# with newline\n",
            "a final-newline file must keep its final newline"
        );
    }

    #[cfg(unix)]
    #[test]
    fn write_failure_returns_write_failed_and_keeps_baseline() {
        use std::os::unix::fs::PermissionsExt;

        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"original");
        let dir = path.parent().expect("parent dir").to_path_buf();

        // A read-only directory makes temp-file creation fail while reads
        // still work, isolating the write step.
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
        let result = save_document_core(&state, "editor-1", sid, "new content");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();

        assert!(matches!(result, Err(SaveDocumentError::WriteFailed { .. })));
        assert_eq!(
            fs::read(&path).unwrap(),
            b"original",
            "failed write must leave the target untouched"
        );
        assert_eq!(
            active_baseline(&state, "editor-1").raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"original")),
            "write failure must not refresh the baseline"
        );
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_target_returns_read_failed() {
        use std::os::unix::fs::PermissionsExt;

        let state = AppState::new();
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"original");

        fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap();
        let result = save_document_core(&state, "editor-1", sid, "new content");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();

        assert!(matches!(result, Err(SaveDocumentError::ReadFailed { .. })));
        assert_eq!(fs::read(&path).unwrap(), b"original");
        assert_eq!(
            active_baseline(&state, "editor-1").raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"original"))
        );
    }

    #[test]
    fn poisoned_documents_lock_fails_closed_as_recovery_error() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let (sid, path) = attach(&state, "editor-1", b"original");

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        let result = save_document_core(&state, "editor-1", sid, "new content");
        assert!(
            matches!(result, Err(SaveDocumentError::RecoveryError { .. })),
            "poisoned authoritative state must fail closed, got {result:?}"
        );
        assert_eq!(
            fs::read(&path).unwrap(),
            b"original",
            "a recovery-error save must never touch the file"
        );

        // The failure is stable: every later attempt still reports
        // recovery-error - never a silently recovered save.
        let again = save_document_core(&state, "editor-1", sid, "new content");
        assert!(matches!(
            again,
            Err(SaveDocumentError::RecoveryError { .. })
        ));
    }

    #[test]
    fn result_and_error_serialize_with_stable_kinds() {
        assert_eq!(
            serde_json::to_string(&SaveDocumentResult::Saved).expect("serialize"),
            r#"{"kind":"saved"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveDocumentResult::Conflict).expect("serialize"),
            r#"{"kind":"conflict"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveDocumentError::InvalidSession {
                session_id: "abc".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"invalid-session","sessionId":"abc"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveDocumentError::ReadFailed {
                message: "read boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"read-failed","message":"read boom"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveDocumentError::WriteFailed {
                message: "write boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"write-failed","message":"write boom"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveDocumentError::RecoveryError {
                message: "recovery boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"recovery-error","message":"recovery boom"}"#
        );
    }
}
