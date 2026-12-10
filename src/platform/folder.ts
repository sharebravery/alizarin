import { invoke } from '@tauri-apps/api/core'
import type { ImageLinkEdit } from '@/editor/types'

import type { OpenDocumentResult } from './open-document'

/**
 * Typed wrappers for the R6A folder commands (`src-tauri/src/commands.rs`,
 * core in `src-tauri/src/folder.rs`).
 *
 * These are the ONLY folder entry points in the renderer and they are narrow
 * by design (R6_FOLDER_SIDEBAR.md §4): no generic read-directory/read-file
 * APIs, no watcher, no path parameters. The native Open Folder picker runs
 * entirely on the Rust side. `openFolder()` returns the canonical root's
 * display name plus its immediate children; `listFolderChildren()` lazily
 * lists one parent's immediate children; `prepareOpenFolderEntry()` hands a
 * relative navigation id back to Rust, which re-resolves and re-validates it
 * under the caller window's authoritative FolderContext and delegates into
 * the same Open preparation core native Open uses - so the renderer never
 * supplies an absolute writable path.
 *
 * An entry id is navigation identity only, never file authority. It may be
 * retained for UI expansion/selection, but Rust re-validates every
 * filesystem action at action time.
 */

/** Kind of a listed folder child. */
export type FolderChildKind = 'folder' | 'file'

/** One immediate child of the canonical folder root (or a listed parent). */
export type FolderChild = {
  /** Relative navigation id under the canonical root, e.g. `docs/a.md`. */
  id: string
  /** Display file name. */
  name: string
  kind: FolderChildKind
}

/** Typed outcome of `listFolderChildren()`. */
export type ListFolderChildrenResult = {
  kind: 'children'
  children: FolderChild[]
}

/** Stable semantic listing errors. */
export type ListFolderChildrenError =
  | { kind: 'no-folder-context' }
  | { kind: 'entry-unavailable'; message: string }
  | { kind: 'read-failed'; message: string }
  | { kind: 'recovery-error'; message: string }

/**
 * Typed folder/active-file presentation snapshot (R6B).
 *
 * `none` means this window has no `FolderContext`. `ready` carries the
 * renderer-facing display name plus `activeEntryId` - the active document's
 * relative navigation id under the canonical root, or `null` when the active
 * document is outside the folder. Rust derives `activeEntryId` from the
 * authoritative `FolderContext` root + active `FileSession` canonical path;
 * absolute paths are never exposed and no new file authority is created.
 */
export type FolderSnapshot =
  | { kind: 'none' }
  | { kind: 'ready'; displayName: string; activeEntryId: string | null }

/** Stable semantic snapshot errors. */
export type FolderSnapshotError = { kind: 'recovery-error'; message: string }

/**
 * Typed outcome of `prepareOpenFolderEntry()`. Mirrors the existing Open
 * surface exactly (`prepared` / `already-open` / `busy`), because Rust
 * delegates into the same Open preparation authority.
 */
export type PrepareFolderEntryResult = OpenDocumentResult

/** Stable semantic prepare errors, Open kinds plus folder-specific ones. */
export type PrepareFolderEntryError =
  | { kind: 'no-folder-context' }
  | { kind: 'entry-unavailable'; message: string }
  | { kind: 'read-failed'; message: string }
  | { kind: 'superseded'; opId: string }
  | { kind: 'already-open'; window: string; displayPath: string }
  | { kind: 'recovery-error'; message: string }

/**
 * Lazily list the immediate children of a folder. Omit `parentEntryId` (or
 * pass `undefined`) to list the canonical root; pass a previously-issued
 * relative entry id to expand that folder in place.
 */
export function listFolderChildren(
  parentEntryId?: string,
): Promise<ListFolderChildrenResult> {
  if (parentEntryId === undefined) {
    return invoke<ListFolderChildrenResult>('list_folder_children')
  }
  return invoke<ListFolderChildrenResult>('list_folder_children', {
    parentEntryId,
  })
}

/**
 * Read the caller window's folder/active-file presentation snapshot. Pure
 * read: no filesystem work, no mutation and no path arguments. The sidebar
 * refreshes its active-file highlight through this after mount, on document
 * session identity changes and after a successful folder-entry switch.
 */
export function snapshot(): Promise<FolderSnapshot> {
  return invoke<FolderSnapshot>('folder_snapshot')
}

/**
 * Prepare an Open identity transition for a folder entry. The renderer sends
 * only the Rust-issued relative entry id - never a path. Rust re-validates
 * containment/symlink safety and delegates into the existing Open
 * preparation core, so `prepared` results commit through the unchanged
 * `commitOpen(opId)` flow.
 */
export function prepareOpenFolderEntry(
  entryId: string,
): Promise<PrepareFolderEntryResult> {
  return invoke<PrepareFolderEntryResult>('prepare_open_folder_entry', {
    entryId,
  })
}

/** Follow-up after trashing an active file (R8_ARCHITECTURE_REVIEW_RESOLUTION.md §5). */
export type TrashFollowUp = 'enter-untitled' | 'destroy-window'

/** Typed outcome of `trashEntry()`. */
export type TrashOutcome =
  | { kind: 'trashed'; followUp: TrashFollowUp | null }
  | { kind: 'already-open'; window: string; displayPath: string }
  | { kind: 'busy'; displayPath: string }

/** Typed outcome of `createMarkdownFile()` / `createFolder()`. */
export type CreateOutcome = { kind: 'created'; entryId: string }

/** Typed outcome of `renameEntry()` / `moveEntry()`. */
export type MutationOutcome =
  | { kind: 'canceled' }
  | { kind: 'unchanged'; entryId: string }
  | {
      kind: 'moved'
      entryId: string
      sessionId: string | null
      imageBaseChanged?: true
      imageEdits?: ImageLinkEdit[]
    }
  | { kind: 'already-open'; window: string; displayPath: string }
  | { kind: 'busy'; displayPath: string }

/** Typed outcome of `revealEntry()`. */
export type RevealOutcome = { kind: 'revealed' }

/** Stable semantic errors of the R8B1 Files mutation core. */
export type FilesMutationError =
  | { kind: 'no-folder-context' }
  | { kind: 'entry-unavailable'; message: string }
  | { kind: 'invalid-name'; message: string }
  | { kind: 'collision'; entryId: string }
  | { kind: 'invalid-move'; message: string }
  | { kind: 'active-descendant'; message: string }
  | { kind: 'cross-device'; message: string }
  | { kind: 'mutation-failed'; message: string }
  | { kind: 'move-source-changed' }
  | { kind: 'move-copy-retained' }
  | { kind: 'move-editor-unavailable' }
  | { kind: 'exists'; entryId: string }
  | { kind: 'protection-required'; message: string }
  | { kind: 'reveal-failed'; message: string }
  | { kind: 'recovery-error'; message: string }

/**
 * Move a folder entry to the system Trash / Recycle Bin (R8B1).
 *
 * For an active file, `expectedSessionId` is passed as a stale-session consistency guard.
 */
export function trashEntry(
  entryId: string,
  expectedSessionId?: string | null,
): Promise<TrashOutcome> {
  return invoke<TrashOutcome>('trash_entry', {
    entryId,
    expectedSessionId: expectedSessionId ?? null,
  })
}

/** Create a new empty Markdown file under a destination parent (R8B1). */
export function createMarkdownFile(
  parentEntryId: string | null | undefined,
  fileName: string,
): Promise<CreateOutcome> {
  return invoke<CreateOutcome>('create_markdown_file', {
    parentEntryId: parentEntryId ?? null,
    fileName,
  })
}

/** Create a new directory under a destination parent (R8B1). */
export function createFolder(
  parentEntryId: string | null | undefined,
  folderName: string,
): Promise<CreateOutcome> {
  return invoke<CreateOutcome>('create_folder', {
    parentEntryId: parentEntryId ?? null,
    folderName,
  })
}

/** Rename a folder entry (same parent, new basename) (R8B1). */
export function renameEntry(
  sourceEntryId: string,
  newBasename: string,
): Promise<MutationOutcome> {
  return invoke<MutationOutcome>('rename_entry', {
    sourceEntryId,
    newBasename,
  })
}

/** Move a folder entry to a destination parent (R8B1). */
export function moveEntry(
  sourceEntryId: string,
  destinationParentEntryId?: string | null,
  active?: {
    sessionId: string
    markdown: string | null
    mode?: 'wysiwyg' | 'source'
    imageSources?: string[] | null
  } | null,
): Promise<MutationOutcome> {
  return invoke<MutationOutcome>('move_entry', {
    sourceEntryId,
    destinationParentEntryId: destinationParentEntryId ?? null,
    active: active ?? null,
  })
}

/** Reveal an entry in the system file manager (Finder / Explorer) (R8B1). */
export function revealEntry(entryId: string): Promise<RevealOutcome> {
  return invoke<RevealOutcome>('reveal_entry', {
    entryId,
  })
}
