// R4A document/session state foundation (ARCHITECTURE.md §6,
// DOCUMENT_LIFECYCLE.md §6-7, FILE_SAFETY.md §7-8).
//
// This module is ONLY the Rust-core state model: the `Documents` identity
// domain and the small typed helpers needed to register windows, claim path
// ownership, insert/query/remove pending ops and validate op advancement.
// It implements no lifecycle flow (Open/Save/Save As/New), no dialogs, no
// dirty guard, no coordinator/service/repository layer and no Markdown text.
// The binding algorithms stay in the docs; later R4 phases compose the
// lifecycle on top of this state.
//
// Shape rules are pinned field-for-field by the `state_shape_*` tests below:
// - `Documents` has exactly windows / path_owners / pending_ops;
// - `WindowState` has exactly epoch / active / folder;
// - `FileSession` has exactly id / canonical_path / baseline / envelope;
// - `FolderContext` has exactly canonical_root / display_name;
// - `PendingDocumentOp` has exactly id / window / epoch / target_path /
//   kind / phase / candidate;
// - no stored type carries decoded Markdown text.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::files::{DiskSnapshot, TextEnvelope};

/// Stable identity of an editor window ("main", "editor-1", ...). Labels are
/// allocated by Rust; the renderer never chooses its own.
pub type WindowLabel = String;

/// The single document/session identity domain (ARCHITECTURE.md §6).
///
/// Each field is the ONLY registry of its kind in the application:
/// - `windows` is the only per-window epoch/session state;
/// - `path_owners` is the only final canonical-path → active-owner reverse
///   lookup;
/// - `pending_ops` is token + reservation + candidate in one map.
///
/// Lives behind `AppState.documents: Mutex<Documents>`. Hold that lock only
/// for short synchronous validation/mutation sections - never across awaits,
/// dialogs, disk I/O or PathLane waits (FILE_SAFETY.md §7-8).
pub struct Documents {
    pub windows: HashMap<WindowLabel, WindowState>,
    pub path_owners: HashMap<PathBuf, WindowLabel>,
    pub pending_ops: HashMap<Uuid, PendingDocumentOp>,
}

impl Documents {
    pub fn new() -> Self {
        Documents {
            windows: HashMap::new(),
            path_owners: HashMap::new(),
            pending_ops: HashMap::new(),
        }
    }

    /// Register an editor window (main window at setup, `editor-*` on
    /// creation). A fresh window starts at epoch 0 with no active session.
    pub fn register_window(&mut self, label: WindowLabel) -> Result<(), DocumentsError> {
        self.register_window_with_folder(label, None)
    }

    /// Register an editor window with an optional initial `FolderContext`.
    /// Used by `main` bootstrap/recreation to attach the effective Workspace root.
    pub fn register_window_with_folder(
        &mut self,
        label: WindowLabel,
        folder: Option<FolderContext>,
    ) -> Result<(), DocumentsError> {
        if self.windows.contains_key(&label) {
            return Err(DocumentsError::WindowAlreadyExists { window: label });
        }
        self.windows.insert(
            label,
            WindowState {
                epoch: 0,
                active: None,
                folder,
                folder_revision: 0,
            },
        );
        Ok(())
    }

    pub fn contains_window(&self, label: &WindowLabel) -> bool {
        self.windows.contains_key(label)
    }

    pub fn window(&self, label: &WindowLabel) -> Option<&WindowState> {
        self.windows.get(label)
    }

    pub fn window_mut(&mut self, label: &WindowLabel) -> Option<&mut WindowState> {
        self.windows.get_mut(label)
    }

    /// Authoritative Destroyed cleanup (DOCUMENT_LIFECYCLE.md §11): remove
    /// the window's active path ownership, its `WindowState` and ONLY that
    /// window's pending ops. Unrelated windows, sessions and ops are
    /// untouched.
    pub fn remove_window(&mut self, label: &WindowLabel) -> Option<WindowState> {
        let removed = self.windows.remove(label)?;
        self.path_owners.retain(|_, owner| owner != label);
        self.pending_ops.retain(|_, op| op.window != *label);
        Some(removed)
    }

    /// The active owner of a final canonical path, if any. This is the only
    /// canonical-path → window lookup in the application.
    pub fn owner_of(&self, path: &Path) -> Option<&WindowLabel> {
        self.path_owners.get(path)
    }

    /// Claim `session` as the window's active session, keeping `path_owners`
    /// coherent: the window's previous active session's ownership is
    /// released (if any) and the new canonical path is claimed.
    ///
    /// Rejected when another window already owns the new canonical path - one
    /// canonical file has at most one active Alizarin editing authority
    /// (PRD.md §3). On rejection the document domain is left unchanged.
    pub fn attach_session(
        &mut self,
        label: &WindowLabel,
        session: FileSession,
    ) -> Result<(), DocumentsError> {
        let Some(window) = self.windows.get_mut(label) else {
            return Err(DocumentsError::WindowNotFound {
                window: label.clone(),
            });
        };

        let new_path = session.canonical_path.clone();
        if let Some(owner) = self.path_owners.get(&new_path) {
            if owner != label {
                return Err(DocumentsError::PathAlreadyOwned {
                    path: new_path,
                    window: owner.clone(),
                });
            }
        }

        if let Some(previous) = window.active.replace(session) {
            if self.path_owners.get(&previous.canonical_path) == Some(label) {
                self.path_owners.remove(&previous.canonical_path);
            }
        }
        self.path_owners.insert(new_path, label.clone());
        Ok(())
    }

    /// Remove the window's active session (if any) and its path ownership.
    /// The window itself stays registered; its epoch is not changed here -
    /// epoch movement belongs to identity commits, which R4B implements.
    pub fn detach_session(&mut self, label: &WindowLabel) -> Option<FileSession> {
        let session = self.windows.get_mut(label)?.active.take()?;
        if self.path_owners.get(&session.canonical_path) == Some(label) {
            self.path_owners.remove(&session.canonical_path);
        }
        Some(session)
    }
    /// Clear the window's active identity (session + path ownership) and advance its epoch.
    /// Shared by New and active-file Trash cleanup (DOCUMENT_LIFECYCLE.md §10, R8_ARCHITECTURE_REVIEW_RESOLUTION.md §5).
    pub fn clear_active_identity(&mut self, label: &WindowLabel) -> Result<(), DocumentsError> {
        let window = self
            .windows
            .get_mut(label)
            .ok_or_else(|| DocumentsError::WindowNotFound {
                window: label.clone(),
            })?;
        if let Some(session) = window.active.take() {
            if self.path_owners.get(&session.canonical_path) == Some(label) {
                self.path_owners.remove(&session.canonical_path);
            }
        }
        window.epoch += 1;
        Ok(())
    }

    /// Register one in-flight identity transition. The window must exist;
    /// op ids are unique. Epoch/kind/phase validation belongs to
    /// `validate_op_advance` (DOCUMENT_LIFECYCLE.md §7).
    pub fn insert_pending_op(&mut self, op: PendingDocumentOp) -> Result<(), DocumentsError> {
        if !self.windows.contains_key(&op.window) {
            return Err(DocumentsError::WindowNotFound { window: op.window });
        }
        if self.pending_ops.contains_key(&op.id) {
            return Err(DocumentsError::PendingOpAlreadyExists { id: op.id });
        }
        self.pending_ops.insert(op.id, op);
        Ok(())
    }

    pub fn pending_op(&self, id: &Uuid) -> Option<&PendingDocumentOp> {
        self.pending_ops.get(id)
    }

    pub fn pending_op_mut(&mut self, id: &Uuid) -> Option<&mut PendingDocumentOp> {
        self.pending_ops.get_mut(id)
    }

    /// Any pending op that reserves `path` as its final target. Used by the
    /// Open/Save As owner/pending validation to reject duplicate final-target
    /// reservations with `busy` (DOCUMENT_LIFECYCLE.md §7).
    pub fn pending_op_targeting(&self, path: &Path) -> Option<&PendingDocumentOp> {
        self.file_reservations().find(|op| op.target_path == path)
    }

    /// Reload candidates are speculative reads of an already-owned file.
    /// Foreground operations may proceed and invalidate them.
    pub(crate) fn file_reservations(&self) -> impl Iterator<Item = &PendingDocumentOp> {
        self.pending_ops
            .values()
            .filter(|op| !matches!(op.kind, DocumentOpKind::Reload { .. }))
    }

    /// All pending ops belonging to one window. Other windows' ops are never
    /// returned.
    pub fn pending_ops_for_window<'a>(
        &'a self,
        label: &'a WindowLabel,
    ) -> impl Iterator<Item = &'a PendingDocumentOp> + 'a {
        self.pending_ops
            .values()
            .filter(move |op| &op.window == label)
    }

    /// Remove exactly one pending op by id. Other ops - including other ops
    /// of the same window, should any exist - are untouched.
    pub fn remove_pending_op(&mut self, id: Uuid) -> Option<PendingDocumentOp> {
        self.pending_ops.remove(&id)
    }

    /// Validation gate for every advance/commit (DOCUMENT_LIFECYCLE.md §7).
    /// Checks, in binding order:
    ///
    /// 1. the caller window still exists;
    /// 2. the op id exists;
    /// 3. the op belongs to the caller (a wrong caller never mutates/removes
    ///    a foreign op);
    /// 4. the caller's current epoch still matches the op's captured epoch
    ///    (stale same-caller work is superseded);
    /// 5. the op has the expected kind;
    /// 6. the op has the expected phase.
    pub fn validate_op_advance(
        &self,
        op_id: Uuid,
        caller: &WindowLabel,
        expected_kind: DocumentOpKind,
        expected_phase: DocumentOpPhase,
    ) -> Result<(), DocumentsError> {
        if !self.windows.contains_key(caller) {
            return Err(DocumentsError::WindowNotFound {
                window: caller.clone(),
            });
        }

        let Some(op) = self.pending_ops.get(&op_id) else {
            return Err(DocumentsError::PendingOpNotFound { id: op_id });
        };

        if &op.window != caller {
            return Err(DocumentsError::PendingOpCallerMismatch {
                id: op_id,
                caller: caller.clone(),
                window: op.window.clone(),
            });
        }

        let Some(window) = self.windows.get(caller) else {
            return Err(DocumentsError::WindowNotFound {
                window: caller.clone(),
            });
        };
        if window.epoch != op.epoch {
            return Err(DocumentsError::PendingOpEpochMismatch {
                id: op_id,
                expected: op.epoch,
                actual: window.epoch,
            });
        }

        if op.kind != expected_kind {
            return Err(DocumentsError::PendingOpKindMismatch {
                id: op_id,
                expected: expected_kind,
                actual: op.kind.clone(),
            });
        }

        if op.phase != expected_phase {
            return Err(DocumentsError::PendingOpPhaseMismatch {
                id: op_id,
                expected: expected_phase,
                actual: op.phase,
            });
        }

        Ok(())
    }

    /// Validates a `Routed` open op and rebinds its epoch to the caller window's current live epoch.
    ///
    /// This prevents legitimate Global Opens from becoming stale when earlier renderer-queued
    /// identity work (e.g. New / Save As / Folder Open) completed on the destination window
    /// before the routed open reached the head of the destination's identity queue.
    pub fn validate_and_rebind_routed_op(
        &mut self,
        op_id: Uuid,
        caller: &WindowLabel,
    ) -> Result<(), DocumentsError> {
        if !self.windows.contains_key(caller) {
            return Err(DocumentsError::WindowNotFound {
                window: caller.clone(),
            });
        }

        let Some(op) = self.pending_ops.get_mut(&op_id) else {
            return Err(DocumentsError::PendingOpNotFound { id: op_id });
        };

        if &op.window != caller {
            return Err(DocumentsError::PendingOpCallerMismatch {
                id: op_id,
                caller: caller.clone(),
                window: op.window.clone(),
            });
        }

        if op.kind != DocumentOpKind::Open {
            return Err(DocumentsError::PendingOpKindMismatch {
                id: op_id,
                expected: DocumentOpKind::Open,
                actual: op.kind.clone(),
            });
        }

        if op.phase != DocumentOpPhase::Routed {
            return Err(DocumentsError::PendingOpPhaseMismatch {
                id: op_id,
                expected: DocumentOpPhase::Routed,
                actual: op.phase,
            });
        }

        let window = self.windows.get(caller).expect("window exists");
        op.epoch = window.epoch;
        Ok(())
    }
}

impl Default for Documents {
    fn default() -> Self {
        Self::new()
    }
}

/// Per-window identity state (ARCHITECTURE.md §6).
///
/// `epoch` is the window's monotonic identity counter; every identity commit
/// increments it. `active` is the window's current `FileSession`, which
/// exists ONLY here - there is no second FileSession registry. `folder` is
/// the window's navigation context (R6, ARCHITECTURE.md §6 /
/// R6_FOLDER_SIDEBAR.md §3): zero or one `FolderContext` per window,
/// independent per window and never writable-file authority.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct WindowState {
    pub epoch: u64,
    pub active: Option<FileSession>,
    pub folder: Option<FolderContext>,
    pub folder_revision: u64,
}

impl WindowState {
    pub fn new() -> Self {
        WindowState {
            epoch: 0,
            active: None,
            folder: None,
            folder_revision: 0,
        }
    }
}

/// Active session of one registered window (DOCUMENT_LIFECYCLE.md §6).
///
/// Holds only file identity + baseline metadata. Decoded Markdown is never
/// stored here - the editor engine owns full content (ARCHITECTURE.md §4).
#[derive(Debug, Clone, PartialEq)]
pub struct FileSession {
    pub id: Uuid,
    pub canonical_path: PathBuf,
    pub baseline: DiskSnapshot,
    pub envelope: TextEnvelope,
}

/// Per-window folder navigation context (R6_FOLDER_SIDEBAR.md §3).
///
/// A `FolderContext` is navigation state only: it does NOT own files, does
/// not replace `path_owners`, stores no Markdown and never affects the
/// active `FileSession` or dirty state. `canonical_root` is the canonical
/// path of the folder the user opened; `display_name` is the renderer-facing
/// folder name. Multiple windows may browse the same folder independently;
/// closing a window removes only its own folder context.
#[derive(Debug, Clone, PartialEq)]
pub struct FolderContext {
    pub canonical_root: PathBuf,
    pub display_name: String,
}

/// Candidate captured from the single Open read (DOCUMENT_LIFECYCLE.md §6-8):
/// the exact `read_markdown().snapshot` + envelope that become the committed
/// session's baseline/envelope. No decoded text is stored.
#[derive(Debug, Clone, PartialEq)]
pub struct PendingFileCandidate {
    pub baseline: DiskSnapshot,
    pub envelope: TextEnvelope,
}

/// In-flight identity transition kind (DOCUMENT_LIFECYCLE.md §6).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DocumentOpKind {
    Open,
    SaveAs,
    Reload {
        generation: Option<u64>,
        session_id: Uuid,
        baseline: Box<DiskSnapshot>,
    },
}

/// In-flight phase (DOCUMENT_LIFECYCLE.md §7):
///
/// ```text
/// Open:   Reserved → Prepared → commit/remove
///                              ↘ abort/remove
/// SaveAs: Reserved → Written  → commit/remove
///                              ↘ abort/remove
/// ```
///
/// Terminal states are represented by REMOVING the op; there is deliberately
/// no second reservation/candidate/token registry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocumentOpPhase {
    Routed,
    Reserved,
    Prepared,
    Written,
}

/// One in-flight identity transition: token + reservation + candidate in a
/// single record (DOCUMENT_LIFECYCLE.md §6).
///
/// For Open and for Save As once the target exists, `target_path` is the
/// final canonical existing path. For Save As to a non-existing target it
/// may temporarily carry the canonical-parent + selected-basename provisional
/// path until the written target is re-canonicalized.
#[derive(Debug, Clone, PartialEq)]
pub struct PendingDocumentOp {
    pub id: Uuid,
    pub window: WindowLabel,
    pub epoch: u64,
    pub target_path: PathBuf,
    pub kind: DocumentOpKind,
    pub phase: DocumentOpPhase,
    pub(crate) search_target: Option<crate::directory_search::SearchOpenTarget>,
    pub candidate: Option<PendingFileCandidate>,
}

/// Typed failure of a `Documents` state-model operation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DocumentsError {
    /// The window label is already registered.
    WindowAlreadyExists { window: WindowLabel },
    /// The window label is not registered.
    WindowNotFound { window: WindowLabel },
    /// Another window already owns the final canonical path.
    PathAlreadyOwned { path: PathBuf, window: WindowLabel },
    /// A pending op with this id already exists.
    PendingOpAlreadyExists { id: Uuid },
    /// No pending op has this id.
    PendingOpNotFound { id: Uuid },
    /// The caller does not own this pending op.
    PendingOpCallerMismatch {
        id: Uuid,
        caller: WindowLabel,
        window: WindowLabel,
    },
    /// The window's epoch no longer matches the op's captured epoch.
    PendingOpEpochMismatch {
        id: Uuid,
        expected: u64,
        actual: u64,
    },
    /// The op has a different kind than the step expects.
    PendingOpKindMismatch {
        id: Uuid,
        expected: DocumentOpKind,
        actual: DocumentOpKind,
    },
    /// The op has a different phase than the step expects.
    PendingOpPhaseMismatch {
        id: Uuid,
        expected: DocumentOpPhase,
        actual: DocumentOpPhase,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(name: &str) -> WindowLabel {
        name.to_owned()
    }

    fn path(name: &str) -> PathBuf {
        PathBuf::from(format!("/canonical/{name}"))
    }

    fn session(path: &Path) -> FileSession {
        FileSession {
            id: Uuid::new_v4(),
            canonical_path: path.to_path_buf(),
            baseline: DiskSnapshot {
                exists: false,
                size: None,
                modified: None,
                raw_fingerprint: None,
            },
            envelope: TextEnvelope::new_default(),
        }
    }

    fn op(
        id: Uuid,
        window: &WindowLabel,
        epoch: u64,
        target: &Path,
        kind: DocumentOpKind,
        phase: DocumentOpPhase,
    ) -> PendingDocumentOp {
        PendingDocumentOp {
            id,
            window: window.clone(),
            epoch,
            target_path: target.to_path_buf(),
            kind,
            phase,
            search_target: None,
            candidate: None,
        }
    }

    fn two_windows() -> (Documents, WindowLabel, WindowLabel) {
        let mut docs = Documents::new();
        let w1 = window("editor-1");
        let w2 = window("editor-2");
        docs.register_window(w1.clone()).unwrap();
        docs.register_window(w2.clone()).unwrap();
        (docs, w1, w2)
    }

    #[test]
    fn window_registration_and_removal() {
        let mut docs = Documents::new();
        let w1 = window("editor-1");

        assert!(!docs.contains_window(&w1));
        assert_eq!(docs.window(&w1), None);

        docs.register_window(w1.clone()).expect("register");
        assert!(docs.contains_window(&w1));
        let state = docs.window(&w1).expect("window present");
        assert_eq!(state.epoch, 0, "fresh windows start at epoch 0");
        assert!(state.active.is_none(), "fresh windows have no session");

        assert_eq!(
            docs.register_window(w1.clone()),
            Err(DocumentsError::WindowAlreadyExists { window: w1.clone() }),
            "a label can only be registered once"
        );

        let removed = docs.remove_window(&w1).expect("window removed");
        assert_eq!(removed.epoch, 0);
        assert!(!docs.contains_window(&w1));

        assert_eq!(
            docs.remove_window(&w1),
            None,
            "removing an unknown window is a no-op"
        );
    }

    #[test]
    fn path_owner_uniqueness_basics() {
        let (mut docs, w1, w2) = two_windows();
        let a = path("a.md");
        let b = path("b.md");

        // Attaching to an unregistered window is rejected.
        let ghost = window("editor-99");
        assert_eq!(
            docs.attach_session(&ghost, session(&a)),
            Err(DocumentsError::WindowNotFound { window: ghost })
        );

        // First owner claims the canonical path.
        let s1 = session(&a);
        let s1_id = s1.id;
        docs.attach_session(&w1, s1).expect("w1 owns a.md");
        assert_eq!(docs.owner_of(&a), Some(&w1));
        assert_eq!(docs.window(&w1).unwrap().active.as_ref().unwrap().id, s1_id);

        // A second window cannot own the same canonical path.
        let competing = session(&a);
        assert_eq!(
            docs.attach_session(&w2, competing),
            Err(DocumentsError::PathAlreadyOwned {
                path: a.clone(),
                window: w1.clone()
            })
        );
        assert!(
            docs.window(&w2).unwrap().active.is_none(),
            "rejected attach must leave the window untouched"
        );
        assert_eq!(docs.owner_of(&a), Some(&w1), "ownership must be unchanged");

        // Re-attaching the same window to a new path releases the old owner
        // entry and claims the new one.
        let s2 = session(&b);
        docs.attach_session(&w1, s2).expect("w1 moves to b.md");
        assert_eq!(docs.owner_of(&a), None, "old ownership must be released");
        assert_eq!(docs.owner_of(&b), Some(&w1));
        assert_eq!(
            docs.window(&w1)
                .unwrap()
                .active
                .as_ref()
                .unwrap()
                .canonical_path,
            b
        );

        // Detach releases ownership but keeps the window registered.
        let detached = docs.detach_session(&w1).expect("detach");
        assert_eq!(detached.canonical_path, b);
        assert_eq!(docs.owner_of(&b), None);
        assert!(docs.contains_window(&w1));
        assert_eq!(docs.window(&w1).unwrap().active, None);

        // After release, the second window may claim the path.
        docs.attach_session(&w2, session(&b))
            .expect("w2 claims b.md");
        assert_eq!(docs.owner_of(&b), Some(&w2));
    }

    #[test]
    fn pending_ops_are_isolated_by_window_and_op_id() {
        let (mut docs, w1, w2) = two_windows();
        let a = path("a.md");
        let b = path("b.md");
        let op_a_id = Uuid::new_v4();
        let op_b_id = Uuid::new_v4();

        let op_a = op(
            op_a_id,
            &w1,
            0,
            &a,
            DocumentOpKind::Open,
            DocumentOpPhase::Reserved,
        );
        let op_b = op(
            op_b_id,
            &w2,
            0,
            &b,
            DocumentOpKind::SaveAs,
            DocumentOpPhase::Reserved,
        );

        docs.insert_pending_op(op_a.clone()).expect("insert w1 op");
        docs.insert_pending_op(op_b.clone()).expect("insert w2 op");

        // Duplicate op id is rejected; unregistered window is rejected.
        assert_eq!(
            docs.insert_pending_op(op_a.clone()),
            Err(DocumentsError::PendingOpAlreadyExists { id: op_a_id })
        );
        let ghost_op = op(
            Uuid::new_v4(),
            &window("editor-99"),
            0,
            &a,
            DocumentOpKind::Open,
            DocumentOpPhase::Reserved,
        );
        assert_eq!(
            docs.insert_pending_op(ghost_op),
            Err(DocumentsError::WindowNotFound {
                window: window("editor-99")
            })
        );

        // Each window validates its own op at its own phase.
        docs.validate_op_advance(
            op_a_id,
            &w1,
            DocumentOpKind::Open,
            DocumentOpPhase::Reserved,
        )
        .expect("w1 advances its own Open");
        docs.validate_op_advance(
            op_b_id,
            &w2,
            DocumentOpKind::SaveAs,
            DocumentOpPhase::Reserved,
        )
        .expect("w2 advances its own SaveAs");

        // A foreign caller can never advance another window's op.
        assert_eq!(
            docs.validate_op_advance(
                op_a_id,
                &w2,
                DocumentOpKind::Open,
                DocumentOpPhase::Reserved
            ),
            Err(DocumentsError::PendingOpCallerMismatch {
                id: op_a_id,
                caller: w2.clone(),
                window: w1.clone()
            })
        );
        assert_eq!(
            docs.validate_op_advance(
                op_b_id,
                &w1,
                DocumentOpKind::SaveAs,
                DocumentOpPhase::Reserved
            ),
            Err(DocumentsError::PendingOpCallerMismatch {
                id: op_b_id,
                caller: w1.clone(),
                window: w2.clone()
            })
        );

        // Unknown op id is rejected.
        let unknown_id = Uuid::new_v4();
        assert_eq!(
            docs.validate_op_advance(
                unknown_id,
                &w1,
                DocumentOpKind::Open,
                DocumentOpPhase::Reserved
            ),
            Err(DocumentsError::PendingOpNotFound { id: unknown_id })
        );

        // Per-window queries see only that window's ops.
        let w1_ops: Vec<&PendingDocumentOp> = docs.pending_ops_for_window(&w1).collect();
        assert_eq!(w1_ops.len(), 1);
        assert_eq!(w1_ops[0].id, op_a_id);
        let w2_ops: Vec<&PendingDocumentOp> = docs.pending_ops_for_window(&w2).collect();
        assert_eq!(w2_ops.len(), 1);
        assert_eq!(w2_ops[0].id, op_b_id);

        // Removing one op leaves the other window's op fully intact.
        let removed = docs.remove_pending_op(op_a_id).expect("op A removed");
        assert_eq!(removed.id, op_a_id);
        assert_eq!(docs.pending_op(&op_a_id), None);
        assert!(docs.pending_ops_for_window(&w1).next().is_none());
        docs.validate_op_advance(
            op_b_id,
            &w2,
            DocumentOpKind::SaveAs,
            DocumentOpPhase::Reserved,
        )
        .expect("op B unaffected by removing op A");
    }

    #[test]
    fn stale_epoch_and_wrong_kind_or_phase_are_rejected() {
        let (mut docs, w1, _) = two_windows();
        let a = path("a.md");
        let op_id = Uuid::new_v4();
        docs.insert_pending_op(op(
            op_id,
            &w1,
            0,
            &a,
            DocumentOpKind::Open,
            DocumentOpPhase::Reserved,
        ))
        .expect("insert op");

        // A stale epoch supersedes the op.
        docs.window_mut(&w1).unwrap().epoch = 1;
        assert_eq!(
            docs.validate_op_advance(op_id, &w1, DocumentOpKind::Open, DocumentOpPhase::Reserved),
            Err(DocumentsError::PendingOpEpochMismatch {
                id: op_id,
                expected: 0,
                actual: 1
            })
        );

        // Restore the epoch; wrong kind/phase are then rejected.
        docs.window_mut(&w1).unwrap().epoch = 0;
        assert_eq!(
            docs.validate_op_advance(
                op_id,
                &w1,
                DocumentOpKind::SaveAs,
                DocumentOpPhase::Reserved
            ),
            Err(DocumentsError::PendingOpKindMismatch {
                id: op_id,
                expected: DocumentOpKind::SaveAs,
                actual: DocumentOpKind::Open
            })
        );
        assert_eq!(
            docs.validate_op_advance(op_id, &w1, DocumentOpKind::Open, DocumentOpPhase::Prepared),
            Err(DocumentsError::PendingOpPhaseMismatch {
                id: op_id,
                expected: DocumentOpPhase::Prepared,
                actual: DocumentOpPhase::Reserved
            })
        );

        // A caller that is not a registered window is rejected up front.
        let ghost = window("editor-99");
        assert_eq!(
            docs.validate_op_advance(
                op_id,
                &ghost,
                DocumentOpKind::Open,
                DocumentOpPhase::Reserved
            ),
            Err(DocumentsError::WindowNotFound { window: ghost })
        );
    }

    #[test]
    fn pending_op_targeting_finds_only_the_matching_final_target() {
        let (mut docs, w1, w2) = two_windows();
        let a = path("a.md");
        let b = path("b.md");

        let op_a = op(
            Uuid::new_v4(),
            &w1,
            0,
            &a,
            DocumentOpKind::Open,
            DocumentOpPhase::Prepared,
        );
        let op_b = op(
            Uuid::new_v4(),
            &w2,
            0,
            &b,
            DocumentOpKind::Open,
            DocumentOpPhase::Reserved,
        );
        docs.insert_pending_op(op_a.clone()).unwrap();
        docs.insert_pending_op(op_b.clone()).unwrap();

        assert_eq!(docs.pending_op_targeting(&a).unwrap().id, op_a.id);
        assert_eq!(docs.pending_op_targeting(&b).unwrap().id, op_b.id);
        assert!(
            docs.pending_op_targeting(&path("c.md")).is_none(),
            "an unreserved final target has no pending conflict"
        );

        // After removal the target is free again.
        docs.remove_pending_op(op_a.id).unwrap();
        assert!(docs.pending_op_targeting(&a).is_none());
        assert_eq!(docs.pending_op_targeting(&b).unwrap().id, op_b.id);
    }

    #[test]
    fn removing_one_window_leaves_other_windows_untouched() {
        let (mut docs, w1, w2) = two_windows();
        let a = path("a.md");
        let b = path("b.md");

        let w1_session = session(&a);
        let w2_session = session(&b);
        let w2_session_id = w2_session.id;
        docs.attach_session(&w1, w1_session).expect("w1 owns a.md");
        docs.attach_session(&w2, w2_session).expect("w2 owns b.md");

        let w1_op_id = Uuid::new_v4();
        let w2_op_id = Uuid::new_v4();
        docs.insert_pending_op(op(
            w1_op_id,
            &w1,
            0,
            &a,
            DocumentOpKind::Open,
            DocumentOpPhase::Prepared,
        ))
        .expect("w1 op");
        docs.insert_pending_op(op(
            w2_op_id,
            &w2,
            0,
            &b,
            DocumentOpKind::SaveAs,
            DocumentOpPhase::Reserved,
        ))
        .expect("w2 op");

        // Authoritative Destroyed cleanup for w1 only.
        docs.remove_window(&w1).expect("w1 removed");

        // w1's session, ownership and ops are gone.
        assert!(!docs.contains_window(&w1));
        assert_eq!(docs.owner_of(&a), None);
        assert_eq!(docs.pending_op(&w1_op_id), None);
        assert!(docs.pending_ops_for_window(&w1).next().is_none());

        // w2 keeps its session, ownership and pending op untouched.
        assert!(docs.contains_window(&w2));
        assert_eq!(
            docs.window(&w2).unwrap().active.as_ref().unwrap().id,
            w2_session_id
        );
        assert_eq!(docs.owner_of(&b), Some(&w2));
        assert_eq!(docs.pending_op(&w2_op_id).unwrap().window, w2);
        docs.validate_op_advance(
            w2_op_id,
            &w2,
            DocumentOpKind::SaveAs,
            DocumentOpPhase::Reserved,
        )
        .expect("w2 op still valid after w1 destruction");
    }

    #[test]
    fn state_shape_is_exactly_the_contract_and_holds_no_markdown() {
        // Exact destructuring: adding ANY field to a stored type makes these
        // bindings fail to compile, pinning the binding shapes
        // (ARCHITECTURE.md §6, DOCUMENT_LIFECYCLE.md §6) - including "no
        // Markdown in Rust state" and "no second registry".
        let Documents {
            windows,
            path_owners,
            pending_ops,
        } = Documents::new();
        assert!(windows.is_empty());
        assert!(path_owners.is_empty());
        assert!(pending_ops.is_empty());

        let WindowState {
            epoch,
            active,
            folder,
            folder_revision,
        } = WindowState::new();
        assert_eq!(epoch, 0);
        assert!(active.is_none());
        assert!(folder.is_none());
        assert_eq!(folder_revision, 0);

        let a = path("a.md");
        let FileSession {
            id,
            canonical_path,
            baseline,
            envelope,
        } = session(&a);
        assert_ne!(id, Uuid::nil());
        assert_eq!(canonical_path, a);
        assert!(!baseline.exists);
        assert!(!envelope.bom);

        let FolderContext {
            canonical_root,
            display_name,
        } = FolderContext {
            canonical_root: PathBuf::from("/canonical/docs"),
            display_name: "docs".to_owned(),
        };
        assert_eq!(canonical_root, PathBuf::from("/canonical/docs"));
        assert_eq!(display_name, "docs");

        let PendingFileCandidate {
            baseline: candidate_baseline,
            envelope: candidate_envelope,
        } = PendingFileCandidate {
            baseline: DiskSnapshot {
                exists: false,
                size: None,
                modified: None,
                raw_fingerprint: Some(DiskSnapshot::raw_fingerprint(b"raw bytes")),
            },
            envelope: TextEnvelope::new_default(),
        };
        // Raw fingerprint only - never decoded text.
        let expected_fingerprint = DiskSnapshot::raw_fingerprint(b"raw bytes");
        assert_eq!(
            candidate_baseline.raw_fingerprint.as_deref(),
            Some(expected_fingerprint.as_str())
        );
        assert!(!candidate_envelope.bom);

        let op_id = Uuid::new_v4();
        let w1 = window("editor-1");
        let PendingDocumentOp {
            id: op_uuid,
            window: op_window,
            epoch: op_epoch,
            target_path,
            kind,
            phase,
            candidate,
            ..
        } = op(
            op_id,
            &w1,
            0,
            &a,
            DocumentOpKind::Open,
            DocumentOpPhase::Reserved,
        );
        assert_eq!(op_uuid, op_id);
        assert_eq!(op_window, w1);
        assert_eq!(op_epoch, 0);
        assert_eq!(target_path, a);
        assert_eq!(kind, DocumentOpKind::Open);
        assert_eq!(phase, DocumentOpPhase::Reserved);
        assert!(candidate.is_none());
    }

    #[test]
    fn register_window_with_folder_initializes_folder_context() {
        let mut docs = Documents::new();
        let folder = FolderContext {
            canonical_root: PathBuf::from("/test/workspace"),
            display_name: "workspace".to_string(),
        };
        docs.register_window_with_folder("main".to_string(), Some(folder.clone()))
            .expect("register main with folder");

        let state = docs.window(&"main".to_string()).expect("main exists");
        assert_eq!(state.epoch, 0);
        assert_eq!(state.active, None);
        assert_eq!(state.folder, Some(folder));

        // Duplicate registration fails
        let err = docs
            .register_window_with_folder("main".to_string(), None)
            .unwrap_err();
        assert!(matches!(err, DocumentsError::WindowAlreadyExists { .. }));
    }
}
