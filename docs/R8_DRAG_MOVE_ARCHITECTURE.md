# Alizarin R8 — Drag-to-Move Architecture Addendum

Status: **PROPOSED — part of PR #55 Architecture / Technical Design review**

This addendum extends `R8_ARCHITECTURE.md §5` with drag-to-move for Files sidebar items. It does not create a second file-management authority.

## Scope

Files and folders may be moved by drag-and-drop within the current authoritative `FolderContext`.

Renderer drag state is presentation-only. The renderer submits Rust-issued relative source and destination entry IDs; Rust re-resolves and validates both under the current `FolderContext` at action time.

The operation is filesystem Move, not Copy and not manual tree reordering.

## Core flow

```text
sidebar drag/drop
→ source entry id + destination folder id/root
→ Rust validates current FolderContext and both entries
→ reject self/descendant moves and destination conflicts
→ perform filesystem move/rename
→ update active ownership identities when affected
→ return typed result
→ refresh affected tree branches
```

Destination root is represented explicitly rather than by an absolute path supplied by the renderer.

## Identity and ownership

For an unopened item, successful move changes only filesystem location and tree presentation.

For an actively owned Markdown file, Rust updates the owning `FileSession.canonical_path` and `path_owners` coherently after the filesystem move succeeds. The existing logical document/session lineage remains open in its owner window.

For a moved folder containing active descendant documents, the move is accepted only if Rust can update every affected active descendant identity coherently as one operation. Otherwise the move is rejected without partial Alizarin identity mutation.

No renderer-provided path becomes file authority.

## Validation

Rust rejects:

- source or destination no longer available;
- source outside the current FolderContext;
- destination outside the current FolderContext;
- a folder moved into itself or any descendant;
- destination name collision;
- unsafe/symlink traversal according to the existing FolderContext policy.

External filesystem races are surfaced as typed operation failures; the tree refreshes from authoritative filesystem state after completion/failure as appropriate.

## UI behavior

- dragging a file over a valid folder highlights that folder as the move target;
- dragging a file/folder to the tree root moves it to the current FolderContext root;
- dragging a folder into another valid folder moves the whole folder;
- invalid targets show no valid drop affordance;
- successful drop refreshes the affected source/destination branches;
- filesystem sort order remains authoritative after the move.

## Acceptance

Architecture/implementation acceptance must cover:

- file → folder;
- file → root;
- folder → folder;
- folder → root;
- self/descendant rejection;
- same-name destination rejection with no overwrite;
- active-file move keeps the same open logical document and updates ownership identity;
- folder move containing active descendant documents;
- external rename/delete race during drop;
- no absolute path exposed to renderer;
- macOS and Windows real pointer drag/drop behavior.

The implementation belongs to the R8B lightweight Files management slice.
