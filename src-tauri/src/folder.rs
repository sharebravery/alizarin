// R6A folder navigation core (R6_FOLDER_SIDEBAR.md §3-6, §10).
//
// This module implements the Rust side of the R6A slice: per-window
// `FolderContext`, native Open Folder, lazy immediate-children listing and
// `prepareOpenFolderEntry` delegation into the existing Open preparation
// authority.
//
// Authority rules (binding):
// - `FolderContext` is navigation context only. It never owns files, never
//   replaces `path_owners` and stores no Markdown. Changing a window's
//   folder never changes its active `FileSession`, dirty state or epoch.
// - The renderer never supplies an absolute writable path. An entry id is a
//   relative navigation identifier under the caller's canonical root; every
//   filesystem action re-resolves and re-validates it at action time.
// - Symlink policy is conservative (R6_FOLDER_SIDEBAR.md §5): no symlink
//   component in the tree is traversed or listed; symlink entries are never
//   selectable folder-navigation documents; `..`, malformed ids, escaped
//   paths and canonical targets outside the root are rejected.
// - `prepareOpenFolderEntry` delegates to `open_prepare_core`, the exact
//   same Open preparation authority as native Open, so owner/pending
//   validation, the single-handle baseline read, reservation cleanup and
//   all `prepared` / `already-open` / `busy` / `read-failed` semantics are
//   shared and never duplicated (R6_FOLDER_SIDEBAR.md §6).
// - The stored canonical root itself is re-validated before every
//   listing/prepare action (`validate_stored_root`), so an external process
//   that renames or replaces the root path with a symlink after Open Folder
//   can never make navigation follow it outside the original context.
//
// No watcher, polling, rename/delete/create, workspace, generic filesystem
// API or new dependency is introduced (IMPLEMENTATION_PLAN.md §8).

use std::cmp::Ordering;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::MutexGuard;

use serde::Serialize;

use crate::documents::{FolderContext, WindowLabel};
use crate::files::canonicalize_existing;
use crate::open::{open_prepare_core, OpenDocumentError, OpenDocumentResult};
use crate::quit::WindowInstanceId;
use crate::state::AppState;

/// One immediate folder child (R6_FOLDER_SIDEBAR.md §4).
///
/// `id` is a relative navigation identifier under the caller's canonical
/// FolderContext root (e.g. `docs/a.md`). It is NOT file authority: Rust
/// re-resolves and re-validates it for every listing/prepare action. `name`
/// is the display file name; `kind` is `folder` or `file`. Only directories
/// and `.md` / `.markdown` regular files are ever listed; symlinks and other
/// file types are never exposed.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderChild {
    pub id: String,
    pub name: String,
    pub kind: FolderChildKind,
}

/// Whether a [`FolderChild`] is a folder or a Markdown document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FolderChildKind {
    Folder,
    File,
}

/// Typed outcome of `open_folder` (R6_FOLDER_SIDEBAR.md §10).
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum OpenFolderResult {
    /// The native folder picker was dismissed. No window state changed.
    Canceled,
    /// The caller window's `FolderContext` was set (or replaced) and the
    /// immediate children of the canonical root are returned.
    Opened {
        display_name: String,
        children: Vec<FolderChild>,
    },
}

/// Typed outcome of `list_folder_children`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum ListFolderChildrenResult {
    Children { children: Vec<FolderChild> },
}

/// Stable semantic errors of the folder core.
///
/// `message` fields are Rust/OS diagnostics for logs only - never renderer
/// user copy (DOCUMENT_LIFECYCLE.md §13). Folder errors never enter document
/// `recovery-error` on the renderer side unless authoritative document state
/// is actually unsafe; these kinds are the folder surface's typed failures.
#[allow(dead_code)]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum OpenFolderError {
    /// The selected path could not be canonicalized, is not a directory or
    /// could not be listed. Nothing changed.
    ReadFailed { message: String },
    /// Authoritative document state cannot be trusted (poisoned `Documents`
    /// lock or unregistered caller). Fail closed; never silently recover.
    RecoveryError { message: String },
}

#[allow(dead_code)]
impl OpenFolderError {
    fn read_failed(message: impl Into<String>) -> Self {
        OpenFolderError::ReadFailed {
            message: message.into(),
        }
    }

    pub(crate) fn read_failed_message(message: impl Into<String>) -> Self {
        OpenFolderError::ReadFailed {
            message: message.into(),
        }
    }

    fn recovery_error(message: impl Into<String>) -> Self {
        OpenFolderError::RecoveryError {
            message: message.into(),
        }
    }
}

/// Stable semantic errors of `list_folder_children`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum ListFolderChildrenError {
    /// The caller window has no `FolderContext` (never opened a folder).
    NoFolderContext,
    /// The parent entry id is malformed, unsafe, missing, a symlink, outside
    /// the root or not a directory. Nothing changed.
    EntryUnavailable { message: String },
    /// The resolved directory exists but could not be read.
    ReadFailed { message: String },
    /// Authoritative document state cannot be trusted (poisoned `Documents`
    /// lock or unregistered caller). Fail closed; never silently recover.
    RecoveryError { message: String },
}

impl ListFolderChildrenError {
    fn entry_unavailable(message: impl Into<String>) -> Self {
        ListFolderChildrenError::EntryUnavailable {
            message: message.into(),
        }
    }

    fn read_failed(message: impl Into<String>) -> Self {
        ListFolderChildrenError::ReadFailed {
            message: message.into(),
        }
    }

    fn recovery_error(message: impl Into<String>) -> Self {
        ListFolderChildrenError::RecoveryError {
            message: message.into(),
        }
    }
}

/// Typed snapshot of the caller window's folder/active-file presentation
/// (R6B).
///
/// This is a pure read of authoritative state - no filesystem work, no
/// re-validation and no mutation. `None` means the window has no
/// `FolderContext`. `Ready` carries the renderer-facing display name plus the
/// active document's relative entry id when its canonical path is inside the
/// canonical folder root (`None` otherwise). The relative entry id is a
/// navigation identifier, never a path: absolute paths are never exposed to
/// the renderer, and no new file authority is created (R6_FOLDER_SIDEBAR.md
/// §3-4).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum FolderSnapshot {
    /// The caller window has no `FolderContext`.
    None,
    /// The caller window has a `FolderContext`; `active_entry_id` is the
    /// active document's relative entry id when it is inside the folder root.
    Ready {
        display_name: String,
        active_entry_id: Option<String>,
    },
}

/// Stable semantic errors of `folder_snapshot`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum FolderSnapshotError {
    /// Authoritative document state cannot be trusted (poisoned `Documents`
    /// lock or unregistered caller). Fail closed; never silently recover.
    RecoveryError { message: String },
}

impl FolderSnapshotError {
    fn recovery_error(message: impl Into<String>) -> Self {
        FolderSnapshotError::RecoveryError {
            message: message.into(),
        }
    }
}

/// Stable semantic errors of `prepare_open_folder_entry`.
///
/// The `prepared` / `already-open` / `busy` / `read-failed` / `superseded`
/// semantics are exactly the existing Open core's (the delegate), plus the
/// folder-specific `no-folder-context` and `entry-unavailable` kinds.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum PrepareFolderEntryError {
    /// The caller window has no `FolderContext`.
    NoFolderContext,
    /// The entry id is malformed/unsafe, missing, a symlink, outside the
    /// root, not a regular file or not a Markdown file. Nothing changed.
    EntryUnavailable { message: String },
    /// Delegated Open prepare failed to read the resolved canonical file.
    ReadFailed { message: String },
    /// The caller's Open op became stale between prepare steps.
    Superseded { op_id: String },
    /// The final canonical target became actively owned by another window.
    AlreadyOpen {
        window: WindowLabel,
        display_path: String,
    },
    /// Authoritative document state cannot be trusted (poisoned `Documents`
    /// lock or unregistered caller). Fail closed; never silently recover.
    RecoveryError { message: String },
}

impl PrepareFolderEntryError {
    fn entry_unavailable(message: impl Into<String>) -> Self {
        PrepareFolderEntryError::EntryUnavailable {
            message: message.into(),
        }
    }

    fn read_failed(message: impl Into<String>) -> Self {
        PrepareFolderEntryError::ReadFailed {
            message: message.into(),
        }
    }

    fn recovery_error(message: impl Into<String>) -> Self {
        PrepareFolderEntryError::RecoveryError {
            message: message.into(),
        }
    }
}

/// Open Folder flow: the command layer resolves the native folder picker and
/// a canceled picker must not reach any state mutation.
///
/// `picked` is the picker's resolved selection (`None` = canceled). This
/// seam keeps the cancel contract testable without a Tauri runtime: cancel
/// returns `Canceled` and touches no state, no lane and no file.
#[allow(dead_code)]
pub fn open_folder_flow(
    state: &AppState,
    caller: &str,
    picked: Option<PathBuf>,
) -> Result<OpenFolderResult, OpenFolderError> {
    let Some(selected) = picked else {
        return Ok(OpenFolderResult::Canceled);
    };
    open_folder_core(state, caller, &selected)
}

/// Set (or replace) the caller window's `FolderContext` for a picker-selected
/// directory and return its immediate children.
///
/// The selected directory is canonicalized into the authoritative canonical
/// root; `Documents` is held only for the short synchronous field update and
/// never across filesystem work (FILE_SAFETY.md §7-8). Only the caller
/// window's `folder` field changes - other windows and the caller's active
/// document are untouched.
#[allow(dead_code)]
pub fn open_folder_core(
    state: &AppState,
    caller: &str,
    selected: &Path,
) -> Result<OpenFolderResult, OpenFolderError> {
    let canonical_root = canonicalize_existing(selected)
        .map_err(|err| OpenFolderError::read_failed(err.to_string()))?;
    if !is_directory(&canonical_root) {
        return Err(OpenFolderError::read_failed(format!(
            "selected path is not a directory: {}",
            canonical_root.display()
        )));
    }

    let children = list_children_under(&canonical_root, &canonical_root)
        .map_err(|err| OpenFolderError::read_failed(err))?;
    let display_name = display_name(&canonical_root);

    let context = FolderContext {
        canonical_root,
        display_name: display_name.clone(),
    };
    {
        let mut documents = lock_documents(state)?;
        let window = documents
            .window_mut(&caller.to_owned())
            .ok_or_else(|| OpenFolderError::recovery_error("caller window is not registered"))?;
        window.folder = Some(context);
        window.folder_revision += 1;
    }

    Ok(OpenFolderResult::Opened {
        display_name,
        children,
    })
}

/// The caller's folder at admission, ready to list without holding app state.
pub(crate) struct FolderListing {
    root: PathBuf,
}

impl FolderListing {
    pub(crate) fn admit(
        state: &AppState,
        caller: &WindowInstanceId,
    ) -> Result<Self, ListFolderChildrenError> {
        let root = current_root(state, &caller.label)?;
        // The main label can be reused. Check the monotonic birth generation
        // after cloning the root so a late call cannot use a replacement's root.
        if caller
            .generation
            .is_some_and(|generation| state.coordinator().generation() != generation)
        {
            return Err(ListFolderChildrenError::NoFolderContext);
        }
        Ok(Self { root })
    }

    /// Re-validate the stored root and optional relative parent before listing
    /// immediate children. These filesystem operations can block.
    pub(crate) fn list(
        self,
        parent_entry_id: Option<&str>,
    ) -> Result<ListFolderChildrenResult, ListFolderChildrenError> {
        let Self { root } = self;
        validate_stored_root(&root).map_err(ListFolderChildrenError::entry_unavailable)?;
        let directory = match parent_entry_id {
            None => root.clone(),
            Some(entry_id) => resolve_directory(&root, entry_id)?,
        };
        let children =
            list_children_under(&root, &directory).map_err(ListFolderChildrenError::read_failed)?;
        Ok(ListFolderChildrenResult::Children { children })
    }
}

/// Compute the caller window's folder/active-file presentation snapshot.
///
/// Pure state read: no filesystem access, no stored-root re-validation and no
/// mutation. The active entry id is derived from the authoritative
/// `FolderContext.canonical_root` plus the active `FileSession.canonical_path`
/// (R6_FOLDER_SIDEBAR.md §3) - never from renderer-supplied display paths or
/// file names. A document outside the folder root yields `None`; a window
/// without a folder yields `FolderSnapshot::None`.
pub fn folder_snapshot_core(
    state: &AppState,
    caller: &str,
) -> Result<FolderSnapshot, FolderSnapshotError> {
    let documents = lock_documents(state)?;
    let window = documents
        .window(&caller.to_owned())
        .ok_or_else(|| FolderSnapshotError::recovery_error("caller window is not registered"))?;
    let Some(folder) = window.folder.as_ref() else {
        return Ok(FolderSnapshot::None);
    };
    let active_entry_id = window
        .active
        .as_ref()
        .and_then(|session| relative_id_if_inside(&folder.canonical_root, &session.canonical_path));
    Ok(FolderSnapshot::Ready {
        display_name: folder.display_name.clone(),
        active_entry_id,
    })
}

/// Prepare an Open identity transition for a folder entry by delegating into
/// the existing Open preparation core (R6_FOLDER_SIDEBAR.md §6).
///
/// The entry id is re-resolved against the caller's canonical root and
/// re-validated at action time: relative id only, no symlink component,
/// canonical target contained in the root, existing regular `.md` /
/// `.markdown` file. The resolved canonical path is then handed to
/// `open_prepare_core` - the exact same authority native Open uses - so the
/// renderer can never supply a writable path and every existing
/// owner/reservation/single-read-baseline rule applies unchanged.
pub fn prepare_folder_entry_core(
    state: &AppState,
    caller: &str,
    entry_id: &str,
) -> Result<OpenDocumentResult, PrepareFolderEntryError> {
    let root = current_root(state, caller)?;
    validate_stored_root(&root).map_err(PrepareFolderEntryError::entry_unavailable)?;
    let (resolved, meta) =
        resolve_entry(&root, entry_id).map_err(PrepareFolderEntryError::entry_unavailable)?;

    if !meta.file_type().is_file() {
        return Err(PrepareFolderEntryError::entry_unavailable(format!(
            "entry is not a regular file: {}",
            resolved.display()
        )));
    }
    if !is_markdown_file(&resolved) {
        return Err(PrepareFolderEntryError::entry_unavailable(format!(
            "entry is not a .md / .markdown file: {}",
            resolved.display()
        )));
    }

    // Belt-and-braces containment/canonical identity re-check at action time
    // (R6_FOLDER_SIDEBAR.md §5): the canonical target must stay inside the
    // canonical root.
    let canonical = canonicalize_existing(&resolved)
        .map_err(|err| PrepareFolderEntryError::entry_unavailable(err.to_string()))?;
    if !contains(&root, &canonical) {
        return Err(PrepareFolderEntryError::entry_unavailable(format!(
            "entry escapes the folder root: {}",
            canonical.display()
        )));
    }
    let canonical_meta = fs::symlink_metadata(&canonical)
        .map_err(|err| PrepareFolderEntryError::entry_unavailable(err.to_string()))?;
    if canonical_meta.file_type().is_symlink() || !canonical_meta.file_type().is_file() {
        return Err(PrepareFolderEntryError::entry_unavailable(format!(
            "resolved entry is not a regular file: {}",
            canonical.display()
        )));
    }

    // Delegate to the existing Open preparation authority. A canceled result
    // is impossible here (no dialog); it would mean an internal contract
    // break, so it fails closed rather than being surfaced as user data.
    open_prepare_core(state, caller, &canonical)
        .map_err(map_open_error)
        .and_then(|result| match result {
            OpenDocumentResult::Canceled => Err(PrepareFolderEntryError::recovery_error(
                "folder entry prepare returned canceled without a dialog",
            )),
            prepared_or_operational => Ok(prepared_or_operational),
        })
}

/// Map the delegated Open core's errors into the folder-entry error surface.
fn map_open_error(err: OpenDocumentError) -> PrepareFolderEntryError {
    match err {
        OpenDocumentError::Superseded { op_id } => PrepareFolderEntryError::Superseded { op_id },
        OpenDocumentError::AlreadyOpen {
            window,
            display_path,
        } => PrepareFolderEntryError::AlreadyOpen {
            window,
            display_path,
        },
        OpenDocumentError::ReadFailed { message } => PrepareFolderEntryError::read_failed(message),
        OpenDocumentError::RecoveryError { message } => {
            PrepareFolderEntryError::recovery_error(message)
        }
        OpenDocumentError::Quitting { message } => {
            PrepareFolderEntryError::entry_unavailable(message)
        }
    }
}

/// Clone the caller window's canonical folder root, or fail with
/// `NoFolderContext` / `RecoveryError`.
fn current_root(state: &AppState, caller: &str) -> Result<PathBuf, FolderRootError> {
    let documents = lock_documents(state)?;
    let window = documents
        .window(&caller.to_owned())
        .ok_or_else(|| FolderRootError::Recovery("caller window is not registered"))?;
    window
        .folder
        .as_ref()
        .map(|folder| folder.canonical_root.clone())
        .ok_or(FolderRootError::NoFolderContext)
}

/// Shared stored-root validation (R6A review fix).
///
/// Every folder filesystem action re-validates the stored canonical root
/// BEFORE touching the filesystem. The path must still resolve to the same
/// real (non-symlink) directory it was opened as:
///
/// 1. `symlink_metadata(root)` succeeds;
/// 2. the root is a real directory and is not itself a symlink;
/// 3. `canonicalize_existing(root)` still equals the stored canonical root.
///
/// A stale/missing/replaced root is a folder-surface failure only: document
/// identity, `FileSession` and `path_owners` are never touched, and the
/// caller's `FolderContext` stays as opened. This is the same conservative
/// policy as `resolve_entry` (R6_FOLDER_SIDEBAR.md §4-5), extended to the
/// FolderContext root that the entry-id component walk cannot see.
pub(crate) fn validate_stored_root(stored_root: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(stored_root)
        .map_err(|err| format!("cannot stat folder root {}: {err}", stored_root.display()))?;
    let file_type = meta.file_type();
    if file_type.is_symlink() {
        return Err(format!(
            "folder root became a symlink: {}",
            stored_root.display()
        ));
    }
    if !file_type.is_dir() {
        return Err(format!(
            "folder root is not a directory: {}",
            stored_root.display()
        ));
    }
    let canonical = canonicalize_existing(stored_root).map_err(|err| {
        format!(
            "cannot canonicalize folder root {}: {err}",
            stored_root.display()
        )
    })?;
    if canonical != stored_root {
        return Err(format!(
            "folder root canonical identity changed: stored {}, now {}",
            stored_root.display(),
            canonical.display()
        ));
    }
    Ok(())
}

enum FolderRootError {
    NoFolderContext,
    Recovery(&'static str),
}

impl From<DocumentsLockError> for FolderRootError {
    fn from(_: DocumentsLockError) -> Self {
        FolderRootError::Recovery(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    }
}

/// Map a folder-root lookup into the listing error surface.
impl From<FolderRootError> for ListFolderChildrenError {
    fn from(err: FolderRootError) -> Self {
        match err {
            FolderRootError::NoFolderContext => ListFolderChildrenError::NoFolderContext,
            FolderRootError::Recovery(message) => ListFolderChildrenError::recovery_error(message),
        }
    }
}

/// Map a folder-root lookup into the prepare error surface.
impl From<FolderRootError> for PrepareFolderEntryError {
    fn from(err: FolderRootError) -> Self {
        match err {
            FolderRootError::NoFolderContext => PrepareFolderEntryError::NoFolderContext,
            FolderRootError::Recovery(message) => PrepareFolderEntryError::recovery_error(message),
        }
    }
}

/// Resolve a parent navigation id to a directory under `root` and verify it
/// at action time: relative id, no symlink component, real directory,
/// canonical target inside the root.
fn resolve_directory(root: &Path, entry_id: &str) -> Result<PathBuf, ListFolderChildrenError> {
    let (resolved, meta) =
        resolve_entry(root, entry_id).map_err(ListFolderChildrenError::entry_unavailable)?;
    if !meta.file_type().is_dir() {
        return Err(ListFolderChildrenError::entry_unavailable(format!(
            "entry is not a directory: {}",
            resolved.display()
        )));
    }
    let canonical = canonicalize_existing(&resolved)
        .map_err(|err| ListFolderChildrenError::entry_unavailable(err.to_string()))?;
    if !contains(root, &canonical) {
        return Err(ListFolderChildrenError::entry_unavailable(format!(
            "directory escapes the folder root: {}",
            canonical.display()
        )));
    }
    Ok(canonical)
}

/// Validate an entry id and resolve it under `root` with every component
/// checked against symlinks.
///
/// Entry ids are relative navigation identifiers. Absolute paths, empty ids,
/// NUL bytes and any non-normal path component (`.`, `..`, root/prefix
/// components) are rejected before any filesystem access. Every component of
/// the resolved path is then verified with `symlink_metadata` (which does
/// not follow the final component), so a symlink anywhere in the chain -
/// including one that points back inside the root - is rejected.
pub(crate) fn resolve_entry(
    root: &Path,
    entry_id: &str,
) -> Result<(PathBuf, fs::Metadata), String> {
    let resolved = resolve_relative(root, entry_id)?;

    let relative_components: Vec<Component<'_>> = resolved
        .strip_prefix(root)
        .map_err(|_| "entry escapes the folder root".to_owned())?
        .components()
        .collect();
    if relative_components.is_empty() {
        return Err("entry id is empty".to_owned());
    }

    let mut current = root.to_path_buf();
    let mut final_meta = None;
    for component in relative_components {
        current.push(component.as_os_str());
        let meta = fs::symlink_metadata(&current)
            .map_err(|err| format!("cannot stat {}: {err}", current.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "symlink entry is not navigable: {}",
                current.display()
            ));
        }
        final_meta = Some(meta);
    }
    let final_meta = final_meta.expect("at least one component was iterated");
    Ok((resolved, final_meta))
}

/// Validate an entry id string and join it under `root` without touching the
/// filesystem.
pub(crate) fn resolve_relative(root: &Path, entry_id: &str) -> Result<PathBuf, String> {
    if entry_id.is_empty() {
        return Err("entry id is empty".to_owned());
    }
    if entry_id.as_bytes().contains(&0) {
        return Err("entry id contains a NUL byte".to_owned());
    }
    let relative = Path::new(entry_id);
    if relative.is_absolute() {
        return Err("entry id must be relative".to_owned());
    }
    for component in relative.components() {
        match component {
            Component::Normal(_) => {}
            _ => {
                return Err(format!(
                    "entry id contains a non-normal component: {entry_id:?}"
                ))
            }
        }
    }
    Ok(root.join(relative))
}

/// List the immediate children of `directory`, which must already be under
/// `root`. Only real (non-symlink) directories and `.md` / `.markdown`
/// regular files are returned; symlinks and all other file types are never
/// exposed (R6_FOLDER_SIDEBAR.md §4-5).
///
/// Ordering is deterministic: folders first, then files, with case-insensitive
/// natural ordering for folder names and Markdown stems (R6_FOLDER_SIDEBAR.md §4).
/// Entries whose file names are not valid UTF-8
/// cannot round-trip as navigation ids and are conservatively not exposed.
fn list_children_under(root: &Path, directory: &Path) -> Result<Vec<FolderChild>, String> {
    let mut children = Vec::new();
    let entries = fs::read_dir(directory)
        .map_err(|err| format!("cannot list {}: {err}", directory.display()))?;
    for entry in entries {
        let entry =
            entry.map_err(|err| format!("cannot read entry in {}: {err}", directory.display()))?;
        let file_name = entry.file_name();
        let name = match file_name.to_str() {
            Some(name) => name,
            None => continue, // no reliable UTF-8 navigation id; never expose it
        };
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)
            .map_err(|err| format!("cannot stat {}: {err}", path.display()))?;
        let file_type = meta.file_type();
        if file_type.is_symlink() {
            continue; // symlink entries are never listed or traversed
        }
        let id = relative_id(root, &path);
        if file_type.is_dir() {
            children.push(FolderChild {
                id,
                name: name.to_owned(),
                kind: FolderChildKind::Folder,
            });
        } else if file_type.is_file() && is_markdown_file(&path) {
            children.push(FolderChild {
                id,
                name: name.to_owned(),
                kind: FolderChildKind::File,
            });
        }
    }

    children.sort_by(|a, b| {
        a.kind
            .cmp(&b.kind)
            .then_with(|| {
                let left = a.name.to_lowercase();
                let right = b.name.to_lowercase();
                let (left_key, right_key) = match a.kind {
                    FolderChildKind::Folder => (left.as_str(), right.as_str()),
                    FolderChildKind::File => (
                        left.rsplit_once('.')
                            .map_or(left.as_str(), |(stem, _)| stem),
                        right
                            .rsplit_once('.')
                            .map_or(right.as_str(), |(stem, _)| stem),
                    ),
                };
                natural_name_order(left_key.as_bytes(), right_key.as_bytes())
                    .then_with(|| left.cmp(&right))
                    .then_with(|| a.name.cmp(&b.name))
            })
    });
    Ok(children)
}

fn natural_name_order(mut left: &[u8], mut right: &[u8]) -> Ordering {
    while let (Some((&a, next_left)), Some((&b, next_right))) =
        (left.split_first(), right.split_first())
    {
        let order = if a.is_ascii_digit() && b.is_ascii_digit() {
            let (left_digits, rest_left) = read_digits(left);
            let (right_digits, rest_right) = read_digits(right);
            left = rest_left;
            right = rest_right;
            left_digits
                .len()
                .cmp(&right_digits.len())
                .then_with(|| left_digits.cmp(right_digits))
        } else {
            left = next_left;
            right = next_right;
            a.cmp(&b)
        };
        if !order.is_eq() {
            return order;
        }
    }
    left.len().cmp(&right.len())
}

/// Stripping leading zeroes allows comparison at any length without integer parsing.
fn read_digits(bytes: &[u8]) -> (&[u8], &[u8]) {
    let end = bytes
        .iter()
        .position(|byte| !byte.is_ascii_digit())
        .unwrap_or(bytes.len());
    let (digits, rest) = bytes.split_at(end);
    let significant = digits
        .iter()
        .position(|&byte| byte != b'0')
        .unwrap_or(digits.len());
    (&digits[significant..], rest)
}

/// Whether `path` names a `.md` / `.markdown` file. Extension matching is
/// case-insensitive display/listing policy only - never filesystem identity
/// (R6_FOLDER_SIDEBAR.md §5 forbids case-folding as identity).
pub(crate) fn is_markdown_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|ext| ext.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("md" | "markdown")
    )
}

/// Component-wise containment: `candidate` is inside `root` (the root itself
/// is not a file entry). `Path::starts_with` compares component-wise, so a
/// sibling like `/root2` is never treated as inside `/root`.
pub(crate) fn contains(root: &Path, candidate: &Path) -> bool {
    candidate.starts_with(root)
}

/// Navigation id of a listed child: its path relative to the canonical root.
pub(crate) fn relative_id(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .expect("listed children are always under the canonical root")
        .to_string_lossy()
        .into_owned()
}

/// Relative navigation id of a canonical path when it is inside `root`, or
/// `None` when it is outside. Component-wise containment only - no string
/// case-folding or lexical path guessing (R6_FOLDER_SIDEBAR.md §5).
fn relative_id_if_inside(root: &Path, canonical_path: &Path) -> Option<String> {
    if !contains(root, canonical_path) {
        return None;
    }
    Some(relative_id(root, canonical_path))
}

/// The renderer-facing folder name: the canonical root's file name, with the
/// full path as a fallback for filesystem roots.
pub(crate) fn display_name(root: &Path) -> String {
    root.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned())
}

/// `symlink_metadata`-based directory check (does not follow symlinks).
#[allow(dead_code)]
fn is_directory(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_dir())
        .unwrap_or(false)
}

/// Lock `Documents`, surfacing poisoning as the typed fail-closed error
/// instead of silently recovering the authoritative state domain.
fn lock_documents<'a>(
    state: &'a AppState,
) -> Result<MutexGuard<'a, crate::documents::Documents>, DocumentsLockError> {
    state.lock_documents().map_err(|_| DocumentsLockError)
}

/// A poisoned `Documents` lock; maps into each folder error surface.
struct DocumentsLockError;

impl From<DocumentsLockError> for OpenFolderError {
    fn from(_: DocumentsLockError) -> Self {
        OpenFolderError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    }
}

impl From<DocumentsLockError> for ListFolderChildrenError {
    fn from(_: DocumentsLockError) -> Self {
        ListFolderChildrenError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    }
}

impl From<DocumentsLockError> for PrepareFolderEntryError {
    fn from(_: DocumentsLockError) -> Self {
        PrepareFolderEntryError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    }
}

impl From<DocumentsLockError> for FolderSnapshotError {
    fn from(_: DocumentsLockError) -> Self {
        FolderSnapshotError::recovery_error(
            "Documents lock is poisoned; authoritative state cannot be trusted",
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::documents::FileSession;
    use crate::files::{DiskSnapshot, TextEnvelope};
    use crate::open::{commit_open_core, OpenDocumentResult};
    use std::fs;
    use std::path::{PathBuf, MAIN_SEPARATOR_STR};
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
            let dir = std::env::temp_dir().join(format!("alizarin-r6a-folder-{pid}-{nanos}"));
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

    fn open_folder(state: &AppState, label: &str, path: &Path) -> OpenFolderResult {
        open_folder_core(state, label, path).expect("open folder")
    }

    fn list_folder_children_core(
        state: &AppState,
        caller: &str,
        parent_entry_id: Option<&str>,
    ) -> Result<ListFolderChildrenResult, ListFolderChildrenError> {
        FolderListing::admit(state, &WindowInstanceId::editor(caller))?.list(parent_entry_id)
    }

    fn child_ids(children: &[FolderChild]) -> Vec<String> {
        children.iter().map(|child| child.id.clone()).collect()
    }

    fn child_names(children: &[FolderChild]) -> Vec<String> {
        children.iter().map(|child| child.name.clone()).collect()
    }

    fn attach_session(state: &AppState, label: &str, canonical: &Path) -> Uuid {
        let session = FileSession {
            id: Uuid::new_v4(),
            canonical_path: canonical.to_path_buf(),
            baseline: DiskSnapshot {
                exists: false,
                size: None,
                modified: None,
                raw_fingerprint: None,
            },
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

    /// A fixture folder tree with deterministic children for listing tests.
    fn fixture_tree() -> PathBuf {
        let root = test_dir("tree");
        fs::write(root.join("a.md"), "# a\n").unwrap();
        fs::write(root.join("B.markdown"), "# b\n").unwrap();
        fs::write(root.join("notes.txt"), "not markdown\n").unwrap();
        fs::write(root.join("image.png"), b"not text").unwrap();
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("sub").join("nested.md"), "# nested\n").unwrap();
        fs::create_dir_all(root.join("sub").join("inner")).unwrap();
        fs::write(root.join("sub").join("inner").join("deep.md"), "# deep\n").unwrap();
        fs::write(root.join("sub").join("skip.txt"), "no\n").unwrap();
        root
    }

    #[test]
    fn open_folder_sets_only_the_callers_context_and_returns_immediate_children() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let root = fixture_tree();
        let canonical = canonicalize_existing(&root).expect("canonical root");
        let old_session = attach_session(&state, "editor-1", &canonical.join("a.md"));

        let result = open_folder(&state, "editor-1", &root);
        let OpenFolderResult::Opened {
            display_name,
            children,
        } = result
        else {
            panic!("expected Opened")
        };

        assert_eq!(
            display_name,
            canonical
                .file_name()
                .expect("scratch dir has a file name")
                .to_string_lossy()
        );
        // Folders first, then Markdown files; nested content is NOT listed
        // (lazy immediate children only); .txt/.png are never exposed.
        assert_eq!(child_names(&children), vec!["sub", "a.md", "B.markdown"]);
        assert_eq!(
            child_ids(&children),
            vec!["sub", "a.md", "B.markdown"],
            "ids are relative to the canonical root"
        );
        assert!(children
            .iter()
            .all(|c| c.kind == FolderChildKind::Folder || c.kind == FolderChildKind::File));
        assert_eq!(children[0].kind, FolderChildKind::Folder);
        assert_eq!(children[1].kind, FolderChildKind::File);
        assert_eq!(children[2].kind, FolderChildKind::File);

        // editor-2 has no folder; editor-1's active document is untouched.
        {
            let documents = state.lock_documents().expect("lock Documents");
            assert!(documents
                .window(&"editor-2".to_owned())
                .unwrap()
                .folder
                .is_none());
            assert_eq!(
                documents
                    .window(&"editor-1".to_owned())
                    .unwrap()
                    .active
                    .as_ref()
                    .unwrap()
                    .id,
                old_session
            );
            assert_eq!(
                documents
                    .window(&"editor-1".to_owned())
                    .unwrap()
                    .folder
                    .as_ref()
                    .unwrap()
                    .canonical_root,
                canonical
            );
        }
    }

    #[test]
    fn open_folder_cancel_changes_nothing() {
        let state = AppState::new();
        register(&state, "editor-1");

        assert_eq!(
            open_folder_flow(&state, "editor-1", None),
            Ok(OpenFolderResult::Canceled)
        );
        assert!(
            state
                .lock_documents()
                .expect("lock Documents")
                .window(&"editor-1".to_owned())
                .unwrap()
                .folder
                .is_none(),
            "a canceled picker must not create a FolderContext"
        );
    }

    #[test]
    fn open_folder_rejects_non_directories_and_missing_paths() {
        let state = AppState::new();
        register(&state, "editor-1");
        let dir = test_dir("not-a-dir");
        let file = dir.join("a.md");
        fs::write(&file, "# a\n").unwrap();

        assert!(matches!(
            open_folder_core(&state, "editor-1", &file),
            Err(OpenFolderError::ReadFailed { .. })
        ));
        assert!(matches!(
            open_folder_core(&state, "editor-1", &dir.join("missing")),
            Err(OpenFolderError::ReadFailed { .. })
        ));
        assert!(state
            .lock_documents()
            .expect("lock Documents")
            .window(&"editor-1".to_owned())
            .unwrap()
            .folder
            .is_none());
    }

    #[test]
    fn listing_is_lazy_and_resolves_nested_parents() {
        let state = AppState::new();
        register(&state, "editor-1");
        let root = fixture_tree();
        open_folder(&state, "editor-1", &root);

        // Root listing: immediate children only.
        let ListFolderChildrenResult::Children { children } =
            list_folder_children_core(&state, "editor-1", None).expect("list root");
        assert_eq!(child_names(&children), vec!["sub", "a.md", "B.markdown"]);

        // Expanding `sub` lists only sub's immediate children.
        let ListFolderChildrenResult::Children { children } =
            list_folder_children_core(&state, "editor-1", Some("sub")).expect("list sub");
        assert_eq!(child_names(&children), vec!["inner", "nested.md"]);
        assert_eq!(
            child_ids(&children),
            vec![
                ["sub", "inner"].join(MAIN_SEPARATOR_STR),
                ["sub", "nested.md"].join(MAIN_SEPARATOR_STR),
            ]
        );

        // Nested expansion stays relative to the canonical root.
        let inner_id = &children[0].id;
        let ListFolderChildrenResult::Children { children } =
            list_folder_children_core(&state, "editor-1", Some(inner_id)).expect("list inner");
        assert_eq!(
            child_ids(&children),
            vec![["sub", "inner", "deep.md"].join(MAIN_SEPARATOR_STR)]
        );
    }

    #[test]
    fn listing_sorts_folders_and_markdown_names_naturally() {
        let root = test_dir("natural-names");
        let long_numbered_name = "Untitled 1000000000000000000000000000000000000000000000000.md";
        for name in ["Folder 10", "folder 2"] {
            fs::create_dir(root.join(name)).unwrap();
        }
        for name in [
            "Untitled 10.md",
            "章节10.md",
            "Untitled 2.md",
            "B.md",
            "Untitled.md",
            "a.markdown",
            "章节2.md",
            "Untitled 02.markdown",
            long_numbered_name,
        ] {
            fs::write(root.join(name), "").unwrap();
        }

        let children = list_children_under(&root, &root).unwrap();
        assert_eq!(
            child_names(&children),
            [
                "folder 2",
                "Folder 10",
                "a.markdown",
                "B.md",
                "Untitled.md",
                "Untitled 02.markdown",
                "Untitled 2.md",
                "Untitled 10.md",
                long_numbered_name,
                "章节2.md",
                "章节10.md",
            ],
        );
    }

    #[test]
    fn listing_without_folder_context_fails() {
        let state = AppState::new();
        register(&state, "editor-1");
        assert_eq!(
            list_folder_children_core(&state, "editor-1", None),
            Err(ListFolderChildrenError::NoFolderContext)
        );
    }

    #[test]
    fn admitted_listing_keeps_its_root_when_main_is_recreated() {
        let state = AppState::new();
        let coordinator = state.coordinator();
        let first_root = test_dir("first-workspace");
        let second_root = test_dir("second-workspace");
        fs::write(first_root.join("first.md"), "# First").unwrap();
        fs::write(second_root.join("second.md"), "# Second").unwrap();

        coordinator.prepare_ensure_main().unwrap();
        let first_generation = coordinator.generation();
        let first_window = WindowInstanceId::main(first_generation);
        register(&state, "main");
        open_folder(&state, "main", &first_root);
        let first_listing = FolderListing::admit(&state, &first_window).unwrap();

        coordinator.on_main_destroyed(first_generation);
        assert!(state
            .lock_documents()
            .unwrap()
            .remove_window(&first_window.label)
            .is_some());
        coordinator.finish_main_destruction(first_generation);
        coordinator.prepare_ensure_main().unwrap();
        let second_window = WindowInstanceId::main(coordinator.generation());
        register(&state, "main");
        open_folder(&state, "main", &second_root);

        assert!(matches!(
            FolderListing::admit(&state, &first_window),
            Err(ListFolderChildrenError::NoFolderContext)
        ));
        let ListFolderChildrenResult::Children { children } = first_listing.list(None).unwrap();
        assert_eq!(child_names(&children), vec!["first.md"]);
        let ListFolderChildrenResult::Children { children } =
            FolderListing::admit(&state, &second_window)
                .unwrap()
                .list(None)
                .unwrap();
        assert_eq!(child_names(&children), vec!["second.md"]);
    }

    #[test]
    fn listing_rejects_malformed_escaping_and_non_directory_ids() {
        let state = AppState::new();
        register(&state, "editor-1");
        let root = fixture_tree();
        open_folder(&state, "editor-1", &root);

        for bad_id in [
            "",
            "..",
            "../outside",
            "sub/../a.md",
            ".",
            "./a.md",
            "a/./b.md",
        ] {
            assert!(
                matches!(
                    list_folder_children_core(&state, "editor-1", Some(bad_id)),
                    Err(ListFolderChildrenError::EntryUnavailable { .. })
                ),
                "id {bad_id:?} must be rejected"
            );
        }

        // Absolute ids are never accepted as navigation (a renderer cannot
        // smuggle a writable path through the entry-id channel).
        let absolute = root.join("sub").join("nested.md");
        let absolute = absolute.to_str().expect("UTF-8 scratch path");
        assert!(matches!(
            list_folder_children_core(&state, "editor-1", Some(absolute)),
            Err(ListFolderChildrenError::EntryUnavailable { .. })
        ));

        // A file is not a navigable parent; a missing parent is unavailable.
        assert!(matches!(
            list_folder_children_core(&state, "editor-1", Some("a.md")),
            Err(ListFolderChildrenError::EntryUnavailable { .. })
        ));
        assert!(matches!(
            list_folder_children_core(&state, "editor-1", Some("ghost")),
            Err(ListFolderChildrenError::EntryUnavailable { .. })
        ));
    }

    #[cfg(unix)]
    #[test]
    fn listing_skips_symlink_entries_and_never_traverses_symlink_directories() {
        use std::os::unix::fs::symlink;

        let state = AppState::new();
        register(&state, "editor-1");
        let root = test_dir("symlink-tree");
        let outside = test_dir("symlink-outside");
        fs::write(outside.join("outside.md"), "# outside\n").unwrap();

        let real_dir = root.join("real-dir");
        fs::create_dir_all(&real_dir).unwrap();
        fs::write(real_dir.join("real.md"), "# real\n").unwrap();
        fs::write(root.join("real.md"), "# real\n").unwrap();
        symlink(&outside, root.join("dir-link")).unwrap();
        symlink(&real_dir, root.join("internal-link")).unwrap();
        symlink(&outside.join("outside.md"), root.join("file-link.md")).unwrap();

        open_folder(&state, "editor-1", &root);

        let ListFolderChildrenResult::Children { children } =
            list_folder_children_core(&state, "editor-1", None).expect("list root");
        assert_eq!(
            child_names(&children),
            vec!["real-dir", "real.md"],
            "symlink dirs/files are never listed"
        );

        // A symlinked directory - escaping OR internal - is never traversed.
        for link in ["dir-link", "internal-link"] {
            assert!(
                matches!(
                    list_folder_children_core(&state, "editor-1", Some(link)),
                    Err(ListFolderChildrenError::EntryUnavailable { .. })
                ),
                "listing through symlink directory {link:?} must be rejected"
            );
        }
    }

    #[test]
    fn prepare_folder_entry_delegates_to_the_existing_open_core() {
        let state = AppState::new();
        register(&state, "editor-1");
        let root = fixture_tree();
        let canonical = canonicalize_existing(&root).expect("canonical root");
        open_folder(&state, "editor-1", &root);

        let result = prepare_folder_entry_core(&state, "editor-1", "a.md").expect("prepare");
        let OpenDocumentResult::Prepared {
            op_id,
            markdown,
            display_path,
        } = result
        else {
            panic!("expected Prepared, got {result:?}")
        };
        assert_eq!(markdown, "# a\n");
        assert_eq!(display_path, "a.md");

        // The prepared op commits through the unchanged Open commit core:
        // session identity, ownership and epoch all move exactly like a
        // native Open.
        let committed = commit_open_core(&state, "editor-1", op_id).expect("commit");
        let crate::open::OpenCommitResult::Committed { session_id, .. } = committed;
        let documents = state.lock_documents().expect("lock Documents");
        let session = documents
            .window(&"editor-1".to_owned())
            .unwrap()
            .active
            .as_ref()
            .expect("committed session");
        assert_eq!(session.id, session_id);
        assert_eq!(
            session.canonical_path,
            canonical.join("a.md"),
            "the folder entry owns exactly the canonical Markdown file"
        );
    }

    #[test]
    fn prepare_folder_entry_requires_regular_markdown_files() {
        let state = AppState::new();
        register(&state, "editor-1");
        let root = fixture_tree();
        open_folder(&state, "editor-1", &root);

        for bad_id in [
            "notes.txt",
            "image.png",
            "sub", // a directory, not a document
            "missing.md",
            "sub/skip.txt",
            "",
            "..",
            "../outside.md",
            "sub/../a.md",
        ] {
            assert!(
                matches!(
                    prepare_folder_entry_core(&state, "editor-1", bad_id),
                    Err(PrepareFolderEntryError::EntryUnavailable { .. })
                ),
                "id {bad_id:?} must be rejected"
            );
        }

        // An absolute writable path is never accepted through the entry-id
        // channel (R6_FOLDER_SIDEBAR.md §4).
        let absolute = canonicalize_existing(&root).expect("root").join("a.md");
        let absolute = absolute.to_str().expect("UTF-8 scratch path");
        assert!(matches!(
            prepare_folder_entry_core(&state, "editor-1", absolute),
            Err(PrepareFolderEntryError::EntryUnavailable { .. })
        ));
    }

    #[cfg(unix)]
    #[test]
    fn prepare_folder_entry_rejects_symlink_components_and_escapes() {
        use std::os::unix::fs::symlink;

        let state = AppState::new();
        register(&state, "editor-1");
        let root = test_dir("prepare-symlinks");
        let outside = test_dir("prepare-outside");
        fs::write(outside.join("outside.md"), "# outside\n").unwrap();

        let real_dir = root.join("real-dir");
        fs::create_dir_all(&real_dir).unwrap();
        fs::write(real_dir.join("real.md"), "# real\n").unwrap();
        symlink(&outside.join("outside.md"), root.join("file-link.md")).unwrap();
        symlink(&outside, root.join("dir-link")).unwrap();
        symlink(&real_dir, root.join("internal-link")).unwrap();

        open_folder(&state, "editor-1", &root);

        // A symlinked file is not a selectable document.
        assert!(matches!(
            prepare_folder_entry_core(&state, "editor-1", "file-link.md"),
            Err(PrepareFolderEntryError::EntryUnavailable { .. })
        ));
        // A symlinked directory escaping the root must never expose its files.
        assert!(matches!(
            prepare_folder_entry_core(&state, "editor-1", "dir-link/outside.md"),
            Err(PrepareFolderEntryError::EntryUnavailable { .. })
        ));
        // Even an internal symlink directory is not traversed.
        assert!(matches!(
            prepare_folder_entry_core(&state, "editor-1", "internal-link/real.md"),
            Err(PrepareFolderEntryError::EntryUnavailable { .. })
        ));
    }

    #[cfg(unix)]
    #[test]
    fn externally_replaced_root_symlink_never_escapes_listing_or_prepare() {
        use std::os::unix::fs::symlink;

        let state = AppState::new();
        register(&state, "editor-1");
        let original = test_dir("root-replaced");
        fs::write(original.join("a.md"), "# a\n").unwrap();
        let stored_root = canonicalize_existing(&original).expect("canonical root");
        open_folder(&state, "editor-1", &stored_root);

        // External replacement: rename the opened root away and put a symlink
        // at the stored path pointing to an external directory full of
        // Markdown. The stored FolderContext root itself is never re-checked
        // by the old listing path, so this reproduces the escape.
        let moved = stored_root.with_file_name(format!(
            "{}-moved",
            stored_root
                .file_name()
                .expect("scratch dir has a file name")
                .to_string_lossy()
        ));
        fs::rename(&stored_root, &moved).expect("rename root away");
        let outside = test_dir("outside-root");
        fs::write(outside.join("outside.md"), "# outside\n").unwrap();
        symlink(&outside, &stored_root).expect("replace root with symlink");

        // Root listing must NOT return the external content.
        assert!(matches!(
            list_folder_children_core(&state, "editor-1", None),
            Err(ListFolderChildrenError::EntryUnavailable { .. })
        ));
        // Nested parent listing and folder-entry prepare must reject too.
        assert!(matches!(
            list_folder_children_core(&state, "editor-1", Some("outside.md")),
            Err(ListFolderChildrenError::EntryUnavailable { .. })
        ));
        assert!(matches!(
            prepare_folder_entry_core(&state, "editor-1", "outside.md"),
            Err(PrepareFolderEntryError::EntryUnavailable { .. })
        ));

        // Folder errors never change document identity: the FolderContext
        // stays as opened, no session and no path ownership were created.
        let documents = state.lock_documents().expect("lock Documents");
        let window = documents.window(&"editor-1".to_owned()).unwrap();
        assert_eq!(window.folder.as_ref().unwrap().canonical_root, stored_root);
        assert!(window.active.is_none());
        assert!(documents.path_owners.is_empty());
    }

    #[test]
    fn vanished_root_fails_listing_and_prepare_with_typed_error() {
        let state = AppState::new();
        register(&state, "editor-1");
        let original = test_dir("root-vanished");
        fs::write(original.join("a.md"), "# a\n").unwrap();
        let stored_root = canonicalize_existing(&original).expect("canonical root");
        open_folder(&state, "editor-1", &stored_root);

        // External removal: the stored root no longer exists.
        fs::remove_dir_all(&stored_root).expect("remove root");

        assert!(matches!(
            list_folder_children_core(&state, "editor-1", None),
            Err(ListFolderChildrenError::EntryUnavailable { .. })
        ));
        assert!(matches!(
            prepare_folder_entry_core(&state, "editor-1", "a.md"),
            Err(PrepareFolderEntryError::EntryUnavailable { .. })
        ));

        // The window's FolderContext stays as opened; nothing was touched.
        let documents = state.lock_documents().expect("lock Documents");
        let window = documents.window(&"editor-1".to_owned()).unwrap();
        assert_eq!(window.folder.as_ref().unwrap().canonical_root, stored_root);
        assert!(window.active.is_none());
        assert!(documents.path_owners.is_empty());
    }

    #[test]
    fn prepare_folder_entry_preserves_existing_open_semantics() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let root = fixture_tree();
        let canonical = canonicalize_existing(&root).expect("canonical root");
        let a = canonical.join("a.md");
        let b = canonical.join("B.markdown");
        open_folder(&state, "editor-1", &root);
        open_folder(&state, "editor-2", &root);

        // editor-2 owns B.markdown: preparing it in editor-1 is already-open.
        attach_session(&state, "editor-2", &b);
        let result = prepare_folder_entry_core(&state, "editor-1", "B.markdown").expect("prepare");
        let OpenDocumentResult::AlreadyOpen { window, .. } = result else {
            panic!("expected AlreadyOpen, got {result:?}")
        };
        assert_eq!(window, "editor-2");

        // A pending reservation for a.md makes it busy.
        {
            let mut documents = state.lock_documents().expect("lock Documents");
            documents
                .insert_pending_op(crate::documents::PendingDocumentOp {
                    id: Uuid::new_v4(),
                    window: "editor-2".to_owned(),
                    epoch: 0,
                    target_path: a.clone(),
                    kind: crate::documents::DocumentOpKind::Open,
                    phase: crate::documents::DocumentOpPhase::Reserved,
                    search_target: None,
                    candidate: None,
                })
                .expect("insert reservation");
        }
        assert_eq!(
            prepare_folder_entry_core(&state, "editor-1", "a.md"),
            Ok(OpenDocumentResult::Busy {
                display_path: "a.md".to_owned()
            })
        );
    }

    #[test]
    fn prepare_folder_entry_without_context_fails() {
        let state = AppState::new();
        register(&state, "editor-1");
        assert_eq!(
            prepare_folder_entry_core(&state, "editor-1", "a.md"),
            Err(PrepareFolderEntryError::NoFolderContext)
        );
    }

    #[test]
    fn changing_folder_in_one_window_never_touches_another_window_or_the_document() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let root_a = fixture_tree();
        let root_b = test_dir("other-root");
        fs::write(root_b.join("other.md"), "# other\n").unwrap();
        let canonical_a = canonicalize_existing(&root_a).expect("canonical a");
        let canonical_b = canonicalize_existing(&root_b).expect("canonical b");
        let session_id = attach_session(&state, "editor-1", &canonical_a.join("a.md"));

        open_folder(&state, "editor-1", &root_a);
        open_folder(&state, "editor-2", &root_b);

        // editor-1 keeps its folder, session and ownership; editor-2 keeps
        // its own folder. No path ownership is created by FolderContext.
        {
            let documents = state.lock_documents().expect("lock Documents");
            let editor_1 = documents.window(&"editor-1".to_owned()).unwrap();
            let editor_2 = documents.window(&"editor-2".to_owned()).unwrap();
            assert_eq!(
                editor_1.folder.as_ref().unwrap().canonical_root,
                canonical_a
            );
            assert_eq!(
                editor_2.folder.as_ref().unwrap().canonical_root,
                canonical_b
            );
            assert_eq!(editor_1.active.as_ref().unwrap().id, session_id);
            assert_eq!(
                documents.owner_of(&canonical_a.join("a.md")),
                Some(&"editor-1".to_owned())
            );
        }

        // Replacing editor-1's folder leaves its document/ownership intact
        // and never changes editor-2.
        open_folder(&state, "editor-1", &root_b);
        {
            let documents = state.lock_documents().expect("lock Documents");
            let editor_1 = documents.window(&"editor-1".to_owned()).unwrap();
            let editor_2 = documents.window(&"editor-2".to_owned()).unwrap();
            assert_eq!(
                editor_1.folder.as_ref().unwrap().canonical_root,
                canonical_b
            );
            assert_eq!(
                editor_2.folder.as_ref().unwrap().canonical_root,
                canonical_b
            );
            assert_eq!(editor_1.active.as_ref().unwrap().id, session_id);
            assert_eq!(
                documents.owner_of(&canonical_a.join("a.md")),
                Some(&"editor-1".to_owned())
            );
        }
    }

    #[test]
    fn destroyed_window_cleanup_removes_only_its_folder_context() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let root = fixture_tree();
        open_folder(&state, "editor-1", &root);
        open_folder(&state, "editor-2", &root);

        state
            .lock_documents()
            .expect("lock Documents")
            .remove_window(&"editor-1".to_owned());

        {
            let documents = state.lock_documents().expect("lock Documents");
            assert!(!documents.contains_window(&"editor-1".to_owned()));
            let editor_2 = documents.window(&"editor-2".to_owned()).unwrap();
            let expected_root = editor_2
                .folder
                .as_ref()
                .expect("editor-2 folder")
                .canonical_root
                .clone();
            let expected_name = expected_root
                .file_name()
                .expect("scratch dir has a file name")
                .to_string_lossy()
                .into_owned();
            assert_eq!(
                editor_2.folder,
                Some(FolderContext {
                    canonical_root: expected_root,
                    display_name: expected_name,
                })
            );
        }
    }

    #[test]
    fn folder_commands_fail_closed_on_poisoned_documents() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");
        let root = fixture_tree();

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        assert!(matches!(
            open_folder_core(&state, "editor-1", &root),
            Err(OpenFolderError::RecoveryError { .. })
        ));
        assert!(matches!(
            list_folder_children_core(&state, "editor-1", None),
            Err(ListFolderChildrenError::RecoveryError { .. })
        ));
        assert!(matches!(
            prepare_folder_entry_core(&state, "editor-1", "a.md"),
            Err(PrepareFolderEntryError::RecoveryError { .. })
        ));
        // Cancel never touches state and needs no lock, so it stays a clean
        // no-op even while Documents is poisoned.
        assert_eq!(
            open_folder_flow(&state, "editor-1", None),
            Ok(OpenFolderResult::Canceled)
        );
    }

    #[test]
    fn unregistered_caller_fails_closed_for_every_folder_command() {
        let state = AppState::new();
        let root = fixture_tree();
        assert!(matches!(
            open_folder_core(&state, "editor-99", &root),
            Err(OpenFolderError::RecoveryError { .. })
        ));
        assert!(matches!(
            list_folder_children_core(&state, "editor-99", None),
            Err(ListFolderChildrenError::RecoveryError { .. })
        ));
        assert!(matches!(
            prepare_folder_entry_core(&state, "editor-99", "a.md"),
            Err(PrepareFolderEntryError::RecoveryError { .. })
        ));
    }

    #[test]
    fn folder_results_and_errors_serialize_with_stable_kinds() {
        let child = FolderChild {
            id: "sub/a.md".to_owned(),
            name: "a.md".to_owned(),
            kind: FolderChildKind::File,
        };
        assert_eq!(
            serde_json::to_string(&child).expect("serialize"),
            r#"{"id":"sub/a.md","name":"a.md","kind":"file"}"#
        );
        assert_eq!(
            serde_json::to_string(&FolderChild {
                id: "sub".to_owned(),
                name: "sub".to_owned(),
                kind: FolderChildKind::Folder,
            })
            .expect("serialize"),
            r#"{"id":"sub","name":"sub","kind":"folder"}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenFolderResult::Opened {
                display_name: "docs".to_owned(),
                children: vec![child.clone()],
            })
            .expect("serialize"),
            r#"{"kind":"opened","displayName":"docs","children":[{"id":"sub/a.md","name":"a.md","kind":"file"}]}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenFolderResult::Canceled).expect("serialize"),
            r#"{"kind":"canceled"}"#
        );
        assert_eq!(
            serde_json::to_string(&ListFolderChildrenResult::Children {
                children: vec![child],
            })
            .expect("serialize"),
            r#"{"kind":"children","children":[{"id":"sub/a.md","name":"a.md","kind":"file"}]}"#
        );
        assert_eq!(
            serde_json::to_string(&ListFolderChildrenError::NoFolderContext).expect("serialize"),
            r#"{"kind":"no-folder-context"}"#
        );
        assert_eq!(
            serde_json::to_string(&PrepareFolderEntryError::EntryUnavailable {
                message: "gone".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"entry-unavailable","message":"gone"}"#
        );
        assert_eq!(
            serde_json::to_string(&OpenFolderError::ReadFailed {
                message: "boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"read-failed","message":"boom"}"#
        );
    }

    #[test]
    fn folder_snapshot_returns_none_without_a_folder_context() {
        let state = AppState::new();
        register(&state, "editor-1");
        let root = fixture_tree();
        let canonical = canonicalize_existing(&root).expect("canonical root");
        attach_session(&state, "editor-1", &canonical.join("a.md"));

        // A window with an active document but no folder has no snapshot.
        assert_eq!(
            folder_snapshot_core(&state, "editor-1"),
            Ok(FolderSnapshot::None)
        );
    }

    #[test]
    fn folder_snapshot_reports_active_entry_inside_the_root() {
        let state = AppState::new();
        register(&state, "editor-1");
        let root = fixture_tree();
        let canonical = canonicalize_existing(&root).expect("canonical root");
        open_folder(&state, "editor-1", &root);

        // Root file: relative entry id is the file name.
        attach_session(&state, "editor-1", &canonical.join("a.md"));
        assert_eq!(
            folder_snapshot_core(&state, "editor-1"),
            Ok(FolderSnapshot::Ready {
                display_name: canonical
                    .file_name()
                    .expect("scratch dir has a file name")
                    .to_string_lossy()
                    .into_owned(),
                active_entry_id: Some("a.md".to_owned()),
            })
        );

        // Nested file: relative entry id keeps the folder components.
        attach_session(
            &state,
            "editor-1",
            &canonical.join("sub").join("inner").join("deep.md"),
        );
        assert_eq!(
            folder_snapshot_core(&state, "editor-1"),
            Ok(FolderSnapshot::Ready {
                display_name: canonical
                    .file_name()
                    .expect("scratch dir has a file name")
                    .to_string_lossy()
                    .into_owned(),
                active_entry_id: Some(["sub", "inner", "deep.md"].join(MAIN_SEPARATOR_STR)),
            })
        );
    }

    #[test]
    fn folder_snapshot_reports_null_for_active_file_outside_the_root() {
        let state = AppState::new();
        register(&state, "editor-1");
        let root = fixture_tree();
        let outside = test_dir("outside-doc");
        fs::write(outside.join("elsewhere.md"), "# elsewhere\n").unwrap();
        open_folder(&state, "editor-1", &root);

        // Active file lives outside the folder root: no active entry id, and
        // no absolute path is ever exposed.
        attach_session(
            &state,
            "editor-1",
            &canonicalize_existing(&outside.join("elsewhere.md")).unwrap(),
        );
        let snapshot = folder_snapshot_core(&state, "editor-1").expect("snapshot");
        let FolderSnapshot::Ready {
            display_name,
            active_entry_id,
        } = snapshot
        else {
            panic!("expected Ready snapshot")
        };
        assert!(!display_name.is_empty());
        assert_eq!(active_entry_id, None);
    }

    #[test]
    fn folder_snapshot_reports_null_without_an_active_session() {
        let state = AppState::new();
        register(&state, "editor-1");
        let root = fixture_tree();
        open_folder(&state, "editor-1", &root);

        let snapshot = folder_snapshot_core(&state, "editor-1").expect("snapshot");
        assert_eq!(
            snapshot,
            FolderSnapshot::Ready {
                display_name: canonicalize_existing(&root)
                    .expect("canonical root")
                    .file_name()
                    .expect("scratch dir has a file name")
                    .to_string_lossy()
                    .into_owned(),
                active_entry_id: None,
            }
        );
    }

    #[test]
    fn folder_snapshot_is_per_window() {
        let state = AppState::new();
        register(&state, "editor-1");
        register(&state, "editor-2");
        let root_a = fixture_tree();
        let root_b = test_dir("other-root");
        fs::write(root_b.join("other.md"), "# other\n").unwrap();
        let canonical_a = canonicalize_existing(&root_a).expect("canonical a");
        let canonical_b = canonicalize_existing(&root_b).expect("canonical b");

        open_folder(&state, "editor-1", &root_a);
        open_folder(&state, "editor-2", &root_b);
        attach_session(&state, "editor-1", &canonical_a.join("a.md"));

        // editor-1's snapshot reflects its own folder and session.
        assert_eq!(
            folder_snapshot_core(&state, "editor-1"),
            Ok(FolderSnapshot::Ready {
                display_name: canonical_a
                    .file_name()
                    .expect("scratch dir has a file name")
                    .to_string_lossy()
                    .into_owned(),
                active_entry_id: Some("a.md".to_owned()),
            })
        );
        // editor-2's snapshot is independent: its own folder, no active file.
        assert_eq!(
            folder_snapshot_core(&state, "editor-2"),
            Ok(FolderSnapshot::Ready {
                display_name: canonical_b
                    .file_name()
                    .expect("scratch dir has a file name")
                    .to_string_lossy()
                    .into_owned(),
                active_entry_id: None,
            })
        );
    }

    #[test]
    fn folder_snapshot_serializes_with_stable_kinds_and_never_exposes_paths() {
        assert_eq!(
            serde_json::to_string(&FolderSnapshot::None).expect("serialize"),
            r#"{"kind":"none"}"#
        );
        assert_eq!(
            serde_json::to_string(&FolderSnapshot::Ready {
                display_name: "docs".to_owned(),
                active_entry_id: Some("sub/a.md".to_owned()),
            })
            .expect("serialize"),
            r#"{"kind":"ready","displayName":"docs","activeEntryId":"sub/a.md"}"#
        );
        assert_eq!(
            serde_json::to_string(&FolderSnapshot::Ready {
                display_name: "docs".to_owned(),
                active_entry_id: None,
            })
            .expect("serialize"),
            r#"{"kind":"ready","displayName":"docs","activeEntryId":null}"#
        );
        assert_eq!(
            serde_json::to_string(&FolderSnapshotError::RecoveryError {
                message: "boom".to_owned()
            })
            .expect("serialize"),
            r#"{"kind":"recovery-error","message":"boom"}"#
        );
    }

    #[test]
    fn folder_snapshot_fails_closed_on_poisoned_documents_and_unknown_callers() {
        let state = Arc::new(AppState::new());
        register(&state, "editor-1");

        let state_for_panic = Arc::clone(&state);
        let handle = thread::spawn(move || {
            let _guard = state_for_panic
                .lock_documents()
                .expect("fresh Documents lock");
            panic!("holder dies while holding Documents");
        });
        assert!(handle.join().is_err(), "holder must panic");

        assert!(matches!(
            folder_snapshot_core(&state, "editor-1"),
            Err(FolderSnapshotError::RecoveryError { .. })
        ));

        let fresh = AppState::new();
        assert!(matches!(
            folder_snapshot_core(&fresh, "editor-99"),
            Err(FolderSnapshotError::RecoveryError { .. })
        ));
    }
}
