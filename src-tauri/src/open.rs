// R4C Open identity core (DOCUMENT_LIFECYCLE.md §7-8, FILE_SAFETY.md §2, §5).
//
// This module implements the Rust side of Open as a two-phase identity
// transition on top of the existing `Documents` / `PendingDocumentOp` state:
//
// ```text
// native Open dialog (command layer only)
// → cancel: no identity change
// → canonicalize existing target
// → acquire final target file PathLane
// → short Documents validation (owner + pending reservation) and insert
//   Open/Reserved
// → read_markdown(target) while the lane is held - one read yields the
//   Markdown + TextEnvelope + exact DiskSnapshot baseline
// → store that exact candidate and advance to Prepared
// → release lane
// → return opId + markdown + displayPath
// ```
//
// `commit_open_core` validates the full caller/window/epoch/op/kind/phase
// contract, attaches the new `FileSession`, moves path ownership, increments
// the window epoch and removes the op. `abort_open_core` removes only the
// caller's own Open op (never a Save As reservation or a foreign op) and is
// idempotent. No decoded Markdown is ever stored in Rust state; the prepared
// Markdown crosses the command boundary once and the editor engine owns it
// from there (ARCHITECTURE.md §4).
//
// The renderer never supplies a path: the native dialog runs on the
// privileged side and only its resolved selection reaches this core
// (DOCUMENT_LIFECYCLE.md §8).

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::MutexGuard;

use serde::Serialize;
use uuid::Uuid;

use crate::documents::{
    DocumentOpKind, DocumentOpPhase, Documents, DocumentsError, FileSession, PendingDocumentOp,
    PendingFileCandidate, WindowLabel,
};
use crate::files::{
    canonicalize_existing, decode_markdown, read_markdown, scoped, FileError, ReadMarkdown,
};
use crate::quit::{WindowInstanceId, WindowRouteAdmission};
use crate::state::AppState;

/// Typed outcome of an Open prepare (DOCUMENT_LIFECYCLE.md §13).
///
/// `already-open` and `busy` are operational outcomes, not modal errors; the
/// renderer decides how much surface they need. `canceled` normally produces
/// no feedback at all.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum OpenDocumentResult {
    /// The user dismissed the native Open dialog. Nothing changed.
    Canceled,
    /// The target is reserved and read; the renderer replaces its content
    /// and calls `commit_open` with `opId`.
    Prepared {
        op_id: Uuid,
        markdown: String,
        display_path: String,
    },
    /// The final canonical target is actively owned by another window. No
    /// second writer is created; `window` names the owner the renderer can
    /// focus.
    AlreadyOpen {
        window: WindowLabel,
        display_path: String,
    },
    /// Another window already holds a pending final-target reservation for
    /// the same canonical path.
    Busy { display_path: String },
}

/// Focus checks only consult the active file in the calling window.
#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum DocumentReloadResult {
    Unchanged,
    Changed,
    Unavailable,
    Superseded,
    Prepared {
        op_id: Uuid,
        markdown: String,
        display_path: String,
    },
}

/// Typed result of a successful Open commit.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum OpenCommitResult {
    /// The new `FileSession` is active, path ownership moved, the window
    /// epoch incremented and the pending op removed. `session_id` is the
    /// Rust-issued id future Normal Saves must use.
    Committed {
        session_id: Uuid,
        display_path: String,
    },
}

/// Typed result of an abort; always `aborted`, including repeated calls.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum AbortOpenResult {
    Aborted,
}

/// Stable semantic errors of the Open core.
///
/// `message` fields are Rust/OS diagnostics for logs only - never renderer
/// user copy (DOCUMENT_LIFECYCLE.md §13).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum OpenDocumentError {
    /// The op no longer matches the caller's current epoch, phase or
    /// existence - stale same-caller work. The stale op (if any) is removed
    /// by the caller.
    Superseded { op_id: String },
    /// The final canonical target became actively owned by another window
    /// between prepare and commit. The reservation is removed; the old
    /// identity remains.
    AlreadyOpen {
        window: WindowLabel,
        display_path: String,
    },
    /// The target could not be canonicalized or read.
    ReadFailed { message: String },
    /// Authoritative document state cannot be trusted (poisoned `Documents`
    /// lock or unregistered caller). Fail closed; never silently recover.
    RecoveryError { message: String },
    /// Operation denied because the application is shutting down or route admission is closed.
    Quitting { message: String },
}

impl OpenDocumentError {
    fn read_failed(err: FileError) -> Self {
        OpenDocumentError::ReadFailed {
            message: err.to_string(),
        }
    }

    pub(crate) fn read_failed_message(message: impl Into<String>) -> Self {
        OpenDocumentError::ReadFailed {
            message: message.into(),
        }
    }

    pub(crate) fn recovery_error(message: impl Into<String>) -> Self {
        OpenDocumentError::RecoveryError {
            message: message.into(),
        }
    }

    pub(crate) fn quitting(message: impl Into<String>) -> Self {
        OpenDocumentError::Quitting {
            message: message.into(),
        }
    }

    fn superseded(op_id: Uuid) -> Self {
        OpenDocumentError::Superseded {
            op_id: op_id.to_string(),
        }
    }
}

/// Open flow from the renderer's perspective: the command layer resolves the
/// native dialog, and a canceled dialog must not reach any state mutation.
///
/// `picked` is the dialog's resolved selection (`None` = canceled). This
/// seam keeps the cancel contract testable without a Tauri runtime: cancel
/// returns `Canceled` and touches no state, no lane and no file.
pub fn open_flow(
    state: &AppState,
    caller: &str,
    picked: Option<PathBuf>,
) -> Result<OpenDocumentResult, OpenDocumentError> {
    let Some(selected) = picked else {
        return Ok(OpenDocumentResult::Canceled);
    };
    open_prepare_core(state, caller, &selected)
}

/// Prepare one Open identity transition for a dialog-selected target.
///
/// Binding order (FILE_SAFETY.md §8): canonicalize first, then acquire the
/// final file PathLane, then short `Documents` sections around the single
/// `read_markdown` call. `Documents` is never held across the read.
pub fn open_prepare_core(
    state: &AppState,
    caller: &str,
    selected: &Path,
) -> Result<OpenDocumentResult, OpenDocumentError> {
    let canonical = canonicalize_existing(selected).map_err(OpenDocumentError::read_failed)?;
    let display_path = display_path(&canonical);

    // Final file lane: serialize this Open against other same-path work.
    let lane_guard = state.path_lanes().acquire(&canonical);
    let _lane = lane_guard.lock();

    // Short Documents section while the lane is held: owner + pending
    // reservation validation, then insert Open/Reserved.
    let op_id = {
        let mut documents = lock_documents(state)?;
        let epoch = {
            let window = documents.window(&caller.to_owned()).ok_or_else(|| {
                OpenDocumentError::recovery_error("caller window is not registered")
            })?;

            if let Some(owner) = documents.owner_of(&canonical) {
                if owner != caller {
                    // Actively owned by another window: never create a second
                    // writer. No reservation, no read, no state change.
                    return Ok(OpenDocumentResult::AlreadyOpen {
                        window: owner.clone(),
                        display_path,
                    });
                }
            }

            if documents.pending_op_targeting(&canonical).is_some() {
                // Conflicting final pending reservation: busy.
                return Ok(OpenDocumentResult::Busy { display_path });
            }

            window.epoch
        };

        let op_id = Uuid::new_v4();
        documents
            .insert_pending_op(PendingDocumentOp {
                id: op_id,
                window: caller.to_owned(),
                epoch,
                target_path: canonical.clone(),
                kind: DocumentOpKind::Open,
                phase: DocumentOpPhase::Reserved,
                search_target: None,
                candidate: None,
            })
            .map_err(|err| {
                OpenDocumentError::recovery_error(format!(
                    "cannot insert Open reservation: {err:?}"
                ))
            })?;
        op_id
    };

    // Single-handle read while the lane is held: Markdown + envelope + the
    // exact DiskSnapshot baseline come from ONE opened file
    // (FILE_SAFETY.md §5). No second independent snapshot is taken.
    let read = match read_markdown(&canonical) {
        Ok(read) => read,
        Err(err) => {
            // A failed prepare must not leave a stale busy reservation
            // behind; remove the caller's own Open op. The cleanup is
            // fallible: if Documents is poisoned the authoritative state
            // cannot be trusted, and `recovery-error` outranks the original
            // read failure (fail closed, never downgrade to read-failed).
            cleanup_own_open_op(state, caller, op_id)?;
            return Err(OpenDocumentError::read_failed(err));
        }
    };

    // Short Documents section: advance the same op Reserved → Prepared with
    // the candidate captured from that exact read. The read above is real
    // work during which another thread may have moved the window's epoch, so
    // the advance re-validates the full DOCUMENT_LIFECYCLE.md §7 contract.
    {
        let mut documents = lock_documents(state)?;
        mark_open_prepared(
            &mut documents,
            caller,
            op_id,
            PendingFileCandidate {
                baseline: read.snapshot,
                envelope: read.envelope,
            },
        )?;
    }

    Ok(OpenDocumentResult::Prepared {
        op_id,
        markdown: read.markdown,
        display_path,
    })
}

/// Advance one Open op Reserved → Prepared with the single-read candidate.
///
/// Every advance validates the full §7 contract: window exists + current
/// epoch matches + op id exists + op belongs to caller + expected kind +
/// expected phase. A foreign op is never modified or removed (its internal
/// caller mismatch surfaces as the stable `superseded` outcome -
/// DOCUMENT_LIFECYCLE.md §13 has no foreign-op kind); stale same-caller work
/// returns `superseded` and removes only its own op.
fn mark_open_prepared(
    documents: &mut Documents,
    caller: &str,
    op_id: Uuid,
    candidate: PendingFileCandidate,
) -> Result<(), OpenDocumentError> {
    match documents.validate_op_advance(
        op_id,
        &caller.to_owned(),
        DocumentOpKind::Open,
        DocumentOpPhase::Reserved,
    ) {
        Ok(()) => {}
        Err(DocumentsError::PendingOpCallerMismatch { .. }) => {
            return Err(OpenDocumentError::superseded(op_id));
        }
        Err(DocumentsError::WindowNotFound { .. }) => {
            return Err(OpenDocumentError::recovery_error(
                "caller window is not registered",
            ));
        }
        Err(_stale) => {
            // Missing op, stale epoch, wrong kind or wrong phase: this op can
            // never become Prepared. Cleanup is limited to the caller's own op.
            documents.remove_pending_op(op_id);
            return Err(OpenDocumentError::superseded(op_id));
        }
    }

    let op = documents
        .pending_op_mut(&op_id)
        .expect("validated op exists");
    op.candidate = Some(candidate);
    op.phase = DocumentOpPhase::Prepared;
    Ok(())
}

fn mark_routed_prepared(
    documents: &mut Documents,
    caller: &str,
    op_id: Uuid,
    candidate: PendingFileCandidate,
) -> Result<(), OpenDocumentError> {
    match documents.validate_op_advance(
        op_id,
        &caller.to_owned(),
        DocumentOpKind::Open,
        DocumentOpPhase::Routed,
    ) {
        Ok(()) => {}
        Err(DocumentsError::PendingOpCallerMismatch { .. }) => {
            return Err(OpenDocumentError::superseded(op_id));
        }
        Err(DocumentsError::WindowNotFound { .. }) => {
            return Err(OpenDocumentError::recovery_error(
                "caller window is not registered",
            ));
        }
        Err(_stale) => {
            // Missing op, stale epoch, wrong kind or wrong phase: this op can
            // never become Prepared. Cleanup is limited to the caller's own op.
            documents.remove_pending_op(op_id);
            return Err(OpenDocumentError::superseded(op_id));
        }
    }

    let op = documents
        .pending_op_mut(&op_id)
        .expect("validated op exists");
    op.candidate = Some(candidate);
    op.phase = DocumentOpPhase::Prepared;
    Ok(())
}

/// Commit a Prepared Open: attach the new `FileSession`, move path
/// ownership, increment the window epoch and remove the op.
///
/// Validation follows DOCUMENT_LIFECYCLE.md §7 exactly: window exists +
/// current epoch matches + op belongs to caller + expected kind + expected
/// phase. Wrong callers never mutate or remove a foreign op; stale
/// same-caller work returns `superseded` and removes only its own op.
pub fn commit_open_core(
    state: &AppState,
    caller: &str,
    op_id: Uuid,
) -> Result<OpenCommitResult, OpenDocumentError> {
    let documents = lock_documents(state)?;
    let scoped = documents.pending_op(&op_id)
        .filter(|op| op.window == caller && op.phase == DocumentOpPhase::Prepared)
        .and_then(|op| op.search_target.as_ref().map(|proof| (op.target_path.clone(), proof.clone())));
    if let Some((path, proof)) = scoped {
        drop(documents);
        let lane = state.path_lanes().acquire(&path);
        let _path_lane = lane.lock();
        if proof.open().is_err() {
            cleanup_own_open_op(state, caller, op_id)?;
            return Err(OpenDocumentError::superseded(op_id));
        }
        return commit_open_locked(lock_documents(state)?, caller, op_id);
    }
    commit_open_locked(documents, caller, op_id)
}

fn commit_open_locked(
    mut documents: MutexGuard<'_, Documents>,
    caller: &str,
    op_id: Uuid,
) -> Result<OpenCommitResult, OpenDocumentError> {
    if !documents.contains_window(&caller.to_owned()) {
        return Err(OpenDocumentError::recovery_error(
            "caller window is not registered",
        ));
    }

    match documents.validate_op_advance(
        op_id,
        &caller.to_owned(),
        DocumentOpKind::Open,
        DocumentOpPhase::Prepared,
    ) {
        Ok(()) => {}
        Err(DocumentsError::PendingOpCallerMismatch { .. }) => {
            // The caller does not own this op; it is never modified or
            // removed. The internal mismatch surfaces as `superseded`.
            return Err(OpenDocumentError::superseded(op_id));
        }
        Err(DocumentsError::WindowNotFound { .. }) => {
            unreachable!("caller existence was checked above")
        }
        Err(_stale) => {
            // Missing op, stale epoch, wrong kind or wrong phase: this op can
            // never commit. Cleanup is limited to the caller's own op.
            documents.remove_pending_op(op_id);
            return Err(OpenDocumentError::superseded(op_id));
        }
    }

    let op = documents
        .pending_op(&op_id)
        .expect("validated op exists")
        .clone();
    activate_prepared_file(&mut documents, caller, op)
}

fn activate_prepared_file(
    documents: &mut Documents,
    caller: &str,
    op: PendingDocumentOp,
) -> Result<OpenCommitResult, OpenDocumentError> {
    let op_id = op.id;
    let Some(candidate) = op.candidate else {
        // A Prepared op always carries the single-read candidate; a missing
        // candidate means invariant corruption - fail closed on the op.
        documents.remove_pending_op(op_id);
        return Err(OpenDocumentError::superseded(op_id));
    };

    let display_path = display_path(&op.target_path);
    let session = FileSession {
        id: Uuid::new_v4(),
        canonical_path: op.target_path,
        baseline: candidate.baseline,
        envelope: candidate.envelope,
    };

    if let Err(err) = documents.attach_session(&caller.to_owned(), session) {
        // The lane was released after prepare, so another window may have
        // claimed the path in between. The reservation is no longer valid.
        documents.remove_pending_op(op_id);
        return match err {
            DocumentsError::PathAlreadyOwned { window, .. } => {
                Err(OpenDocumentError::AlreadyOpen {
                    window,
                    display_path,
                })
            }
            other => Err(OpenDocumentError::recovery_error(format!(
                "cannot attach Open session: {other:?}"
            ))),
        };
    }

    documents
        .window_mut(&caller.to_owned())
        .expect("caller is registered")
        .epoch += 1;
    documents.remove_pending_op(op_id);

    let session_id = documents
        .window(&caller.to_owned())
        .and_then(|window| window.active.as_ref())
        .map(|session| session.id)
        .expect("session attached above");
    Ok(OpenCommitResult::Committed {
        session_id,
        display_path,
    })
}

/// Stage a read of the same canonical file while the renderer is free to
/// continue editing. The pending record stores only metadata and is not a
/// reservation against an explicit Open, Save As, or move.
pub(crate) fn prepare_document_reload_core(
    state: &AppState,
    caller: &WindowInstanceId,
    session_id: Uuid,
    allow_reload: bool,
) -> Result<DocumentReloadResult, OpenDocumentError> {
    use DocumentReloadResult::*;

    if !reload_allowed(state, caller) {
        return Ok(Superseded);
    }
    let (epoch, path) = {
        let documents = lock_documents(state)?;
        let Some((epoch, session)) = reload_session(&documents, caller, session_id) else {
            return Ok(Superseded);
        };
        (epoch, session.canonical_path.clone())
    };

    let lane_guard = state.path_lanes().acquire(&path);
    let _lane = lane_guard.lock();
    {
        let documents = lock_documents(state)?;
        if !reload_session(&documents, caller, session_id)
            .is_some_and(|(current, session)| current == epoch && session.canonical_path == path)
        {
            return Ok(Superseded);
        }
    }

    let read = read_reload_file(&path);
    if !reload_allowed(state, caller) {
        return Ok(Superseded);
    }
    let mut documents = lock_documents(state)?;
    let Some((current_epoch, session)) = reload_session(&documents, caller, session_id) else {
        return Ok(Superseded);
    };
    if current_epoch != epoch || session.canonical_path != path {
        return Ok(Superseded);
    }
    let Some(read) = read else {
        return Ok(Unavailable);
    };
    if read.snapshot.materially_matches(&session.baseline) {
        return Ok(Unchanged);
    }
    if !allow_reload {
        return Ok(Changed);
    }

    let kind = DocumentOpKind::Reload {
        generation: caller.generation,
        session_id,
        baseline: Box::new(session.baseline.clone()),
    };
    // A fresh candidate supersedes any prior unconsumed candidate from this
    // exact window. A lost IPC response cannot accumulate pending records.
    documents
        .pending_ops
        .retain(|_, op| !reload_matches_window(op, caller));
    let op_id = Uuid::new_v4();
    let display_path = display_path(&path);
    documents
        .insert_pending_op(PendingDocumentOp {
            id: op_id,
            window: caller.label.clone(),
            epoch,
            target_path: path,
            kind,
            phase: DocumentOpPhase::Prepared,
            search_target: None,
            candidate: Some(PendingFileCandidate {
                baseline: read.snapshot,
                envelope: read.envelope,
            }),
        })
        .map_err(|error| OpenDocumentError::recovery_error(format!("cannot stage reload: {error:?}")))?;
    Ok(Prepared {
        op_id,
        markdown: read.markdown,
        display_path,
    })
}

fn read_reload_file(path: &Path) -> Option<ReadMarkdown> {
    // Resolve the authoritative path without accepting a replacement symlink
    // or reparse point at any component. An editor's atomic replacement with
    // a different regular file at this same path is allowed.
    let parent = scoped::directory(path.parent()?).ok()?;
    let mut file = scoped::child_file(&parent, path.file_name()?).ok()?;
    let metadata = file.metadata().ok()?;
    let mut raw = Vec::new();
    file.read_to_end(&mut raw).ok()?;
    decode_markdown(path, metadata, raw).ok()
}

pub(crate) fn commit_document_reload_core(
    state: &AppState,
    caller: &WindowInstanceId,
    op_id: Uuid,
) -> Result<OpenCommitResult, OpenDocumentError> {
    let path = {
        let documents = lock_documents(state)?;
        documents
            .pending_op(&op_id)
            .filter(|op| reload_matches_window(op, caller))
            .ok_or_else(|| OpenDocumentError::superseded(op_id))?
            .target_path
            .clone()
    };
    let lane_guard = state.path_lanes().acquire(&path);
    let _lane = lane_guard.lock();
    let allowed = reload_allowed(state, caller);
    let mut documents = lock_documents(state)?;
    let op = documents
        .pending_op(&op_id)
        .filter(|op| reload_matches_window(op, caller))
        .cloned()
        .ok_or_else(|| OpenDocumentError::superseded(op_id))?;
    let DocumentOpKind::Reload {
        session_id, baseline, ..
    } = &op.kind else {
        unreachable!("reload_matches_window requires a reload operation");
    };
    let current = reload_session(&documents, caller, *session_id);
    if !allowed
        || op.phase != DocumentOpPhase::Prepared
        || !current.is_some_and(|(epoch, session)| {
            epoch == op.epoch
                && session.canonical_path == path
                && session.baseline.materially_matches(baseline)
        })
    {
        documents.remove_pending_op(op_id);
        return Err(OpenDocumentError::superseded(op_id));
    }
    activate_prepared_file(&mut documents, &caller.label, op)
}

pub(crate) fn abort_document_reload_core(
    state: &AppState,
    caller: &WindowInstanceId,
    op_id: Uuid,
) -> Result<AbortOpenResult, OpenDocumentError> {
    let mut documents = lock_documents(state)?;
    if let Some(op) = documents.pending_op(&op_id) {
        if !reload_matches_window(op, caller) {
            return Err(OpenDocumentError::superseded(op_id));
        }
        documents.remove_pending_op(op_id);
    }
    Ok(AbortOpenResult::Aborted)
}

fn reload_matches_window(op: &PendingDocumentOp, caller: &WindowInstanceId) -> bool {
    op.window == caller.label
        && matches!(op.kind, DocumentOpKind::Reload { generation, .. } if generation == caller.generation)
}

fn reload_allowed(state: &AppState, caller: &WindowInstanceId) -> bool {
    caller
        .generation
        .is_none_or(|generation| state.coordinator().generation() == generation)
        && state.app_quit().route_admission_gate() == WindowRouteAdmission::Open
}

fn reload_session<'a>(
    documents: &'a Documents,
    caller: &WindowInstanceId,
    session_id: Uuid,
) -> Option<(u64, &'a FileSession)> {
    let window = documents.window(&caller.label)?;
    let session = window.active.as_ref()?;
    if session.id != session_id
        || documents.owner_of(&session.canonical_path) != Some(&caller.label)
        || documents
            .file_reservations()
            .any(|op| op.window == caller.label)
    {
        return None;
    }
    Some((window.epoch, session))
}

/// Abort the caller's own Open op. Idempotent: aborting an unknown/already
/// removed op succeeds as a no-op. Only `Open` ops are aborted - a
/// same-window op of another kind (e.g. a future Save As reservation) is
/// never removed, and a foreign op is never mutated or removed either.
pub fn abort_open_core(
    state: &AppState,
    caller: &str,
    op_id: Uuid,
) -> Result<AbortOpenResult, OpenDocumentError> {
    let mut documents = lock_documents(state)?;
    if !documents.contains_window(&caller.to_owned()) {
        return Err(OpenDocumentError::recovery_error(
            "caller window is not registered",
        ));
    }

    let Some(op) = documents.pending_op(&op_id) else {
        return Ok(AbortOpenResult::Aborted);
    };
    if op.window != caller {
        // Foreign op: preserved. The internal caller mismatch surfaces as the
        // stable `superseded` outcome.
        return Err(OpenDocumentError::superseded(op_id));
    }
    if op.kind != DocumentOpKind::Open {
        // Same-window non-Open op (e.g. Save As): abortOpen must not delete
        // it; this is not the op this abort targets.
        return Err(OpenDocumentError::superseded(op_id));
    }

    documents.remove_pending_op(op_id);
    Ok(AbortOpenResult::Aborted)
}

/// Lock `Documents`, surfacing poisoning as `recovery-error` instead of
/// silently recovering the authoritative state domain.
fn lock_documents<'a>(state: &'a AppState) -> Result<MutexGuard<'a, Documents>, OpenDocumentError> {
    state.lock_documents().map_err(|_| {
        OpenDocumentError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    })
}

/// Remove the caller's own Open op, if any, after a failed read.
///
/// Fallible: a poisoned `Documents` lock surfaces as `recovery-error`
/// instead of being silently swallowed, so an untrustworthy state domain is
/// never downgraded to a recoverable error. Cleanup is strictly scoped to
/// the caller's own `DocumentOpKind::Open` op; foreign ops and same-window
/// non-Open ops (e.g. future Save As reservations) are never removed.
fn cleanup_own_open_op(
    state: &AppState,
    caller: &str,
    op_id: Uuid,
) -> Result<(), OpenDocumentError> {
    let mut documents = lock_documents(state)?;
    let Some(op) = documents.pending_op(&op_id) else {
        return Ok(());
    };
    if op.window == caller && op.kind == DocumentOpKind::Open {
        documents.remove_pending_op(op_id);
    }
    Ok(())
}

/// The renderer-facing display identity: the file name of the final
/// canonical path. The full writable path is never exposed to the renderer.
pub(crate) fn display_path(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// Prepare a Routed Open identity transition.
///
/// Follows FILE_SAFETY.md §8: short initial Documents validation, releases
/// Documents before acquiring target PathLane, short revalidation, releases
/// Documents during the single read_markdown I/O, and short Documents revalidation
/// when marking Prepared with the candidate.
pub fn prepare_routed_open_core(
    state: &AppState,
    caller: &str,
    op_id: Uuid,
) -> Result<OpenDocumentResult, OpenDocumentError> {
    let (canonical_target, search_target) = {
        let mut documents = lock_documents(state)?;
        match documents.validate_and_rebind_routed_op(op_id, &caller.to_owned()) {
            Ok(()) => {}
            Err(DocumentsError::PendingOpCallerMismatch { .. }) => {
                return Err(OpenDocumentError::superseded(op_id));
            }
            Err(DocumentsError::WindowNotFound { .. }) => {
                return Err(OpenDocumentError::recovery_error(
                    "caller window is not registered",
                ));
            }
            Err(_stale) => {
                documents.remove_pending_op(op_id);
                return Err(OpenDocumentError::superseded(op_id));
            }
        }

        let op = documents
            .pending_op(&op_id)
            .expect("validated op exists");
        let canonical_target = op.target_path.clone();
        let search_target = op.search_target.clone();

        let is_owned_by_other = documents
            .owner_of(&canonical_target)
            .filter(|o| o != &caller)
            .cloned();
        if let Some(owner) = is_owned_by_other {
            documents.remove_pending_op(op_id);
            return Ok(OpenDocumentResult::AlreadyOpen {
                window: owner,
                display_path: display_path(&canonical_target),
            });
        }

        let is_busy = documents
            .file_reservations()
            .any(|o| o.target_path == canonical_target && o.id != op_id);
        if is_busy {
            documents.remove_pending_op(op_id);
            return Ok(OpenDocumentResult::Busy {
                display_path: display_path(&canonical_target),
            });
        }

        (canonical_target, search_target)
    };

    let lane_guard = state.path_lanes().acquire(&canonical_target);
    let _lane = lane_guard.lock();

    {
        let mut documents = lock_documents(state)?;
        let is_owned_by_other = documents
            .owner_of(&canonical_target)
            .filter(|o| o != &caller)
            .cloned();
        if let Some(owner) = is_owned_by_other {
            documents.remove_pending_op(op_id);
            return Ok(OpenDocumentResult::AlreadyOpen {
                window: owner,
                display_path: display_path(&canonical_target),
            });
        }

        let is_busy = documents
            .file_reservations()
            .any(|o| o.target_path == canonical_target && o.id != op_id);
        if is_busy {
            documents.remove_pending_op(op_id);
            return Ok(OpenDocumentResult::Busy {
                display_path: display_path(&canonical_target),
            });
        }
    }

    let read = match search_target {
        Some(target) => target.read(&canonical_target).map_err(|error| error.to_string()),
        None => read_markdown(&canonical_target).map_err(|error| error.to_string()),
    };
    let read = match read {
        Ok(read) => read,
        Err(err) => {
            cleanup_own_open_op(state, caller, op_id)?;
            return Err(OpenDocumentError::read_failed_message(err));
        }
    };

    {
        let mut documents = lock_documents(state)?;
        mark_routed_prepared(
            &mut documents,
            caller,
            op_id,
            PendingFileCandidate {
                baseline: read.snapshot,
                envelope: read.envelope,
            },
        )?;
    }

    let display_path = display_path(&canonical_target);

    Ok(OpenDocumentResult::Prepared {
        op_id,
        markdown: read.markdown,
        display_path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::{canonicalize_existing, read_markdown, DiskSnapshot, TextEnvelope};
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
            let dir = std::env::temp_dir().join(format!("alizarin-r4c-open-{pid}-{nanos}"));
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

    /// Create a fixture file and return its canonical path.
    fn fixture(dir: &Path, name: &str, raw: &[u8]) -> PathBuf {
        let file = dir.join(name);
        fs::write(&file, raw).expect("write fixture file");
        canonicalize_existing(&file).expect("canonicalize fixture")
    }

    /// Attach a session mirroring an Open baseline (FILE_SAFETY.md §5) and
    /// return its session id.
    fn attach(state: &AppState, label: &str, canonical: &Path) -> Uuid {
        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical.to_path_buf(),
            baseline: DiskSnapshot::from_path(canonical).expect("baseline"),
            envelope: TextEnvelope::detect(&fs::read(canonical).expect("read fixture")),
        };
        let id = session.id;
        state
            .lock_documents()
            .expect("fresh Documents lock")
            .attach_session(&label.to_owned(), session)
            .expect("attach session");
        id
    }

    #[test]
    fn reload_commits_the_exact_atomic_replacement_read_during_prepare() {
        use crate::files::atomic_write;
        use crate::save::{save_document_core, SaveDocumentResult};

        let state = AppState::new();
        let caller = WindowInstanceId::editor("editor-1");
        register(&state, &caller.label);
        let file = fixture(&test_dir("reload"), "draft.md", b"# original\n");
        let session_id = attach(&state, &caller.label, &file);
        assert_eq!(
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap(),
            DocumentReloadResult::Unchanged
        );

        let external = b"\xEF\xBB\xBF# external\r\n";
        atomic_write(&file, external).unwrap();
        assert_eq!(
            prepare_document_reload_core(&state, &caller, session_id, false).unwrap(),
            DocumentReloadResult::Changed
        );
        assert!(state.lock_documents().unwrap().pending_ops.is_empty());

        let DocumentReloadResult::Prepared { op_id, markdown, display_path } =
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap()
        else {
            panic!("expected a prepared reload");
        };
        assert_eq!(markdown, "# external\n");
        assert_eq!(display_path, "draft.md");
        assert!(state.lock_documents().unwrap().pending_op_targeting(&file).is_none());
        assert_eq!(active(&state, &caller.label).unwrap().id, session_id);

        atomic_write(&file, b"# changed again\n").unwrap();
        let OpenCommitResult::Committed { session_id: new_id, .. } =
            commit_document_reload_core(&state, &caller, op_id).unwrap();
        let current = active(&state, &caller.label).unwrap();
        assert_ne!(new_id, session_id);
        assert_eq!(current.id, new_id);
        assert_eq!(current.canonical_path, file);
        assert_eq!(current.envelope, TextEnvelope::detect(external));
        assert_eq!(
            current.baseline.raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(external))
        );
        assert_eq!(epoch_of(&state, &caller.label), 1);
        let docs = state.lock_documents().unwrap();
        assert_eq!(docs.owner_of(&file), Some(&caller.label));
        assert!(docs.pending_ops.is_empty());
        drop(docs);
        assert_eq!(
            save_document_core(&state, &caller.label, new_id, "# local\n").unwrap(),
            SaveDocumentResult::Conflict
        );
        assert_eq!(fs::read(&file).unwrap(), b"# changed again\n");
    }

    #[test]
    fn unavailable_reload_keeps_the_prior_session_and_baseline() {
        let state = AppState::new();
        let caller = WindowInstanceId::editor("editor-1");
        register(&state, &caller.label);
        let file = fixture(&test_dir("reload-unavailable"), "draft.md", b"# original\n");
        let session_id = attach(&state, &caller.label, &file);
        let prior = active(&state, &caller.label);

        fs::remove_file(&file).unwrap();
        assert_eq!(
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap(),
            DocumentReloadResult::Unavailable
        );
        fs::write(&file, b"\xff").unwrap();
        assert_eq!(
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap(),
            DocumentReloadResult::Unavailable
        );
        assert_eq!(active(&state, &caller.label), prior);
        assert!(state.lock_documents().unwrap().pending_ops.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn reload_does_not_follow_a_replacement_symlink() {
        let state = AppState::new();
        let caller = WindowInstanceId::editor("editor-1");
        register(&state, &caller.label);
        let dir = test_dir("reload-link");
        let file = fixture(&dir, "draft.md", b"# original\n");
        let session_id = attach(&state, &caller.label, &file);
        let target = fixture(&dir, "other.md", b"# unrelated\n");
        fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(target, &file).unwrap();
        assert_eq!(
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap(),
            DocumentReloadResult::Unavailable
        );
        assert_eq!(active(&state, &caller.label).unwrap().id, session_id);
    }

    #[test]
    fn reload_rejects_foreign_and_moved_sessions() {
        let state = AppState::new();
        let caller = WindowInstanceId::editor("editor-1");
        let foreign = WindowInstanceId::editor("editor-2");
        register(&state, &caller.label);
        register(&state, &foreign.label);
        let dir = test_dir("reload-move");
        let file = fixture(&dir, "draft.md", b"# original\n");
        let session_id = attach(&state, &caller.label, &file);
        fs::write(&file, b"# external\n").unwrap();
        let DocumentReloadResult::Prepared { op_id, .. } =
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap()
        else {
            panic!("expected a prepared reload");
        };
        assert_eq!(
            prepare_document_reload_core(&state, &foreign, session_id, true).unwrap(),
            DocumentReloadResult::Superseded
        );
        assert!(abort_document_reload_core(&state, &foreign, op_id).is_err());
        assert!(commit_document_reload_core(&state, &foreign, op_id).is_err());
        assert!(op_of(&state, op_id).is_some());

        let moved = fixture(&dir, "moved.md", b"# external\n");
        let mut session = active(&state, &caller.label).unwrap();
        session.canonical_path = moved.clone();
        state.lock_documents().unwrap().attach_session(&caller.label, session).unwrap();
        // Files move keeps both the session UUID and epoch.
        assert_eq!(epoch_of(&state, &caller.label), 0);
        assert!(matches!(
            commit_document_reload_core(&state, &caller, op_id),
            Err(OpenDocumentError::Superseded { .. })
        ));
        assert_eq!(active(&state, &caller.label).unwrap().canonical_path, moved);
        assert!(op_of(&state, op_id).is_none());
    }

    #[test]
    fn reload_commit_and_abort_require_the_preparing_main_generation() {
        let state = AppState::new();
        let crate::bootstrap::EnsureMainDecision::BeginBootstrap { generation, .. } =
            state.coordinator().prepare_ensure_main().unwrap()
        else {
            panic!("expected a new main window generation");
        };
        let caller = WindowInstanceId::main(generation);
        let other = WindowInstanceId::main(generation + 1);
        register(&state, &caller.label);
        let file = fixture(&test_dir("reload-generation"), "draft.md", b"# original\n");
        let session_id = attach(&state, &caller.label, &file);
        fs::write(&file, b"# external\n").unwrap();
        let DocumentReloadResult::Prepared { op_id, .. } =
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap()
        else {
            panic!("expected a prepared reload");
        };

        assert_eq!(
            prepare_document_reload_core(&state, &other, session_id, true).unwrap(),
            DocumentReloadResult::Superseded
        );
        assert!(abort_document_reload_core(&state, &other, op_id).is_err());
        assert!(commit_document_reload_core(&state, &other, op_id).is_err());
        assert!(op_of(&state, op_id).is_some());
        assert!(commit_document_reload_core(&state, &caller, op_id).is_ok());
        assert!(op_of(&state, op_id).is_none());
    }

    #[test]
    fn reload_discards_a_candidate_if_save_advanced_the_active_baseline() {
        use crate::save::{save_document_core, SaveDocumentResult};

        let state = AppState::new();
        let caller = WindowInstanceId::editor("editor-1");
        register(&state, &caller.label);
        let file = fixture(&test_dir("reload-save"), "draft.md", b"# original\n");
        let session_id = attach(&state, &caller.label, &file);
        fs::write(&file, b"# external\n").unwrap();
        let DocumentReloadResult::Prepared { op_id, .. } =
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap()
        else {
            panic!("expected a prepared reload");
        };

        fs::write(&file, b"# original\n").unwrap();
        assert_eq!(
            save_document_core(&state, &caller.label, session_id, "# local\n").unwrap(),
            SaveDocumentResult::Saved
        );
        assert!(matches!(
            commit_document_reload_core(&state, &caller, op_id),
            Err(OpenDocumentError::Superseded { .. })
        ));
        assert_eq!(active(&state, &caller.label).unwrap().id, session_id);
        assert!(op_of(&state, op_id).is_none());
        assert_eq!(fs::read(&file).unwrap(), b"# local\n");
    }

    #[test]
    fn unconsumed_reload_candidate_does_not_block_routed_open_after_switching_files() {
        let state = AppState::new();
        let caller = WindowInstanceId::editor("editor-1");
        let other = "editor-2".to_owned();
        register(&state, &caller.label);
        register(&state, &other);
        let dir = test_dir("reload-switch");
        let file = fixture(&dir, "draft.md", b"# original\n");
        let next = fixture(&dir, "next.md", b"# second file\n");
        let session_id = attach(&state, &caller.label, &file);
        fs::write(&file, b"# external\n").unwrap();
        let DocumentReloadResult::Prepared { op_id: reload, .. } =
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap()
        else {
            panic!("expected a prepared reload");
        };

        let OpenDocumentResult::Prepared { op_id: open_next, .. } =
            open_prepare_core(&state, &caller.label, &next).unwrap()
        else {
            panic!("expected switching to the next file to succeed");
        };
        commit_open_core(&state, &caller.label, open_next).unwrap();
        let routed = Uuid::new_v4();
        state.lock_documents().unwrap().insert_pending_op(PendingDocumentOp {
            id: routed,
            window: other.clone(),
            epoch: 0,
            target_path: file.clone(),
            kind: DocumentOpKind::Open,
            phase: DocumentOpPhase::Routed,
            search_target: None,
            candidate: None,
        }).unwrap();
        assert!(matches!(
            prepare_routed_open_core(&state, &other, routed).unwrap(),
            OpenDocumentResult::Prepared { .. }
        ));
        commit_open_core(&state, &other, routed).unwrap();
        assert!(matches!(
            commit_document_reload_core(&state, &caller, reload),
            Err(OpenDocumentError::Superseded { .. })
        ));
        assert_eq!(active(&state, &caller.label).unwrap().canonical_path, next);
        assert_eq!(active(&state, &other).unwrap().canonical_path, file);
        assert!(op_of(&state, reload).is_none());
    }

    #[test]
    fn newer_reload_replaces_only_the_callers_candidate_and_quit_discards_it() {
        let state = AppState::new();
        let caller = WindowInstanceId::editor("editor-1");
        register(&state, &caller.label);
        let file = fixture(&test_dir("reload-retry"), "draft.md", b"# original\n");
        let session_id = attach(&state, &caller.label, &file);
        fs::write(&file, b"# external\n").unwrap();
        let DocumentReloadResult::Prepared { op_id: old, .. } =
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap()
        else {
            panic!("expected a prepared reload");
        };
        let DocumentReloadResult::Prepared { op_id, .. } =
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap()
        else {
            panic!("expected a replacement reload");
        };
        assert_eq!(abort_document_reload_core(&state, &caller, old), Ok(AbortOpenResult::Aborted));
        assert!(op_of(&state, old).is_none());
        assert!(op_of(&state, op_id).is_some());

        state.app_quit().begin_sealing().unwrap();
        assert_eq!(
            prepare_document_reload_core(&state, &caller, session_id, true).unwrap(),
            DocumentReloadResult::Superseded
        );
        assert!(matches!(
            commit_document_reload_core(&state, &caller, op_id),
            Err(OpenDocumentError::Superseded { .. })
        ));
        assert!(op_of(&state, op_id).is_none());
        assert_eq!(active(&state, &caller.label).unwrap().id, session_id);
    }

    fn active(state: &AppState, label: &str) -> Option<FileSession> {
        state
            .lock_documents()
            .expect("lock Documents")
            .window(&label.to_owned())
            .expect("window")
            .active
            .clone()
    }

    fn epoch_of(state: &AppState, label: &str) -> u64 {
        state
            .lock_documents()
            .expect("lock Documents")
            .window(&label.to_owned())
            .expect("window")
            .epoch
    }

    fn owner_of(state: &AppState, canonical: &Path) -> Option<String> {
        state
            .lock_documents()
            .expect("lock Documents")
            .owner_of(canonical)
            .cloned()
    }

    fn op_of(state: &AppState, op_id: Uuid) -> Option<PendingDocumentOp> {
        state
            .lock_documents()
            .expect("lock Documents")
            .pending_op(&op_id)
            .cloned()
    }

    #[test]
    fn open_cancel_changes_no_state() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("cancel");
        let file = fixture(&dir, "a.md", b"# a\n");
        let old_session_id = attach(&state, "editor-1", &file);
        let old_epoch = epoch_of(&state, "editor-1");

        let result = open_flow(&state, "editor-1", None);

        assert_eq!(result, Ok(OpenDocumentResult::Canceled));
        assert_eq!(epoch_of(&state, "editor-1"), old_epoch);
        assert_eq!(
            active(&state, "editor-1").unwrap().id,
            old_session_id,
            "cancel must keep the active session"
        );
        assert_eq!(owner_of(&state, &file), Some("editor-1".to_owned()));
        assert!(
            state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .is_empty(),
            "cancel must not create a reservation"
        );
        assert_eq!(
            state.path_lanes().tracked_lane_count(),
            0,
            "cancel must not touch the path lanes"
        );
    }

    #[test]
    fn open_prepare_uses_the_exact_read_markdown_snapshot() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("exact-snapshot");
        // BOM + CRLF: the baseline must fingerprint raw bytes, not normalized
        // text, and the envelope must come from the same read.
        let raw = b"\xEF\xBB\xBF# title\r\n\r\nbody\r\n";
        let file = fixture(&dir, "doc.md", raw);

        let result = open_prepare_core(&state, "editor-1", &file).expect("prepare");
        let OpenDocumentResult::Prepared {
            op_id,
            markdown,
            display_path,
        } = result
        else {
            panic!("expected Prepared, got {result:?}");
        };

        // The returned Markdown/displayPath mirror the read result.
        let read = read_markdown(&file).expect("single-handle read");
        assert_eq!(markdown, read.markdown);
        assert_eq!(display_path, "doc.md");

        // The op candidate must be the EXACT snapshot + envelope from that
        // read - never a second independent from_path snapshot.
        let op = op_of(&state, op_id).expect("op exists");
        assert_eq!(op.phase, DocumentOpPhase::Prepared);
        let candidate = op.candidate.expect("Prepared op carries candidate");
        assert_eq!(candidate.baseline, read.snapshot);
        assert_eq!(candidate.envelope, read.envelope);
        assert_eq!(
            candidate.baseline.raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(raw)),
            "baseline fingerprints raw on-disk bytes, BOM + CRLF included"
        );
    }

    #[test]
    fn open_prepare_does_not_change_the_active_session() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("no-early-switch");
        let old_file = fixture(&dir, "old.md", b"# old\n");
        let new_file = fixture(&dir, "new.md", b"# new\n");
        let old_session_id = attach(&state, "editor-1", &old_file);

        let result = open_prepare_core(&state, "editor-1", &new_file).expect("prepare");
        let OpenDocumentResult::Prepared { op_id, .. } = result else {
            panic!("expected Prepared, got {result:?}");
        };

        let session = active(&state, "editor-1").expect("old session still active");
        assert_eq!(session.id, old_session_id);
        assert_eq!(session.canonical_path, old_file);
        assert_eq!(
            epoch_of(&state, "editor-1"),
            0,
            "prepare must not bump epoch"
        );
        assert_eq!(owner_of(&state, &old_file), Some("editor-1".to_owned()));
        assert_eq!(
            owner_of(&state, &new_file),
            None,
            "new target not owned yet"
        );
        assert_eq!(
            op_of(&state, op_id).unwrap().phase,
            DocumentOpPhase::Prepared
        );
    }

    #[test]
    fn commit_open_switches_session_owner_and_epoch() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("commit");
        let old_file = fixture(&dir, "old.md", b"# old\n");
        let new_file = fixture(&dir, "new.md", b"# new content\n");
        let old_session_id = attach(&state, "editor-1", &old_file);

        let OpenDocumentResult::Prepared { op_id, .. } =
            open_prepare_core(&state, "editor-1", &new_file).expect("prepare")
        else {
            panic!("expected Prepared")
        };

        let result = commit_open_core(&state, "editor-1", op_id).expect("commit");
        let OpenCommitResult::Committed {
            session_id,
            display_path,
        } = result;

        let session = active(&state, "editor-1").expect("new session active");
        assert_eq!(session.id, session_id);
        assert_ne!(
            session.id, old_session_id,
            "a new FileSession must be attached"
        );
        assert_eq!(session.canonical_path, new_file);
        assert_eq!(display_path, "new.md");
        assert_eq!(
            epoch_of(&state, "editor-1"),
            1,
            "commit bumps epoch exactly once"
        );
        assert_eq!(
            owner_of(&state, &new_file),
            Some("editor-1".to_owned()),
            "path ownership moves to the new target"
        );
        assert_eq!(
            owner_of(&state, &old_file),
            None,
            "the previous canonical path is released"
        );
        assert_eq!(op_of(&state, op_id), None, "the op is removed");
    }

    #[test]
    fn external_change_between_prepare_and_commit_is_detected_by_the_next_save() {
        use crate::save::{save_document_core, SaveDocumentResult};

        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("prepare-commit-race");
        let old_file = fixture(&dir, "old.md", b"# old\n");
        let new_file = fixture(&dir, "new.md", b"# prepared content\n");
        attach(&state, "editor-1", &old_file);

        let OpenDocumentResult::Prepared {
            op_id, markdown, ..
        } = open_prepare_core(&state, "editor-1", &new_file).expect("prepare")
        else {
            panic!("expected Prepared")
        };
        assert_eq!(markdown, "# prepared content\n");

        // The file changes externally between Open preparation and identity
        // commit. The committed baseline must still describe the content that
        // was prepared and placed in the editor - it is NEVER refreshed with
        // a second path snapshot (FILE_SAFETY.md §5, DOCUMENT_LIFECYCLE.md §8).
        fs::write(&new_file, b"# external replacement\n").unwrap();

        let OpenCommitResult::Committed { session_id, .. } =
            commit_open_core(&state, "editor-1", op_id).expect("commit");

        let session = active(&state, "editor-1").expect("committed session active");
        assert_eq!(session.id, session_id);
        assert_eq!(
            session.baseline.raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"# prepared content\n")),
            "the committed baseline must be the exact prepared snapshot"
        );

        // The next Normal Save sees the disk mismatch against that baseline
        // and conflicts without overwriting the external bytes.
        assert_eq!(
            save_document_core(&state, "editor-1", session_id, "# my edit\n"),
            Ok(SaveDocumentResult::Conflict)
        );
        assert_eq!(fs::read(&new_file).unwrap(), b"# external replacement\n");
        assert_eq!(
            active(&state, "editor-1")
                .expect("session")
                .baseline
                .raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"# prepared content\n")),
            "the conflict must leave the committed baseline untouched"
        );
    }

    #[test]
    fn abort_open_preserves_the_old_identity() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("abort");
        let old_file = fixture(&dir, "old.md", b"# old\n");
        let new_file = fixture(&dir, "new.md", b"# new\n");
        let old_session_id = attach(&state, "editor-1", &old_file);

        let OpenDocumentResult::Prepared { op_id, .. } =
            open_prepare_core(&state, "editor-1", &new_file).expect("prepare")
        else {
            panic!("expected Prepared")
        };

        assert_eq!(
            abort_open_core(&state, "editor-1", op_id),
            Ok(AbortOpenResult::Aborted)
        );

        let session = active(&state, "editor-1").expect("old session still active");
        assert_eq!(session.id, old_session_id);
        assert_eq!(session.canonical_path, old_file);
        assert_eq!(epoch_of(&state, "editor-1"), 0, "abort must not bump epoch");
        assert_eq!(owner_of(&state, &old_file), Some("editor-1".to_owned()));
        assert_eq!(owner_of(&state, &new_file), None);
        assert_eq!(op_of(&state, op_id), None, "the op is removed");

        // Idempotent: aborting the already-removed op is a no-op success.
        assert_eq!(
            abort_open_core(&state, "editor-1", op_id),
            Ok(AbortOpenResult::Aborted)
        );
    }

    #[test]
    fn duplicate_active_owner_returns_already_open_with_owner_window() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("already-open");
        let file = fixture(&dir, "shared.md", b"# shared\n");
        attach(&state, "editor-1", &file);

        let result = open_prepare_core(&state, "editor-2", &file).expect("prepare call");
        assert_eq!(
            result,
            OpenDocumentResult::AlreadyOpen {
                window: "editor-1".to_owned(),
                display_path: "shared.md".to_owned(),
            }
        );

        // No second writer, no reservation, no session change.
        assert!(active(&state, "editor-2").is_none());
        assert_eq!(epoch_of(&state, "editor-2"), 0);
        assert!(state
            .lock_documents()
            .expect("lock Documents")
            .pending_ops_for_window(&"editor-2".to_owned())
            .next()
            .is_none());
        assert_eq!(owner_of(&state, &file), Some("editor-1".to_owned()));
    }

    #[test]
    fn duplicate_pending_final_target_returns_busy() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("busy");
        let file = fixture(&dir, "shared.md", b"# shared\n");

        let OpenDocumentResult::Prepared { op_id, .. } =
            open_prepare_core(&state, "editor-1", &file).expect("w1 prepare")
        else {
            panic!("expected Prepared")
        };

        let result = open_prepare_core(&state, "editor-2", &file).expect("w2 prepare call");
        assert_eq!(
            result,
            OpenDocumentResult::Busy {
                display_path: "shared.md".to_owned()
            }
        );

        // w1's reservation is untouched; w2 gained nothing.
        assert_eq!(
            op_of(&state, op_id).unwrap().phase,
            DocumentOpPhase::Prepared
        );
        assert_eq!(epoch_of(&state, "editor-2"), 0);
        assert!(active(&state, "editor-2").is_none());
        assert!(state
            .lock_documents()
            .expect("lock Documents")
            .pending_ops_for_window(&"editor-2".to_owned())
            .next()
            .is_none());
    }

    #[test]
    fn wrong_caller_cannot_commit_or_abort_a_foreign_op() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("foreign");
        let file = fixture(&dir, "a.md", b"# a\n");

        let OpenDocumentResult::Prepared { op_id, .. } =
            open_prepare_core(&state, "editor-1", &file).expect("w1 prepare")
        else {
            panic!("expected Prepared")
        };

        // Foreign commit is rejected with the stable `superseded` outcome and
        // mutates nothing.
        let err = commit_open_core(&state, "editor-2", op_id).expect_err("foreign commit");
        assert_eq!(
            err,
            OpenDocumentError::Superseded {
                op_id: op_id.to_string()
            }
        );
        assert_eq!(
            op_of(&state, op_id).unwrap().phase,
            DocumentOpPhase::Prepared,
            "foreign commit must not remove the op"
        );
        assert!(active(&state, "editor-2").is_none());
        assert_eq!(epoch_of(&state, "editor-1"), 0);

        // Foreign abort is rejected with `superseded` and mutates nothing.
        let err = abort_open_core(&state, "editor-2", op_id).expect_err("foreign abort");
        assert_eq!(
            err,
            OpenDocumentError::Superseded {
                op_id: op_id.to_string()
            }
        );
        assert_eq!(
            op_of(&state, op_id).unwrap().phase,
            DocumentOpPhase::Prepared
        );

        // The owner can still commit normally afterwards.
        assert!(commit_open_core(&state, "editor-1", op_id).is_ok());
        assert_eq!(owner_of(&state, &file), Some("editor-1".to_owned()));
    }

    #[test]
    fn abort_open_never_removes_a_same_window_non_open_op() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("abort-kind");
        let file = fixture(&dir, "a.md", b"# a\n");

        // A future Save As reservation lives in the same pending_ops
        // registry; abortOpen(opId) must never delete it.
        let save_as_id = Uuid::new_v4();
        {
            let mut documents = state.lock_documents().expect("lock Documents");
            documents
                .insert_pending_op(PendingDocumentOp {
                    id: save_as_id,
                    window: "editor-1".to_owned(),
                    epoch: 0,
                    target_path: file.clone(),
                    kind: DocumentOpKind::SaveAs,
                    phase: DocumentOpPhase::Reserved,
                    search_target: None,
                    candidate: None,
                })
                .expect("insert SaveAs op");
        }

        let err = abort_open_core(&state, "editor-1", save_as_id).expect_err("must not abort");
        assert_eq!(
            err,
            OpenDocumentError::Superseded {
                op_id: save_as_id.to_string()
            }
        );
        let op = op_of(&state, save_as_id).expect("SaveAs op is preserved");
        assert_eq!(op.kind, DocumentOpKind::SaveAs);
        assert_eq!(op.phase, DocumentOpPhase::Reserved);

        // Unknown/already-removed ids stay idempotent, and a genuine own Open
        // op still aborts normally. (The SaveAs reservation must be removed
        // first: it reserves the same final target, so an Open of that path
        // would be busy while it exists.)
        assert_eq!(
            abort_open_core(&state, "editor-1", Uuid::new_v4()),
            Ok(AbortOpenResult::Aborted)
        );
        state
            .lock_documents()
            .expect("lock Documents")
            .remove_pending_op(save_as_id);
        let OpenDocumentResult::Prepared { op_id, .. } =
            open_prepare_core(&state, "editor-1", &file).expect("prepare")
        else {
            panic!("expected Prepared")
        };
        assert_eq!(
            abort_open_core(&state, "editor-1", op_id),
            Ok(AbortOpenResult::Aborted)
        );
        assert_eq!(op_of(&state, op_id), None);
    }

    #[test]
    fn prepare_advance_rejects_epoch_change_before_prepared() {
        let mut documents = Documents::new();
        documents
            .register_window("editor-1".to_owned())
            .expect("register window");
        let target = test_dir("stale-advance").join("a.md");
        let op_id = Uuid::new_v4();

        // Simulate the prepare after it inserted Open/Reserved (epoch 0):
        // the read is in flight when a concurrent identity commit (e.g. New)
        // moves the window's epoch past the op.
        documents
            .insert_pending_op(PendingDocumentOp {
                id: op_id,
                window: "editor-1".to_owned(),
                epoch: 0,
                target_path: target.clone(),
                kind: DocumentOpKind::Open,
                phase: DocumentOpPhase::Reserved,
                search_target: None,
                candidate: None,
            })
            .expect("insert Reserved op");
        documents.window_mut(&"editor-1".to_owned()).unwrap().epoch = 1;

        let err = mark_open_prepared(
            &mut documents,
            "editor-1",
            op_id,
            PendingFileCandidate {
                baseline: DiskSnapshot {
                    exists: false,
                    size: None,
                    modified: None,
                    raw_fingerprint: None,
                },
                envelope: TextEnvelope::new_default(),
            },
        )
        .expect_err("a stale advance must not produce Prepared");

        assert_eq!(
            err,
            OpenDocumentError::Superseded {
                op_id: op_id.to_string()
            }
        );
        assert!(
            documents.pending_op(&op_id).is_none(),
            "the stale own reservation is cleaned up"
        );
        assert!(documents
            .window(&"editor-1".to_owned())
            .unwrap()
            .active
            .is_none());
    }

    #[test]
    fn stale_epoch_commit_is_superseded_and_removes_only_own_op() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("stale-epoch");
        let file = fixture(&dir, "a.md", b"# a\n");

        let OpenDocumentResult::Prepared { op_id, .. } =
            open_prepare_core(&state, "editor-1", &file).expect("prepare")
        else {
            panic!("expected Prepared")
        };

        // Move the window's epoch past the op (e.g. a New committed first).
        state
            .lock_documents()
            .expect("lock Documents")
            .window_mut(&"editor-1".to_owned())
            .unwrap()
            .epoch = 1;

        let err = commit_open_core(&state, "editor-1", op_id).expect_err("stale commit");
        assert_eq!(
            err,
            OpenDocumentError::Superseded {
                op_id: op_id.to_string()
            }
        );
        assert_eq!(op_of(&state, op_id), None, "stale own op is cleaned up");
        assert!(
            active(&state, "editor-1").is_none(),
            "a stale commit must not attach a session"
        );
        assert_eq!(epoch_of(&state, "editor-1"), 1, "no additional bump");
        assert_eq!(owner_of(&state, &file), None);
    }

    #[test]
    fn commit_of_reserved_phase_is_superseded() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("stale-phase");
        let file = fixture(&dir, "a.md", b"# a\n");

        let OpenDocumentResult::Prepared { op_id, .. } =
            open_prepare_core(&state, "editor-1", &file).expect("prepare")
        else {
            panic!("expected Prepared")
        };

        // Rewind the op to Reserved (invariant corruption / wrong flow).
        state
            .lock_documents()
            .expect("lock Documents")
            .pending_op_mut(&op_id)
            .unwrap()
            .phase = DocumentOpPhase::Reserved;

        let err = commit_open_core(&state, "editor-1", op_id).expect_err("wrong phase commit");
        assert_eq!(
            err,
            OpenDocumentError::Superseded {
                op_id: op_id.to_string()
            }
        );
        assert_eq!(op_of(&state, op_id), None);
        assert!(active(&state, "editor-1").is_none());
    }

    #[test]
    fn one_windows_operations_do_not_affect_another_window() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("isolation");
        let file_a = fixture(&dir, "a.md", b"# a\n");
        let file_b = fixture(&dir, "b.md", b"# b\n");
        let w2_session_id = attach(&state, "editor-2", &file_b);

        let OpenDocumentResult::Prepared { op_id: op_a, .. } =
            open_prepare_core(&state, "editor-1", &file_a).expect("w1 prepare")
        else {
            panic!("expected Prepared")
        };
        let OpenDocumentResult::Prepared { op_id: op_b, .. } =
            open_prepare_core(&state, "editor-2", &file_b).expect("w2 prepare")
        else {
            panic!("expected Prepared")
        };

        // w1 commits; w2's reservation, session and epoch must be untouched.
        assert!(commit_open_core(&state, "editor-1", op_a).is_ok());
        assert_eq!(
            op_of(&state, op_b).unwrap().phase,
            DocumentOpPhase::Prepared,
            "w2's op survives w1's commit"
        );
        assert_eq!(active(&state, "editor-2").unwrap().id, w2_session_id);
        assert_eq!(epoch_of(&state, "editor-2"), 0);
        assert_eq!(owner_of(&state, &file_b), Some("editor-2".to_owned()));

        // w2 aborts; w1's committed identity must be untouched.
        assert!(abort_open_core(&state, "editor-2", op_b).is_ok());
        assert_eq!(epoch_of(&state, "editor-1"), 1);
        assert_eq!(owner_of(&state, &file_a), Some("editor-1".to_owned()));
        assert_eq!(active(&state, "editor-1").unwrap().canonical_path, file_a);
    }

    #[test]
    fn read_failure_removes_the_reservation_and_preserves_identity() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("read-fail");
        let old_file = fixture(&dir, "old.md", b"# old\n");
        let old_session_id = attach(&state, "editor-1", &old_file);

        // Invalid UTF-8: read_markdown fails with a typed error.
        let bad = fixture(&dir, "bad.md", b"\xFF\xFE binary");
        let result = open_prepare_core(&state, "editor-1", &bad);
        assert!(matches!(result, Err(OpenDocumentError::ReadFailed { .. })));

        assert_eq!(
            active(&state, "editor-1").unwrap().id,
            old_session_id,
            "read failure keeps the old identity"
        );
        assert_eq!(epoch_of(&state, "editor-1"), 0);
        assert!(
            state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .is_empty(),
            "a failed prepare must not leak a reservation"
        );
        assert_eq!(owner_of(&state, &old_file), Some("editor-1".to_owned()));
    }

    #[test]
    fn failed_read_cleanup_removes_only_the_callers_own_open_op() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("cleanup-scope");
        let file = fixture(&dir, "a.md", b"# a\n");
        let file_b = fixture(&dir, "b.md", b"# b\n");

        let own_open_id = Uuid::new_v4();
        let foreign_open_id = Uuid::new_v4();
        let own_save_as_id = Uuid::new_v4();
        {
            let mut documents = state.lock_documents().expect("lock Documents");
            for (id, window, target, kind) in [
                (
                    own_open_id,
                    "editor-1".to_owned(),
                    file.clone(),
                    DocumentOpKind::Open,
                ),
                (
                    foreign_open_id,
                    "editor-2".to_owned(),
                    file_b.clone(),
                    DocumentOpKind::Open,
                ),
                (
                    own_save_as_id,
                    "editor-1".to_owned(),
                    file.clone(),
                    DocumentOpKind::SaveAs,
                ),
            ] {
                documents
                    .insert_pending_op(PendingDocumentOp {
                        id,
                        window,
                        epoch: 0,
                        target_path: target,
                        kind,
                        phase: DocumentOpPhase::Reserved,
                        search_target: None,
                        candidate: None,
                    })
                    .expect("insert op");
            }
        }

        cleanup_own_open_op(&state, "editor-1", own_open_id).expect("cleanup succeeds");

        assert_eq!(
            op_of(&state, own_open_id),
            None,
            "the caller's own Open op is cleaned up"
        );
        assert_eq!(
            op_of(&state, foreign_open_id).unwrap().window,
            "editor-2",
            "a foreign op is never removed"
        );
        assert_eq!(
            op_of(&state, own_save_as_id).unwrap().kind,
            DocumentOpKind::SaveAs,
            "a same-window non-Open op is never removed"
        );

        // A missing op is a clean no-op.
        cleanup_own_open_op(&state, "editor-1", Uuid::new_v4()).expect("no-op cleanup");
    }

    #[test]
    fn failed_read_cleanup_surfaces_poison_as_recovery_error() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let dir = test_dir("cleanup-poison");
        let file = fixture(&dir, "a.md", b"# a\n");
        let op_id = Uuid::new_v4();
        {
            let mut documents = state.lock_documents().expect("lock Documents");
            documents
                .insert_pending_op(PendingDocumentOp {
                    id: op_id,
                    window: "editor-1".to_owned(),
                    epoch: 0,
                    target_path: file,
                    kind: DocumentOpKind::Open,
                    phase: DocumentOpPhase::Reserved,
                    search_target: None,
                    candidate: None,
                })
                .expect("insert Open op");
        }

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        // This is exactly the cleanup a failed read would run; it must never
        // swallow the poison and downgrade to a recoverable read-failed.
        let result = cleanup_own_open_op(&state, "editor-1", op_id);
        assert!(
            matches!(result, Err(OpenDocumentError::RecoveryError { .. })),
            "poisoned cleanup must fail closed, got {result:?}"
        );

        // The failure is stable: later attempts still report recovery-error.
        assert!(matches!(
            cleanup_own_open_op(&state, "editor-1", op_id),
            Err(OpenDocumentError::RecoveryError { .. })
        ));
    }

    #[test]
    fn rust_state_never_stores_markdown() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("no-markdown");
        let file = fixture(&dir, "doc.md", b"# stored nowhere\n");

        let OpenDocumentResult::Prepared { op_id, .. } =
            open_prepare_core(&state, "editor-1", &file).expect("prepare")
        else {
            panic!("expected Prepared")
        };

        // Exact destructuring pins the stored shapes: a candidate is ONLY a
        // baseline + envelope, and the op adds token/target/kind/phase. No
        // decoded text can exist in any stored type (a Markdown field would
        // break this destructuring at compile time).
        let PendingDocumentOp {
            id,
            window,
            epoch,
            target_path,
            kind,
            phase,
            candidate,
            ..
        } = op_of(&state, op_id).expect("op exists");
        assert_eq!(id, op_id);
        assert_eq!(window, "editor-1");
        assert_eq!(epoch, 0);
        assert_eq!(target_path, file);
        assert_eq!(kind, DocumentOpKind::Open);
        assert_eq!(phase, DocumentOpPhase::Prepared);
        let Some(candidate) = candidate else {
            panic!("Prepared op must carry the read candidate")
        };
        let _ = PendingFileCandidate {
            baseline: candidate.baseline,
            envelope: candidate.envelope,
        };

        // After commit the active FileSession stores only identity +
        // baseline + envelope; the editor owns the Markdown.
        assert!(commit_open_core(&state, "editor-1", op_id).is_ok());
        let FileSession {
            id: session_id,
            canonical_path,
            baseline,
            envelope,
        } = active(&state, "editor-1").expect("committed session");
        assert_ne!(session_id, Uuid::nil());
        assert_eq!(canonical_path, file);
        assert!(baseline.exists);
        assert!(!envelope.bom);
    }

    #[test]
    fn poisoned_documents_fails_closed_for_every_open_operation() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let dir = test_dir("poison");
        let file = fixture(&dir, "a.md", b"# a\n");

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        // Prepare, commit, abort and the cancel flow all fail closed.
        assert!(matches!(
            open_prepare_core(&state, "editor-1", &file),
            Err(OpenDocumentError::RecoveryError { .. })
        ));
        assert!(matches!(
            commit_open_core(&state, "editor-1", Uuid::new_v4()),
            Err(OpenDocumentError::RecoveryError { .. })
        ));
        assert!(matches!(
            abort_open_core(&state, "editor-1", Uuid::new_v4()),
            Err(OpenDocumentError::RecoveryError { .. })
        ));
        // Cancel never touches state and needs no lock, so it stays a clean
        // no-op even while Documents is poisoned.
        assert_eq!(
            open_flow(&state, "editor-1", None),
            Ok(OpenDocumentResult::Canceled)
        );

        // The failure is stable: later attempts still report recovery-error.
        assert!(matches!(
            open_prepare_core(&state, "editor-1", &file),
            Err(OpenDocumentError::RecoveryError { .. })
        ));
    }

    #[test]
    fn unregistered_caller_fails_closed() {
        let state = AppState::new();
        let dir = test_dir("unregistered");
        let file = fixture(&dir, "a.md", b"# a\n");

        assert!(matches!(
            open_prepare_core(&state, "editor-99", &file),
            Err(OpenDocumentError::RecoveryError { .. })
        ));
        assert!(matches!(
            commit_open_core(&state, "editor-99", Uuid::new_v4()),
            Err(OpenDocumentError::RecoveryError { .. })
        ));
        assert!(matches!(
            abort_open_core(&state, "editor-99", Uuid::new_v4()),
            Err(OpenDocumentError::RecoveryError { .. })
        ));
    }

    #[test]
    fn results_and_errors_serialize_with_stable_kinds() {
        assert_eq!(
            serde_json::to_string(&OpenDocumentResult::Canceled).expect("serialize"),
            r#"{"kind":"canceled"}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenDocumentResult::Prepared {
                op_id: Uuid::nil(),
                markdown: "# hi\n".to_owned(),
                display_path: "hi.md".to_owned(),
            })
            .expect("serialize"),
            r##"{"kind":"prepared","opId":"00000000-0000-0000-0000-000000000000","markdown":"# hi\n","displayPath":"hi.md"}"##
        );
        assert_eq!(
            serde_json::to_string(&OpenDocumentResult::AlreadyOpen {
                window: "editor-1".to_owned(),
                display_path: "hi.md".to_owned(),
            })
            .expect("serialize"),
            r#"{"kind":"already-open","window":"editor-1","displayPath":"hi.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenDocumentResult::Busy {
                display_path: "hi.md".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"busy","displayPath":"hi.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenCommitResult::Committed {
                session_id: Uuid::nil(),
                display_path: "hi.md".to_owned(),
            })
            .expect("serialize"),
            r#"{"kind":"committed","sessionId":"00000000-0000-0000-0000-000000000000","displayPath":"hi.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&AbortOpenResult::Aborted).expect("serialize"),
            r#"{"kind":"aborted"}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenDocumentError::Superseded {
                op_id: "abc".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"superseded","opId":"abc"}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenDocumentError::AlreadyOpen {
                window: "editor-1".to_owned(),
                display_path: "hi.md".to_owned(),
            })
            .expect("serialize"),
            r#"{"kind":"already-open","window":"editor-1","displayPath":"hi.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenDocumentError::ReadFailed {
                message: "read boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"read-failed","message":"read boom"}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenDocumentError::RecoveryError {
                message: "recovery boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"recovery-error","message":"recovery boom"}"#
        );
    }

    #[test]
    fn prepare_routed_open_core_advances_to_prepared() {
        let state = AppState::new();
        register(&state, "main");
        let dir = test_dir("routed-ok");
        let target = fixture(&dir, "note.md", b"# Hello Routed\n");

        let op_id = Uuid::new_v4();
        {
            let mut docs = state.lock_documents().unwrap();
            docs.insert_pending_op(PendingDocumentOp {
                id: op_id,
                window: "main".to_owned(),
                epoch: 0,
                target_path: target.clone(),
                kind: DocumentOpKind::Open,
                phase: DocumentOpPhase::Routed,
                search_target: None,
                candidate: None,
            })
            .unwrap();
        }

        let res = prepare_routed_open_core(&state, "main", op_id).unwrap();
        match res {
            OpenDocumentResult::Prepared {
                op_id: res_op_id,
                markdown,
                display_path,
            } => {
                assert_eq!(res_op_id, op_id);
                assert_eq!(markdown, "# Hello Routed\n");
                assert_eq!(display_path, "note.md");
            }
            other => panic!("expected Prepared, got {other:?}"),
        }

        let docs = state.lock_documents().unwrap();
        let op = docs.pending_op(&op_id).unwrap();
        assert_eq!(op.phase, DocumentOpPhase::Prepared);
        assert!(op.candidate.is_some());
    }

    #[test]
    fn test_routed_open_survives_prior_destination_epoch_advance() {
        let state = AppState::new();
        register(&state, "main");
        let dir = test_dir("routed-rebind");
        let target = fixture(&dir, "note.md", b"# Hello\n");

        let op_id = Uuid::new_v4();
        {
            let mut docs = state.lock_documents().unwrap();
            // Router reserves Routed op at epoch 0
            docs.insert_pending_op(PendingDocumentOp {
                id: op_id,
                window: "main".to_owned(),
                epoch: 0,
                target_path: target.clone(),
                kind: DocumentOpKind::Open,
                phase: DocumentOpPhase::Routed,
                search_target: None,
                candidate: None,
            })
            .unwrap();

            // Simulate an earlier in-flight identity operation on main (e.g. New document commit / clear_active)
            // advancing main's epoch to 1 before Routed op reaches prepare.
            docs.window_mut(&"main".to_owned()).unwrap().epoch = 1;
        }

        // Routed prepare rebinds the op to the live epoch (1) instead of dropping it as superseded
        let res = prepare_routed_open_core(&state, "main", op_id)
            .expect("routed open must survive prior epoch advance");
        match res {
            OpenDocumentResult::Prepared {
                op_id: res_op_id,
                markdown,
                display_path,
            } => {
                assert_eq!(res_op_id, op_id);
                assert_eq!(markdown, "# Hello\n");
                assert_eq!(display_path, "note.md");
            }
            other => panic!("expected Prepared, got {other:?}"),
        }

        // Verify op is now in Prepared phase and bound to epoch 1
        {
            let docs = state.lock_documents().unwrap();
            let op = docs.pending_op(&op_id).unwrap();
            assert_eq!(op.phase, DocumentOpPhase::Prepared);
            assert_eq!(op.epoch, 1);
            assert!(op.candidate.is_some());
        }

        // Verify commit open proceeds and increments epoch to 2
        let commit_res =
            commit_open_core(&state, "main", op_id).expect("commit open must succeed");
        let OpenCommitResult::Committed { .. } = commit_res;
        let docs = state.lock_documents().unwrap();
        assert_eq!(docs.window(&"main".to_string()).unwrap().epoch, 2);
    }

    #[test]
    fn prepare_routed_open_core_caller_mismatch_preserves_foreign_op() {
        let state = AppState::new();
        register(&state, "main");
        register(&state, "editor-1");
        let dir = test_dir("routed-foreign");
        let target = fixture(&dir, "note.md", b"# Foreign\n");

        let op_id = Uuid::new_v4();
        {
            let mut docs = state.lock_documents().unwrap();
            docs.insert_pending_op(PendingDocumentOp {
                id: op_id,
                window: "main".to_owned(),
                epoch: 0,
                target_path: target.clone(),
                kind: DocumentOpKind::Open,
                phase: DocumentOpPhase::Routed,
                search_target: None,
                candidate: None,
            })
            .unwrap();
        }

        // editor-1 tries to prepare main's op
        let err = prepare_routed_open_core(&state, "editor-1", op_id).unwrap_err();
        assert_eq!(err, OpenDocumentError::superseded(op_id));

        // Foreign op is NOT removed
        let docs = state.lock_documents().unwrap();
        assert!(docs.pending_op(&op_id).is_some());
    }

    #[test]
    fn prepare_routed_open_core_already_open_cleans_own_op() {
        let state = AppState::new();
        register(&state, "main");
        register(&state, "editor-1");
        let dir = test_dir("routed-already-open");
        let target = fixture(&dir, "note.md", b"# Note\n");
        attach(&state, "editor-1", &target);

        let op_id = Uuid::new_v4();
        {
            let mut docs = state.lock_documents().unwrap();
            docs.insert_pending_op(PendingDocumentOp {
                id: op_id,
                window: "main".to_owned(),
                epoch: 0,
                target_path: target.clone(),
                kind: DocumentOpKind::Open,
                phase: DocumentOpPhase::Routed,
                search_target: None,
                candidate: None,
            })
            .unwrap();
        }

        let res = prepare_routed_open_core(&state, "main", op_id).unwrap();
        match res {
            OpenDocumentResult::AlreadyOpen { window, display_path } => {
                assert_eq!(window, "editor-1");
                assert_eq!(display_path, "note.md");
            }
            other => panic!("expected AlreadyOpen, got {other:?}"),
        }

        let docs = state.lock_documents().unwrap();
        assert!(docs.pending_op(&op_id).is_none());
    }

    #[test]
    fn prepare_routed_open_core_busy_cleans_own_op() {
        let state = AppState::new();
        register(&state, "main");
        register(&state, "editor-1");
        let dir = test_dir("routed-busy");
        let target = fixture(&dir, "note.md", b"# Note\n");

        let conflicting_op = Uuid::new_v4();
        let my_op = Uuid::new_v4();
        {
            let mut docs = state.lock_documents().unwrap();
            docs.insert_pending_op(PendingDocumentOp {
                id: conflicting_op,
                window: "editor-1".to_owned(),
                epoch: 0,
                target_path: target.clone(),
                kind: DocumentOpKind::Open,
                phase: DocumentOpPhase::Reserved,
                search_target: None,
                candidate: None,
            })
            .unwrap();
            docs.insert_pending_op(PendingDocumentOp {
                id: my_op,
                window: "main".to_owned(),
                epoch: 0,
                target_path: target.clone(),
                kind: DocumentOpKind::Open,
                phase: DocumentOpPhase::Routed,
                search_target: None,
                candidate: None,
            })
            .unwrap();
        }

        let res = prepare_routed_open_core(&state, "main", my_op).unwrap();
        match res {
            OpenDocumentResult::Busy { display_path } => {
                assert_eq!(display_path, "note.md");
            }
            other => panic!("expected Busy, got {other:?}"),
        }

        let docs = state.lock_documents().unwrap();
        assert!(docs.pending_op(&my_op).is_none());
        assert!(docs.pending_op(&conflicting_op).is_some());
    }
}
