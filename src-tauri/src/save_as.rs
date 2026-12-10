// R4D1 Save As core (FILE_SAFETY.md §11, DOCUMENT_LIFECYCLE.md §9, §13).
//
// This module implements the Rust side of Save As as a two-phase identity
// transition on the existing `Documents` / `PendingDocumentOp` state:
//
// ```text
// selected target (native Save dialog seam)
// → validate basename
// → canonicalize existing parent directory
// → acquire canonical-parent Save As resolution lane
// → re-check the selected target while the parent lane is held
// → existing target:
//     canonicalize_existing(target)
//     final path == current active path? → Normal Save core (no op, no epoch)
//     acquire final file lane while the parent lane remains held
//     short Documents owner/pending validation + insert SaveAs/Reserved
//     envelope = active session envelope, else TextEnvelope::new_default()
//     atomic_write + exact-written-bytes baseline
//     full §7 validation → Reserved → Written
// → missing target:
//     provisional = canonical parent + selected basename
//     insert the same SaveAs/Reserved op
//     atomic_write provisional while the parent lane is held
//     canonicalize_existing(actual written target) → final canonical path
//     acquire final file lane while the parent lane remains held
//     post-write owner/pending validation (own op is never "busy")
//     update the SAME op to the final target → Written
// ```
//
// `commit_save_as_core` validates the full caller/window/epoch/kind/phase
// contract, attaches the new `FileSession`, moves path ownership, increments
// the window epoch and removes the op. `abort_save_as_core` removes only the
// caller's own Save As op (never an Open op or a foreign op) and is
// idempotent. A file that was already written is NEVER deleted or rolled back
// on any later failure - it remains a valid saved copy (FILE_SAFETY.md
// §11.4).
//
// The selected target is a core seam: in production it can only come from a
// native Save dialog on the privileged side. The renderer must never be able
// to supply a writable path (DOCUMENT_LIFECYCLE.md §9).

use std::ffi::OsStr;
use std::io::{ErrorKind, Read as _};
use std::path::{Path, PathBuf};
use std::sync::MutexGuard;

use serde::Serialize;
use uuid::Uuid;

use crate::documents::{
    DocumentOpKind, DocumentOpPhase, Documents, DocumentsError, FileSession, PendingDocumentOp,
    PendingFileCandidate, WindowLabel, WindowState,
};
use crate::files::{
    atomic_write, canonicalize_existing, canonicalize_target, scoped, DiskSnapshot, FileError,
    TextEnvelope,
};
use crate::save::{save_document_core, SaveDocumentError, SaveDocumentResult};
use crate::state::AppState;

/// Typed outcome of a Save As write (DOCUMENT_LIFECYCLE.md §13).
///
/// `already-open` and `busy` are operational outcomes, not modal errors; the
/// renderer decides how much surface they need. `written` carries the op the
/// renderer commits with `commit_save_as`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum SaveAsDocumentResult {
    /// The user dismissed the native Save dialog. Nothing changed: no
    /// pending op, no epoch increment and the active identity (if any)
    /// stays untouched (DOCUMENT_LIFECYCLE.md §9).
    Canceled,
    /// The selected target resolves to the caller's current active canonical
    /// path, so Save As ran the Normal Save core: same `FileSession`, same
    /// baseline refresh, no pending op and no epoch increment.
    SavedCurrent,
    /// The current-path Normal Save detected a material external conflict.
    /// Nothing was written and the renderer stays dirty.
    Conflict,
    /// The target was atomically written and the pending op advanced to
    /// Written. The renderer commits the new identity with `commit_save_as`.
    Written {
        op_id: Uuid,
        display_path: String,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        image_base_changed: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        rewritten_markdown: Option<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        image_edits: Vec<crate::image_rebase::ImageLinkEdit>,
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

/// Typed result of a successful Save As commit.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum SaveAsCommitResult {
    /// The new `FileSession` is active, path ownership moved, the window
    /// epoch incremented and the pending op removed. `session_id` is the
    /// Rust-issued id future Normal Saves must use.
    Committed {
        session_id: Uuid,
        display_path: String,
    },
    /// The final canonical target became actively owned by another window
    /// between the written reservation and commit. The written file remains
    /// a valid saved copy, the old identity stays active, and only this
    /// Save As op is removed. `window` names the owner the renderer can
    /// focus.
    AlreadyOpen {
        window: WindowLabel,
        display_path: String,
    },
}

/// Typed result of an abort; always `aborted`, including repeated calls.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum AbortSaveAsResult {
    Aborted,
}

/// Stable semantic errors of the Save As core.
///
/// The `kind` values are the renderer's decision inputs (`superseded`,
/// `read-failed`, `write-failed`, `recovery-error`). `message` fields are
/// Rust/OS diagnostics for logs only - never renderer user copy
/// (DOCUMENT_LIFECYCLE.md §13).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum SaveAsDocumentError {
    /// The op no longer matches the caller's current epoch, phase or
    /// existence - stale same-caller work. The stale op (if any) is removed
    /// by the caller; a foreign op is never modified. A written file is
    /// never deleted. No fabricated op id is returned: the renderer already
    /// owns the op id when it calls commit/abort.
    Superseded,
    /// The target could not be canonicalized or its written state could not
    /// be snapshotted.
    ReadFailed { message: String },
    /// The target is not a usable write target or the encoded bytes could
    /// not be written atomically.
    WriteFailed { message: String },
    /// Authoritative document state cannot be trusted (poisoned `Documents`
    /// lock or unregistered caller). Fail closed; never silently recover.
    RecoveryError { message: String },
}

impl SaveAsDocumentError {
    fn read_failed(err: FileError) -> Self {
        SaveAsDocumentError::ReadFailed {
            message: err.to_string(),
        }
    }

    pub(crate) fn read_failed_message(message: impl Into<String>) -> Self {
        SaveAsDocumentError::ReadFailed {
            message: message.into(),
        }
    }

    fn write_failed(err: FileError) -> Self {
        SaveAsDocumentError::WriteFailed {
            message: err.to_string(),
        }
    }

    fn write_failed_message(message: impl Into<String>) -> Self {
        SaveAsDocumentError::WriteFailed {
            message: message.into(),
        }
    }

    fn recovery_error(message: impl Into<String>) -> Self {
        SaveAsDocumentError::RecoveryError {
            message: message.into(),
        }
    }
}

/// Run the binding Save As algorithm (FILE_SAFETY.md §11).
///
/// `caller` is the real label of the invoking `WebviewWindow`, derived by the
/// command layer - never a renderer-supplied label. `selected` is the
/// dialog-resolved target (core seam; production supplies it from a native
/// Save dialog only). `markdown` is the logical editor text (LF-normalized,
/// BOM stripped).
#[cfg(test)]
fn save_as_core(
    state: &AppState,
    caller: &str,
    selected: &Path,
    markdown: &str,
) -> Result<SaveAsDocumentResult, SaveAsDocumentError> {
    save_as_checked(state, caller, selected, markdown, None)
}

fn save_as_checked(
    state: &AppState,
    caller: &str,
    selected: &Path,
    markdown: &str,
    approval: Option<RelativeImageSave>,
) -> Result<SaveAsDocumentResult, SaveAsDocumentError> {
    // §11.1: validate basename, then canonicalize the existing parent.
    validate_basename(selected)?;
    let parent = selected.parent().ok_or_else(|| {
        SaveAsDocumentError::write_failed_message("Save As target has no parent directory")
    })?;
    let parent_canonical =
        canonicalize_existing(parent).map_err(SaveAsDocumentError::read_failed)?;

    // Canonical-parent Save As resolution lane (FILE_SAFETY.md §3, §8):
    // unresolved Save As targets within one canonical parent serialize here,
    // so case/spelling aliases can never race inside Alizarin.
    let parent_lane_guard = state.path_lanes().acquire(&parent_canonical);
    let _parent_lane = parent_lane_guard.lock();

    // Re-check the selected target while the parent lane is held: the parent
    // must still canonicalize to the lane we are holding, and the basename is
    // re-validated under the lane.
    let basename = validate_basename(selected)?;
    let parent_recheck = canonicalize_existing(parent).map_err(SaveAsDocumentError::read_failed)?;
    if parent_recheck != parent_canonical {
        return Err(SaveAsDocumentError::read_failed_message(
            "Save As parent identity changed while holding the resolution lane",
        ));
    }
    let target = parent_canonical.join(&basename);

    let target_exists = save_as_target_exists(&target)?;
    if let Some(approval) = &approval {
        let final_target = if target_exists {
            canonicalize_existing(&target).map_err(SaveAsDocumentError::read_failed)?
        } else {
            target.clone()
        };
        let source = image_save_source(state, caller)?;
        if source.as_ref() != Some(&approval.source) {
            return Err(SaveAsDocumentError::Superseded);
        }
        if final_target != approval.target || target_exists != approval.target_exists {
            return Err(image_save_target_changed());
        }
    }
    if target_exists {
        save_as_existing_target(state, caller, &target, markdown, approval.as_ref())
    } else {
        save_as_missing_target(state, caller, &target, markdown, approval.as_ref())
    }
}

/// Save As flow from the renderer's perspective: the command layer resolves
/// the native Save dialog, and a canceled dialog must not reach any state
/// mutation.
///
/// `picked` is the dialog's resolved selection (`None` = canceled). This
/// seam keeps both native cancellation paths testable without a Tauri
/// runtime. The confirmation runs before taking any write lane. The
/// dialog-selected path remains on the privileged Rust side
/// (DOCUMENT_LIFECYCLE.md §9).
pub fn save_as_flow(
    state: &AppState,
    caller: &str,
    picked: Option<PathBuf>,
    markdown: &str,
    confirm_relative_images: impl FnOnce() -> Result<bool, SaveAsDocumentError>,
) -> Result<SaveAsDocumentResult, SaveAsDocumentError> {
    let Some(selected) = picked else {
        return Ok(SaveAsDocumentResult::Canceled);
    };
    let mut rewritten_markdown = None;
    let mut image_edits = Vec::new();
    let approval = if markdown.contains("![") {
        match image_save_source(state, caller)? {
            Some(source) => {
                let target =
                    canonicalize_target(&selected).map_err(SaveAsDocumentError::read_failed)?;
                let target_exists = save_as_target_exists(&target)?;
                let mut confirmation = None;
                if let (Some(old_parent), Some(new_parent)) =
                    (source.path.parent(), target.parent())
                {
                    let rebase =
                        crate::image_rebase::rebase_image_links(markdown, old_parent, new_parent);
                    if rebase.unresolved {
                        let proof = SaveAsConfirmationTarget::capture(&target)?;
                        if proof.exists() != target_exists {
                            return Err(image_save_target_changed());
                        }
                        if !confirm_relative_images()? {
                            return Ok(SaveAsDocumentResult::Canceled);
                        }
                        confirmation = Some(proof);
                    }
                    rewritten_markdown = rebase.markdown;
                    image_edits = rebase.edits;
                }
                Some(RelativeImageSave {
                    source,
                    target,
                    target_exists,
                    confirmation,
                })
            }
            None => None,
        }
    } else {
        None
    };
    let mut result = save_as_checked(
        state,
        caller,
        &selected,
        rewritten_markdown.as_deref().unwrap_or(markdown),
        approval,
    )?;
    if let SaveAsDocumentResult::Written {
        rewritten_markdown: written,
        image_edits: written_edits,
        ..
    } = &mut result {
        *written = rewritten_markdown;
        *written_edits = image_edits;
    }
    Ok(result)
}

#[derive(PartialEq, Eq)]
struct ImageSaveSource {
    epoch: u64,
    session_id: Uuid,
    path: PathBuf,
}

impl ImageSaveSource {
    fn matches(&self, window: &WindowState) -> bool {
        window.epoch == self.epoch
            && window.active.as_ref().is_some_and(|session| {
                session.id == self.session_id && session.canonical_path == self.path
            })
    }
}

struct RelativeImageSave {
    source: ImageSaveSource,
    target: PathBuf,
    target_exists: bool,
    confirmation: Option<SaveAsConfirmationTarget>,
}

const MAX_SAVE_AS_CONFIRMATION_BYTES: u64 = 16 * 1024 * 1024;

enum SaveAsConfirmationTarget {
    Missing,
    Existing {
        key: scoped::FileKey,
        baseline: DiskSnapshot,
    },
}

impl SaveAsConfirmationTarget {
    fn capture(path: &Path) -> Result<Self, SaveAsDocumentError> {
        let read_failed = |error| {
            SaveAsDocumentError::read_failed_message(format!(
                "cannot verify Save As target {}: {error}",
                path.display()
            ))
        };
        match std::fs::symlink_metadata(path) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Self::Missing),
            Err(error) => return Err(read_failed(error)),
            Ok(metadata) if !metadata.is_file() => return Err(image_save_target_changed()),
            Ok(_) => {}
        }
        let parent = path.parent().ok_or_else(image_save_target_changed)?;
        let name = path.file_name().ok_or_else(image_save_target_changed)?;
        let directory = scoped::directory(parent).map_err(read_failed)?;
        let mut file = scoped::child_file(&directory, name).map_err(read_failed)?;
        let key = scoped::key(&file).map_err(read_failed)?;
        let metadata = file.metadata().map_err(read_failed)?;
        if metadata.len() > MAX_SAVE_AS_CONFIRMATION_BYTES {
            return Err(SaveAsDocumentError::read_failed_message(
                "Save As target is too large to verify for image confirmation",
            ));
        }
        let mut raw = Vec::with_capacity(metadata.len() as usize);
        (&mut file)
            .take(MAX_SAVE_AS_CONFIRMATION_BYTES + 1)
            .read_to_end(&mut raw)
            .map_err(read_failed)?;
        let current = file.metadata().map_err(read_failed)?;
        if raw.len() as u64 != metadata.len()
            || current.len() != metadata.len()
            || current.modified().ok() != metadata.modified().ok()
            || scoped::move_entry_key(path, false).ok() != Some(key)
        {
            return Err(image_save_target_changed());
        }
        Ok(Self::Existing {
            key,
            baseline: DiskSnapshot::from_metadata_and_raw(&metadata, &raw),
        })
    }

    fn exists(&self) -> bool {
        matches!(self, Self::Existing { .. })
    }

    fn matches(&self, current: &Self) -> bool {
        match (self, current) {
            (Self::Missing, Self::Missing) => true,
            (
                Self::Existing { key, baseline },
                Self::Existing {
                    key: current_key,
                    baseline: current_baseline,
                },
            ) => key == current_key && baseline.materially_matches(current_baseline),
            _ => false,
        }
    }
}

fn image_save_source(
    state: &AppState,
    caller: &str,
) -> Result<Option<ImageSaveSource>, SaveAsDocumentError> {
    let documents = lock_documents(state)?;
    let window = documents
        .window(&caller.to_owned())
        .ok_or(SaveAsDocumentError::Superseded)?;
    Ok(window.active.as_ref().map(|session| ImageSaveSource {
        epoch: window.epoch,
        session_id: session.id,
        path: session.canonical_path.clone(),
    }))
}

fn image_save_target_changed() -> SaveAsDocumentError {
    SaveAsDocumentError::write_failed_message("the Save As destination changed before writing")
}

fn save_as_target_exists(target: &Path) -> Result<bool, SaveAsDocumentError> {
    target.try_exists().map_err(|err| {
        SaveAsDocumentError::read_failed_message(format!(
            "cannot check Save As target {}: {err}",
            target.display()
        ))
    })
}

fn write_save_as_target(
    target: &Path,
    encoded: &[u8],
    approval: Option<&RelativeImageSave>,
) -> Result<(), SaveAsDocumentError> {
    if let Some(confirmation) = approval.and_then(|approval| approval.confirmation.as_ref()) {
        let current = SaveAsConfirmationTarget::capture(target)?;
        if !confirmation.matches(&current) {
            return Err(image_save_target_changed());
        }
    }
    atomic_write(target, encoded).map_err(SaveAsDocumentError::write_failed)
}

/// Save As to a target that already exists (FILE_SAFETY.md §11.2).
fn save_as_existing_target(
    state: &AppState,
    caller: &str,
    target: &Path,
    markdown: &str,
    approval: Option<&RelativeImageSave>,
) -> Result<SaveAsDocumentResult, SaveAsDocumentError> {
    let final_canonical =
        canonicalize_existing(target).map_err(SaveAsDocumentError::read_failed)?;
    let display_path = display_path(&final_canonical);
    if approval.is_some_and(|approval| approval.target != final_canonical) {
        return Err(image_save_target_changed());
    }

    // If the final canonical target is the caller's active path, Save As
    // degenerates to Normal Save (FILE_SAFETY.md §2): no new FileSession, no
    // pending op and no epoch increment. `save_document_core` is reused
    // unchanged (its own lanes/short Documents sections revalidate identity).
    let current_session = {
        let documents = lock_documents(state)?;
        documents
            .window(&caller.to_owned())
            .and_then(|window| window.active.as_ref())
            .filter(|session| session.canonical_path == final_canonical)
            .map(|session| session.id)
    };
    if let Some(session_id) = current_session {
        return match save_document_core(state, caller, session_id, markdown) {
            Ok(SaveDocumentResult::Saved) => Ok(SaveAsDocumentResult::SavedCurrent),
            Ok(SaveDocumentResult::Conflict) => Ok(SaveAsDocumentResult::Conflict),
            Err(SaveDocumentError::InvalidSession { .. }) => {
                // The active identity moved between our check and the Normal
                // Save revalidation: stale same-caller work. There is no op
                // in this path.
                Err(SaveAsDocumentError::Superseded)
            }
            Err(SaveDocumentError::ReadFailed { message }) => {
                Err(SaveAsDocumentError::ReadFailed { message })
            }
            Err(SaveDocumentError::WriteFailed { message }) => {
                Err(SaveAsDocumentError::WriteFailed { message })
            }
            Err(SaveDocumentError::RecoveryError { message }) => {
                Err(SaveAsDocumentError::RecoveryError { message })
            }
        };
    }

    // Final file lane acquired while the parent resolution lane remains held
    // (FILE_SAFETY.md §8: parent lane → final file lane → Documents).
    let file_lane_guard = state.path_lanes().acquire(&final_canonical);
    let _file_lane = file_lane_guard.lock();
    // Short Documents section while the lanes are held: owner/pending
    // validation, insert SaveAs/Reserved and capture the envelope. The
    // envelope comes from the active FileSession, or the default for
    // Untitled (FILE_SAFETY.md §6).
    let (op_id, envelope) = {
        let mut documents = lock_documents(state)?;
        let epoch = {
            let window = documents.window(&caller.to_owned()).ok_or_else(|| {
                SaveAsDocumentError::recovery_error("caller window is not registered")
            })?;
            if approval.is_some_and(|approval| !approval.source.matches(window)) {
                return Err(SaveAsDocumentError::Superseded);
            }

            if let Some(owner) = documents.owner_of(&final_canonical) {
                if owner != caller {
                    return Ok(SaveAsDocumentResult::AlreadyOpen {
                        window: owner.clone(),
                        display_path,
                    });
                }
            }

            if documents.pending_op_targeting(&final_canonical).is_some() {
                return Ok(SaveAsDocumentResult::Busy { display_path });
            }

            window.epoch
        };
        let envelope = documents
            .window(&caller.to_owned())
            .and_then(|window| window.active.as_ref())
            .map(|session| session.envelope)
            .unwrap_or_else(TextEnvelope::new_default);

        let op_id = Uuid::new_v4();
        documents
            .insert_pending_op(PendingDocumentOp {
                id: op_id,
                window: caller.to_owned(),
                epoch,
                target_path: final_canonical.clone(),
                kind: DocumentOpKind::SaveAs,
                phase: DocumentOpPhase::Reserved,
                search_target: None,
                candidate: None,
            })
            .map_err(|err| {
                SaveAsDocumentError::recovery_error(format!(
                    "cannot insert Save As reservation: {err:?}"
                ))
            })?;
        (op_id, envelope)
    };

    // Encode with the inherited/default envelope and replace atomically.
    let encoded = envelope.encode(markdown);
    if let Err(err) = write_save_as_target(&final_canonical, &encoded, approval) {
        cleanup_own_save_as_op(state, caller, op_id)?;
        return Err(err);
    }

    // Baseline from the exact written bytes - never from a second read that
    // could absorb an external race (FILE_SAFETY.md §9, §11.2).
    let baseline = match DiskSnapshot::from_written_bytes(&final_canonical, &encoded) {
        Ok(baseline) => baseline,
        Err(err) => {
            cleanup_own_save_as_op(state, caller, op_id)?;
            return Err(SaveAsDocumentError::read_failed(err));
        }
    };

    let image_base_changed =
        advance_to_written(state, caller, op_id, &final_canonical, baseline, envelope)?;

    Ok(SaveAsDocumentResult::Written {
        op_id,
        display_path,
        image_base_changed,
        rewritten_markdown: None,
        image_edits: Vec::new(),
    })
}

/// Save As to a target that does not exist yet (FILE_SAFETY.md §11.3).
fn save_as_missing_target(
    state: &AppState,
    caller: &str,
    provisional: &Path,
    markdown: &str,
    approval: Option<&RelativeImageSave>,
) -> Result<SaveAsDocumentResult, SaveAsDocumentError> {
    // Insert the SAME SaveAs/Reserved op before writing: the reservation
    // exists while the file is created, and the op is later updated to the
    // final canonical identity. The canonical-parent lane serializes
    // unresolved Save As in this parent, so this is the one Save As attempt
    // for the window in this directory (FILE_SAFETY.md §11.3).
    let (op_id, envelope) = {
        let mut documents = lock_documents(state)?;
        let window = documents
            .window(&caller.to_owned())
            .ok_or_else(|| SaveAsDocumentError::recovery_error("caller window is not registered"))?;
        if approval.is_some_and(|approval| !approval.source.matches(window)) {
            return Err(SaveAsDocumentError::Superseded);
        }
        let epoch = window.epoch;
        let envelope = window
            .active
            .as_ref()
            .map(|session| session.envelope)
            .unwrap_or_else(TextEnvelope::new_default);

        let op_id = Uuid::new_v4();
        documents
            .insert_pending_op(PendingDocumentOp {
                id: op_id,
                window: caller.to_owned(),
                epoch,
                target_path: provisional.to_path_buf(),
                kind: DocumentOpKind::SaveAs,
                phase: DocumentOpPhase::Reserved,
                search_target: None,
                candidate: None,
            })
            .map_err(|err| {
                SaveAsDocumentError::recovery_error(format!(
                    "cannot insert Save As reservation: {err:?}"
                ))
            })?;
        (op_id, envelope)
    };

    let encoded = envelope.encode(markdown);
    if let Err(err) = write_save_as_target(provisional, &encoded, approval) {
        cleanup_own_save_as_op(state, caller, op_id)?;
        return Err(err);
    }
    let baseline = match DiskSnapshot::from_written_bytes(provisional, &encoded) {
        Ok(baseline) => baseline,
        Err(err) => {
            cleanup_own_save_as_op(state, caller, op_id)?;
            return Err(SaveAsDocumentError::read_failed(err));
        }
    };

    // Let the filesystem reveal the final identity of the created target
    // (case/spelling aliases collapse here; no string normalization).
    let final_canonical = match canonicalize_existing(provisional) {
        Ok(final_canonical) => final_canonical,
        Err(err) => {
            cleanup_own_save_as_op(state, caller, op_id)?;
            return Err(SaveAsDocumentError::read_failed(err));
        }
    };
    let display_path = display_path(&final_canonical);

    // Final file lane acquired while the parent resolution lane remains held.
    let file_lane_guard = state.path_lanes().acquire(&final_canonical);
    let _file_lane = file_lane_guard.lock();

    resolve_and_mark_written(
        state,
        caller,
        op_id,
        &final_canonical,
        baseline,
        envelope,
        display_path,
    )
}

/// Post-write resolution for a created target: re-validate the full §7
/// contract, then reject competing owners/reservations - keeping the written
/// file as a valid saved copy and the old active session untouched - or
/// update the same op to the final canonical path and Written phase.
fn resolve_and_mark_written(
    state: &AppState,
    caller: &str,
    op_id: Uuid,
    final_canonical: &Path,
    baseline: DiskSnapshot,
    envelope: TextEnvelope,
    display_path: String,
) -> Result<SaveAsDocumentResult, SaveAsDocumentError> {
    let mut documents = lock_documents(state)?;

    // Full §7 gate first: window exists + current epoch matches + op belongs
    // to caller + expected kind + expected phase.
    if let Err(err) = documents.validate_op_advance(
        op_id,
        &caller.to_owned(),
        DocumentOpKind::SaveAs,
        DocumentOpPhase::Reserved,
    ) {
        return Err(stale_save_as_op(&mut documents, caller, err, op_id));
    }

    // Another window won ownership of the final canonical path while we
    // wrote: no identity switch, the old session stays active, and the
    // written file remains a valid saved copy - never deleted or rolled back
    // (FILE_SAFETY.md §11.3-11.4).
    let owner = documents.owner_of(final_canonical).cloned();
    if let Some(owner) = owner {
        if owner != caller {
            documents.remove_pending_op(op_id);
            return Ok(SaveAsDocumentResult::AlreadyOpen {
                window: owner,
                display_path,
            });
        }
    }

    // A competing final-target reservation is busy - but our own pending op
    // is never treated as busy (FILE_SAFETY.md §11.3).
    let conflicting = documents
        .pending_ops
        .values()
        .any(|op| op.target_path == final_canonical && op.id != op_id);
    if conflicting {
        documents.remove_pending_op(op_id);
        return Ok(SaveAsDocumentResult::Busy { display_path });
    }

    let image_base_changed = image_base_changes(&documents, caller, final_canonical);
    let op = documents
        .pending_op_mut(&op_id)
        .expect("validated op exists");
    op.target_path = final_canonical.to_path_buf();
    op.candidate = Some(PendingFileCandidate { baseline, envelope });
    op.phase = DocumentOpPhase::Written;

    Ok(SaveAsDocumentResult::Written {
        op_id,
        display_path,
        image_base_changed,
        rewritten_markdown: None,
        image_edits: Vec::new(),
    })
}

/// Advance one Save As op Reserved → Written with the exact-written-bytes
/// candidate, re-validating the full §7 contract.
fn advance_to_written(
    state: &AppState,
    caller: &str,
    op_id: Uuid,
    final_canonical: &Path,
    baseline: DiskSnapshot,
    envelope: TextEnvelope,
) -> Result<bool, SaveAsDocumentError> {
    let mut documents = lock_documents(state)?;
    if let Err(err) = documents.validate_op_advance(
        op_id,
        &caller.to_owned(),
        DocumentOpKind::SaveAs,
        DocumentOpPhase::Reserved,
    ) {
        return Err(stale_save_as_op(&mut documents, caller, err, op_id));
    }

    let image_base_changed = image_base_changes(&documents, caller, final_canonical);
    let op = documents
        .pending_op_mut(&op_id)
        .expect("validated op exists");
    op.target_path = final_canonical.to_path_buf();
    op.candidate = Some(PendingFileCandidate { baseline, envelope });
    op.phase = DocumentOpPhase::Written;
    Ok(image_base_changed)
}

fn image_base_changes(documents: &Documents, caller: &str, target: &Path) -> bool {
    documents
        .window(&caller.to_owned())
        .and_then(|window| window.active.as_ref())
        .is_some_and(|session| session.canonical_path.parent() != target.parent())
}

/// Commit a Written Save As: attach the new `FileSession`, move path
/// ownership, increment the window epoch and remove the op.
///
/// Validation follows DOCUMENT_LIFECYCLE.md §7 exactly: window exists +
/// current epoch matches + op belongs to caller + kind = SaveAs + phase =
/// Written. Wrong callers never mutate or remove a foreign op; stale
/// same-caller work returns `superseded` and removes only its own op. A
/// written file is never deleted on failure.
pub fn commit_save_as_core(
    state: &AppState,
    caller: &str,
    op_id: Uuid,
) -> Result<SaveAsCommitResult, SaveAsDocumentError> {
    let mut documents = lock_documents(state)?;
    if !documents.contains_window(&caller.to_owned()) {
        return Err(SaveAsDocumentError::recovery_error(
            "caller window is not registered",
        ));
    }

    if let Err(err) = documents.validate_op_advance(
        op_id,
        &caller.to_owned(),
        DocumentOpKind::SaveAs,
        DocumentOpPhase::Written,
    ) {
        return Err(stale_save_as_op(&mut documents, caller, err, op_id));
    }

    let op = documents
        .pending_op(&op_id)
        .expect("validated op exists")
        .clone();
    let Some(candidate) = op.candidate.clone() else {
        // A Written op always carries the candidate; a missing candidate is
        // invariant corruption - fail closed on the op.
        documents.remove_pending_op(op_id);
        return Err(SaveAsDocumentError::Superseded);
    };

    let display_path = display_path(&op.target_path);
    let session = FileSession {
        id: Uuid::new_v4(),
        canonical_path: op.target_path.clone(),
        baseline: candidate.baseline,
        envelope: candidate.envelope,
    };

    if let Err(err) = documents.attach_session(&caller.to_owned(), session) {
        // The lanes were released after Written, so another window may have
        // claimed the path in between. The written file remains a saved
        // copy and the old identity stays active.
        documents.remove_pending_op(op_id);
        return match err {
            DocumentsError::PathAlreadyOwned { window, .. } => {
                Ok(SaveAsCommitResult::AlreadyOpen {
                    window,
                    display_path,
                })
            }
            other => Err(SaveAsDocumentError::recovery_error(format!(
                "cannot attach Save As session: {other:?}"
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
    Ok(SaveAsCommitResult::Committed {
        session_id,
        display_path,
    })
}

/// Abort the caller's own Save As op. Idempotent: aborting an unknown/already
/// removed op succeeds as a no-op. Only `SaveAs` ops are aborted - a
/// same-window op of another kind (e.g. Open) is never removed, and a foreign
/// op is never mutated or removed either. A file that was already written is
/// never deleted.
pub fn abort_save_as_core(
    state: &AppState,
    caller: &str,
    op_id: Uuid,
) -> Result<AbortSaveAsResult, SaveAsDocumentError> {
    let mut documents = lock_documents(state)?;
    if !documents.contains_window(&caller.to_owned()) {
        return Err(SaveAsDocumentError::recovery_error(
            "caller window is not registered",
        ));
    }

    let Some(op) = documents.pending_op(&op_id) else {
        return Ok(AbortSaveAsResult::Aborted);
    };
    if op.window != caller {
        // Foreign op: preserved. The internal caller mismatch surfaces as the
        // stable `superseded` outcome.
        return Err(SaveAsDocumentError::Superseded);
    }
    if op.kind != DocumentOpKind::SaveAs {
        // Same-window non-SaveAs op (e.g. Open): abortSaveAs must not delete
        // it; this is not the op this abort targets.
        return Err(SaveAsDocumentError::Superseded);
    }

    documents.remove_pending_op(op_id);
    Ok(AbortSaveAsResult::Aborted)
}

/// Lock `Documents`, surfacing poisoning as `recovery-error` instead of
/// silently recovering the authoritative state domain.
fn lock_documents<'a>(
    state: &'a AppState,
) -> Result<MutexGuard<'a, Documents>, SaveAsDocumentError> {
    state.lock_documents().map_err(|_| {
        SaveAsDocumentError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    })
}

/// Remove the caller's own Save As op, if any, after a failed pre-Written
/// write/snapshot/canonicalization step.
///
/// Fallible: a poisoned `Documents` lock surfaces as `recovery-error`
/// instead of being silently swallowed, so an untrustworthy state domain is
/// never downgraded to a recoverable read/write error. Cleanup is strictly
/// scoped to the caller's own `DocumentOpKind::SaveAs` op; foreign ops and
/// same-window non-SaveAs ops are never removed. This helper only removes
/// the op - it never deletes or restores a file that was already written.
fn cleanup_own_save_as_op(
    state: &AppState,
    caller: &str,
    op_id: Uuid,
) -> Result<(), SaveAsDocumentError> {
    let mut documents = lock_documents(state)?;
    let Some(op) = documents.pending_op(&op_id) else {
        return Ok(());
    };
    if op.window == caller && op.kind == DocumentOpKind::SaveAs {
        documents.remove_pending_op(op_id);
    }
    Ok(())
}

/// Map a failed op advance to `superseded`, removing only the caller's own
/// Save As op. Foreign ops and same-window non-SaveAs ops (e.g. Open) are
/// never modified or removed.
fn stale_save_as_op(
    documents: &mut Documents,
    caller: &str,
    err: DocumentsError,
    op_id: Uuid,
) -> SaveAsDocumentError {
    match err {
        DocumentsError::PendingOpCallerMismatch { .. } => {}
        _ => {
            if let Some(op) = documents.pending_op(&op_id) {
                if op.window == caller && op.kind == DocumentOpKind::SaveAs {
                    documents.remove_pending_op(op_id);
                }
            }
        }
    }
    SaveAsDocumentError::Superseded
}

/// Validate that the selected target has a usable basename (FILE_SAFETY.md
/// §11.1). Missing/empty parent resolution is handled by the canonicalize
/// step; this rejects shapes that can never name a file.
fn validate_basename(selected: &Path) -> Result<std::ffi::OsString, SaveAsDocumentError> {
    let name = selected.file_name().ok_or_else(|| {
        SaveAsDocumentError::write_failed_message("Save As target has no file name")
    })?;
    if name.is_empty() || name == OsStr::new(".") || name == OsStr::new("..") {
        return Err(SaveAsDocumentError::write_failed_message(
            "Save As target basename is not a usable file name",
        ));
    }
    Ok(name.to_os_string())
}

/// The renderer-facing display identity: the file name of the final
/// canonical path. The full writable path is never exposed to the renderer.
fn display_path(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// Default file name for the native Save dialog (R4D2 dialog seam).
///
/// A window with an active `FileSession` defaults to that document's file
/// name so Save As re-presents the current name; an Untitled window defaults
/// to `Untitled.md`. This is a dialog nicety resolved entirely from Rust
/// state - the renderer never passes or receives it, and it never carries a
/// writable path. Lock poisoning is surfaced as `recovery-error`, matching
/// the fail-closed policy of every other Save As entry point.
pub(crate) fn save_as_default_file_name(
    state: &AppState,
    caller: &str,
) -> Result<String, SaveAsDocumentError> {
    let documents = lock_documents(state)?;
    let name = documents
        .window(&caller.to_owned())
        .and_then(|window| window.active.as_ref())
        .and_then(|session| session.canonical_path.file_name())
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Untitled.md".to_owned());
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::mpsc;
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
            let dir = std::env::temp_dir().join(format!("alizarin-r4d-save-as-{pid}-{nanos}"));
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
        let raw = fs::read(canonical).expect("read fixture");
        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical.to_path_buf(),
            baseline: DiskSnapshot::from_path(canonical).expect("baseline"),
            envelope: TextEnvelope::detect(&raw),
        };
        let id = session.id;
        state
            .lock_documents()
            .expect("fresh Documents lock")
            .attach_session(&label.to_owned(), session)
            .expect("attach session");
        id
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

    fn active_baseline_fingerprint(state: &AppState, label: &str) -> Option<String> {
        state
            .lock_documents()
            .expect("lock Documents")
            .window(&label.to_owned())
            .expect("window")
            .active
            .as_ref()
            .expect("active session")
            .baseline
            .raw_fingerprint
            .clone()
    }

    fn expect_written(result: SaveAsDocumentResult) -> (Uuid, String) {
        match result {
            SaveAsDocumentResult::Written {
                op_id,
                display_path,
                ..
            } => (op_id, display_path),
            other => panic!("expected written, got {other:?}"),
        }
    }

    fn expect_committed(result: SaveAsCommitResult) -> (Uuid, String) {
        match result {
            SaveAsCommitResult::Committed {
                session_id,
                display_path,
            } => (session_id, display_path),
            other => panic!("expected committed, got {other:?}"),
        }
    }

    #[test]
    fn save_as_flow_cancel_changes_no_state() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("flow-cancel");
        let file = fixture(&dir, "a.md", b"# a\n");
        let old_session_id = attach(&state, "editor-1", &file);
        let old_epoch = epoch_of(&state, "editor-1");

        let result = save_as_flow(&state, "editor-1", None, "# never written\n", || {
            panic!("the file picker was canceled")
        });

        assert_eq!(result, Ok(SaveAsDocumentResult::Canceled));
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
        assert_eq!(
            fs::read(&file).unwrap(),
            b"# a\n",
            "cancel must not write the target"
        );
    }

    #[test]
    fn cross_directory_save_as_rewrites_the_copy_and_preserves_the_image() {
        let state = AppState::new();
        register(&state, "editor-1");
        let source_dir = test_dir("image-source");
        let destination = test_dir("image-destination");
        let markdown = "![Figure](assets/figure.png)\n";
        let source = fixture(&source_dir, "original.md", markdown.as_bytes());
        fs::create_dir(source_dir.join("assets")).unwrap();
        let image = fixture(&source_dir.join("assets"), "figure.png", b"original image");
        let target = destination.join("copy.md");
        attach(&state, "editor-1", &source);
        let saved = save_as_flow(&state, "editor-1", Some(target.clone()), markdown, || {
            panic!("the relative image reference can be updated")
        });
        let SaveAsDocumentResult::Written {
            rewritten_markdown: Some(rewritten),
            ..
        } = saved.unwrap()
        else {
            panic!("Save As should return the exact rewritten Markdown")
        };
        let source_name = source_dir.file_name().unwrap().to_str().unwrap();
        assert_eq!(rewritten, format!("![Figure](../{source_name}/assets/figure.png)\n"));
        assert_eq!(fs::read_to_string(&target).unwrap(), rewritten);
        assert_eq!(fs::read_to_string(&source).unwrap(), markdown);
        assert_eq!(fs::read(&image).unwrap(), b"original image");
        assert!(!destination.join("assets").exists());
    }

    // A definition shared with an ordinary link is deliberately left intact.
    const IMAGE_WITH_SHARED_DESTINATION: &str =
        "![Figure][picture]\n\n[Open the attachment][picture]\n\n[picture]: photo.png\n";

    #[test]
    fn save_as_can_cancel_when_an_image_reference_cannot_be_updated() {
        let state = AppState::new();
        let caller = "editor-1";
        register(&state, caller);
        let source_dir = test_dir("image-cancel-source");
        let destination = test_dir("image-cancel-destination");
        let markdown = IMAGE_WITH_SHARED_DESTINATION;
        let source = fixture(&source_dir, "original.md", markdown.as_bytes());
        let session_id = attach(&state, caller, &source);
        let target = destination.join("copy.md");
        let result = save_as_flow(&state, caller, Some(target.clone()), markdown, || Ok(false));
        assert_eq!(result, Ok(SaveAsDocumentResult::Canceled));
        assert_eq!(active(&state, caller).unwrap().id, session_id);
        assert!(!target.exists());
    }

    #[test]
    fn saving_a_copy_beside_its_images_does_not_prompt() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("images-same-folder");
        let markdown = "![Figure](photo.png)\n";
        let source = fixture(&dir, "original.md", markdown.as_bytes());
        attach(&state, "editor-1", &source);
        let result = save_as_flow(&state, "editor-1", Some(dir.join("copy.md")), markdown, || {
            panic!("relative paths are unchanged in the same folder")
        });
        expect_written(result.unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn ordinary_image_save_as_can_overwrite_a_write_only_target() {
        use std::os::unix::fs::PermissionsExt;

        let state = AppState::new();
        let caller = "editor-1";
        register(&state, caller);
        let source_dir = test_dir("images-write-only-source");
        let other_dir = test_dir("images-write-only-destination");
        let markdown = "![Figure](photo.png)\n";
        let source = fixture(&source_dir, "original.md", markdown.as_bytes());
        attach(&state, caller, &source);

        for destination in [&source_dir, &other_dir] {
            let target = fixture(destination, "copy.md", b"Old target");
            fs::set_permissions(&target, fs::Permissions::from_mode(0o200)).unwrap();
            let saved = save_as_flow(&state, caller, Some(target.clone()), markdown, || {
                panic!("this image reference does not require confirmation")
            })
            .unwrap();
            let SaveAsDocumentResult::Written {
                rewritten_markdown, ..
            } = saved
            else {
                panic!("Save As should write the copy");
            };
            fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
            assert_eq!(
                fs::read_to_string(&target).unwrap(),
                rewritten_markdown.as_deref().unwrap_or(markdown)
            );
            assert_eq!(rewritten_markdown.is_some(), destination == &other_dir);
        }
    }

    #[test]
    fn only_image_confirmation_needs_to_snapshot_a_large_destination() {
        let state = AppState::new();
        let caller = "editor-1";
        register(&state, caller);
        let source_dir = test_dir("images-large-source");
        let destination = test_dir("images-large-destination");
        let source = fixture(&source_dir, "original.md", b"Original");
        attach(&state, caller, &source);
        let target = destination.join("copy.md");
        fs::File::create(&target)
            .unwrap()
            .set_len(MAX_SAVE_AS_CONFIRMATION_BYTES + 1)
            .unwrap();

        let blocked = save_as_flow(
            &state,
            caller,
            Some(target.clone()),
            IMAGE_WITH_SHARED_DESTINATION,
            || panic!("the existing file is larger than the confirmation read budget"),
        );
        assert!(matches!(
            blocked,
            Err(SaveAsDocumentError::ReadFailed { .. })
        ));
        assert_eq!(
            fs::metadata(&target).unwrap().len(),
            MAX_SAVE_AS_CONFIRMATION_BYTES + 1
        );

        let literal = "`![Example](photo.png)`";
        let saved = save_as_flow(&state, caller, Some(target.clone()), literal, || {
            panic!("code literals do not require confirmation")
        });
        expect_written(saved.unwrap());
        assert_eq!(fs::read_to_string(&target).unwrap(), literal);
    }

    #[test]
    fn image_confirmation_cannot_overwrite_a_destination_created_while_waiting() {
        let state = AppState::new();
        register(&state, "editor-1");
        let source_dir = test_dir("images-stale-source");
        let destination = test_dir("images-stale-destination");
        let markdown = IMAGE_WITH_SHARED_DESTINATION;
        let source = fixture(&source_dir, "original.md", markdown.as_bytes());
        attach(&state, "editor-1", &source);
        let target = destination.join("copy.md");
        let result = save_as_flow(&state, "editor-1", Some(target.clone()), markdown, || {
            fs::write(&target, "Created by another app").unwrap();
            Ok(true)
        });
        assert_eq!(result, Err(image_save_target_changed()));
        assert_eq!(fs::read_to_string(target).unwrap(), "Created by another app");
    }

    #[test]
    fn image_confirmation_cannot_overwrite_an_existing_destination_that_changed() {
        let state = AppState::new();
        register(&state, "editor-1");
        let source_dir = test_dir("images-revised-source");
        let destination = test_dir("images-revised-destination");
        let markdown = IMAGE_WITH_SHARED_DESTINATION;
        let source = fixture(&source_dir, "original.md", markdown.as_bytes());
        attach(&state, "editor-1", &source);
        let target = fixture(&destination, "copy.md", b"Old target");
        let result = save_as_flow(&state, "editor-1", Some(target.clone()), markdown, || {
            fs::write(&target, "Saved by another app").unwrap();
            Ok(true)
        });
        assert_eq!(result, Err(image_save_target_changed()));
        assert_eq!(fs::read_to_string(target).unwrap(), "Saved by another app");
    }

    #[test]
    fn image_confirmation_does_not_follow_a_replaced_destination_with_identical_bytes() {
        let state = AppState::new();
        let caller = "editor-1";
        register(&state, caller);
        let source_dir = test_dir("images-replaced-source");
        let destination = test_dir("images-replaced-destination");
        let markdown = IMAGE_WITH_SHARED_DESTINATION;
        let source = fixture(&source_dir, "original.md", markdown.as_bytes());
        attach(&state, caller, &source);
        let original_bytes = b"Same bytes in both files";
        let target = fixture(&destination, "copy.md", original_bytes);
        let previous_target = destination.join("previous.md");
        let result = save_as_flow(&state, caller, Some(target.clone()), markdown, || {
            fs::rename(&target, &previous_target).unwrap();
            fs::write(&target, original_bytes).unwrap();
            Ok(true)
        });
        assert_eq!(result, Err(image_save_target_changed()));
        assert_eq!(fs::read(&target).unwrap(), original_bytes);
        assert_eq!(fs::read(&previous_target).unwrap(), original_bytes);
        assert!(state.lock_documents().unwrap().pending_ops.is_empty());
    }

    #[test]
    fn image_confirmation_expires_if_the_active_document_changes() {
        let state = AppState::new();
        let caller = "editor-1".to_owned();
        register(&state, &caller);
        let source_dir = test_dir("images-stale-document");
        let destination = test_dir("images-stale-document-target");
        let markdown = IMAGE_WITH_SHARED_DESTINATION;
        let source = fixture(&source_dir, "original.md", markdown.as_bytes());
        attach(&state, &caller, &source);
        let target = destination.join("copy.md");
        let result = save_as_flow(&state, &caller, Some(target.clone()), markdown, || {
            state.lock_documents().unwrap().window_mut(&caller).unwrap().epoch += 1;
            Ok(true)
        });
        assert_eq!(result, Err(SaveAsDocumentError::Superseded));
        assert!(!target.exists());
    }

    #[test]
    fn save_as_flow_delegates_the_dialog_selection_to_the_core() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("flow-delegates");
        let target = dir.join("new.md");

        // The seam receives the dialog selection exactly like the command
        // layer would and must hand it to the unchanged R4D1 core.
        let result = save_as_flow(&state, "editor-1", Some(target.clone()), "# new\n", || {
            panic!("the document has no relative images")
        });
        let (op_id, display_path) = expect_written(result.expect("written"));

        assert_eq!(display_path, "new.md");
        // Untitled Save As uses the default TextEnvelope, which encodes
        // without a trailing final newline (files/envelope.rs).
        assert_eq!(fs::read(&target).unwrap(), b"# new");
        let op = op_of(&state, op_id).expect("pending op exists");
        assert_eq!(op.kind, DocumentOpKind::SaveAs);
        assert_eq!(op.phase, DocumentOpPhase::Written);
        assert_eq!(
            canonicalize_existing(&target).expect("canonicalize"),
            op.target_path
        );
    }

    #[test]
    fn save_as_default_file_name_uses_the_active_document_name() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("default-active");
        let file = fixture(&dir, "notes.md", b"# notes\n");
        attach(&state, "editor-1", &file);

        assert_eq!(
            save_as_default_file_name(&state, "editor-1").expect("default name"),
            "notes.md"
        );
    }

    #[test]
    fn save_as_default_file_name_falls_back_to_untitled_md() {
        let state = AppState::new();
        register(&state, "editor-1");

        assert_eq!(
            save_as_default_file_name(&state, "editor-1").expect("default name"),
            "Untitled.md"
        );
    }

    #[test]
    fn save_as_to_existing_different_target_writes_and_commits() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("existing-different");
        let source = fixture(&dir, "source.md", b"# source\n");
        let target = fixture(&dir, "target.md", b"# old target\n");
        let old_sid = attach(&state, "editor-1", &source);
        let old_epoch = epoch_of(&state, "editor-1");

        let result = save_as_core(&state, "editor-1", &target, "# new body\n");
        let (op_id, display_path) = expect_written(result.expect("written"));
        assert_eq!(display_path, "target.md");
        assert_eq!(fs::read(&target).unwrap(), b"# new body\n");

        let op = op_of(&state, op_id).expect("pending op exists");
        assert_eq!(op.kind, DocumentOpKind::SaveAs);
        assert_eq!(op.phase, DocumentOpPhase::Written);
        assert_eq!(op.target_path, target);
        assert_eq!(op.epoch, old_epoch);
        assert!(op.candidate.is_some(), "Written op carries the candidate");

        // While pending, the old identity is still fully active.
        assert_eq!(active(&state, "editor-1").unwrap().id, old_sid);
        assert_eq!(epoch_of(&state, "editor-1"), old_epoch);
        assert_eq!(owner_of(&state, &source), Some("editor-1".to_owned()));
        assert_eq!(owner_of(&state, &target), None);

        // Commit attaches the new session, moves ownership and bumps epoch.
        let (session_id, display_path) =
            expect_committed(commit_save_as_core(&state, "editor-1", op_id).expect("commit"));
        assert_eq!(display_path, "target.md");
        assert_eq!(active(&state, "editor-1").unwrap().id, session_id);
        assert_eq!(active(&state, "editor-1").unwrap().canonical_path, target);
        assert_eq!(epoch_of(&state, "editor-1"), old_epoch + 1);
        assert_eq!(owner_of(&state, &target), Some("editor-1".to_owned()));
        assert_eq!(owner_of(&state, &source), None, "old ownership released");
        assert_eq!(op_of(&state, op_id), None, "pending op removed");
        assert!(active(&state, "editor-1").unwrap().baseline.exists);
    }

    #[test]
    fn save_as_missing_target_writes_then_recanonicalizes() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("missing-target");
        let parent_canonical = canonicalize_existing(&dir).expect("canonicalize parent");
        let selected = dir.join("brand-new.md");
        assert!(!selected.exists());

        let result = save_as_core(&state, "editor-1", &selected, "# new\n");
        let (op_id, display_path) = expect_written(result.expect("written"));
        assert_eq!(display_path, "brand-new.md");

        // The final identity is re-canonicalized after creation and the op
        // is updated to that final canonical path (FILE_SAFETY.md §11.3).
        let final_canonical =
            canonicalize_existing(&selected).expect("canonicalize written target");
        assert_eq!(final_canonical, parent_canonical.join("brand-new.md"));
        let op = op_of(&state, op_id).expect("pending op exists");
        assert_eq!(
            op.target_path, final_canonical,
            "op carries the final canonical target"
        );
        assert_eq!(op.phase, DocumentOpPhase::Written);
        assert_eq!(
            fs::read(&final_canonical).unwrap(),
            b"# new",
            "Untitled Save As uses the default envelope, which has no final newline"
        );

        let (session_id, _) =
            expect_committed(commit_save_as_core(&state, "editor-1", op_id).expect("commit"));
        assert_eq!(active(&state, "editor-1").unwrap().id, session_id);
        assert_eq!(
            active(&state, "editor-1").unwrap().canonical_path,
            final_canonical
        );
        assert_eq!(
            owner_of(&state, &final_canonical),
            Some("editor-1".to_owned())
        );
    }

    #[test]
    fn active_save_as_inherits_bom_crlf_and_final_newline() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("envelope-inherit");
        let source = fixture(&dir, "source.md", b"\xEF\xBB\xBFline one\r\nline two\r\n");
        let target = fixture(&dir, "target.md", b"old\n");
        attach(&state, "editor-1", &source);

        let result = save_as_core(
            &state,
            "editor-1",
            &target,
            "line one\nline two\nline three",
        );
        assert!(matches!(result, Ok(SaveAsDocumentResult::Written { .. })));
        assert_eq!(
            fs::read(&target).unwrap(),
            b"\xEF\xBB\xBFline one\r\nline two\r\nline three\r\n",
            "BOM, CRLF and the final newline of the active envelope must be inherited"
        );
    }

    #[test]
    fn active_save_as_without_final_newline_stays_without_final_newline() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("envelope-no-final-newline");
        let source = fixture(&dir, "source.md", b"# no trailing newline");
        let target = fixture(&dir, "target.md", b"old\n");
        attach(&state, "editor-1", &source);

        let result = save_as_core(&state, "editor-1", &target, "# body\n");
        assert!(matches!(result, Ok(SaveAsDocumentResult::Written { .. })));
        assert_eq!(
            fs::read(&target).unwrap(),
            b"# body",
            "a final-newline-less active envelope must stay final-newline-less"
        );
    }

    #[test]
    fn untitled_save_as_uses_default_envelope() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("untitled-default");
        let target = dir.join("new.md");

        let result = save_as_core(&state, "editor-1", &target, "hello\nworld");
        assert!(matches!(result, Ok(SaveAsDocumentResult::Written { .. })));
        assert_eq!(
            fs::read(&target).unwrap(),
            b"hello\nworld",
            "Untitled Save As must use the default envelope: no BOM, LF, no forced newline"
        );
    }

    #[test]
    fn save_as_to_current_active_path_reuses_normal_save() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("current-path");
        let file = fixture(&dir, "active.md", b"# old\n");
        let sid = attach(&state, "editor-1", &file);
        let epoch_before = epoch_of(&state, "editor-1");

        let result = save_as_core(&state, "editor-1", &file, "# updated\n");

        assert_eq!(result, Ok(SaveAsDocumentResult::SavedCurrent));
        assert_eq!(fs::read(&file).unwrap(), b"# updated\n");
        assert_eq!(epoch_of(&state, "editor-1"), epoch_before, "no epoch bump");
        assert_eq!(active(&state, "editor-1").unwrap().id, sid, "same session");
        assert_eq!(active(&state, "editor-1").unwrap().canonical_path, file);
        assert!(
            state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .is_empty(),
            "current-path Save As must not create a pending op"
        );
    }

    #[test]
    fn current_path_save_as_external_conflict_does_not_overwrite() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("current-conflict");
        let file = fixture(&dir, "active.md", b"# original\n");
        attach(&state, "editor-1", &file);
        let baseline_before = active_baseline_fingerprint(&state, "editor-1");

        fs::write(&file, b"# external change\n").unwrap();
        let result = save_as_core(&state, "editor-1", &file, "# my edit\n");

        assert_eq!(result, Ok(SaveAsDocumentResult::Conflict));
        assert_eq!(
            fs::read(&file).unwrap(),
            b"# external change\n",
            "no overwrite"
        );
        assert_eq!(epoch_of(&state, "editor-1"), 0);
        assert_eq!(
            active_baseline_fingerprint(&state, "editor-1"),
            baseline_before,
            "conflict must leave the Rust baseline untouched"
        );
    }

    #[test]
    fn conflict_then_save_as_preserves_external_file_and_switches_identity() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("conflict-preserve");
        let original = fixture(&dir, "original.md", b"# original\n");
        let new_target = dir.join("copy.md");
        attach(&state, "editor-1", &original);
        let baseline_before = active_baseline_fingerprint(&state, "editor-1");

        // External material change on the active file.
        fs::write(&original, b"# external\n").unwrap();

        // Save As resolving to the active path is Normal Save and must
        // conflict - it is never a force-overwrite shortcut (R5C §3C).
        assert_eq!(
            save_as_core(&state, "editor-1", &original, "# my edit\n"),
            Ok(SaveAsDocumentResult::Conflict)
        );
        assert_eq!(
            fs::read(&original).unwrap(),
            b"# external\n",
            "a conflicting Save As must not overwrite the active file"
        );
        assert_eq!(
            active_baseline_fingerprint(&state, "editor-1"),
            baseline_before,
            "the conflict must leave the original baseline untouched"
        );

        // Conflict → Save As to a DIFFERENT target is the preservation path:
        // the externally changed original stays byte-for-byte intact, the new
        // target receives the editor content, and the identity commit moves
        // the active session to the new canonical file (R5C §3D).
        let (op_id, _display_path) = expect_written(
            save_as_core(&state, "editor-1", &new_target, "# my edit\n").expect("written"),
        );
        assert_eq!(
            fs::read(&original).unwrap(),
            b"# external\n",
            "the original externally changed file must never be overwritten"
        );
        assert_eq!(
            fs::read(&new_target).unwrap(),
            b"# my edit\n",
            "the new target must receive the editor content"
        );
        assert_eq!(
            active_baseline_fingerprint(&state, "editor-1"),
            baseline_before,
            "no baseline adoption on the original before commit"
        );

        let (new_session_id, _display_path) =
            expect_committed(commit_save_as_core(&state, "editor-1", op_id).expect("commit"));
        let new_canonical = canonicalize_existing(&new_target).expect("canonicalize new target");
        let session = active(&state, "editor-1").expect("new session active");
        assert_eq!(session.id, new_session_id);
        assert_eq!(session.canonical_path, new_canonical);
        assert_eq!(epoch_of(&state, "editor-1"), 1);
        assert_eq!(
            owner_of(&state, &new_canonical),
            Some("editor-1".to_owned())
        );
        assert_eq!(
            owner_of(
                &state,
                &canonicalize_existing(&original).expect("canonicalize original")
            ),
            None,
            "ownership moves away from the original without touching its bytes"
        );
        assert_eq!(
            session.baseline.raw_fingerprint,
            Some(DiskSnapshot::raw_fingerprint(b"# my edit\n")),
            "the committed baseline fingerprints the exact new written bytes"
        );
    }

    #[test]
    fn existing_target_owned_by_another_window_is_already_open_without_write() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("already-open");
        let w1_file = fixture(&dir, "w1.md", b"# w1\n");
        let target = fixture(&dir, "target.md", b"# target\n");
        attach(&state, "editor-1", &w1_file);
        attach(&state, "editor-2", &target);

        let result = save_as_core(&state, "editor-1", &target, "# overwrite\n");

        assert_eq!(
            result,
            Ok(SaveAsDocumentResult::AlreadyOpen {
                window: "editor-2".to_owned(),
                display_path: "target.md".to_owned(),
            })
        );
        assert_eq!(fs::read(&target).unwrap(), b"# target\n", "no write");
        assert_eq!(active(&state, "editor-1").unwrap().canonical_path, w1_file);
        assert_eq!(epoch_of(&state, "editor-1"), 0);
        assert!(
            state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .is_empty(),
            "a rejected Save As must not create a reservation"
        );
    }

    #[test]
    fn existing_target_with_foreign_pending_reservation_is_busy_without_write() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("busy");
        let w1_file = fixture(&dir, "w1.md", b"# w1\n");
        let target = fixture(&dir, "target.md", b"# target\n");
        attach(&state, "editor-1", &w1_file);
        let foreign_op_id = Uuid::new_v4();
        {
            let mut documents = state.lock_documents().expect("lock Documents");
            documents
                .insert_pending_op(PendingDocumentOp {
                    id: foreign_op_id,
                    window: "editor-2".to_owned(),
                    epoch: 0,
                    target_path: target.clone(),
                    kind: DocumentOpKind::Open,
                    phase: DocumentOpPhase::Prepared,
                    search_target: None,
                    candidate: None,
                })
                .expect("insert foreign op");
        }

        let result = save_as_core(&state, "editor-1", &target, "# overwrite\n");

        assert_eq!(
            result,
            Ok(SaveAsDocumentResult::Busy {
                display_path: "target.md".to_owned()
            })
        );
        assert_eq!(fs::read(&target).unwrap(), b"# target\n", "no write");
        assert_eq!(op_of(&state, foreign_op_id).unwrap().id, foreign_op_id);
        assert_eq!(
            state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .len(),
            1,
            "the foreign reservation is preserved and no own op is created"
        );
    }

    #[test]
    fn missing_target_owner_race_keeps_written_file_and_old_session() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("owner-race");
        let old_file = fixture(&dir, "old.md", b"# old\n");
        let old_sid = attach(&state, "editor-1", &old_file);
        let old_epoch = epoch_of(&state, "editor-1");

        let parent_canonical = canonicalize_existing(&dir).expect("canonicalize dir");
        let provisional = parent_canonical.join("new.md");
        assert!(!provisional.exists());

        // editor-2 already claims the final canonical identity (it won the
        // race before editor-1's write landed). attach_session does not touch
        // disk, so the file can still be created below.
        let competing = FileSession {
            id: Uuid::new_v4(),
            canonical_path: provisional.clone(),
            baseline: DiskSnapshot {
                exists: false,
                size: None,
                modified: None,
                raw_fingerprint: None,
            },
            envelope: TextEnvelope::new_default(),
        };
        state
            .lock_documents()
            .expect("lock Documents")
            .attach_session(&"editor-2".to_owned(), competing)
            .expect("attach competing owner");

        let result = save_as_core(&state, "editor-1", &provisional, "# new content\n");

        assert_eq!(
            result,
            Ok(SaveAsDocumentResult::AlreadyOpen {
                window: "editor-2".to_owned(),
                display_path: "new.md".to_owned(),
            })
        );
        assert_eq!(
            fs::read(&provisional).unwrap(),
            b"# new content\n",
            "the written file stays as a valid saved copy"
        );
        assert_eq!(active(&state, "editor-1").unwrap().id, old_sid);
        assert_eq!(epoch_of(&state, "editor-1"), old_epoch);
        assert_eq!(owner_of(&state, &old_file), Some("editor-1".to_owned()));
        assert_eq!(owner_of(&state, &provisional), Some("editor-2".to_owned()));
        assert!(
            state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .is_empty(),
            "the caller's own reservation is removed after the race"
        );
    }

    #[test]
    fn missing_target_pending_race_keeps_written_file_and_returns_busy() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("pending-race");
        let old_file = fixture(&dir, "old.md", b"# old\n");
        let old_sid = attach(&state, "editor-1", &old_file);

        let parent_canonical = canonicalize_existing(&dir).expect("canonicalize dir");
        let provisional = parent_canonical.join("new.md");
        let foreign_op_id = Uuid::new_v4();
        {
            let mut documents = state.lock_documents().expect("lock Documents");
            documents
                .insert_pending_op(PendingDocumentOp {
                    id: foreign_op_id,
                    window: "editor-2".to_owned(),
                    epoch: 0,
                    target_path: provisional.clone(),
                    kind: DocumentOpKind::SaveAs,
                    phase: DocumentOpPhase::Reserved,
                    search_target: None,
                    candidate: None,
                })
                .expect("insert foreign op");
        }

        let result = save_as_core(&state, "editor-1", &provisional, "# new content\n");

        assert_eq!(
            result,
            Ok(SaveAsDocumentResult::Busy {
                display_path: "new.md".to_owned()
            })
        );
        assert_eq!(
            fs::read(&provisional).unwrap(),
            b"# new content\n",
            "the written file stays as a valid saved copy"
        );
        assert_eq!(active(&state, "editor-1").unwrap().id, old_sid);
        assert_eq!(epoch_of(&state, "editor-1"), 0);
        assert_eq!(op_of(&state, foreign_op_id).unwrap().id, foreign_op_id);
        assert_eq!(
            state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .len(),
            1,
            "only the foreign reservation remains; the caller's own op is removed"
        );
    }

    #[cfg(unix)]
    #[test]
    fn existing_target_write_failure_leaves_no_reservation() {
        use std::os::unix::fs::PermissionsExt;

        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("existing-write-fail");
        let target = fixture(&dir, "target.md", b"# target\n");

        // A read-only parent makes same-directory temp creation fail while
        // canonicalization and reads still work, isolating the write step.
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
        let result = save_as_core(&state, "editor-1", &target, "# overwrite\n");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();

        assert!(matches!(
            result,
            Err(SaveAsDocumentError::WriteFailed { .. })
        ));
        assert_eq!(fs::read(&target).unwrap(), b"# target\n", "no write");
        assert!(
            state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .is_empty(),
            "a failed existing-target write must not leak a reservation"
        );
    }

    #[cfg(unix)]
    #[test]
    fn missing_target_write_failure_leaves_no_reservation() {
        use std::os::unix::fs::PermissionsExt;

        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("missing-write-fail");
        let target = dir.join("new.md");

        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
        let result = save_as_core(&state, "editor-1", &target, "# new\n");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();

        assert!(matches!(
            result,
            Err(SaveAsDocumentError::WriteFailed { .. })
        ));
        assert!(!target.exists(), "no file may be created on a failed write");
        assert!(
            state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .is_empty(),
            "a failed missing-target write must not leak a reservation"
        );
    }

    #[test]
    fn post_write_cleanup_removes_only_own_save_as_op_and_preserves_file() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("post-write-cleanup");
        let file = fixture(&dir, "written.md", b"# written\n");
        let own_op_id = Uuid::new_v4();
        let foreign_op_id = Uuid::new_v4();
        let open_op_id = Uuid::new_v4();
        {
            let mut documents = state.lock_documents().expect("lock Documents");
            for (id, window, kind, phase) in [
                (
                    own_op_id,
                    "editor-1".to_owned(),
                    DocumentOpKind::SaveAs,
                    DocumentOpPhase::Reserved,
                ),
                (
                    foreign_op_id,
                    "editor-2".to_owned(),
                    DocumentOpKind::SaveAs,
                    DocumentOpPhase::Reserved,
                ),
                (
                    open_op_id,
                    "editor-1".to_owned(),
                    DocumentOpKind::Open,
                    DocumentOpPhase::Prepared,
                ),
            ] {
                documents
                    .insert_pending_op(PendingDocumentOp {
                        id,
                        window,
                        epoch: 0,
                        target_path: file.clone(),
                        kind,
                        phase,
                        search_target: None,
                        candidate: None,
                    })
                    .expect("insert op");
            }
        }

        cleanup_own_save_as_op(&state, "editor-1", own_op_id).expect("cleanup succeeds");

        assert_eq!(
            op_of(&state, own_op_id),
            None,
            "the caller's own Save As op is cleaned up"
        );
        assert_eq!(
            op_of(&state, foreign_op_id).unwrap().window,
            "editor-2",
            "a foreign op is never removed"
        );
        assert_eq!(
            op_of(&state, open_op_id).unwrap().kind,
            DocumentOpKind::Open,
            "a same-window Open op is never removed"
        );
        assert_eq!(
            fs::read(&file).unwrap(),
            b"# written\n",
            "cleanup must never delete or restore a written file"
        );
    }

    #[test]
    fn poisoned_cleanup_returns_recovery_error() {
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
                    kind: DocumentOpKind::SaveAs,
                    phase: DocumentOpPhase::Reserved,
                    search_target: None,
                    candidate: None,
                })
                .expect("insert own Save As op");
        }

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        let result = cleanup_own_save_as_op(&state, "editor-1", op_id);
        assert!(
            matches!(result, Err(SaveAsDocumentError::RecoveryError { .. })),
            "poisoned cleanup must fail closed, got {result:?}"
        );

        // The failure is stable: later attempts still report recovery-error.
        assert!(matches!(
            cleanup_own_save_as_op(&state, "editor-1", op_id),
            Err(SaveAsDocumentError::RecoveryError { .. })
        ));
    }

    #[test]
    fn commit_save_as_never_removes_a_same_window_open_op() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("commit-open");
        let file = fixture(&dir, "a.md", b"# a\n");
        let open_op_id = Uuid::new_v4();
        {
            let mut documents = state.lock_documents().expect("lock Documents");
            documents
                .insert_pending_op(PendingDocumentOp {
                    id: open_op_id,
                    window: "editor-1".to_owned(),
                    epoch: 0,
                    target_path: file,
                    kind: DocumentOpKind::Open,
                    phase: DocumentOpPhase::Prepared,
                    search_target: None,
                    candidate: None,
                })
                .expect("insert Open op");
        }

        assert_eq!(
            commit_save_as_core(&state, "editor-1", open_op_id),
            Err(SaveAsDocumentError::Superseded)
        );
        let op = op_of(&state, open_op_id).expect("Open op preserved");
        assert_eq!(op.kind, DocumentOpKind::Open);
        assert_eq!(op.phase, DocumentOpPhase::Prepared);
    }

    #[test]
    fn commit_save_as_returns_already_open_when_another_window_wins_after_written() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("commit-race");
        let target = dir.join("new.md");
        let (op_id, _) =
            expect_written(save_as_core(&state, "editor-1", &target, "# new\n").expect("written"));
        let final_canonical = canonicalize_existing(&target).expect("canonicalize written target");

        // Another window claims the final canonical path after our write but
        // before commit.
        let competing = FileSession {
            id: Uuid::new_v4(),
            canonical_path: final_canonical.clone(),
            baseline: DiskSnapshot::from_path(&final_canonical).expect("baseline"),
            envelope: TextEnvelope::detect(b"# new"),
        };
        state
            .lock_documents()
            .expect("lock Documents")
            .attach_session(&"editor-2".to_owned(), competing)
            .expect("attach competing owner");

        let result =
            commit_save_as_core(&state, "editor-1", op_id).expect("typed already-open result");
        assert_eq!(
            result,
            SaveAsCommitResult::AlreadyOpen {
                window: "editor-2".to_owned(),
                display_path: "new.md".to_owned(),
            }
        );
        assert_eq!(fs::read(&target).unwrap(), b"# new", "written file stays");
        assert_eq!(
            active(&state, "editor-1"),
            None,
            "old Untitled identity stays"
        );
        assert_eq!(
            owner_of(&state, &final_canonical),
            Some("editor-2".to_owned())
        );
        assert_eq!(op_of(&state, op_id), None, "own op removed");
    }

    #[test]
    fn stale_epoch_commit_is_superseded_and_removes_only_own_op() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("stale-commit");
        let target = dir.join("new.md");
        let (op_id, _) =
            expect_written(save_as_core(&state, "editor-1", &target, "# new\n").expect("written"));

        // Move the window's epoch past the op (e.g. a New committed first).
        state
            .lock_documents()
            .expect("lock Documents")
            .window_mut(&"editor-1".to_owned())
            .unwrap()
            .epoch = 1;

        let err = commit_save_as_core(&state, "editor-1", op_id).expect_err("stale commit");
        assert_eq!(err, SaveAsDocumentError::Superseded);
        assert_eq!(op_of(&state, op_id), None, "stale own op is cleaned up");
        assert_eq!(active(&state, "editor-1"), None, "no session attached");
        assert_eq!(epoch_of(&state, "editor-1"), 1, "no additional bump");
        assert_eq!(owner_of(&state, &target), None);
        assert!(target.exists(), "the written file is never deleted");
    }

    #[test]
    fn foreign_commit_and_abort_do_not_modify_a_foreign_op() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let dir = test_dir("foreign");
        let target = dir.join("new.md");
        let (op_id, _) =
            expect_written(save_as_core(&state, "editor-1", &target, "# new\n").expect("written"));

        assert_eq!(
            commit_save_as_core(&state, "editor-2", op_id),
            Err(SaveAsDocumentError::Superseded)
        );
        assert_eq!(
            abort_save_as_core(&state, "editor-2", op_id),
            Err(SaveAsDocumentError::Superseded)
        );

        let op = op_of(&state, op_id).expect("foreign op preserved");
        assert_eq!(op.window, "editor-1");
        assert_eq!(op.phase, DocumentOpPhase::Written);
        assert_eq!(epoch_of(&state, "editor-1"), 0, "no epoch bump");
        assert_eq!(epoch_of(&state, "editor-2"), 0);

        // The rightful caller can still commit.
        assert!(commit_save_as_core(&state, "editor-1", op_id).is_ok());
        let final_canonical =
            canonicalize_existing(&target).expect("canonicalize committed target");
        assert_eq!(
            active(&state, "editor-1").unwrap().canonical_path,
            final_canonical
        );
    }

    #[test]
    fn abort_save_as_never_removes_an_open_op_and_is_idempotent() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("abort-open");
        let file = fixture(&dir, "a.md", b"# a\n");
        let open_op_id = Uuid::new_v4();
        {
            let mut documents = state.lock_documents().expect("lock Documents");
            documents
                .insert_pending_op(PendingDocumentOp {
                    id: open_op_id,
                    window: "editor-1".to_owned(),
                    epoch: 0,
                    target_path: file.clone(),
                    kind: DocumentOpKind::Open,
                    phase: DocumentOpPhase::Prepared,
                    search_target: None,
                    candidate: None,
                })
                .expect("insert Open op");
        }

        assert_eq!(
            abort_save_as_core(&state, "editor-1", open_op_id),
            Err(SaveAsDocumentError::Superseded)
        );
        let op = op_of(&state, open_op_id).expect("Open op preserved");
        assert_eq!(op.kind, DocumentOpKind::Open);
        assert_eq!(op.phase, DocumentOpPhase::Prepared);

        // Unknown/already-removed ids stay idempotent.
        assert_eq!(
            abort_save_as_core(&state, "editor-1", Uuid::new_v4()),
            Ok(AbortSaveAsResult::Aborted)
        );

        // A genuine own Save As op still aborts normally.
        let dir2 = test_dir("abort-own");
        let target = dir2.join("new.md");
        let (op_id, _) =
            expect_written(save_as_core(&state, "editor-1", &target, "# new\n").expect("written"));
        assert_eq!(
            abort_save_as_core(&state, "editor-1", op_id),
            Ok(AbortSaveAsResult::Aborted)
        );
        assert_eq!(op_of(&state, op_id), None);
    }

    #[test]
    fn abort_written_op_keeps_the_written_file() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("abort-written");
        let target = dir.join("kept.md");
        let (op_id, _) =
            expect_written(save_as_core(&state, "editor-1", &target, "# kept\n").expect("written"));
        assert!(target.exists());

        assert_eq!(
            abort_save_as_core(&state, "editor-1", op_id),
            Ok(AbortSaveAsResult::Aborted)
        );
        assert_eq!(op_of(&state, op_id), None);
        assert_eq!(
            fs::read(&target).unwrap(),
            b"# kept",
            "abort must never delete a written file"
        );
        assert_eq!(active(&state, "editor-1"), None);
        assert_eq!(epoch_of(&state, "editor-1"), 0);
    }

    #[test]
    fn same_canonical_parent_uses_same_resolution_lane() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let dir = test_dir("parent-lane");
        let parent_canonical = canonicalize_existing(&dir).expect("canonicalize parent");
        let target = dir.join("future.md");

        // Hold the resolution lane keyed by the canonical parent, exactly as
        // the core resolves it.
        let (lane_locked_tx, lane_locked_rx) = mpsc::channel();
        let (release_lane_tx, release_lane_rx) = mpsc::channel();
        let state_for_lane = Arc::clone(&state);
        let lane_thread = thread::spawn(move || {
            let guard = state_for_lane.path_lanes().acquire(&parent_canonical);
            let _lock = guard.lock();
            lane_locked_tx.send(()).unwrap();
            release_lane_rx.recv().unwrap();
        });
        lane_locked_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("resolution lane is held");

        let (done_tx, done_rx) = mpsc::channel();
        let state_for_save = Arc::clone(&state);
        let save_thread = thread::spawn(move || {
            let result = save_as_core(&state_for_save, "editor-1", &target, "# new\n");
            done_tx.send(result).unwrap();
        });

        assert!(
            done_rx.recv_timeout(Duration::from_millis(200)).is_err(),
            "Save As must serialize on the canonical-parent resolution lane"
        );

        release_lane_tx.send(()).unwrap();
        lane_thread.join().unwrap();
        let result = done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("Save As completes after the lane is released");
        assert!(matches!(result, Ok(SaveAsDocumentResult::Written { .. })));
        save_thread.join().unwrap();
    }

    #[test]
    fn existing_target_serializes_on_the_final_file_lane() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let dir = test_dir("file-lane");
        let file = fixture(&dir, "a.md", b"# original\n");
        let file_for_lane = file.clone();
        let file_for_save = file.clone();

        // Hold the final file lane (as a concurrent Normal Save would).
        let (lane_locked_tx, lane_locked_rx) = mpsc::channel();
        let (release_lane_tx, release_lane_rx) = mpsc::channel();
        let state_for_lane = Arc::clone(&state);
        let lane_thread = thread::spawn(move || {
            let guard = state_for_lane.path_lanes().acquire(&file_for_lane);
            let _lock = guard.lock();
            lane_locked_tx.send(()).unwrap();
            release_lane_rx.recv().unwrap();
        });
        lane_locked_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("file lane is held");

        let (done_tx, done_rx) = mpsc::channel();
        let state_for_save = Arc::clone(&state);
        let save_thread = thread::spawn(move || {
            let result = save_as_core(&state_for_save, "editor-1", &file_for_save, "# new\n");
            done_tx.send(result).unwrap();
        });

        assert!(
            done_rx.recv_timeout(Duration::from_millis(200)).is_err(),
            "Save As must wait for the final file lane"
        );

        release_lane_tx.send(()).unwrap();
        lane_thread.join().unwrap();
        let result = done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("Save As completes after the lane is released");
        assert!(matches!(result, Ok(SaveAsDocumentResult::Written { .. })));
        assert_eq!(
            fs::read(&file).unwrap(),
            b"# new",
            "Untitled Save As uses the default envelope, which has no final newline"
        );
        save_thread.join().unwrap();
    }

    #[test]
    fn lane_acquisition_is_not_gated_behind_documents_and_no_io_under_documents() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let dir = test_dir("no-io-under-documents");
        let target = dir.join("doc.md");

        // Direction 1: while Documents is held, the core's parent-lane
        // acquisition must proceed independently (lane → Documents order).
        let _documents_guard = state.lock_documents().expect("fresh Documents lock");
        let (lane_locked_tx, lane_locked_rx) = mpsc::channel();
        let state_for_lane = Arc::clone(&state);
        let lane_thread = thread::spawn(move || {
            let parent = canonicalize_existing(&dir).expect("canonicalize parent");
            let guard = state_for_lane.path_lanes().acquire(&parent);
            let _lock = guard.lock();
            lane_locked_tx.send(()).unwrap();
        });
        lane_locked_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("the resolution lane must be acquirable while Documents is held");
        lane_thread.join().unwrap();

        // Direction 2: a Save As in another thread needs Documents before any
        // write; while Documents is held it must block with no file written,
        // and complete as soon as the lock is released.
        let (done_tx, done_rx) = mpsc::channel();
        let state_for_save = Arc::clone(&state);
        let target_for_save = target.clone();
        let save_thread = thread::spawn(move || {
            let result = save_as_core(&state_for_save, "editor-1", &target_for_save, "content\n");
            done_tx.send(result).unwrap();
        });

        std::thread::sleep(Duration::from_millis(100));
        assert!(
            !target.exists(),
            "no file I/O may happen while Documents is held"
        );

        drop(_documents_guard);
        let result = done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("Save As completes after Documents is released");
        assert!(matches!(result, Ok(SaveAsDocumentResult::Written { .. })));
        save_thread.join().unwrap();
    }

    #[test]
    fn case_spelling_identity_uses_real_filesystem_canonicalization() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("case-spelling");
        let file = fixture(&dir, "Case.md", b"# Case\n");
        let canonical_upper = canonicalize_existing(&file).expect("canonicalize Case.md");
        let lower_spelling = dir.join("case.md");

        // Do NOT decide identity by lowercasing strings: ask the filesystem.
        // On a case-insensitive filesystem the two spellings collapse into
        // one canonical path (Save As = Normal Save); on a case-sensitive
        // one they are distinct files (Save As = new identity).
        let collapses = canonicalize_existing(&lower_spelling)
            .map(|canonical| canonical == canonical_upper)
            .unwrap_or(false);

        let sid = attach(&state, "editor-1", &canonical_upper);
        let epoch_before = epoch_of(&state, "editor-1");
        let result = save_as_core(&state, "editor-1", &lower_spelling, "# updated\n");

        if collapses {
            assert_eq!(result, Ok(SaveAsDocumentResult::SavedCurrent));
            assert_eq!(epoch_of(&state, "editor-1"), epoch_before);
            assert_eq!(active(&state, "editor-1").unwrap().id, sid);
            assert!(state
                .lock_documents()
                .expect("lock Documents")
                .pending_ops
                .is_empty());
        } else {
            let (op_id, display_path) = expect_written(result.expect("written"));
            assert_eq!(display_path, "case.md");
            let written = canonicalize_existing(&lower_spelling).expect("canonicalize written");
            assert_ne!(
                written, canonical_upper,
                "distinct file keeps its own identity"
            );
            assert!(commit_save_as_core(&state, "editor-1", op_id).is_ok());
            assert_ne!(active(&state, "editor-1").unwrap().id, sid);
            assert_eq!(active(&state, "editor-1").unwrap().canonical_path, written);
        }
    }

    #[test]
    fn invalid_or_missing_parent_targets_are_typed_errors() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("invalid-target");

        // No file name: a typed write-failed, not a generic error.
        let err = save_as_core(&state, "editor-1", Path::new(""), "# x\n")
            .expect_err("empty path must fail");
        assert!(matches!(err, SaveAsDocumentError::WriteFailed { .. }));

        // Missing parent directory: typed read-failed from canonicalization.
        let missing_parent = dir.join("no-such-dir").join("a.md");
        let err = save_as_core(&state, "editor-1", &missing_parent, "# x\n")
            .expect_err("missing parent must fail");
        assert!(matches!(err, SaveAsDocumentError::ReadFailed { .. }));
        assert!(!missing_parent.exists());
    }

    #[test]
    fn unregistered_caller_fails_closed() {
        let state = AppState::new();
        let dir = test_dir("unregistered");
        let target = dir.join("a.md");

        assert!(matches!(
            save_as_core(&state, "editor-99", &target, "# x\n"),
            Err(SaveAsDocumentError::RecoveryError { .. })
        ));
        assert!(matches!(
            commit_save_as_core(&state, "editor-99", Uuid::new_v4()),
            Err(SaveAsDocumentError::RecoveryError { .. })
        ));
        assert!(matches!(
            abort_save_as_core(&state, "editor-99", Uuid::new_v4()),
            Err(SaveAsDocumentError::RecoveryError { .. })
        ));
    }

    #[test]
    fn poisoned_documents_fails_closed_for_every_save_as_operation() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let dir = test_dir("poison");
        let target = dir.join("a.md");

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        assert!(matches!(
            save_as_core(&state, "editor-1", &target, "# x\n"),
            Err(SaveAsDocumentError::RecoveryError { .. })
        ));
        assert!(matches!(
            commit_save_as_core(&state, "editor-1", Uuid::new_v4()),
            Err(SaveAsDocumentError::RecoveryError { .. })
        ));
        assert!(matches!(
            abort_save_as_core(&state, "editor-1", Uuid::new_v4()),
            Err(SaveAsDocumentError::RecoveryError { .. })
        ));
        assert!(!target.exists(), "no file work under poisoned state");

        // The failure is stable: later attempts still report recovery-error.
        assert!(matches!(
            save_as_core(&state, "editor-1", &target, "# x\n"),
            Err(SaveAsDocumentError::RecoveryError { .. })
        ));
    }

    #[test]
    fn results_and_errors_serialize_with_stable_kinds() {
        let nil = Uuid::nil();
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentResult::Canceled).expect("serialize"),
            r#"{"kind":"canceled"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentResult::SavedCurrent).expect("serialize"),
            r#"{"kind":"saved-current"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentResult::Conflict).expect("serialize"),
            r#"{"kind":"conflict"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentResult::Written {
                op_id: nil,
                display_path: "new.md".to_owned(),
                image_base_changed: false,
                rewritten_markdown: None,
                image_edits: Vec::new(),
            })
            .expect("serialize"),
            r#"{"kind":"written","opId":"00000000-0000-0000-0000-000000000000","displayPath":"new.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentResult::AlreadyOpen {
                window: "editor-1".to_owned(),
                display_path: "new.md".to_owned(),
            })
            .expect("serialize"),
            r#"{"kind":"already-open","window":"editor-1","displayPath":"new.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentResult::Busy {
                display_path: "new.md".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"busy","displayPath":"new.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsCommitResult::Committed {
                session_id: nil,
                display_path: "new.md".to_owned(),
            })
            .expect("serialize"),
            r#"{"kind":"committed","sessionId":"00000000-0000-0000-0000-000000000000","displayPath":"new.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsCommitResult::AlreadyOpen {
                window: "editor-1".to_owned(),
                display_path: "new.md".to_owned(),
            })
            .expect("serialize"),
            r#"{"kind":"already-open","window":"editor-1","displayPath":"new.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&AbortSaveAsResult::Aborted).expect("serialize"),
            r#"{"kind":"aborted"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentError::Superseded).expect("serialize"),
            r#"{"kind":"superseded"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentError::ReadFailed {
                message: "read boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"read-failed","message":"read boom"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentError::WriteFailed {
                message: "write boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"write-failed","message":"write boom"}"#
        );
        assert_eq!(
            serde_json::to_string(&SaveAsDocumentError::RecoveryError {
                message: "recovery boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"recovery-error","message":"recovery boom"}"#
        );
    }
}
