// R4C New identity core (DOCUMENT_LIFECYCLE.md §10).
//
// New has no pending op and no filesystem target: inside the identity wrapper
// the renderer replaces the editor content, then Rust clears the active
// identity:
//
// ```text
// caller (WebviewWindow identity)
// → remove old path owner if any
// → active = None
// → increment epoch, including Untitled → Untitled New
// ```
//
// The caller supplies NO Markdown - the renderer never hands content to Rust
// here, so Rust state structurally cannot save it. No file is read or
// written; the editor engine owns the (empty) Untitled content from there.
// `Documents` is held only for the short synchronous mutation below.

use std::sync::MutexGuard;

use serde::Serialize;

use crate::documents::Documents;
use crate::state::AppState;

/// Typed result of a New (`clear_active`) commit.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum ClearActiveResult {
    /// The window is Untitled: no active session, no path ownership, and the
    /// identity epoch has advanced.
    Cleared,
}

/// Stable semantic errors of the New core. Only `recovery-error` exists: a
/// New never reads/writes files, so read/write failures are impossible here.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum ClearActiveError {
    /// Authoritative document state cannot be trusted (poisoned `Documents`
    /// lock or unregistered caller). Fail closed; never silently recover.
    RecoveryError { message: String },
}

impl ClearActiveError {
    fn recovery_error(message: impl Into<String>) -> Self {
        ClearActiveError::RecoveryError {
            message: message.into(),
        }
    }
}

/// Clear the caller window's active identity (DOCUMENT_LIFECYCLE.md §10).
///
/// Removes the active `FileSession` and its `path_owners` entry (when the
/// window owns one), leaves the window registered, and increments the epoch.
/// An Untitled window has no session to remove, but its epoch still advances
/// so every New is a fresh identity generation. The function takes no
/// Markdown: Rust state never stores document text.
pub fn clear_active_core(
    state: &AppState,
    caller: &str,
) -> Result<ClearActiveResult, ClearActiveError> {
    let mut documents = lock_documents(state)?;
    if !documents.contains_window(&caller.to_owned()) {
        return Err(ClearActiveError::recovery_error(
            "caller window is not registered",
        ));
    }

    // Removes the active session and its canonical-path ownership (no-op for
    // an already-Untitled window). Pending ops of other windows are never
    // touched; this window's own ops are left for their own epoch validation
    // to supersede.
    documents.detach_session(&caller.to_owned());
    documents
        .window_mut(&caller.to_owned())
        .expect("caller exists (checked above)")
        .epoch += 1;

    Ok(ClearActiveResult::Cleared)
}

/// Lock `Documents`, surfacing poisoning as `recovery-error` instead of
/// silently recovering the authoritative state domain.
fn lock_documents<'a>(state: &'a AppState) -> Result<MutexGuard<'a, Documents>, ClearActiveError> {
    state.lock_documents().map_err(|_| {
        ClearActiveError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::FileSession;
    use crate::files::{canonicalize_existing, DiskSnapshot, TextEnvelope};
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Arc, OnceLock};
    use std::thread;
    use uuid::Uuid;

    static SCRATCH: OnceLock<PathBuf> = OnceLock::new();

    fn scratch_dir() -> &'static Path {
        SCRATCH.get_or_init(|| {
            let pid = std::process::id();
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .expect("clock before epoch")
                .as_nanos();
            let dir = std::env::temp_dir().join(format!("alizarin-r4c-new-{pid}-{nanos}"));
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

    /// Attach a session for `label` to a fresh fixture file.
    fn attach(state: &AppState, label: &str, dir: &Path) -> (Uuid, PathBuf) {
        let file = dir.join(format!("{label}.md"));
        fs::write(&file, b"# existing\n").expect("write fixture");
        let canonical = canonicalize_existing(&file).expect("canonicalize fixture");
        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical.clone(),
            baseline: DiskSnapshot::from_path(&canonical).expect("baseline"),
            envelope: TextEnvelope::detect(b"# existing\n"),
        };
        let id = session.id;
        state
            .lock_documents()
            .expect("fresh Documents lock")
            .attach_session(&label.to_owned(), session)
            .expect("attach session");
        (id, canonical)
    }

    fn window_state(state: &AppState, label: &str) -> (u64, Option<FileSession>) {
        let documents = state.lock_documents().expect("lock Documents");
        let window = documents.window(&label.to_owned()).expect("window");
        (window.epoch, window.active.clone())
    }

    fn owner_of(state: &AppState, canonical: &Path) -> Option<String> {
        state
            .lock_documents()
            .expect("lock Documents")
            .owner_of(canonical)
            .cloned()
    }

    #[test]
    fn clear_active_removes_session_and_path_owner() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("clear");
        let (_session_id, canonical) = attach(&state, "editor-1", &dir);

        assert_eq!(
            clear_active_core(&state, "editor-1"),
            Ok(ClearActiveResult::Cleared)
        );

        let (epoch, active) = window_state(&state, "editor-1");
        assert_eq!(epoch, 1);
        assert!(active.is_none(), "New must clear the active session");
        assert_eq!(
            owner_of(&state, &canonical),
            None,
            "New must release the active path owner"
        );
        assert!(
            state
                .lock_documents()
                .expect("lock Documents")
                .contains_window(&"editor-1".to_owned()),
            "the window stays registered"
        );
    }

    #[test]
    fn clear_active_increments_epoch() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("epoch");
        attach(&state, "editor-1", &dir);

        assert_eq!(window_state(&state, "editor-1").0, 0);
        assert!(clear_active_core(&state, "editor-1").is_ok());
        assert_eq!(window_state(&state, "editor-1").0, 1);

        // Consecutive News keep advancing the generation.
        assert!(clear_active_core(&state, "editor-1").is_ok());
        assert_eq!(window_state(&state, "editor-1").0, 2);
    }

    #[test]
    fn untitled_to_new_still_increments_epoch() {
        let state = AppState::new();
        register(&state, "editor-1");

        assert_eq!(window_state(&state, "editor-1").0, 0);
        assert!(clear_active_core(&state, "editor-1").is_ok());
        assert_eq!(window_state(&state, "editor-1").0, 1);
        assert!(
            window_state(&state, "editor-1").1.is_none(),
            "an Untitled New stays Untitled"
        );
    }

    #[test]
    fn clear_active_does_not_touch_other_windows() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("isolation");
        let (_w1_session, w1_file) = attach(&state, "editor-1", &dir);
        let (w2_session, w2_file) = attach(&state, "editor-2", &dir);

        assert!(clear_active_core(&state, "editor-1").is_ok());

        let (w2_epoch, w2_active) = window_state(&state, "editor-2");
        assert_eq!(w2_epoch, 0, "other windows' epochs are untouched");
        assert_eq!(w2_active.unwrap().id, w2_session);
        assert_eq!(owner_of(&state, &w2_file), Some("editor-2".to_owned()));

        // w1's old session is fully released.
        assert_eq!(owner_of(&state, &w1_file), None);
        assert!(
            window_state(&state, "editor-1").1.is_none(),
            "w1 is Untitled after New"
        );
    }

    #[test]
    fn clear_active_takes_no_markdown_and_stores_none() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("no-markdown");
        attach(&state, "editor-1", &dir);

        // `clear_active_core` structurally cannot accept Markdown (signature
        // has no text parameter), so a New can never persist editor content
        // into Rust state. The cleared window holds no session at all.
        assert!(clear_active_core(&state, "editor-1").is_ok());
        assert!(window_state(&state, "editor-1").1.is_none());
    }

    #[test]
    fn unregistered_caller_fails_closed() {
        let state = AppState::new();
        let err = clear_active_core(&state, "editor-99").expect_err("must fail");
        assert!(matches!(err, ClearActiveError::RecoveryError { .. }));
    }

    #[test]
    fn poisoned_documents_fails_closed_for_new() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let dir = test_dir("poison");
        attach(&state, "editor-1", &dir);

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        let result = clear_active_core(&state, "editor-1");
        assert!(
            matches!(result, Err(ClearActiveError::RecoveryError { .. })),
            "poisoned authoritative state must fail closed, got {result:?}"
        );

        // The failure is stable: later attempts still report recovery-error.
        assert!(matches!(
            clear_active_core(&state, "editor-1"),
            Err(ClearActiveError::RecoveryError { .. })
        ));
    }

    #[test]
    fn results_and_errors_serialize_with_stable_kinds() {
        assert_eq!(
            serde_json::to_string(&ClearActiveResult::Cleared).expect("serialize"),
            r#"{"kind":"cleared"}"#
        );
        assert_eq!(
            serde_json::to_string(&ClearActiveError::RecoveryError {
                message: "recovery boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"recovery-error","message":"recovery boom"}"#
        );
    }
}
