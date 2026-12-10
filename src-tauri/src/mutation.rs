// R8B1 Rust Files mutation core (R8_ARCHITECTURE.md §7, R8_DRAG_MOVE_ARCHITECTURE.md,
// R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1 + §5, FILE_SAFETY.md §8).
//
// One Rust core for the Files sidebar's lightweight filesystem management:
// New Markdown File, New Folder, Rename / drag-to-move and system Trash, plus
// the Reveal resolution seam. The renderer passes ONLY Rust-issued relative
// entry ids under the caller window's authoritative FolderContext - never a
// writable absolute path. Every source and destination is re-resolved and
// re-validated at action time (containment + no symlink component).
//
// Binding concurrency contract (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.1-1.2),
// preserved exactly - execution agents must not invent a different order:
//
// ```text
// namespace lanes: sorted unique { canonical source parent,
//                                   canonical destination parent,
//                                   canonical source dir when source is a dir }
// -> source file PathLane (Markdown file sources only)
// -> destination file PathLane (cross-directory Markdown moves only)
// -> Documents (short validation / identity mutation sections only)
// ```
//
// All namespace lanes are acquired and locked in one deterministic
// canonical-path order BEFORE any file lane, and remain locked continuously
// from the first post-acquisition revalidation through the filesystem
// mutation and the final post-move identity revalidation/update. `Documents`
// is never held while waiting for a lane or doing filesystem I/O.
//
// Mutation sequence (rename / move):
//
// ```text
// re-resolve candidate source/destination under FolderContext
// -> acquire + lock sorted unique namespace lanes
// -> re-resolve / revalidate while namespace lanes are held
// -> exact same requested path? return typed unchanged
// -> validate collision / descendant rules
// -> if Markdown file source: acquire + lock source file lane
// -> short Documents prevalidation; capture owner/session identity
//    (owner != caller -> no filesystem mutation, return already-open;
//     pending Open/Save As reservation on the source -> typed busy)
// -> release Documents
// -> filesystem rename/move while required PathLanes remain held
// -> canonicalize resulting target
// -> short Documents post-move revalidation
// -> update owning FileSession.canonical_path + path_owners when applicable
// -> release Documents / lanes
// -> typed result
// ```
//
// Distinctions that must never collapse (R8_ARCHITECTURE_REVIEW_RESOLUTION.md
// §1.3): exact no-op -> `unchanged`; destination resolving to the SAME
// identity under a different spelling (case-only rename) -> proceed and
// re-canonicalize; destination resolving to a DIFFERENT identity ->
// `collision`, never an intentional overwrite. Cross-device rename
// (EXDEV / platform equivalent) is a typed `cross-device` failure - there is
// deliberately NO copy + delete fallback.
//
// Filesystem success followed by an identity-update failure never rolls the
// filesystem back: it returns the existing typed `recovery-error` and leaves
// the moved/trashed entry as the valid filesystem copy
// (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.5, §5).
//
// Trash uses the Rust `trash` crate (system Trash / Recycle Bin only - no
// shell-out, no permanent-delete fallback). The renderer DocumentLifecycleController
// owns quiet protection for the exact latest revision while the editor is held
// readonly; `expected_session_id` is passed strictly as a stale-session
// consistency guard to ensure the resolved entry is still the caller's active
// FileSession before filesystem mutation (`protection-required` otherwise, with
// no filesystem mutation).
//
// No second lifecycle, owner registry, filesystem coordinator or renderer
// absolute-path authority is introduced; FolderContext navigation and
// `path_owners` ownership remain the only authorities.

use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::MutexGuard;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::documents::{Documents, WindowLabel};
use crate::files::{canonicalize_existing, scoped, DiskSnapshot, PathLaneGuard};
use crate::image_rebase::{rebase_image_links, ImageLinkEdit};
use crate::quit::WindowInstanceId;
use crate::state::AppState;

/// Follow-up the invoking controller must run after a successful active-file
/// Trash (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §5): `main` reuses the existing
/// New/clear-active core and enters a clean writable Untitled in the same
/// FolderContext; an `editor-*` window is destroyed through the typed destroy
/// path and never becomes a secondary Untitled.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum TrashFollowUp {
    EnterUntitled,
    DestroyWindow,
}

/// Typed outcome of a Rename / drag-to-move
/// (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.2-1.4).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum MutationOutcome {
    /// The user dismissed the relative-image warning. No mutation happened.
    Canceled,
    /// The requested destination is exactly the current source path after
    /// re-resolution. No filesystem or identity mutation happened.
    Unchanged { entry_id: String },
    /// The filesystem rename/move completed. `session_id` is present only
    /// when the source was the caller's own active Markdown file, in which
    /// case the same FileSession lineage was preserved and re-pointed.
    Moved {
        entry_id: String,
        session_id: Option<Uuid>,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        image_base_changed: bool,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        image_edits: Vec<ImageLinkEdit>,
    },
    /// The source is actively owned by another window. No filesystem
    /// mutation happened; `window` names the owner the renderer can focus.
    AlreadyOpen {
        window: WindowLabel,
        display_path: String,
    },
    /// Another window (or the caller) holds a pending Open / Save As op
    /// targeting the source (or, for a folder source, an entry inside its
    /// subtree). No filesystem mutation happened - the same reservation
    /// serialization Open/Save As already use between themselves
    /// (DOCUMENT_LIFECYCLE.md §7).
    Busy { display_path: String },
}

/// A readonly snapshot of the active editor on the caller's identity lane.
/// Rust uses it only when this exact session owns the source.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveMoveMarkdown {
    session_id: Uuid,
    markdown: Option<String>,
    mode: Option<MoveEditorMode>,
    image_sources: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum MoveEditorMode {
    Source,
    Wysiwyg,
}

#[derive(Debug)]
pub(crate) enum MoveAttempt {
    Completed(MutationOutcome),
    ConfirmImages(MoveImageApproval),
}

/// Confirmation remains in the invoking Rust command, scoped to the same
/// window, folder, source and destination. It never crosses the IPC boundary.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct MoveImageApproval {
    pub(crate) reason: MoveImageWarning,
    scope: MoveScope,
    source: PathBuf,
    source_key: scoped::FileKey,
    source_fingerprint: Option<String>,
    destination_parent: PathBuf,
    destination_key: scoped::FileKey,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MoveImageWarning {
    UnresolvedLinks,
    PreserveMetadata,
}

#[derive(Debug, PartialEq, Eq)]
struct MoveScope {
    instance: WindowInstanceId,
    epoch: u64,
    session_id: Option<Uuid>,
    root: PathBuf,
    folder_revision: u64,
}

struct MoveImageGuard<'a> {
    instance: &'a WindowInstanceId,
    active: Option<&'a ActiveMoveMarkdown>,
    approved: Option<&'a MoveImageApproval>,
}

/// Typed outcome of New Markdown File / New Folder.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum CreateOutcome {
    /// The entry was created with no-clobber semantics under the destination
    /// parent namespace lane; `entry_id` is the Rust-issued relative id.
    Created { entry_id: String },
}

/// Typed outcome of Move to Trash / Recycle Bin.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum TrashOutcome {
    /// The entry was moved to the system Trash / Recycle Bin. `follow_up` is
    /// present only when an active owned file was trashed (identity cleanup
    /// already done): the invoking controller must run the frozen follow-up.
    Trashed { follow_up: Option<TrashFollowUp> },
    /// The entry is actively owned by another window. No filesystem mutation
    /// happened; `window` names the owner the renderer can focus.
    AlreadyOpen {
        window: WindowLabel,
        display_path: String,
    },
    /// A pending Open / Save As op targets the entry (or an entry inside a
    /// folder source subtree). No filesystem mutation happened.
    Busy { display_path: String },
}

/// Typed outcome of Reveal in Finder / File Explorer: the system reveal side
/// effect ran. No Documents / epoch / ownership / dirty state changed.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum RevealOutcome {
    Revealed,
}

/// Stable semantic errors of the R8B1 Files mutation core.
///
/// `message` fields are Rust/OS diagnostics for logs only - never renderer
/// user copy (DOCUMENT_LIFECYCLE.md §13).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum FilesMutationError {
    /// The caller window has no `FolderContext`.
    NoFolderContext,
    /// The entry id is malformed/unsafe, missing, a symlink, outside the
    /// canonical root, or not a listed entry kind. Nothing changed.
    EntryUnavailable { message: String },
    /// The requested basename is not a valid single path component (or not a
    /// Markdown file name for New Markdown File). Nothing changed.
    InvalidName { message: String },
    /// The destination resolves to a different existing canonical identity.
    /// Nothing was overwritten.
    Collision { entry_id: String },
    /// A folder would be moved into itself or one of its descendants.
    InvalidMove { message: String },
    /// The folder subtree contains an active Alizarin `FileSession`; folder
    /// rename/move/trash is rejected before any filesystem mutation.
    ActiveDescendant { message: String },
    /// Cross-device rename (EXDEV / platform equivalent). Typed recoverable
    /// failure; there is intentionally no copy + delete fallback.
    CrossDevice { message: String },
    /// The filesystem mutation (rename / create / trash) failed. Document
    /// identity and editor state are unchanged.
    MutationFailed { message: String },
    /// The saved file changed before rewriting its local image references.
    MoveSourceChanged,
    /// The original could not be removed after publishing the updated copy.
    MoveCopyRetained,
    /// The live editor cannot safely apply the same reference changes.
    MoveEditorUnavailable,
    /// New Markdown File / New Folder found the target name already taken.
    /// Nothing was overwritten.
    Exists { entry_id: String },
    /// Trashing an active owned file requires matching the caller's active
    /// FileSession identity (`expected_session_id`). No filesystem mutation.
    ProtectionRequired { message: String },
    /// The system reveal side effect failed. No identity state changed.
    RevealFailed { message: String },
    /// Authoritative document state cannot be trusted (poisoned `Documents`
    /// lock, unregistered caller, or a post-filesystem identity update that
    /// cannot complete). Fail closed; never silently recover and never roll
    /// back an already-completed filesystem mutation.
    RecoveryError { message: String },
}

impl FilesMutationError {
    fn entry_unavailable(message: impl Into<String>) -> Self {
        FilesMutationError::EntryUnavailable {
            message: message.into(),
        }
    }

    fn invalid_name(message: impl Into<String>) -> Self {
        FilesMutationError::InvalidName {
            message: message.into(),
        }
    }

    fn invalid_move(message: impl Into<String>) -> Self {
        FilesMutationError::InvalidMove {
            message: message.into(),
        }
    }

    fn active_descendant(message: impl Into<String>) -> Self {
        FilesMutationError::ActiveDescendant {
            message: message.into(),
        }
    }

    fn mutation_failed(message: impl Into<String>) -> Self {
        FilesMutationError::MutationFailed {
            message: message.into(),
        }
    }

    fn recovery_error(message: impl Into<String>) -> Self {
        FilesMutationError::RecoveryError {
            message: message.into(),
        }
    }
}

// ---------------------------------------------------------------------------
// Shared resolution helpers (FolderContext authority, entry-id policy)
// ---------------------------------------------------------------------------

/// Lock `Documents`, surfacing poisoning as the typed fail-closed error.
fn lock_documents<'a>(
    state: &'a AppState,
) -> Result<MutexGuard<'a, Documents>, FilesMutationError> {
    state.lock_documents().map_err(|_| {
        FilesMutationError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    })
}

/// Clone the caller window's canonical folder root, failing closed for an
/// unregistered caller and typing a missing context as `no-folder-context`.
fn caller_root(state: &AppState, caller: &str) -> Result<PathBuf, FilesMutationError> {
    let documents = lock_documents(state)?;
    let window = documents
        .window(&caller.to_owned())
        .ok_or_else(|| FilesMutationError::recovery_error("caller window is not registered"))?;
    window
        .folder
        .as_ref()
        .map(|folder| folder.canonical_root.clone())
        .ok_or(FilesMutationError::NoFolderContext)
}

/// Resolve a source entry id under `root` at action time. Only real
/// (non-symlink) directories and `.md` / `.markdown` regular files are valid
/// mutation sources - exactly the kinds the Files tree lists. Returns the
/// canonical path and whether it is a directory.
fn resolve_source(root: &Path, entry_id: &str) -> Result<(PathBuf, bool), FilesMutationError> {
    let (resolved, meta) = crate::folder::resolve_entry(root, entry_id)
        .map_err(FilesMutationError::entry_unavailable)?;
    let is_dir = meta.file_type().is_dir();
    if !is_dir && !crate::folder::is_markdown_file(&resolved) {
        return Err(FilesMutationError::entry_unavailable(format!(
            "entry is not a Markdown file or folder: {}",
            resolved.display()
        )));
    }
    let canonical = canonicalize_existing(&resolved)
        .map_err(|err| FilesMutationError::entry_unavailable(err.to_string()))?;
    if !crate::folder::contains(root, &canonical) {
        return Err(FilesMutationError::entry_unavailable(format!(
            "entry escapes the folder root: {}",
            canonical.display()
        )));
    }
    Ok((canonical, is_dir))
}

/// Resolve a destination parent entry id under `root` (`None` = the canonical
/// root itself) at action time. The parent must be a real directory contained
/// in the root.
fn resolve_destination_parent(
    root: &Path,
    parent_entry_id: Option<&str>,
) -> Result<PathBuf, FilesMutationError> {
    let Some(entry_id) = parent_entry_id else {
        return Ok(root.to_path_buf());
    };
    let (resolved, meta) = crate::folder::resolve_entry(root, entry_id)
        .map_err(FilesMutationError::entry_unavailable)?;
    if !meta.file_type().is_dir() {
        return Err(FilesMutationError::entry_unavailable(format!(
            "destination parent is not a directory: {}",
            resolved.display()
        )));
    }
    let canonical = canonicalize_existing(&resolved)
        .map_err(|err| FilesMutationError::entry_unavailable(err.to_string()))?;
    if !crate::folder::contains(root, &canonical) {
        return Err(FilesMutationError::entry_unavailable(format!(
            "destination parent escapes the folder root: {}",
            canonical.display()
        )));
    }
    Ok(canonical)
}

/// Validate a requested basename: exactly one normal path component, no NUL
/// bytes, no separators, not `.` / `..`. The filesystem decides every other
/// spelling question - no case folding (FILE_SAFETY.md §2).
fn validate_basename(basename: &str) -> Result<(), FilesMutationError> {
    if basename.is_empty() {
        return Err(FilesMutationError::invalid_name("basename is empty"));
    }
    if basename.as_bytes().contains(&0) {
        return Err(FilesMutationError::invalid_name(
            "basename contains a NUL byte",
        ));
    }
    let relative = Path::new(basename);
    if relative.is_absolute() {
        return Err(FilesMutationError::invalid_name(
            "basename must not be absolute",
        ));
    }
    let mut components = relative.components();
    let is_single_normal = matches!(components.next(), Some(std::path::Component::Normal(_)))
        && components.next().is_none();
    if !is_single_normal {
        return Err(FilesMutationError::invalid_name(format!(
            "basename must be exactly one normal path component: {basename:?}"
        )));
    }

    // Windows-specific name traps: a colon is an alternate-data-stream
    // separator ("x.md:stream" is a single Normal component but would not
    // create the file the user asked for), trailing dots/spaces are silently
    // stripped by the OS, and reserved device names never create real files.
    #[cfg(windows)]
    {
        if basename.contains(':') {
            return Err(FilesMutationError::invalid_name(format!(
                "basename must not contain a colon: {basename:?}"
            )));
        }
        if basename.ends_with('.') || basename.ends_with(' ') {
            return Err(FilesMutationError::invalid_name(format!(
                "basename must not end with a dot or space: {basename:?}"
            )));
        }
        let stem = basename.split('.').next().unwrap_or(basename);
        let stem_upper = stem.to_ascii_uppercase();
        if matches!(
            stem_upper.as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        ) {
            return Err(FilesMutationError::invalid_name(format!(
                "basename is a reserved Windows device name: {basename:?}"
            )));
        }
    }

    Ok(())
}

/// Whether an existing destination entry denotes the same canonical filesystem
/// identity as the source. Used to distinguish a case-only rename (same
/// identity, different spelling) from a collision with a different file
/// (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.3).
///
/// Comparison is strictly by canonical path identity (FILE_SAFETY.md §2):
/// hard-link identity unification is out of scope for v1, so an existing hard
/// link at the destination is a collision, never a case-only rename.
fn same_canonical_identity(existing_dest: &Path, source_canonical: &Path) -> bool {
    match canonicalize_existing(existing_dest) {
        Ok(dest_canonical) => dest_canonical == *source_canonical,
        Err(_) => false,
    }
}

/// The sorted unique namespace lane set for a rename/move
/// (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.1):
///
/// - canonical source parent directory;
/// - canonical destination parent directory;
/// - the canonical source directory itself when the source is a directory, so
///   mutations inside that directory cannot race moving the directory that
///   contains them.
///
/// Same-parent operations collapse to a single lane. The returned order is
/// the one deterministic acquisition order.
fn namespace_lane_set(source: &Path, source_is_dir: bool, dest_parent: &Path) -> Vec<PathBuf> {
    let mut lanes = BTreeSet::new();
    lanes.insert(source.parent().unwrap_or(source).to_path_buf());
    lanes.insert(dest_parent.to_path_buf());
    if source_is_dir {
        lanes.insert(source.to_path_buf());
    }
    lanes.into_iter().collect()
}

/// Acquire every namespace lane in the given (sorted) order, then lock them
/// in that same order. Called inline by the cores (the returned locks borrow
/// the guards, so this helper only owns acquisition, not the combined
/// hold).
fn acquire_namespace_lanes(state: &AppState, lanes: &[PathBuf]) -> Vec<PathLaneGuard> {
    lanes
        .iter()
        .map(|lane| state.path_lanes().acquire(lane))
        .collect()
}

/// Classify a filesystem rename failure: EXDEV (and the Windows
/// ERROR_NOT_SAME_DEVICE equivalent) is the typed recoverable
/// `cross-device` failure; a destination that appeared externally on Windows
/// is a collision (never an intentional overwrite); everything else is a
/// plain mutation failure.
fn map_rename_error(err: &io::Error) -> FilesMutationError {
    // EXDEV on unix; ERROR_NOT_SAME_DEVICE (17) on Windows.
    let cross_device = match err.raw_os_error() {
        Some(code) if cfg!(unix) && code == libc_exdev() => true,
        Some(17) if cfg!(windows) => true,
        _ => false,
    };
    if cross_device {
        return FilesMutationError::CrossDevice {
            message: err.to_string(),
        };
    }
    if err.kind() == io::ErrorKind::AlreadyExists {
        return FilesMutationError::Collision {
            entry_id: String::new(),
        };
    }
    FilesMutationError::mutation_failed(err.to_string())
}

/// EXDEV is 18 on every unix platform Alizarin ships to.
const fn libc_exdev() -> i32 {
    18
}

// ---------------------------------------------------------------------------
// Rename / drag-to-move core
// ---------------------------------------------------------------------------

/// What the short Documents prevalidation captured for the source
/// (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.2, §1.4).
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum MovePrevalidation {
    /// No active `FileSession` on the source: mutate normally.
    NotOwned,
    /// The caller owns the source through this active session: mutate and
    /// preserve the FileSession lineage.
    OwnedByCaller { session_id: Uuid },
    /// Another window owns the source: no filesystem mutation; the renderer
    /// focuses the owner.
    OwnedByOther { window: WindowLabel },
    /// A pending Open / Save As op targets the source (or an entry inside a
    /// folder source subtree): no filesystem mutation. The same reservation
    /// serialization Open/Save As already use between themselves
    /// (DOCUMENT_LIFECYCLE.md §7) - an uncommitted prepare cannot have its
    /// target vanish underneath it and later attach a stale session at a
    /// moved/trashed path.
    PendingOp,
}

/// Pure in-memory prevalidation over a locked `Documents` (no I/O):
/// owner-local rule for a Markdown file source, active-descendant and
/// pending-reservation rejection for a folder source, pending-reservation
/// rejection for a file source.
fn move_prevalidation(
    documents: &Documents,
    caller: &str,
    source_canonical: &Path,
    source_is_dir: bool,
) -> Result<MovePrevalidation, FilesMutationError> {
    let caller = caller.to_owned();
    if source_is_dir {
        // A folder whose subtree contains ANY active FileSession (any owner,
        // including the caller itself) is rejected before mutation.
        if let Some(path) = documents
            .path_owners
            .keys()
            .find(|path| path.starts_with(source_canonical))
        {
            return Err(FilesMutationError::active_descendant(format!(
                "folder subtree contains an active Alizarin document: {}",
                path.display()
            )));
        }
        // Any pending Open / Save As reservation inside the subtree is also
        // rejected before mutation: commit paths attach without a PathLane,
        // so only this check keeps a prepared target from vanishing mid-op.
        if documents
            .pending_ops
            .values()
            .any(|op| op.target_path.starts_with(source_canonical))
        {
            return Ok(MovePrevalidation::PendingOp);
        }
        return Ok(MovePrevalidation::NotOwned);
    }

    if documents
        .pending_ops
        .values()
        .any(|op| op.target_path == source_canonical)
    {
        return Ok(MovePrevalidation::PendingOp);
    }

    match documents.owner_of(source_canonical) {
        Some(owner) if *owner != caller => Ok(MovePrevalidation::OwnedByOther {
            window: owner.clone(),
        }),
        Some(_) => {
            // owner == caller: the active session must coherently own the
            // source path; an incoherent mapping is fail-closed.
            let window = documents.window(&caller).ok_or_else(|| {
                FilesMutationError::recovery_error("owning window is not registered")
            })?;
            window
                .active
                .as_ref()
                .filter(|session| session.canonical_path == source_canonical)
                .map(|session| MovePrevalidation::OwnedByCaller {
                    session_id: session.id,
                })
                .ok_or_else(|| {
                    FilesMutationError::recovery_error(
                        "owning window's active session does not match the source path",
                    )
                })
        }
        None => Ok(MovePrevalidation::NotOwned),
    }
}

/// The binding Rename / drag-to-move core
/// (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.2).
///
/// `caller` is the real label of the invoking `WebviewWindow`. Source and
/// destination are Rust-issued relative entry ids re-resolved under the
/// caller's FolderContext; `destination_parent_entry_id` `None` means the
/// FolderContext root; `requested_basename` `None` keeps the source's current
/// basename (drag-to-move).
pub fn rename_move_core(
    state: &AppState,
    caller: &str,
    source_entry_id: &str,
    destination_parent_entry_id: Option<&str>,
    requested_basename: Option<&str>,
) -> Result<MutationOutcome, FilesMutationError> {
    match rename_move_attempt(
        state,
        caller,
        source_entry_id,
        destination_parent_entry_id,
        requested_basename,
        None,
    )? {
        MoveAttempt::Completed(outcome) => Ok(outcome),
        MoveAttempt::ConfirmImages(_) => unreachable!("no image guard was supplied"),
    }
}

fn rename_move_attempt(
    state: &AppState,
    caller: &str,
    source_entry_id: &str,
    destination_parent_entry_id: Option<&str>,
    requested_basename: Option<&str>,
    image_guard: Option<MoveImageGuard<'_>>,
) -> Result<MoveAttempt, FilesMutationError> {
    if let Some(basename) = requested_basename {
        validate_basename(basename)?;
    }
    let root = caller_root(state, caller)?;
    crate::folder::validate_stored_root(&root).map_err(FilesMutationError::entry_unavailable)?;

    // Candidate re-resolution before any lane (§1.2 step 1).
    let (candidate_source, candidate_is_dir) = resolve_source(&root, source_entry_id)?;
    let candidate_dest_parent = resolve_destination_parent(&root, destination_parent_entry_id)?;

    // Acquire + lock the sorted unique namespace lane set before any file lane.
    let lanes = namespace_lane_set(&candidate_source, candidate_is_dir, &candidate_dest_parent);
    let _lane_guards = acquire_namespace_lanes(state, &lanes);
    let _lane_locks: Vec<std::sync::MutexGuard<'_, ()>> =
        _lane_guards.iter().map(|guard| guard.lock()).collect();

    // Post-acquisition revalidation while the namespace lanes are held; the
    // lanes stay locked from here through the filesystem mutation and the
    // final identity update.
    crate::folder::validate_stored_root(&root).map_err(FilesMutationError::entry_unavailable)?;
    let (source_canonical, source_is_dir) = resolve_source(&root, source_entry_id)?;
    let dest_parent = resolve_destination_parent(&root, destination_parent_entry_id)?;
    // The namespace lane set was computed from the pre-acquisition
    // candidates; if re-resolution changed identity, fail typed instead of
    // mutating under lanes that no longer guard this operation.
    if source_canonical != candidate_source
        || source_is_dir != candidate_is_dir
        || dest_parent != candidate_dest_parent
    {
        return Err(FilesMutationError::entry_unavailable(
            "entry identity changed while acquiring namespace lanes",
        ));
    }
    let basename = match requested_basename {
        Some(name) => name.to_owned(),
        None => source_canonical
            .file_name()
            .expect("a resolved source entry always has a file name")
            .to_string_lossy()
            .into_owned(),
    };
    let destination_path = dest_parent.join(&basename);

    // Exact same requested path after re-resolution: typed no-op, never a
    // collision (§1.3).
    if destination_path == source_canonical {
        return Ok(MoveAttempt::Completed(MutationOutcome::Unchanged {
            entry_id: crate::folder::relative_id(&root, &source_canonical),
        }));
    }

    // Collision / case-only validation (§1.3): an existing destination entry
    // proceeds ONLY when it is a plain (non-symlink) entry with the SAME
    // canonical path identity as the source (case-only rename). Every other
    // existing destination - including a symlink, even one pointing back at
    // the source, and including any existing hard link to the source - is a
    // different directory-entry identity and a collision; it is never overwritten.
    if let Ok(destination_meta) = fs::symlink_metadata(&destination_path) {
        let same_identity = !destination_meta.file_type().is_symlink()
            && same_canonical_identity(&destination_path, &source_canonical);
        if !same_identity {
            let collision_id = crate::folder::relative_id(&root, &destination_path);
            return Err(FilesMutationError::Collision {
                entry_id: collision_id,
            });
        }
    }

    // Self / descendant validation for folder sources (§1.2 lists the
    // collision rule before the descendant rule).
    if source_is_dir && dest_parent.starts_with(&source_canonical) {
        return Err(FilesMutationError::invalid_move(format!(
            "folder cannot be moved into itself or a descendant: {} -> {}",
            source_canonical.display(),
            dest_parent.display()
        )));
    }

    let source_is_markdown = !source_is_dir && crate::folder::is_markdown_file(&source_canonical);

    // Markdown file sources take their source-file PathLane only after every
    // namespace lane is held (§1.1). Folder sources have no file-content lane
    // (folder mutation is already rejected when its subtree is active).
    let _file_guard = source_is_markdown.then(|| state.path_lanes().acquire(&source_canonical));
    let _file_lock = _file_guard.as_ref().map(|guard| guard.lock());

    // Save/Save As/Open take only one file lane. Files moves that share
    // either endpoint are serialized by the endpoint namespace lanes.
    let _target_guard = (image_guard.is_some()
        && source_is_markdown
        && source_canonical.parent() != Some(dest_parent.as_path()))
    .then(|| state.path_lanes().acquire(&destination_path));
    let _target_lock = _target_guard.as_ref().map(|guard| guard.lock());

    // Short Documents prevalidation; capture owner/session identity.
    let (prevalidation, scope) = {
        let documents = lock_documents(state)?;
        let prevalidation = move_prevalidation(&documents, caller, &source_canonical, source_is_dir)?;
        let scope = image_guard
            .as_ref()
            .map(|guard| move_scope(&documents, &root, guard.instance))
            .transpose()?;
        (prevalidation, scope)
    }; // Documents released before filesystem I/O.

    match prevalidation {
        MovePrevalidation::OwnedByOther { window } => {
            // owner != caller: no filesystem mutation; focus owner (§1.4).
            let display_path = basename_of(&source_canonical);
            return Ok(MoveAttempt::Completed(MutationOutcome::AlreadyOpen {
                window,
                display_path,
            }));
        }
        MovePrevalidation::PendingOp => {
            // A pending Open / Save As reservation targets the source: no
            // filesystem mutation (the op's commit would otherwise attach a
            // stale session at a moved path).
            return Ok(MoveAttempt::Completed(MutationOutcome::Busy {
                display_path: basename_of(&source_canonical),
            }));
        }
        MovePrevalidation::NotOwned | MovePrevalidation::OwnedByCaller { .. } => {}
    }

    let mut image_edits = Vec::new();
    let mut rewritten_file = None;
    if let Some((guard, scope)) = image_guard.as_ref().zip(scope) {
        if source_is_markdown && source_canonical.parent() != Some(dest_parent.as_path()) {
            match plan_image_move(
                state,
                guard,
                scope,
                &source_canonical,
                &dest_parent,
                &prevalidation,
            )? {
                ImageMovePlan::Confirm(approval) => {
                    return Ok(MoveAttempt::ConfirmImages(approval));
                }
                ImageMovePlan::Ready { rewrite, active_edits } => {
                    image_edits = active_edits;
                    if let Some(rewrite) = rewrite {
                        match publish_rewritten_move(
                            state,
                            guard.instance,
                            &source_canonical,
                            &dest_parent,
                            &basename,
                            &root,
                            rewrite,
                        )? {
                            RewrittenMoveOutcome::Published(key, baseline) => {
                                rewritten_file = Some((key, baseline));
                            }
                            RewrittenMoveOutcome::PreserveMetadata(approval) => {
                                return Ok(MoveAttempt::ConfirmImages(approval));
                            }
                        }
                    }
                }
            }
        } else if guard.approved.is_some() {
            return Err(expired_move_confirmation());
        }
        if !move_window_is_current(state, guard.instance) {
            return Err(expired_move_confirmation());
        }
    }

    // Ordinary renames and moves keep their OS rename behavior.
    if rewritten_file.is_none() {
        if let Some(approval) = image_guard.and_then(|guard| guard.approved) {
            let source = source_canonical.parent().expect("the source has a parent");
            let source_name = source_canonical.file_name().expect("the source has a name");
            let source_dir = scoped::directory(source)
                .map_err(|error| move_io_error(&error, &root, &destination_path))?;
            let target_dir = scoped::directory(&dest_parent)
                .map_err(|error| move_io_error(&error, &root, &destination_path))?;
            if scoped::key(&target_dir).ok() != Some(approval.destination_key) {
                return Err(expired_move_confirmation());
            }
            scoped::rename_file_noreplace(
                &source_dir,
                source_name,
                &target_dir,
                std::ffi::OsStr::new(&basename),
                approval.source_key,
            )
            .map_err(|error| move_io_error(&error, &root, &destination_path))?;
        } else {
            fs::rename(&source_canonical, &destination_path)
                .map_err(|error| move_io_error(&error, &root, &destination_path))?;
        }
    }

    // Canonicalize the resulting target.
    // If canonicalization fails after the filesystem already moved, this is a
    // post-filesystem identity failure: return typed recovery-error with NO
    // filesystem rollback and NO FileSession/path_owners update from a provisional path.
    let new_canonical = canonicalize_existing(&destination_path).map_err(|err| {
        FilesMutationError::recovery_error(format!(
            "failed to canonicalize destination path after filesystem rename {}: {err}",
            destination_path.display()
        ))
    })?;

    if !crate::folder::contains(&root, &new_canonical) {
        return Err(FilesMutationError::recovery_error(format!(
            "destination path escapes the folder root after filesystem rename: {}",
            new_canonical.display()
        )));
    }
    let rewritten_baseline = match rewritten_file {
        Some((key, baseline)) if scoped::move_entry_key(&new_canonical, false).ok() == Some(key) => {
            Some(baseline)
        }
        Some(_) => return Err(FilesMutationError::recovery_error("published move destination changed")),
        None => None,
    };
    // Mandatory post-move Documents revalidation for every rename/move
    // (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.2).
    let session_id = post_move_revalidation_under_documents(
        state,
        caller,
        &source_canonical,
        source_is_dir,
        &new_canonical,
        &prevalidation,
        rewritten_baseline,
    )?;

    Ok(MoveAttempt::Completed(MutationOutcome::Moved {
        entry_id: crate::folder::relative_id(&root, &new_canonical),
        session_id,
        image_base_changed: session_id.is_some()
            && source_canonical.parent() != new_canonical.parent(),
        image_edits,
    }))
}

fn move_scope(
    documents: &Documents,
    root: &Path,
    instance: &WindowInstanceId,
) -> Result<MoveScope, FilesMutationError> {
    let window = documents
        .window(&instance.label)
        .ok_or_else(expired_move_confirmation)?;
    let folder = window.folder.as_ref().ok_or_else(expired_move_confirmation)?;
    if folder.canonical_root != root {
        return Err(expired_move_confirmation());
    }
    Ok(MoveScope {
        instance: instance.clone(),
        epoch: window.epoch,
        session_id: window.active.as_ref().map(|session| session.id),
        root: root.to_owned(),
        folder_revision: window.folder_revision,
    })
}

fn expired_move_confirmation() -> FilesMutationError {
    FilesMutationError::entry_unavailable("the selected file or destination changed during Move")
}

fn move_window_is_current(state: &AppState, instance: &WindowInstanceId) -> bool {
    instance
        .generation
        .is_none_or(|generation| state.coordinator().generation() == generation)
}

struct MoveVersion {
    file: File,
    key: scoped::FileKey,
    bytes: Vec<u8>,
    metadata: fs::Metadata,
    metadata_stamp: scoped::MoveMetadataStamp,
}

impl MoveVersion {
    fn read(parent: &File, name: &std::ffi::OsStr) -> io::Result<Self> {
        // Keep the established scan budget. Oversized or unreadable Markdown
        // can still be moved with the existing explicit confirmation.
        const MAX_SCAN_BYTES: u64 = 512 * 1024;
        let file = scoped::child_file(parent, name)?;
        let key = scoped::key(&file)?;
        let metadata = file.metadata()?;
        let metadata_stamp = scoped::move_metadata_stamp(&file)?;
        if metadata.len() > MAX_SCAN_BYTES {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut bytes = Vec::new();
        (&file).take(MAX_SCAN_BYTES + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_SCAN_BYTES || bytes.len() as u64 != metadata.len() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        Ok(Self { file, key, bytes, metadata, metadata_stamp })
    }
}

struct RewrittenMove {
    source: MoveVersion,
    source_parent: File,
    target_parent: File,
    target_parent_key: scoped::FileKey,
    bytes: Vec<u8>,
    scope: MoveScope,
}

enum ImageMovePlan {
    Confirm(MoveImageApproval),
    Ready {
        rewrite: Option<RewrittenMove>,
        active_edits: Vec<ImageLinkEdit>,
    },
}

fn plan_image_move(
    state: &AppState,
    guard: &MoveImageGuard<'_>,
    scope: MoveScope,
    source: &Path,
    target_parent: &Path,
    prevalidation: &MovePrevalidation,
) -> Result<ImageMovePlan, FilesMutationError> {
    let source_parent =
        source.parent().expect("resolved Markdown has a parent");
    let source_name =
        source.file_name().expect("resolved Markdown has a name");
    let source_dir = scoped::directory(source_parent);
    let source_version = source_dir
        .as_ref()
        .ok()
        .and_then(|dir| MoveVersion::read(dir, source_name).ok());
    let source_fingerprint = source_version
        .as_ref()
        .map(|source| DiskSnapshot::raw_fingerprint(&source.bytes));

    let mut rewrite_bytes = None;
    let mut unresolved = true;
    if let Some(version) = &source_version {
        // Parse the actual UTF-8 bytes, minus any BOM. This retains every
        // byte outside rewritten image destinations, including mixed endings.
        let bom = version.bytes.starts_with(b"\xef\xbb\xbf");
        let body = if bom { &version.bytes[3..] } else { &version.bytes };
        if let Ok(markdown) = std::str::from_utf8(body) {
            let result = rebase_image_links(markdown, source_parent, target_parent);
            unresolved = result.unresolved;
            rewrite_bytes = result.markdown.map(|markdown| {
                if bom {
                    let mut bytes = vec![0xef, 0xbb, 0xbf];
                    bytes.extend_from_slice(markdown.as_bytes());
                    bytes
                } else {
                    markdown.into_bytes()
                }
            });
        }
    }

    let mut active_edits = Vec::new();
    if let MovePrevalidation::OwnedByCaller { session_id } = prevalidation {
        let active = guard.active.filter(|active| active.session_id == *session_id);
        if let Some((active, markdown)) =
            active.and_then(|active| active.markdown.as_deref().map(|markdown| (active, markdown)))
        {
            let result = rebase_image_links(markdown, source_parent, target_parent);
            active_edits = result.edits;
            unresolved |= result.unresolved;
            if !unresolved && !active_edits.is_empty() {
                let can_update = match active.mode {
                    Some(MoveEditorMode::Source) => true,
                    Some(MoveEditorMode::Wysiwyg) => active
                        .image_sources
                        .as_ref()
                        .is_some_and(|sources| {
                            active_edits.iter().all(|edit| sources.contains(&edit.old_source))
                        }),
                    None => false,
                };
                if !can_update {
                    return Err(FilesMutationError::MoveEditorUnavailable);
                }
            }
        } else {
            return Err(FilesMutationError::MoveEditorUnavailable);
        }
    }

    if unresolved || guard.approved.is_some() {
        let approval = MoveImageApproval {
            reason: if unresolved {
                MoveImageWarning::UnresolvedLinks
            } else {
                MoveImageWarning::PreserveMetadata
            },
            scope,
            source: source.to_owned(),
            source_key: scoped::move_entry_key(source, false)
                .map_err(|_| expired_move_confirmation())?,
            source_fingerprint,
            destination_parent: target_parent.to_owned(),
            destination_key: scoped::move_entry_key(target_parent, true)
                .map_err(|_| expired_move_confirmation())?,
        };
        return match guard.approved {
            None => Ok(ImageMovePlan::Confirm(approval)),
            Some(approved) if *approved == approval => Ok(ImageMovePlan::Ready {
                rewrite: None,
                active_edits: Vec::new(),
            }),
            Some(_) => Err(expired_move_confirmation()),
        };
    }

    let Some(bytes) = rewrite_bytes else {
        return Ok(ImageMovePlan::Ready { rewrite: None, active_edits });
    };
    let source = source_version.expect("rewrite was derived from the source bytes");
    let source_parent = source_dir.expect("rewrite was derived from a scoped file");
    let target_parent = scoped::directory(target_parent)
        .map_err(|error| FilesMutationError::entry_unavailable(error.to_string()))?;
    let target_parent_key = scoped::key(&target_parent)
        .map_err(|error| FilesMutationError::entry_unavailable(error.to_string()))?;
    if !source.key.same_volume(target_parent_key) {
        return Err(FilesMutationError::CrossDevice { message: "source and destination are on different volumes".into() });
    }

    // Preserve Normal Save's external-change protection before changing the
    // active session baseline to the exact rewritten bytes.
    if let MovePrevalidation::OwnedByCaller { session_id } = prevalidation {
        let documents = lock_documents(state)?;
        let session = documents.window(&scope.instance.label)
            .and_then(|window| window.active.as_ref())
            .filter(|session| session.id == *session_id)
            .ok_or_else(expired_move_confirmation)?;
        let source_snapshot = DiskSnapshot::from_metadata_and_raw(&source.metadata, &source.bytes);
        if !session.baseline.materially_matches(&source_snapshot) {
            return Err(FilesMutationError::MoveSourceChanged);
        }
    }
    Ok(ImageMovePlan::Ready {
        rewrite: Some(RewrittenMove {
            source, source_parent, target_parent, target_parent_key, bytes, scope,
        }),
        active_edits,
    })
}

fn move_io_error(error: &io::Error, root: &Path, destination: &Path) -> FilesMutationError {
    let mut mapped = map_rename_error(error);
    if let FilesMutationError::Collision { entry_id } = &mut mapped {
        *entry_id = crate::folder::relative_id(root, destination);
    }
    mapped
}

enum RewrittenMoveOutcome {
    Published(scoped::FileKey, DiskSnapshot),
    PreserveMetadata(MoveImageApproval),
}

fn publish_rewritten_move(
    state: &AppState,
    instance: &WindowInstanceId,
    source: &Path,
    target_parent: &Path,
    basename: &str,
    root: &Path,
    move_data: RewrittenMove,
) -> Result<RewrittenMoveOutcome, FilesMutationError> {
    let target = target_parent.join(basename);
    let source_name = source.file_name().expect("resolved Markdown has a name");
    let target_name = std::ffi::OsStr::new(basename);
    let validate = || {
        {
            let documents = lock_documents(state)?;
            if !move_window_is_current(state, instance)
                || move_scope(&documents, root, instance)? != move_data.scope
            {
                return Err(expired_move_confirmation());
            }
            if documents.owner_of(&target).is_some()
                || documents.pending_ops.values().any(|op| op.target_path == target)
            {
                return Err(FilesMutationError::mutation_failed("the move destination is reserved"));
            }
        }
        if scoped::move_entry_key(target_parent, true).ok() != Some(move_data.target_parent_key) {
            return Err(expired_move_confirmation());
        }
        let current = MoveVersion::read(&move_data.source_parent, source_name)
            .map_err(|_| FilesMutationError::MoveSourceChanged)?;
        if scoped::move_entry_key(source, false).ok() != Some(move_data.source.key)
            || current.key != move_data.source.key
            || current.bytes != move_data.source.bytes
            || current.metadata_stamp != move_data.source.metadata_stamp
        {
            return Err(FilesMutationError::MoveSourceChanged);
        }
        Ok(())
    };
    validate()?;
    let mut validation_error = None;
    let publication = scoped::publish_new_file(
        &move_data.target_parent,
        target_name,
        &move_data.bytes,
        &move_data.source.file,
        || validate().map_err(|error| {
            validation_error = Some(error);
            io::ErrorKind::NotFound.into()
        }),
    );
    if let Some(error) = validation_error {
        return Err(error);
    }
    let (published, snapshot) = match publication {
        Ok(published) => published,
        Err(error) if error.kind() == io::ErrorKind::Unsupported => {
            return Ok(RewrittenMoveOutcome::PreserveMetadata(MoveImageApproval {
                reason: MoveImageWarning::PreserveMetadata,
                scope: move_data.scope,
                source: source.to_owned(),
                source_key: move_data.source.key,
                source_fingerprint: Some(DiskSnapshot::raw_fingerprint(&move_data.source.bytes)),
                destination_parent: target_parent.to_owned(),
                destination_key: move_data.target_parent_key,
            }));
        }
        Err(error) => return Err(move_io_error(&error, root, &target)),
    };

    #[cfg(unix)]
    if move_data.target_parent.sync_all().is_err() {
        return Err(FilesMutationError::MoveCopyRetained);
    }
    // A failure after publication intentionally leaves both documents.
    // In particular, never delete an externally changed source or a source
    // whose destination stopped pointing at the published file.
    if validate().is_err()
        || !scoped::published_file_matches(&move_data.target_parent, target_name, published, &move_data.bytes)
        || scoped::remove_file_if_current(
            &move_data.source_parent,
            source_name,
            move_data.source.key,
            &move_data.source.bytes,
            &move_data.source.metadata_stamp,
        )
        .is_err()
    {
        return Err(FilesMutationError::MoveCopyRetained);
    }
    Ok(RewrittenMoveOutcome::Published(published, snapshot))
}

/// Mandatory post-move Documents revalidation for every rename/move
/// (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §1.2).
///
/// Revalidates captured ownership/pending/active-descendant invariants under
/// one short Documents section after filesystem success and final
/// canonicalization. Owner-local files update session and path ownership;
/// unowned files and folders fail closed with `recovery-error` if the
/// post-filesystem state contradicts the captured assumptions. No filesystem
/// rollback is attempted and foreign pending ops are never touched (§1.5).
fn post_move_revalidation_under_documents(
    state: &AppState,
    caller: &str,
    source_canonical: &Path,
    source_is_dir: bool,
    new_canonical: &Path,
    captured: &MovePrevalidation,
    rewritten_baseline: Option<DiskSnapshot>,
) -> Result<Option<Uuid>, FilesMutationError> {
    let mut documents = lock_documents(state)?;
    let label = caller.to_owned();

    if !documents.contains_window(&label) {
        return Err(FilesMutationError::recovery_error(
            "caller window disappeared",
        ));
    }

    match captured {
        MovePrevalidation::OwnedByCaller { session_id } => {
            if documents.owner_of(source_canonical) != Some(&label) {
                return Err(FilesMutationError::recovery_error(
                    "path ownership changed after the filesystem move",
                ));
            }
            if let Some(other) = documents.owner_of(new_canonical) {
                if *other != label {
                    return Err(FilesMutationError::recovery_error(format!(
                        "new canonical path is owned by another window after the move: {other}"
                    )));
                }
            }
            if documents
                .pending_ops
                .values()
                .any(|op| op.target_path == *new_canonical)
            {
                return Err(FilesMutationError::recovery_error(
                    "new canonical path has a pending reservation after the move",
                ));
            }
            let window = documents
                .window_mut(&label)
                .ok_or_else(|| FilesMutationError::recovery_error("owning window disappeared"))?;
            let session = window
                .active
                .as_mut()
                .filter(|session| {
                    session.id == *session_id && session.canonical_path == source_canonical
                })
                .ok_or_else(|| {
                    FilesMutationError::recovery_error(
                        "active session identity changed after the filesystem move",
                    )
                })?;
            session.canonical_path = new_canonical.to_path_buf();
            if let Some(baseline) = rewritten_baseline {
                session.baseline = baseline;
            }
            documents.path_owners.remove(source_canonical);
            documents
                .path_owners
                .insert(new_canonical.to_path_buf(), label);
            Ok(Some(*session_id))
        }
        MovePrevalidation::NotOwned => {
            if source_is_dir {
                if let Some(path) = documents.path_owners.keys().find(|path| {
                    path.starts_with(source_canonical) || path.starts_with(new_canonical)
                }) {
                    return Err(FilesMutationError::recovery_error(format!(
                        "folder subtree contains an active document after the move: {}",
                        path.display()
                    )));
                }
                if documents.pending_ops.values().any(|op| {
                    op.target_path.starts_with(source_canonical)
                        || op.target_path.starts_with(new_canonical)
                }) {
                    return Err(FilesMutationError::recovery_error(
                        "folder subtree contains a pending reservation after the move",
                    ));
                }
            } else {
                if let Some(owner) = documents.owner_of(source_canonical) {
                    return Err(FilesMutationError::recovery_error(format!(
                        "source path became owned after the filesystem move: {owner}"
                    )));
                }
                if let Some(owner) = documents.owner_of(new_canonical) {
                    return Err(FilesMutationError::recovery_error(format!(
                        "new canonical path is owned after the move: {owner}"
                    )));
                }
                if documents.pending_ops.values().any(|op| {
                    op.target_path == *source_canonical || op.target_path == *new_canonical
                }) {
                    return Err(FilesMutationError::recovery_error(
                        "pending reservation appeared on moved path after filesystem move",
                    ));
                }
            }
            Ok(None)
        }
        MovePrevalidation::OwnedByOther { .. } | MovePrevalidation::PendingOp => {
            Err(FilesMutationError::recovery_error(
                "invalid prevalidation state at post-move revalidation",
            ))
        }
    }
}

fn basename_of(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// Rename: same parent, new basename. The destination parent is derived
/// from the source entry id - the renderer never supplies it.
pub fn rename_entry_core(
    state: &AppState,
    caller: &str,
    source_entry_id: &str,
    new_basename: &str,
) -> Result<MutationOutcome, FilesMutationError> {
    let parent = parent_entry_id_of(source_entry_id);
    rename_move_core(
        state,
        caller,
        source_entry_id,
        parent.as_deref(),
        Some(new_basename),
    )
}

/// Drag-to-move: explicit destination parent/root, source basename kept.
pub(crate) fn move_entry_with_image_warning(
    state: &AppState,
    instance: &WindowInstanceId,
    source_entry_id: &str,
    destination_parent_entry_id: Option<&str>,
    active: Option<&ActiveMoveMarkdown>,
    approved: Option<&MoveImageApproval>,
) -> Result<MoveAttempt, FilesMutationError> {
    if !move_window_is_current(state, instance) {
        return Err(expired_move_confirmation());
    }
    rename_move_attempt(
        state,
        &instance.label,
        source_entry_id,
        destination_parent_entry_id,
        None,
        Some(MoveImageGuard {
            instance,
            active,
            approved,
        }),
    )
}

/// The relative parent entry id of a relative entry id
/// ("sub/a.md" -> "sub", "a.md" -> None). Pure string projection of the
/// Rust-issued id.
fn parent_entry_id_of(entry_id: &str) -> Option<String> {
    let parent = Path::new(entry_id).parent()?;
    if parent.as_os_str().is_empty() {
        None
    } else {
        Some(parent.to_string_lossy().into_owned())
    }
}

// ---------------------------------------------------------------------------
// Create cores
// ---------------------------------------------------------------------------

/// New Markdown File: create an empty `.md` / `.markdown` file with
/// no-clobber semantics under the destination parent namespace lane
/// (R8_ARCHITECTURE.md §7.3).
///
/// The destination parent is revalidated after the lane is acquired. On
/// success the new entry's Rust-issued relative id is returned; B1 performs
/// no automatic Open of the created file.
pub fn create_markdown_file_core(
    state: &AppState,
    caller: &str,
    parent_entry_id: Option<&str>,
    file_name: &str,
) -> Result<CreateOutcome, FilesMutationError> {
    validate_basename(file_name)?;
    if !crate::folder::is_markdown_file(Path::new(file_name)) {
        return Err(FilesMutationError::invalid_name(format!(
            "not a .md / .markdown file name: {file_name:?}"
        )));
    }
    let root = caller_root(state, caller)?;
    crate::folder::validate_stored_root(&root).map_err(FilesMutationError::entry_unavailable)?;
    let candidate = resolve_destination_parent(&root, parent_entry_id)?;

    // The one canonical destination-parent namespace lane, acquired and then
    // revalidated under the lock; it stays held through the no-clobber create.
    let lane_guard = state.path_lanes().acquire(&candidate);
    let _lane_lock = lane_guard.lock();

    // Post-acquisition revalidation under the held lane: revalidate the stored
    // root before resolving the parent or creating entries.
    crate::folder::validate_stored_root(&root).map_err(FilesMutationError::entry_unavailable)?;
    let parent_canonical = resolve_destination_parent(&root, parent_entry_id)?;
    if parent_canonical != candidate {
        return Err(FilesMutationError::entry_unavailable(
            "destination parent changed while acquiring namespace lane",
        ));
    }

    let target = parent_canonical.join(file_name);
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
    {
        Ok(file) => drop(file),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            return Err(FilesMutationError::Exists {
                entry_id: crate::folder::relative_id(&root, &target),
            });
        }
        Err(err) => {
            return Err(FilesMutationError::mutation_failed(format!(
                "cannot create markdown file {}: {err}",
                target.display()
            )));
        }
    }
    let canonical = canonicalize_existing(&target).map_err(|err| {
        FilesMutationError::recovery_error(format!(
            "failed to canonicalize created file {}: {err}",
            target.display()
        ))
    })?;
    if !crate::folder::contains(&root, &canonical) {
        return Err(FilesMutationError::recovery_error(format!(
            "created file escapes the folder root: {}",
            canonical.display()
        )));
    }
    Ok(CreateOutcome::Created {
        entry_id: crate::folder::relative_id(&root, &canonical),
    })
}

/// New Folder: create a directory with no-clobber semantics under the
/// destination parent namespace lane (R8_ARCHITECTURE.md §7.3).
pub fn create_folder_core(
    state: &AppState,
    caller: &str,
    parent_entry_id: Option<&str>,
    folder_name: &str,
) -> Result<CreateOutcome, FilesMutationError> {
    validate_basename(folder_name)?;
    let root = caller_root(state, caller)?;
    crate::folder::validate_stored_root(&root).map_err(FilesMutationError::entry_unavailable)?;
    let candidate = resolve_destination_parent(&root, parent_entry_id)?;

    let lane_guard = state.path_lanes().acquire(&candidate);
    let _lane_lock = lane_guard.lock();

    // Post-acquisition revalidation under the held lane: revalidate the stored
    // root before resolving the parent or creating entries.
    crate::folder::validate_stored_root(&root).map_err(FilesMutationError::entry_unavailable)?;
    let parent_canonical = resolve_destination_parent(&root, parent_entry_id)?;
    if parent_canonical != candidate {
        return Err(FilesMutationError::entry_unavailable(
            "destination parent changed while acquiring namespace lane",
        ));
    }

    let target = parent_canonical.join(folder_name);
    match fs::create_dir(&target) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            return Err(FilesMutationError::Exists {
                entry_id: crate::folder::relative_id(&root, &target),
            });
        }
        Err(err) => {
            return Err(FilesMutationError::mutation_failed(format!(
                "cannot create folder {}: {err}",
                target.display()
            )));
        }
    }
    let canonical = canonicalize_existing(&target).map_err(|err| {
        FilesMutationError::recovery_error(format!(
            "failed to canonicalize created folder {}: {err}",
            target.display()
        ))
    })?;
    if !crate::folder::contains(&root, &canonical) {
        return Err(FilesMutationError::recovery_error(format!(
            "created folder escapes the folder root: {}",
            canonical.display()
        )));
    }
    Ok(CreateOutcome::Created {
        entry_id: crate::folder::relative_id(&root, &canonical),
    })
}

// ---------------------------------------------------------------------------
// Trash core
// ---------------------------------------------------------------------------

/// What the short Documents prevalidation captured for a trash source
/// (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §5).
#[derive(Debug, Clone, PartialEq)]
enum TrashPrevalidation {
    NotOwned,
    OwnedByCaller { session_id: Uuid },
    OwnedByOther { window: WindowLabel },
    PendingOp,
}

fn trash_prevalidation(
    documents: &Documents,
    caller: &str,
    source_canonical: &Path,
    source_is_dir: bool,
) -> Result<TrashPrevalidation, FilesMutationError> {
    // Same owner-local / active-descendant / pending-reservation rules as
    // rename/move.
    match move_prevalidation(documents, caller, source_canonical, source_is_dir) {
        Ok(MovePrevalidation::NotOwned) => Ok(TrashPrevalidation::NotOwned),
        Ok(MovePrevalidation::OwnedByCaller { session_id }) => {
            Ok(TrashPrevalidation::OwnedByCaller { session_id })
        }
        Ok(MovePrevalidation::OwnedByOther { window }) => {
            Ok(TrashPrevalidation::OwnedByOther { window })
        }
        Ok(MovePrevalidation::PendingOp) => Ok(TrashPrevalidation::PendingOp),
        Err(err) => Err(err),
    }
}

/// Move to Trash / Recycle Bin (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §5).
///
/// System Trash only - the Rust `trash` crate, never a shell-out and never a
/// permanent-delete fallback. The renderer DocumentLifecycleController owns
/// exact-latest quiet protection while readonly; `expected_session_id` is
/// passed strictly as a stale-session consistency guard to verify the resolved
/// entry is still the caller's active FileSession before filesystem mutation. A
/// folder whose subtree contains any active `FileSession` is rejected before
/// any filesystem mutation. Trash failure leaves identity unchanged. Trash
/// success followed by an identity-cleanup failure returns `recovery-error`
/// and never attempts to restore the trashed entry.
pub fn trash_entry_core(
    state: &AppState,
    caller: &str,
    entry_id: &str,
    expected_session_id: Option<Uuid>,
) -> Result<TrashOutcome, FilesMutationError> {
    trash_entry_core_with(
        state,
        caller,
        entry_id,
        expected_session_id,
        delete_to_trash,
    )
}

/// The production system-Trash mutation: the Rust `trash` crate only (system
/// Trash / Recycle Bin) - never a shell-out and never a permanent-delete
/// fallback (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §5).
fn delete_to_trash(path: &Path) -> Result<(), FilesMutationError> {
    trash::delete(path).map_err(|err| {
        FilesMutationError::mutation_failed(format!(
            "cannot move {} to the system trash: {err}",
            path.display()
        ))
    })
}

/// The trash core with an explicit filesystem-mutation seam. The command
/// layer always uses `trash_entry_core` (the real system-Trash mutation);
/// the seam is the same category as `open_folder_flow`'s picker parameter -
/// it lets tests drive typed trash-failure outcomes without weakening the
/// production path.
pub(crate) fn trash_entry_core_with(
    state: &AppState,
    caller: &str,
    entry_id: &str,
    expected_session_id: Option<Uuid>,
    delete: fn(&Path) -> Result<(), FilesMutationError>,
) -> Result<TrashOutcome, FilesMutationError> {
    let root = caller_root(state, caller)?;
    crate::folder::validate_stored_root(&root).map_err(FilesMutationError::entry_unavailable)?;

    // Candidate re-resolution, then the namespace lane set for a trash is the
    // same rule as rename/move with the destination parent being the source
    // parent: { source parent, source dir when folder }.
    let (candidate_source, candidate_is_dir) = resolve_source(&root, entry_id)?;
    let candidate_parent = candidate_source
        .parent()
        .expect("a resolved entry always has a parent under the root")
        .to_path_buf();
    let lanes = namespace_lane_set(&candidate_source, candidate_is_dir, &candidate_parent);
    let _lane_guards = acquire_namespace_lanes(state, &lanes);
    let _lane_locks: Vec<std::sync::MutexGuard<'_, ()>> =
        _lane_guards.iter().map(|guard| guard.lock()).collect();
    // Post-acquisition revalidation while the lanes are held.
    crate::folder::validate_stored_root(&root).map_err(FilesMutationError::entry_unavailable)?;
    let (source_canonical, is_dir) = resolve_source(&root, entry_id)?;
    let source_is_markdown = !is_dir && crate::folder::is_markdown_file(&source_canonical);
    let _file_guard = source_is_markdown.then(|| state.path_lanes().acquire(&source_canonical));
    let _file_lock = _file_guard.as_ref().map(|guard| guard.lock());

    // Short Documents prevalidation: owner-local rule + protection gate.
    let prevalidation = {
        let documents = lock_documents(state)?;
        trash_prevalidation(&documents, caller, &source_canonical, is_dir)?
    };

    let captured_session = match prevalidation {
        TrashPrevalidation::OwnedByOther { window } => {
            // owner != caller: no filesystem mutation; focus owner.
            return Ok(TrashOutcome::AlreadyOpen {
                window,
                display_path: basename_of(&source_canonical),
            });
        }
        TrashPrevalidation::PendingOp => {
            // A pending Open / Save As reservation targets the source: no
            // filesystem mutation.
            return Ok(TrashOutcome::Busy {
                display_path: basename_of(&source_canonical),
            });
        }
        TrashPrevalidation::NotOwned => {
            if expected_session_id.is_some() {
                return Err(FilesMutationError::ProtectionRequired {
                    message: "expected active session is not owned by the caller".to_owned(),
                });
            }
            None
        }
        TrashPrevalidation::OwnedByCaller { session_id } => {
            if expected_session_id != Some(session_id) {
                return Err(FilesMutationError::ProtectionRequired {
                    message: "active-file trash requires matching expected session id".to_owned(),
                });
            }
            Some(session_id)
        }
    };
    // Filesystem mutation while the lanes remain held. A trash failure leaves
    // document identity and editor state unchanged.
    delete(&source_canonical)?;

    // Owner-local identity cleanup. Failure is recovery-error; the trashed
    // entry is never automatically restored (§5).
    let follow_up = match captured_session {
        Some(session_id) => {
            trash_cleanup_identity_under_documents(state, caller, &source_canonical, session_id)?;
            Some(if caller == "main" {
                TrashFollowUp::EnterUntitled
            } else {
                TrashFollowUp::DestroyWindow
            })
        }
        None => None,
    };

    Ok(TrashOutcome::Trashed { follow_up })
}

/// Post-trash identity cleanup for an owner-local active file
/// (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §5).
///
/// Revalidates that the caller's captured session still coherently owns the
/// trashed canonical path, then clears the active session and path ownership
/// and advances the epoch by delegating to `Documents::clear_active_identity` -
/// sharing the same underlying clear-active mutation primitive as New.
/// A failure returns `recovery-error` and never restores the trashed entry.
pub(crate) fn trash_cleanup_identity_under_documents(
    state: &AppState,
    caller: &str,
    trashed_canonical: &Path,
    captured_session_id: Uuid,
) -> Result<(), FilesMutationError> {
    let mut documents = lock_documents(state)?;
    let label = caller.to_owned();
    if documents.owner_of(trashed_canonical) != Some(&label) {
        return Err(FilesMutationError::recovery_error(
            "path ownership changed after the trash mutation",
        ));
    }
    let window = documents
        .window_mut(&label)
        .ok_or_else(|| FilesMutationError::recovery_error("owning window disappeared"))?;
    let active_matches = window
        .active
        .as_ref()
        .map(|session| {
            session.id == captured_session_id && session.canonical_path == trashed_canonical
        })
        .unwrap_or(false);
    if !active_matches {
        return Err(FilesMutationError::recovery_error(
            "active session identity changed after the trash mutation",
        ));
    }
    documents
        .clear_active_identity(&label)
        .map_err(|_| FilesMutationError::recovery_error("failed to clear active identity"))
}

// ---------------------------------------------------------------------------
// Reveal core
// ---------------------------------------------------------------------------

/// Resolve a Reveal target: re-resolve and validate the entry id under the
/// caller's FolderContext at action time. Pure resolution - the system
/// reveal side effect itself runs in the command layer through the official
/// opener plugin, and no Documents / epoch / ownership / dirty state changes.
pub fn reveal_entry_core(
    state: &AppState,
    caller: &str,
    entry_id: &str,
) -> Result<PathBuf, FilesMutationError> {
    let root = caller_root(state, caller)?;
    crate::folder::validate_stored_root(&root).map_err(FilesMutationError::entry_unavailable)?;
    let (canonical, _is_dir) = resolve_source(&root, entry_id)?;
    Ok(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::FileSession;
    use crate::files::{DiskSnapshot, TextEnvelope};
    use crate::folder::open_folder_core;
    use std::path::MAIN_SEPARATOR_STR;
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
            let dir = std::env::temp_dir().join(format!("alizarin-r8b1-mutation-{pid}-{nanos}"));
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

    /// Register the window and give it `dir` as its FolderContext.
    fn register_with_folder(state: &AppState, label: &str, dir: &Path) -> PathBuf {
        register(state, label);
        open_folder_core(state, label, dir).expect("open folder context");
        canonicalize_existing(dir).expect("canonical root")
    }

    fn attach_session(state: &AppState, label: &str, canonical: &Path) -> Uuid {
        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical.to_path_buf(),
            baseline: DiskSnapshot::from_path(canonical).expect("baseline"),
            envelope: TextEnvelope::new_default(),
        };
        let id = session.id;
        state
            .lock_documents()
            .expect("lock Documents")
            .attach_session(&label.to_owned(), session)
            .expect("attach session");
        id
    }

    #[test]
    fn guarded_markdown_move_rewrites_only_the_image_destination() {
        let state = AppState::new();
        let dir = test_dir("image-move");
        let root = register_with_folder(&state, "editor-1", &dir);
        let caller = WindowInstanceId::editor("editor-1");
        let markdown = "\u{feff}![Photo][ref]\r\n\n[ref]: assets/photo.png\r\n";
        fs::create_dir(root.join("archive")).unwrap();
        fs::create_dir(root.join("assets")).unwrap();
        fs::write(root.join("assets/photo.png"), b"photo fixture").unwrap();
        fs::write(root.join("draft.md"), markdown).unwrap();

        let move_draft = |approved| {
            move_entry_with_image_warning(&state, &caller, "draft.md", Some("archive"), None, approved)
        };
        assert!(matches!(
            move_draft(None).unwrap(),
            MoveAttempt::Completed(MutationOutcome::Moved { session_id: None, .. })
        ));
        assert!(!root.join("draft.md").exists());
        assert_eq!(
            fs::read_to_string(root.join("archive/draft.md")).unwrap(),
            markdown.replace("assets/photo.png", "../assets/photo.png"),
        );
        assert!(root.join("assets/photo.png").is_file());
        assert!(!root.join("archive/assets").exists());
    }

    #[test]
    fn guarded_move_rewrites_the_active_snapshot_separately_and_refreshes_disk_baseline() {
        let state = AppState::new();
        let dir = test_dir("active-image-move");
        let root = register_with_folder(&state, "editor-1", &dir);
        let caller = WindowInstanceId::editor("editor-1");
        let source = root.join("draft.md");
        fs::create_dir(root.join("archive")).unwrap();
        let disk_markdown = "An existing ![photo](assets/disk.png)";
        fs::write(&source, disk_markdown).unwrap();
        let session_id = attach_session(&state, &caller.label, &source);
        let active = ActiveMoveMarkdown {
            session_id,
            markdown: Some("![New image](assets/new.png)".into()),
            mode: Some(MoveEditorMode::Source),
            image_sources: None,
        };
        let move_draft = |approved| {
            move_entry_with_image_warning(
                &state, &caller, "draft.md", Some("archive"), Some(&active), approved,
            )
        };
        let MoveAttempt::Completed(MutationOutcome::Moved {
            session_id: Some(moved_session),
            image_edits,
            ..
        }) = move_draft(None).unwrap() else {
            panic!("an active rewritable image should move without confirmation");
        };
        assert_eq!(moved_session, session_id);
        assert_eq!(image_edits.len(), 1);
        assert_eq!(image_edits[0].new_source, "../assets/new.png");
        let moved_path = root.join("archive/draft.md");
        assert!(!source.exists());
        assert_eq!(
            fs::read_to_string(&moved_path).unwrap(),
            disk_markdown.replace("assets/disk.png", "../assets/disk.png"),
        );
        let documents = state.lock_documents().unwrap();
        let moved = documents.window(&caller.label).unwrap().active.as_ref().unwrap();
        assert_eq!(moved.canonical_path, moved_path);
        assert!(moved.baseline.materially_matches(&DiskSnapshot::from_path(&moved_path).unwrap()));
    }

    #[test]
    fn guarded_move_keeps_an_externally_changed_active_document_in_place() {
        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("external-image-move"));
        let caller = WindowInstanceId::editor("editor-1");
        let source = root.join("draft.md");
        let markdown = "![Photo](assets/photo.png)";
        fs::create_dir(root.join("archive")).unwrap();
        fs::write(&source, markdown).unwrap();
        let session_id = attach_session(&state, &caller.label, &source);
        let external = format!("{markdown}\nExternal edit");
        fs::write(&source, &external).unwrap();
        let active = ActiveMoveMarkdown {
            session_id,
            markdown: Some(markdown.into()),
            mode: Some(MoveEditorMode::Source),
            image_sources: None,
        };

        assert!(matches!(
            move_entry_with_image_warning(
                &state, &caller, "draft.md", Some("archive"), Some(&active), None,
            ),
            Err(FilesMutationError::MoveSourceChanged)
        ));
        assert_eq!(fs::read_to_string(&source).unwrap(), external);
        assert!(!root.join("archive/draft.md").exists());
        assert_eq!(state.lock_documents().unwrap().owner_of(&source), Some(&caller.label));
    }

    #[test]
    fn publishing_a_rewritten_move_never_overwrites_a_racing_destination() {
        let root = canonicalize_existing(&test_dir("publish-move-collision")).unwrap();
        let target = root.join("draft.md");
        let dir = scoped::directory(&root).unwrap();
        let source = root.join("source.md");
        fs::write(&source, b"source").unwrap();
        let source_file = scoped::child_file(&dir, std::ffi::OsStr::new("source.md")).unwrap();

        let error = scoped::publish_new_file(
            &dir,
            std::ffi::OsStr::new("draft.md"),
            b"updated",
            &source_file,
            || fs::write(&target, b"existing"),
        )
        .unwrap_err();

        assert_eq!(fs::read(&target).unwrap(), b"existing");
        assert!(
            matches!(map_rename_error(&error), FilesMutationError::Collision { .. }),
            "{error:?}",
        );
        assert_eq!(fs::read(&source).unwrap(), b"source");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn guarded_move_preserves_filesystem_attributes_when_image_links_change() {
        use rustix::fs::{fgetxattr, fsetxattr, XattrFlags};

        #[cfg(target_os = "macos")]
        let attribute = "com.alizarin.review-tag";
        #[cfg(target_os = "linux")]
        let attribute = "user.alizarin.review-tag";

        let state = AppState::new();
        let caller = WindowInstanceId { label: "main".into(), generation: None };
        let root = register_with_folder(&state, &caller.label, &test_dir("move-xattr"));
        fs::create_dir(root.join("archive")).unwrap();
        let source = root.join("draft.md");
        fs::write(&source, "![Photo](assets/photo.png)").unwrap();
        let original = File::open(&source).unwrap();
        fsetxattr(&original, attribute, b"keep me", XattrFlags::empty()).unwrap();

        assert!(matches!(
            move_entry_with_image_warning(&state, &caller, "draft.md", Some("archive"), None, None),
            Ok(MoveAttempt::Completed(MutationOutcome::Moved { .. }))
        ));
        assert!(!source.exists());
        let target = root.join("archive/draft.md");
        assert_eq!(fs::read_to_string(&target).unwrap(), "![Photo](../assets/photo.png)");
        let mut value = [0; 8];
        let length = fgetxattr(File::open(target).unwrap(), attribute, &mut value[..]).unwrap();
        assert_eq!(&value[..length], b"keep me");
    }

    #[cfg(unix)]
    #[test]
    fn approved_native_move_does_not_require_reading_the_source() {
        use std::os::unix::fs::PermissionsExt;

        let state = AppState::new();
        let caller = WindowInstanceId { label: "main".into(), generation: None };
        let root = register_with_folder(&state, &caller.label, &test_dir("move-write-only"));
        fs::create_dir(root.join("archive")).unwrap();
        let source = root.join("draft.md");
        fs::write(&source, b"# Draft\n").unwrap();
        fs::set_permissions(&source, fs::Permissions::from_mode(0o200)).unwrap();
        if File::open(&source).is_ok() {
            // A privileged test runner cannot simulate an unreadable file using mode bits.
            return;
        }
        let MoveAttempt::ConfirmImages(approval) = move_entry_with_image_warning(
            &state, &caller, "draft.md", Some("archive"), None, None,
        ).unwrap() else {
            panic!("an unreadable document needs a keep-links confirmation");
        };
        assert!(matches!(
            move_entry_with_image_warning(&state, &caller, "draft.md", Some("archive"), None, Some(&approval)),
            Ok(MoveAttempt::Completed(MutationOutcome::Moved { .. }))
        ));
        assert!(!source.exists());
        let target = root.join("archive/draft.md");
        assert_eq!(fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o200);
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(fs::read(target).unwrap(), b"# Draft\n");
    }

    #[cfg(windows)]
    #[test]
    fn guarded_move_can_keep_windows_streams_and_existing_links() {
        let state = AppState::new();
        let caller = WindowInstanceId { label: "main".into(), generation: None };
        let root = register_with_folder(&state, &caller.label, &test_dir("move-stream"));
        fs::create_dir(root.join("archive")).unwrap();
        let original = "![Photo](assets/photo.png)";
        let source = root.join("draft.md");
        fs::write(&source, original).unwrap();
        fs::write(root.join("draft.md:AlizarinTag"), b"keep me").unwrap();

        let MoveAttempt::ConfirmImages(approval) = move_entry_with_image_warning(
            &state, &caller, "draft.md", Some("archive"), None, None,
        ).unwrap() else {
            panic!("the named stream must survive the move");
        };
        assert_eq!(approval.reason, MoveImageWarning::PreserveMetadata);
        assert_eq!(fs::read_to_string(&source).unwrap(), original);
        assert_eq!(fs::read_dir(root.join("archive")).unwrap().count(), 0);

        assert!(matches!(
            move_entry_with_image_warning(&state, &caller, "draft.md", Some("archive"), None, Some(&approval)),
            Ok(MoveAttempt::Completed(MutationOutcome::Moved { .. }))
        ));
        assert!(!source.exists());
        assert_eq!(fs::read_to_string(root.join("archive/draft.md")).unwrap(), original);
        assert_eq!(fs::read(root.join("archive/draft.md:AlizarinTag")).unwrap(), b"keep me");
    }

    #[test]
    fn guarded_move_rejects_replacement_of_a_confirmed_source_or_destination() {
        let state = AppState::new();
        let dir = test_dir("replaced-image-move");
        let root = register_with_folder(&state, "editor-1", &dir);
        let caller = WindowInstanceId::editor("editor-1");
        let source = root.join("draft.md");
        let archive = root.join("archive");
        let markdown = "![Photo][same] [ordinary link][same]\n\n[same]: assets/photo.png";
        fs::create_dir(&archive).unwrap();
        fs::write(&source, markdown).unwrap();
        let move_draft = |approved| {
            move_entry_with_image_warning(&state, &caller, "draft.md", Some("archive"), None, approved)
        };
        let require_confirmation = || match move_draft(None).unwrap() {
            MoveAttempt::ConfirmImages(approval) => approval,
            outcome => panic!("expected confirmation, got {outcome:?}"),
        };

        let approval = require_confirmation();
        fs::write(&source, format!("{markdown}\nExternal edit")).unwrap();
        assert!(matches!(
            move_draft(Some(&approval)),
            Err(FilesMutationError::EntryUnavailable { .. })
        ));

        fs::write(&source, markdown).unwrap();
        let approval = require_confirmation();
        open_folder_core(&state, &caller.label, &archive).unwrap();
        open_folder_core(&state, &caller.label, &root).unwrap();
        assert!(matches!(
            move_draft(Some(&approval)),
            Err(FilesMutationError::EntryUnavailable { .. })
        ));

        let approval = require_confirmation();
        fs::rename(&source, root.join("original.md")).unwrap();
        fs::write(&source, markdown).unwrap();
        assert!(matches!(move_draft(Some(&approval)), Err(FilesMutationError::EntryUnavailable { .. })));

        let approval = require_confirmation();
        fs::rename(&archive, root.join("other-archive")).unwrap();
        fs::create_dir(&archive).unwrap();
        assert!(matches!(move_draft(Some(&approval)), Err(FilesMutationError::EntryUnavailable { .. })));
        assert!(source.is_file());
        assert!(!archive.join("draft.md").exists());
    }

    #[test]
    fn guarded_move_skips_confirmation_for_plain_markdown_and_whole_folders() {
        let state = AppState::new();
        let dir = test_dir("quiet-image-move");
        let root = register_with_folder(&state, "editor-1", &dir);
        let caller = WindowInstanceId::editor("editor-1");
        fs::create_dir(root.join("archive")).unwrap();
        fs::create_dir(root.join("folder")).unwrap();
        fs::write(root.join("plain.md"), "`![Example](image.png)`").unwrap();
        fs::write(root.join("folder/draft.md"), "![Photo](photo.png)").unwrap();

        for source in ["plain.md", "folder"] {
            assert!(matches!(
                move_entry_with_image_warning(&state, &caller, source, Some("archive"), None, None)
                    .unwrap(),
                MoveAttempt::Completed(MutationOutcome::Moved { .. })
            ));
        }
    }

    fn moved_entry_id(outcome: &MutationOutcome) -> &str {
        match outcome {
            MutationOutcome::Moved { entry_id, .. } => entry_id,
            other => panic!("expected Moved, got {other:?}"),
        }
    }

    #[test]
    fn same_parent_rename_moves_file_without_session() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("rename"));
        fs::write(root.join("a.md"), "# a\n").unwrap();

        let outcome = rename_move_core(&state, "main", "a.md", None, Some("b.md")).expect("rename");
        assert_eq!(moved_entry_id(&outcome), "b.md");
        match &outcome {
            MutationOutcome::Moved { session_id, .. } => {
                assert_eq!(*session_id, None, "unowned file has no session follow-up")
            }
            _ => unreachable!(),
        }
        assert!(!root.join("a.md").exists());
        assert_eq!(fs::read_to_string(root.join("b.md")).unwrap(), "# a\n");
        // No Documents identity was touched.
        let documents = state.lock_documents().unwrap();
        assert!(documents.path_owners.is_empty());
    }

    #[test]
    fn same_parent_rename_moves_folder_with_contents() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("rename-folder"));
        fs::create_dir_all(root.join("sub").join("inner")).unwrap();
        fs::write(root.join("sub").join("inner").join("deep.md"), "# deep\n").unwrap();

        let outcome =
            rename_move_core(&state, "main", "sub", None, Some("renamed")).expect("rename folder");
        assert_eq!(moved_entry_id(&outcome), "renamed");
        assert!(root.join("renamed").join("inner").join("deep.md").is_file());
        assert!(!root.join("sub").exists());
    }

    #[test]
    fn cross_parent_move_file_and_folder() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("cross-parent"));
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("dst")).unwrap();
        fs::write(root.join("src").join("a.md"), "# a\n").unwrap();
        fs::create_dir_all(root.join("src").join("folder")).unwrap();
        fs::write(root.join("src").join("folder").join("x.md"), "# x\n").unwrap();

        // File -> folder.
        let outcome =
            rename_move_core(&state, "main", "src/a.md", Some("dst"), None).expect("move file");
        assert_eq!(
            moved_entry_id(&outcome),
            ["dst", "a.md"].join(MAIN_SEPARATOR_STR)
        );
        assert_eq!(
            fs::read_to_string(root.join("dst").join("a.md")).unwrap(),
            "# a\n"
        );

        // Folder -> root (None destination parent).
        let outcome =
            rename_move_core(&state, "main", "src/folder", None, None).expect("move folder");
        assert_eq!(moved_entry_id(&outcome), "folder");
        assert!(root.join("folder").join("x.md").is_file());
        assert!(!root.join("src").join("folder").exists());
    }

    #[test]
    fn cross_parent_folder_into_folder_move() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("folder-into-folder"));
        fs::create_dir_all(root.join("src").join("nested")).unwrap();
        fs::write(root.join("src").join("nested").join("deep.md"), "# deep\n").unwrap();
        fs::create_dir(root.join("dst")).unwrap();

        // Folder -> folder: the source-directory lane is part of the real
        // mutation path, and the whole subtree moves.
        let outcome =
            rename_move_core(&state, "main", "src/nested", Some("dst"), None).expect("move");
        assert_eq!(
            moved_entry_id(&outcome),
            ["dst", "nested"].join(MAIN_SEPARATOR_STR)
        );
        assert_eq!(
            fs::read_to_string(root.join("dst").join("nested").join("deep.md")).unwrap(),
            "# deep\n"
        );
        assert!(!root.join("src").join("nested").exists());
    }

    #[test]
    fn rename_entry_core_derives_the_parent_from_the_source_entry_id() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("rename-entry-seam"));
        fs::create_dir_all(root.join("sub").join("inner")).unwrap();
        fs::write(root.join("sub").join("inner").join("a.md"), "# a\n").unwrap();

        // The command-layer rename derives the destination parent from the
        // source entry id; the renderer never supplies it.
        let source_id = ["sub", "inner", "a.md"].join(MAIN_SEPARATOR_STR);
        let outcome = rename_entry_core(&state, "main", &source_id, "b.md").expect("rename");
        assert_eq!(
            outcome,
            MutationOutcome::Moved {
                entry_id: ["sub", "inner", "b.md"].join(MAIN_SEPARATOR_STR),
                session_id: None,
                image_base_changed: false,
                image_edits: Vec::new(),
            }
        );
        assert!(root.join("sub").join("inner").join("b.md").is_file());
        assert!(!root.join("sub").join("inner").join("a.md").exists());

        // The pure parent projection: root-level entries have no parent.
        assert_eq!(parent_entry_id_of("a.md"), None);
        assert_eq!(parent_entry_id_of("sub/a.md").as_deref(), Some("sub"));
        assert_eq!(
            parent_entry_id_of(&source_id),
            Some(["sub", "inner"].join(MAIN_SEPARATOR_STR))
        );
    }

    #[test]
    fn exact_same_path_is_a_typed_no_op_not_a_collision() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("noop"));
        fs::write(root.join("a.md"), "# keep\n").unwrap();

        // Same parent, same basename.
        assert_eq!(
            rename_move_core(&state, "main", "a.md", None, Some("a.md")),
            Ok(MutationOutcome::Unchanged {
                entry_id: "a.md".to_owned()
            })
        );
        // Cross-parent request that resolves to the same exact path.
        assert_eq!(
            rename_move_core(&state, "main", "a.md", None, None),
            Ok(MutationOutcome::Unchanged {
                entry_id: "a.md".to_owned()
            })
        );
        assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "# keep\n");
    }

    #[test]
    fn case_only_rename_is_not_a_false_collision() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("case-only"));
        fs::write(root.join("Notes.md"), "# notes\n").unwrap();

        // On a case-insensitive filesystem the requested destination resolves
        // to the SAME identity: proceed (in-place spelling change), never a
        // collision. On a case-sensitive filesystem this is a plain rename;
        // both are Moved.
        let outcome =
            rename_move_core(&state, "main", "Notes.md", None, Some("notes.md")).expect("rename");
        assert_eq!(moved_entry_id(&outcome), "notes.md");
        // Exactly one entry remains, carrying the new spelling and content.
        let found: Vec<String> = fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(found, vec!["notes.md".to_owned()]);
        assert_eq!(
            fs::read_to_string(root.join("notes.md")).unwrap(),
            "# notes\n"
        );
    }

    #[test]
    fn collision_is_typed_and_never_overwrites() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("collision"));
        fs::write(root.join("a.md"), "# a\n").unwrap();
        fs::write(root.join("b.md"), "# b original\n").unwrap();

        let err =
            rename_move_core(&state, "main", "a.md", None, Some("b.md")).expect_err("collision");
        assert_eq!(
            err,
            FilesMutationError::Collision {
                entry_id: "b.md".to_owned()
            }
        );
        // Both files are untouched.
        assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "# a\n");
        assert_eq!(
            fs::read_to_string(root.join("b.md")).unwrap(),
            "# b original\n"
        );

        // Cross-parent collision keeps the destination entry id relative to
        // the root.
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("sub").join("a.md"), "# sub a\n").unwrap();
        let err =
            rename_move_core(&state, "main", "a.md", Some("sub"), None).expect_err("collision");
        assert_eq!(
            err,
            FilesMutationError::Collision {
                entry_id: ["sub", "a.md"].join(MAIN_SEPARATOR_STR)
            }
        );
    }

    #[test]
    fn self_and_descendant_moves_are_rejected() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("descendant"));
        fs::create_dir_all(root.join("sub").join("inner")).unwrap();
        fs::write(root.join("sub").join("inner").join("x.md"), "# x\n").unwrap();

        // Folder into itself.
        let err = rename_move_core(&state, "main", "sub", Some("sub"), Some("sub"))
            .expect_err("self move");
        assert!(matches!(err, FilesMutationError::InvalidMove { .. }));

        // Folder into a descendant.
        let err = rename_move_core(&state, "main", "sub", Some("sub/inner"), None)
            .expect_err("descendant move");
        assert!(matches!(err, FilesMutationError::InvalidMove { .. }));

        // Nothing moved.
        assert!(root.join("sub").join("inner").join("x.md").is_file());
        assert!(root.join("sub").join("inner").is_dir());
    }

    #[test]
    fn namespace_lane_set_is_sorted_unique_and_minimal() {
        let src_parent = PathBuf::from("/w/b");
        let dst_parent = PathBuf::from("/w/a");
        let source = src_parent.join("f.md");

        // Cross-parent file move: exactly the two parents, sorted.
        assert_eq!(
            namespace_lane_set(&source, false, &dst_parent),
            vec![PathBuf::from("/w/a"), PathBuf::from("/w/b")]
        );

        // Same-parent rename collapses to ONE lane.
        assert_eq!(
            namespace_lane_set(&source, false, &src_parent),
            vec![PathBuf::from("/w/b")]
        );

        // Folder move adds the canonical source directory itself, still
        // sorted and unique.
        let folder = PathBuf::from("/w/b/sub");
        assert_eq!(
            namespace_lane_set(&folder, true, &dst_parent),
            vec![
                PathBuf::from("/w/a"),
                PathBuf::from("/w/b"),
                PathBuf::from("/w/b/sub"),
            ]
        );

        // Folder rename in place: parent + source dir, deduplicated.
        assert_eq!(
            namespace_lane_set(&folder, true, &src_parent),
            vec![PathBuf::from("/w/b"), PathBuf::from("/w/b/sub")]
        );
    }

    #[test]
    fn concurrent_opposite_direction_moves_do_not_deadlock() {
        let state = Arc::new(AppState::new());
        let root = register_with_folder(&state, "main", &test_dir("opposite"));
        fs::create_dir_all(root.join("x")).unwrap();
        fs::create_dir_all(root.join("y")).unwrap();
        fs::write(root.join("x").join("f1.md"), "# f1\n").unwrap();
        fs::write(root.join("y").join("f2.md"), "# f2\n").unwrap();

        // Reversed source/destination relationships: move f1 x->y while
        // moving f2 y->x. Both lane sets are {x, y}; the sorted acquisition
        // order serializes them without deadlock.
        let (tx1, rx1) = std::sync::mpsc::channel();
        let (tx2, rx2) = std::sync::mpsc::channel();
        let s1 = Arc::clone(&state);
        thread::spawn(move || {
            let result = rename_move_core(&s1, "main", "x/f1.md", Some("y"), None);
            let _ = tx1.send(result);
        });
        let s2 = Arc::clone(&state);
        thread::spawn(move || {
            let result = rename_move_core(&s2, "main", "y/f2.md", Some("x"), None);
            let _ = tx2.send(result);
        });

        let r1 = rx1
            .recv_timeout(Duration::from_secs(10))
            .expect("move 1 must not deadlock");
        let r2 = rx2
            .recv_timeout(Duration::from_secs(10))
            .expect("move 2 must not deadlock");
        assert!(matches!(r1, Ok(MutationOutcome::Moved { .. })), "{r1:?}");
        assert!(matches!(r2, Ok(MutationOutcome::Moved { .. })), "{r2:?}");
        assert!(root.join("y").join("f1.md").is_file());
        assert!(root.join("x").join("f2.md").is_file());
    }

    #[test]
    fn folder_move_serializes_against_mutation_inside_the_folder() {
        let state = Arc::new(AppState::new());
        let root = register_with_folder(&state, "main", &test_dir("folder-vs-child"));
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("sub").join("x.md"), "# x\n").unwrap();

        // One thread moves the folder (namespace lanes {root, root/sub});
        // another renames a file INSIDE that folder (namespace lane
        // {root/sub}). The shared source-directory lane serializes them: no
        // deadlock, and the loser of the race gets a typed failure instead
        // of operating on a moved directory.
        let (tx1, rx1) = std::sync::mpsc::channel();
        let (tx2, rx2) = std::sync::mpsc::channel();
        let s1 = Arc::clone(&state);
        thread::spawn(move || {
            let result = rename_move_core(&s1, "main", "sub", None, Some("moved"));
            let _ = tx1.send(result);
        });
        let s2 = Arc::clone(&state);
        thread::spawn(move || {
            let result = rename_entry_core(&s2, "main", "sub/x.md", "y.md");
            let _ = tx2.send(result);
        });

        let folder_move = rx1
            .recv_timeout(Duration::from_secs(10))
            .expect("folder move must not deadlock");
        let child_rename = rx2
            .recv_timeout(Duration::from_secs(10))
            .expect("child rename must not deadlock");

        assert!(
            matches!(folder_move, Ok(MutationOutcome::Moved { .. })),
            "{folder_move:?}"
        );
        match child_rename {
            // Child rename won the race: the folder then moved with the
            // renamed child inside.
            Ok(MutationOutcome::Moved { entry_id, .. }) => {
                assert_eq!(entry_id, ["sub", "y.md"].join(MAIN_SEPARATOR_STR));
                assert!(root.join("moved").join("y.md").is_file());
            }
            // Folder move won the race: the child's source vanished and the
            // re-resolution under the held lane fails typed.
            Err(FilesMutationError::EntryUnavailable { .. }) => {
                assert!(root.join("moved").join("x.md").is_file());
            }
            other => panic!("child rename must succeed or fail typed, got {other:?}"),
        }
        assert!(!root.join("sub").exists());
    }

    #[test]
    fn non_owner_gets_already_open_and_no_filesystem_mutation() {
        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("non-owner"));
        register_with_folder(&state, "editor-2", &root);
        fs::write(root.join("a.md"), "# a\n").unwrap();
        attach_session(&state, "editor-2", &root.join("a.md"));

        // editor-1 tries to rename editor-2's active file.
        assert_eq!(
            rename_move_core(&state, "editor-1", "a.md", None, Some("b.md")),
            Ok(MutationOutcome::AlreadyOpen {
                window: "editor-2".to_owned(),
                display_path: "a.md".to_owned(),
            })
        );
        // No filesystem mutation, no ownership change.
        assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "# a\n");
        assert!(!root.join("b.md").exists());
        let documents = state.lock_documents().unwrap();
        assert_eq!(
            documents.owner_of(&root.join("a.md")),
            Some(&"editor-2".to_owned())
        );
    }

    #[test]
    fn pending_open_or_save_as_on_the_source_makes_move_and_trash_busy() {
        use crate::documents::{DocumentOpKind, DocumentOpPhase, PendingDocumentOp};

        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("pending-source"));
        register_with_folder(&state, "editor-2", &root);
        fs::write(root.join("a.md"), "# a\n").unwrap();
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("sub").join("x.md"), "# x\n").unwrap();

        let insert_op = |window: &str, target: &Path| -> Uuid {
            let id = Uuid::new_v4();
            state
                .lock_documents()
                .unwrap()
                .insert_pending_op(PendingDocumentOp {
                    id,
                    window: window.to_owned(),
                    epoch: 0,
                    target_path: target.to_path_buf(),
                    kind: DocumentOpKind::Open,
                    phase: DocumentOpPhase::Prepared,
                    search_target: None,
                    candidate: None,
                })
                .unwrap();
            id
        };

        // Another window's prepared Open targets the file: move and trash are
        // busy, the file is untouched, and the op is untouched.
        let op_id = insert_op("editor-2", &root.join("a.md"));
        assert_eq!(
            rename_move_core(&state, "editor-1", "a.md", None, Some("b.md")),
            Ok(MutationOutcome::Busy {
                display_path: "a.md".to_owned()
            })
        );
        assert_eq!(
            trash_entry_core(&state, "editor-1", "a.md", None),
            Ok(TrashOutcome::Busy {
                display_path: "a.md".to_owned()
            })
        );
        assert!(root.join("a.md").is_file());
        assert!(!root.join("b.md").exists());

        // The caller's OWN pending op on the source is busy too (its commit
        // would otherwise attach a stale session at a moved path).
        assert_eq!(
            rename_move_core(&state, "editor-2", "a.md", None, Some("b.md")),
            Ok(MutationOutcome::Busy {
                display_path: "a.md".to_owned()
            })
        );

        // Once the reservation resolves, the same move proceeds normally.
        state.lock_documents().unwrap().remove_pending_op(op_id);
        assert!(matches!(
            rename_move_core(&state, "editor-1", "a.md", None, Some("b.md")),
            Ok(MutationOutcome::Moved { .. })
        ));

        // A pending op on a file INSIDE a folder makes folder move/trash
        // busy: an Open prepared mid-flight must not have its target's
        // folder vanish underneath it.
        let inner_op = insert_op("editor-2", &root.join("sub").join("x.md"));
        assert_eq!(
            rename_move_core(&state, "editor-1", "sub", None, Some("renamed")),
            Ok(MutationOutcome::Busy {
                display_path: "sub".to_owned()
            })
        );
        assert_eq!(
            trash_entry_core(&state, "editor-1", "sub", None),
            Ok(TrashOutcome::Busy {
                display_path: "sub".to_owned()
            })
        );
        assert!(root.join("sub").join("x.md").is_file());
        assert!(!root.join("renamed").exists());

        state.lock_documents().unwrap().remove_pending_op(inner_op);
        assert!(matches!(
            rename_move_core(&state, "editor-1", "sub", None, Some("renamed")),
            Ok(MutationOutcome::Moved { .. })
        ));
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_destination_is_a_collision_even_when_pointing_at_the_source() {
        use std::os::unix::fs::symlink;

        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("symlink-dest"));
        fs::write(root.join("a.md"), "# a\n").unwrap();
        symlink(&root.join("a.md"), root.join("link.md")).unwrap();

        // The symlink is a distinct directory entry - replacing it with the
        // moved file would silently destroy the link (no-overwrite stance).
        let err =
            rename_move_core(&state, "main", "a.md", None, Some("link.md")).expect_err("collision");
        assert_eq!(
            err,
            FilesMutationError::Collision {
                entry_id: "link.md".to_owned()
            }
        );
        // Both the source file and the symlink are intact.
        assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "# a\n");
        assert_eq!(
            fs::read_link(root.join("link.md")).unwrap(),
            root.join("a.md"),
            "the destination symlink must never be replaced"
        );
    }

    #[test]
    fn owner_move_preserves_the_same_session_lineage() {
        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("owner-move"));
        fs::create_dir(root.join("sub")).unwrap();
        fs::write(root.join("a.md"), "# a\n").unwrap();
        let session_id = attach_session(&state, "editor-1", &root.join("a.md"));

        let outcome =
            rename_move_core(&state, "editor-1", "a.md", Some("sub"), None).expect("owner move");
        match outcome {
            MutationOutcome::Moved {
                entry_id,
                session_id: Some(moved_session),
                ..
            } => {
                assert_eq!(entry_id, ["sub", "a.md"].join(MAIN_SEPARATOR_STR));
                assert_eq!(moved_session, session_id, "same FileSession lineage");
            }
            other => panic!("expected Moved with session, got {other:?}"),
        }

        let documents = state.lock_documents().unwrap();
        assert_eq!(documents.owner_of(&root.join("a.md")), None);
        assert_eq!(
            documents.owner_of(&root.join("sub").join("a.md")),
            Some(&"editor-1".to_owned())
        );
        let session = documents
            .window(&"editor-1".to_owned())
            .unwrap()
            .active
            .as_ref()
            .unwrap();
        assert_eq!(session.id, session_id);
        assert_eq!(session.canonical_path, root.join("sub").join("a.md"));
    }

    #[test]
    fn active_descendant_folder_is_rejected_for_rename_move_and_trash() {
        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("active-descendant"));
        fs::create_dir_all(root.join("sub").join("inner")).unwrap();
        fs::write(root.join("sub").join("inner").join("deep.md"), "# deep\n").unwrap();
        // The caller's OWN active document lives inside the folder.
        attach_session(
            &state,
            "editor-1",
            &root.join("sub").join("inner").join("deep.md"),
        );

        let err = rename_move_core(&state, "editor-1", "sub", None, Some("renamed"))
            .expect_err("rename rejected");
        assert!(matches!(err, FilesMutationError::ActiveDescendant { .. }));

        // Moving INTO a descendant hits the descendant rule first - the
        // binding validation order (descendant before active-ownership rules).
        let err = rename_move_core(&state, "editor-1", "sub", Some("sub/inner"), None)
            .expect_err("move rejected");
        assert!(matches!(err, FilesMutationError::InvalidMove { .. }));

        // Moving INTO a sibling keeps the active-descendant rejection.
        fs::create_dir(root.join("sibling")).unwrap();
        let err = rename_move_core(&state, "editor-1", "sub", Some("sibling"), None)
            .expect_err("sibling move rejected");
        assert!(matches!(err, FilesMutationError::ActiveDescendant { .. }));

        let err = trash_entry_core(&state, "editor-1", "sub", None).expect_err("trash rejected");
        assert!(matches!(err, FilesMutationError::ActiveDescendant { .. }));

        // Nothing was mutated on the filesystem.
        assert!(root.join("sub").join("inner").join("deep.md").is_file());
        assert!(!root.join("renamed").exists());
        let documents = state.lock_documents().unwrap();
        assert!(documents
            .owner_of(&root.join("sub").join("inner").join("deep.md"))
            .is_some());
    }

    #[test]
    fn exdev_maps_to_the_typed_cross_device_failure() {
        // EXDEV (18) on unix / ERROR_NOT_SAME_DEVICE (17) on Windows is the
        // typed recoverable cross-device failure; no copy+delete fallback
        // exists anywhere in this core.
        let exdev = io::Error::from_raw_os_error(if cfg!(unix) { 18 } else { 17 });
        assert!(matches!(
            map_rename_error(&exdev),
            FilesMutationError::CrossDevice { .. }
        ));

        // A destination that appeared externally between validation and the
        // OS rename maps to Collision on Windows (rename fails with
        // ERROR_FILE_EXISTS / ERROR_ALREADY_EXISTS there); on unix this is
        // the documented TOCTOU stance (§1.6). The unix path below exercises
        // the mapping on EEXIST where the platform exposes it.
        let already_exists = io::Error::from_raw_os_error(if cfg!(unix) { 17 } else { 80 });
        assert!(matches!(
            map_rename_error(&already_exists),
            FilesMutationError::Collision { .. }
        ));

        let other = io::Error::from_raw_os_error(13); // EACCES
        assert!(matches!(
            map_rename_error(&other),
            FilesMutationError::MutationFailed { .. }
        ));
    }

    #[test]
    fn filesystem_success_with_stale_identity_is_recovery_error_without_rollback() {
        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("identity-failure"));
        fs::write(root.join("a.md"), "# a\n").unwrap();
        let session_id = attach_session(&state, "editor-1", &root.join("a.md"));

        // The filesystem move succeeds first (simulate the exact core step)...
        let old = root.join("a.md");
        let new = root.join("moved.md");
        fs::rename(&old, &new).expect("filesystem move");

        // ...then the identity is invalidated before the update step (e.g. a
        // racing lifecycle transition won).
        {
            let mut documents = state.lock_documents().unwrap();
            documents.detach_session(&"editor-1".to_owned());
        }

        let err = post_move_revalidation_under_documents(
            &state,
            "editor-1",
            &old,
            false,
            &new,
            &MovePrevalidation::OwnedByCaller { session_id },
            None,
        )
        .expect_err("identity update must fail closed");
        assert!(matches!(err, FilesMutationError::RecoveryError { .. }));

        // No rollback: the moved entry remains the valid filesystem copy, and
        // no new ownership was fabricated.
        assert!(new.is_file());
        assert!(!old.exists());
        let documents = state.lock_documents().unwrap();
        assert!(documents.owner_of(&new).is_none());
        assert!(documents
            .window(&"editor-1".to_owned())
            .unwrap()
            .active
            .is_none());
    }

    #[test]
    fn poisoned_documents_at_identity_update_is_recovery_error() {
        let state = Arc::new(AppState::new());
        let root = register_with_folder(&state, "editor-1", &test_dir("poison-identity"));
        fs::write(root.join("a.md"), "# a\n").unwrap();
        let session_id = attach_session(&state, "editor-1", &root.join("a.md"));
        let old = root.join("a.md");
        let new = root.join("moved.md");
        fs::rename(&old, &new).expect("filesystem move");

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        let err = post_move_revalidation_under_documents(
            &state,
            "editor-1",
            &old,
            false,
            &new,
            &MovePrevalidation::OwnedByCaller { session_id },
            None,
        )
        .expect_err("poisoned Documents must fail closed");
        assert!(matches!(err, FilesMutationError::RecoveryError { .. }));
        // The filesystem result is still not rolled back.
        assert!(new.is_file());
    }

    #[test]
    fn create_markdown_file_is_no_clobber_and_returns_relative_entry_id() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("create-md"));
        fs::write(root.join("Untitled.md"), "# original\n").unwrap();

        // No-clobber: an existing name is a typed Exists, never overwritten.
        let err = create_markdown_file_core(&state, "main", None, "Untitled.md")
            .expect_err("must not clobber");
        assert_eq!(
            err,
            FilesMutationError::Exists {
                entry_id: "Untitled.md".to_owned()
            }
        );
        assert_eq!(
            fs::read_to_string(root.join("Untitled.md")).unwrap(),
            "# original\n"
        );

        // Success returns the Rust-issued relative entry id.
        let outcome = create_markdown_file_core(&state, "main", Some("sub"), "New.md");
        // sub does not exist yet: destination parent unavailable.
        assert!(matches!(
            outcome,
            Err(FilesMutationError::EntryUnavailable { .. })
        ));
        fs::create_dir(root.join("sub")).unwrap();
        let outcome =
            create_markdown_file_core(&state, "main", Some("sub"), "New.md").expect("create");
        assert_eq!(
            outcome,
            CreateOutcome::Created {
                entry_id: ["sub", "New.md"].join(MAIN_SEPARATOR_STR)
            }
        );
        assert!(root.join("sub").join("New.md").is_file());

        // A non-Markdown name is rejected up front.
        assert!(matches!(
            create_markdown_file_core(&state, "main", None, "notes.txt"),
            Err(FilesMutationError::InvalidName { .. })
        ));
    }

    #[test]
    fn create_folder_is_no_clobber_and_returns_relative_entry_id() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("create-dir"));
        fs::create_dir(root.join("existing")).unwrap();

        assert_eq!(
            create_folder_core(&state, "main", None, "existing"),
            Err(FilesMutationError::Exists {
                entry_id: "existing".to_owned()
            })
        );
        assert_eq!(
            create_folder_core(&state, "main", None, "fresh"),
            Ok(CreateOutcome::Created {
                entry_id: "fresh".to_owned()
            })
        );
        assert!(root.join("fresh").is_dir());
    }

    #[test]
    fn trash_active_file_without_protection_attestation_is_rejected() {
        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("trash-protect"));
        fs::write(root.join("a.md"), "# a\n").unwrap();
        let session_id = attach_session(&state, "editor-1", &root.join("a.md"));

        // No attestation and a wrong-session attestation are both rejected
        // with no filesystem mutation (the controller runs the
        // quiet-protection gate and retries only after it passed).
        for bad in [None, Some(Uuid::new_v4())] {
            let err = trash_entry_core(&state, "editor-1", "a.md", bad)
                .expect_err("protection gate must be required");
            assert!(matches!(err, FilesMutationError::ProtectionRequired { .. }));
        }
        assert!(root.join("a.md").is_file());
        let documents = state.lock_documents().unwrap();
        assert_eq!(
            documents.owner_of(&root.join("a.md")),
            Some(&"editor-1".to_owned())
        );
        assert_eq!(
            documents
                .window(&"editor-1".to_owned())
                .unwrap()
                .active
                .as_ref()
                .unwrap()
                .id,
            session_id
        );
    }

    #[test]
    fn trash_failure_leaves_identity_unchanged() {
        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("trash-fail"));
        fs::write(root.join("a.md"), "# a\n").unwrap();
        let session_id = attach_session(&state, "editor-1", &root.join("a.md"));

        // The system-Trash mutation itself fails after every validation
        // passed (injected through the internal seam; the production path is
        // the real `trash` crate exercised by the other trash tests).
        let failing_delete = |path: &Path| {
            assert!(path.ends_with("a.md"));
            Err(FilesMutationError::mutation_failed(
                "simulated system-trash failure",
            ))
        };
        let err =
            trash_entry_core_with(&state, "editor-1", "a.md", Some(session_id), failing_delete)
                .expect_err("trash must fail");
        assert!(matches!(err, FilesMutationError::MutationFailed { .. }));

        // Identity and editor state are unchanged.
        assert!(root.join("a.md").is_file());
        let documents = state.lock_documents().unwrap();
        assert_eq!(
            documents.owner_of(&root.join("a.md")),
            Some(&"editor-1".to_owned())
        );
        assert_eq!(
            documents
                .window(&"editor-1".to_owned())
                .unwrap()
                .active
                .as_ref()
                .unwrap()
                .id,
            session_id
        );
    }

    #[test]
    fn trash_success_with_cleanup_failure_is_recovery_error_and_never_restores() {
        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("trash-cleanup-fail"));
        fs::write(root.join("a.md"), "# a\n").unwrap();
        let session_id = attach_session(&state, "editor-1", &root.join("a.md"));

        // Filesystem trash succeeded (entry gone); before the cleanup step a
        // racing transition replaced the window's active session.
        fs::remove_file(root.join("a.md")).expect("simulate the trashed entry");
        {
            let mut documents = state.lock_documents().unwrap();
            documents.detach_session(&"editor-1".to_owned());
        }

        let err = trash_cleanup_identity_under_documents(
            &state,
            "editor-1",
            &root.join("a.md"),
            session_id,
        )
        .expect_err("cleanup must fail closed");
        assert!(matches!(err, FilesMutationError::RecoveryError { .. }));

        // No ownership was fabricated for the trashed path.
        let documents = state.lock_documents().unwrap();
        assert!(documents.owner_of(&root.join("a.md")).is_none());
    }

    #[test]
    fn active_file_trash_outcomes_differ_for_main_and_editor_windows() {
        // NOTE: uses the REAL system-Trash mutation (trash crate 5.x); on
        // Linux CI that is the freedesktop home-Trash implementation which
        // needs a writable $HOME.
        let shared = test_dir("trash-outcomes");
        fs::create_dir_all(shared.join("ws")).unwrap();
        fs::create_dir_all(shared.join("ext")).unwrap();
        let state = AppState::new();
        let main_root = register_with_folder(&state, "main", &shared.join("ws"));
        fs::write(main_root.join("home.md"), "# home\n").unwrap();
        let main_session = attach_session(&state, "main", &main_root.join("home.md"));

        let editor_root = register_with_folder(&state, "editor-1", &shared.join("ext"));
        fs::write(editor_root.join("doc.md"), "# doc\n").unwrap();
        let editor_session = attach_session(&state, "editor-1", &editor_root.join("doc.md"));

        // main: owner + protection passed -> trashed with EnterUntitled
        // follow-up, identity cleared with clear-active semantics.
        assert_eq!(
            trash_entry_core(&state, "main", "home.md", Some(main_session)).expect("trash"),
            TrashOutcome::Trashed {
                follow_up: Some(TrashFollowUp::EnterUntitled)
            }
        );
        {
            let documents = state.lock_documents().unwrap();
            assert!(documents.owner_of(&main_root.join("home.md")).is_none());
            let window = documents.window(&"main".to_owned()).unwrap();
            assert!(window.active.is_none());
            assert_eq!(window.epoch, 1, "identity commit advances the epoch");
            // FolderContext is kept: main stays the Workspace Home.
            assert!(window.folder.is_some());
        }

        // editor-*: owner + protection passed -> trashed with the typed
        // DestroyWindow follow-up; no secondary Untitled is produced here.
        assert_eq!(
            trash_entry_core(&state, "editor-1", "doc.md", Some(editor_session)).expect("trash"),
            TrashOutcome::Trashed {
                follow_up: Some(TrashFollowUp::DestroyWindow)
            }
        );
        {
            let documents = state.lock_documents().unwrap();
            assert!(documents.owner_of(&editor_root.join("doc.md")).is_none());
            assert!(documents
                .window(&"editor-1".to_owned())
                .unwrap()
                .active
                .is_none());
        }
    }

    #[test]
    fn unopened_entry_trash_has_no_follow_up_and_touches_no_documents_identity() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("trash-plain"));
        fs::write(root.join("loose.md"), "# loose\n").unwrap();
        fs::create_dir(root.join("loose-folder")).unwrap();
        fs::write(root.join("loose-folder").join("nested.md"), "# nested\n").unwrap();

        // Both an unopened file and an unopened folder (no active
        // descendants) trash with no follow-up and no identity change.
        // NOTE: these exercise the REAL system-Trash mutation (trash crate
        // 5.x); on Linux CI that is the freedesktop home-Trash implementation
        // which needs a writable $HOME.
        assert_eq!(
            trash_entry_core(&state, "main", "loose.md", None).expect("trash"),
            TrashOutcome::Trashed { follow_up: None }
        );
        assert_eq!(
            trash_entry_core(&state, "main", "loose-folder", None).expect("trash folder"),
            TrashOutcome::Trashed { follow_up: None }
        );
        assert!(!root.join("loose.md").exists());
        assert!(!root.join("loose-folder").exists());
        let documents = state.lock_documents().unwrap();
        assert!(documents.path_owners.is_empty());
    }

    #[test]
    fn non_owner_trash_gets_already_open_without_filesystem_mutation() {
        let state = AppState::new();
        let root = register_with_folder(&state, "editor-1", &test_dir("trash-non-owner"));
        register_with_folder(&state, "editor-2", &root);
        fs::write(root.join("a.md"), "# a\n").unwrap();
        let owner_session = attach_session(&state, "editor-2", &root.join("a.md"));

        assert_eq!(
            trash_entry_core(&state, "editor-1", "a.md", None),
            Ok(TrashOutcome::AlreadyOpen {
                window: "editor-2".to_owned(),
                display_path: "a.md".to_owned(),
            })
        );
        // No filesystem mutation AND no identity change for the owner.
        assert!(root.join("a.md").is_file());
        let documents = state.lock_documents().unwrap();
        assert_eq!(
            documents.owner_of(&root.join("a.md")),
            Some(&"editor-2".to_owned())
        );
        assert_eq!(
            documents
                .window(&"editor-2".to_owned())
                .unwrap()
                .active
                .as_ref()
                .unwrap()
                .id,
            owner_session
        );
    }

    #[test]
    fn reveal_resolves_only_and_touches_no_identity() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("reveal"));
        fs::write(root.join("a.md"), "# a\n").unwrap();
        fs::create_dir(root.join("sub")).unwrap();

        let resolved = reveal_entry_core(&state, "main", "a.md").expect("resolve");
        assert_eq!(resolved, root.join("a.md"));
        let resolved = reveal_entry_core(&state, "main", "sub").expect("resolve folder");
        assert_eq!(resolved, root.join("sub"));

        // Invalid / escaping ids are rejected; the resolved path is a
        // Rust-side value only - the reveal side effect runs in the command
        // layer through the opener plugin.
        assert!(matches!(
            reveal_entry_core(&state, "main", "../escape.md"),
            Err(FilesMutationError::EntryUnavailable { .. })
        ));
        let epoch_before = state
            .lock_documents()
            .unwrap()
            .window(&"main".to_owned())
            .unwrap()
            .epoch;
        let _ = reveal_entry_core(&state, "main", "a.md").unwrap();
        assert_eq!(
            state
                .lock_documents()
                .unwrap()
                .window(&"main".to_owned())
                .unwrap()
                .epoch,
            epoch_before,
            "reveal never advances identity state"
        );
    }

    #[test]
    fn malformed_names_entries_and_missing_context_fail_typed() {
        let state = AppState::new();
        let _root = register_with_folder(&state, "main", &test_dir("typed-failures"));

        for bad_name in ["", "..", "a/b.md", "/abs.md", "."] {
            assert!(
                matches!(
                    rename_move_core(&state, "main", "a.md", None, Some(bad_name)),
                    Err(FilesMutationError::InvalidName { .. })
                ),
                "basename {bad_name:?} must be invalid"
            );
        }
        for bad_entry in ["", "..", "missing.md", "sub/../a.md"] {
            assert!(
                matches!(
                    rename_move_core(&state, "main", bad_entry, None, Some("b.md")),
                    Err(FilesMutationError::EntryUnavailable { .. })
                ),
                "entry {bad_entry:?} must be unavailable"
            );
        }
        // No FolderContext.
        register(&state, "editor-9");
        assert_eq!(
            rename_move_core(&state, "editor-9", "a.md", None, Some("b.md")),
            Err(FilesMutationError::NoFolderContext)
        );
        // Unregistered caller fails closed.
        assert!(matches!(
            rename_move_core(&state, "editor-99", "a.md", None, Some("b.md")),
            Err(FilesMutationError::RecoveryError { .. })
        ));
    }
    #[test]
    fn rename_hard_link_destination_is_collision() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("hard-link-collision"));
        let src_file = root.join("a.md");
        let dst_file = root.join("b.md");
        fs::write(&src_file, "# original\n").unwrap();
        // Create an existing hard link to the source file at the destination path.
        fs::hard_link(&src_file, &dst_file).unwrap();

        // Renaming a.md -> b.md must be a Collision (never case-only/self-identity).
        let err = rename_move_core(&state, "main", "a.md", None, Some("b.md"))
            .expect_err("hard link destination must be collision");
        assert_eq!(
            err,
            FilesMutationError::Collision {
                entry_id: "b.md".to_owned()
            }
        );
        // Neither file was deleted or overwritten.
        assert!(src_file.exists());
        assert!(dst_file.exists());
        assert_eq!(fs::read_to_string(&src_file).unwrap(), "# original\n");
        assert_eq!(fs::read_to_string(&dst_file).unwrap(), "# original\n");
    }

    #[test]
    fn post_move_revalidation_unowned_fails_closed_when_raced() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("unowned-race"));
        register(&state, "editor-2");
        let src = root.join("a.md");
        let dst = root.join("b.md");
        fs::write(&src, "# a\n").unwrap();

        // Race an owner on new_canonical before post_move_revalidation:
        {
            let mut docs = state.lock_documents().unwrap();
            docs.path_owners.insert(dst.clone(), "editor-2".to_owned());
        }
        let err = post_move_revalidation_under_documents(
            &state,
            "main",
            &src,
            false,
            &dst,
            &MovePrevalidation::NotOwned,
            None,
        )
        .expect_err("post-move revalidation must fail when new path is owned");
        assert!(matches!(err, FilesMutationError::RecoveryError { .. }));
    }

    #[test]
    fn post_move_revalidation_folder_fails_closed_when_active_descendant_raced() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("folder-race"));
        register(&state, "editor-2");
        let src = root.join("sub");
        let dst = root.join("renamed");
        fs::create_dir_all(&src).unwrap();

        // Race an active document into the renamed subtree before post-move revalidation:
        let inside_dst = dst.join("doc.md");
        {
            let mut docs = state.lock_documents().unwrap();
            docs.path_owners.insert(inside_dst, "editor-2".to_owned());
        }
        let err = post_move_revalidation_under_documents(
            &state,
            "main",
            &src,
            true,
            &dst,
            &MovePrevalidation::NotOwned,
            None,
        )
        .expect_err("post-move revalidation must fail when active descendant raced in folder");
        assert!(matches!(err, FilesMutationError::RecoveryError { .. }));
    }
    #[test]
    fn post_move_revalidation_fails_closed_when_same_caller_pending_op_on_target() {
        use crate::documents::{DocumentOpKind, DocumentOpPhase, PendingDocumentOp};

        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("same-caller-pending-race"));
        let src = root.join("a.md");
        let dst = root.join("b.md");
        fs::write(&src, "# a\n").unwrap();
        let session_id = attach_session(&state, "main", &src);

        // Same-caller pending op targeting dst:
        {
            let mut docs = state.lock_documents().unwrap();
            let op = PendingDocumentOp {
                id: Uuid::new_v4(),
                window: "main".to_owned(),
                epoch: 0,
                target_path: dst.clone(),
                kind: DocumentOpKind::SaveAs,
                phase: DocumentOpPhase::Reserved,
                search_target: None,
                candidate: None,
            };
            docs.insert_pending_op(op).unwrap();
        }

        let err = post_move_revalidation_under_documents(
            &state,
            "main",
            &src,
            false,
            &dst,
            &MovePrevalidation::OwnedByCaller { session_id },
            None,
        )
        .expect_err("post-move revalidation must fail when same caller has pending op on target");
        assert!(matches!(err, FilesMutationError::RecoveryError { .. }));
    }

    #[test]
    fn trash_with_expected_session_fails_when_unowned() {
        let state = AppState::new();
        let root = register_with_folder(&state, "main", &test_dir("trash-expected-unowned"));
        let file = root.join("unowned.md");
        fs::write(&file, "# unowned\n").unwrap();

        let arbitrary_session = Uuid::new_v4();
        let err = trash_entry_core(&state, "main", "unowned.md", Some(arbitrary_session))
            .expect_err("trash with expected session on unowned file must fail");
        assert!(matches!(err, FilesMutationError::ProtectionRequired { .. }));
        // Entry was NOT deleted from filesystem!
        assert!(file.exists());
    }

    #[cfg(unix)]
    #[test]
    fn create_at_root_fails_when_root_replaced_with_symlink_while_lane_held() {
        use std::os::unix::fs::symlink;

        let state = Arc::new(AppState::new());
        let parent = test_dir("root-symlink-race");
        let root_dir = parent.join("root");
        let target_dir = parent.join("target");
        fs::create_dir_all(&root_dir).unwrap();
        fs::create_dir_all(&target_dir).unwrap();

        let canonical_root = register_with_folder(&state, "main", &root_dir);

        // Hold the root lane in the test thread.
        let root_guard = state.path_lanes().acquire(&canonical_root);
        let root_lock = root_guard.lock();

        let state_clone = Arc::clone(&state);
        let handle = thread::spawn(move || {
            create_markdown_file_core(&state_clone, "main", None, "escaped.md")
        });

        // Sleep briefly to ensure child thread is waiting on root_lock.
        thread::sleep(Duration::from_millis(50));

        // Replace root_dir with a symlink to target_dir.
        fs::remove_dir(&root_dir).unwrap();
        symlink(&target_dir, &root_dir).unwrap();

        // Release the lane lock so the create thread can proceed.
        drop(root_lock);

        let result = handle.join().expect("join");
        assert!(
            matches!(result, Err(FilesMutationError::EntryUnavailable { .. })),
            "create through symlinked root must be rejected, got: {result:?}"
        );
        // Nothing was created in target_dir!
        assert!(!target_dir.join("escaped.md").exists());
    }

    #[test]
    fn outcomes_and_errors_serialize_with_stable_kinds() {
        assert_eq!(
            serde_json::to_string(&MutationOutcome::Unchanged {
                entry_id: "a.md".to_owned()
            })
            .unwrap(),
            r#"{"kind":"unchanged","entryId":"a.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&MutationOutcome::Moved {
                entry_id: "sub/b.md".to_owned(),
                session_id: None,
                image_base_changed: false,
                image_edits: Vec::new(),
            })
            .unwrap(),
            r#"{"kind":"moved","entryId":"sub/b.md","sessionId":null}"#
        );
        assert_eq!(
            serde_json::to_string(&MutationOutcome::AlreadyOpen {
                window: "editor-2".to_owned(),
                display_path: "a.md".to_owned(),
            })
            .unwrap(),
            r#"{"kind":"already-open","window":"editor-2","displayPath":"a.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&MutationOutcome::Busy {
                display_path: "a.md".to_owned(),
            })
            .unwrap(),
            r#"{"kind":"busy","displayPath":"a.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&TrashOutcome::Busy {
                display_path: "sub".to_owned(),
            })
            .unwrap(),
            r#"{"kind":"busy","displayPath":"sub"}"#
        );
        assert_eq!(
            serde_json::to_string(&TrashOutcome::Trashed {
                follow_up: Some(TrashFollowUp::EnterUntitled)
            })
            .unwrap(),
            r#"{"kind":"trashed","followUp":"enter-untitled"}"#
        );
        assert_eq!(
            serde_json::to_string(&TrashOutcome::Trashed { follow_up: None }).unwrap(),
            r#"{"kind":"trashed","followUp":null}"#
        );
        assert_eq!(
            serde_json::to_string(&CreateOutcome::Created {
                entry_id: "New.md".to_owned()
            })
            .unwrap(),
            r#"{"kind":"created","entryId":"New.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&FilesMutationError::NoFolderContext).unwrap(),
            r#"{"kind":"no-folder-context"}"#
        );
        assert_eq!(
            serde_json::to_string(&FilesMutationError::Collision {
                entry_id: "b.md".to_owned()
            })
            .unwrap(),
            r#"{"kind":"collision","entryId":"b.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&FilesMutationError::CrossDevice {
                message: "exdev".to_owned()
            })
            .unwrap(),
            r#"{"kind":"cross-device","message":"exdev"}"#
        );
        assert_eq!(
            serde_json::to_string(&FilesMutationError::ProtectionRequired {
                message: "gate".to_owned()
            })
            .unwrap(),
            r#"{"kind":"protection-required","message":"gate"}"#
        );
        assert_eq!(
            serde_json::to_string(&FilesMutationError::ActiveDescendant {
                message: "active".to_owned()
            })
            .unwrap(),
            r#"{"kind":"active-descendant","message":"active"}"#
        );
    }
}
