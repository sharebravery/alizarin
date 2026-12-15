# Alizarin R8 — Drag-to-Move Architecture Addendum

Status: **PROPOSED — part of PR #55 Architecture / Technical Design review**

This addendum specializes `R8_ARCHITECTURE.md §7`. Drag-to-move uses the same current-window `FolderContext`, Rust path authority and identity rules as the rest of Files management.

## Scope

Files and folders may be moved within the current window's authoritative `FolderContext`.

The rule is identical in `main` and `editor-*`; only the FolderContext root chosen when that window was created differs.

Renderer drag state is presentation-only. The renderer sends Rust-issued relative source/destination entry IDs. Rust re-resolves both under the current FolderContext at drop time.

The operation is filesystem Move, not Copy and not manual tree reordering.

## Shared mutation core

Rename and drag-to-move should reuse one Rust path-mutation core rather than maintaining separate identity algorithms.

```text
sidebar drop / rename
→ source entry id + destination parent/root + requested basename
→ Rust re-resolves under current FolderContext
→ acquire required path serialization in deterministic order
→ reject conflict / self / descendant / stale entry
→ perform filesystem rename/move
→ update active single-file identity when affected
→ typed result
→ refresh affected tree branches
```

Destination root is represented explicitly, never as an authoritative absolute path supplied by the renderer.

## Identity and ownership

For an unopened item, successful move changes filesystem location and tree presentation only.

For a directly active Markdown file, Rust preserves the existing logical document/session lineage and updates:

- `FileSession.canonical_path`;
- `path_owners` old key → new canonical key;

under the existing File Safety lock ordering and path serialization rules.

For v1, a folder rename/move/trash is rejected if the affected subtree contains any active Alizarin `FileSession`. R8 does not introduce a multi-window/multi-document identity transaction merely to support folder movement.

If the filesystem move succeeds but a later in-memory identity revalidation unexpectedly fails, fail closed and surface an explicit consistency error. Do not invent an unverified filesystem rollback that may overwrite a concurrent external change.

## Validation

Rust rejects:

- stale/missing source or destination;
- source outside current FolderContext;
- destination outside current FolderContext;
- folder moved into itself or a descendant;
- destination name collision;
- active-descendant folder mutation;
- unsafe/symlink traversal according to the existing canonical FolderContext policy.

External filesystem races are typed failures. The tree refreshes from authoritative filesystem state after completion/failure as appropriate.

## UI behavior

- valid folder/root target receives restrained drop affordance;
- file → folder/root;
- folder → folder/root;
- invalid targets do not show a valid drop affordance;
- successful drop refreshes affected source/destination branches;
- filesystem sort order remains authoritative for the affected branches, with the main Workspace root's first-write presentation defined in [R6 Files Sidebar](R6_FOLDER_SIDEBAR.md).

No multi-select drag, copy-drag, external Finder/Explorer import, drag-out export or manual ordering is part of R8.

## Acceptance

- file → folder;
- file → root;
- folder → folder;
- folder → root;
- self/descendant rejection;
- same-name rejection with no overwrite;
- stale source/destination race;
- active-file move keeps the same open logical document and ownership;
- folder move containing an active descendant is rejected with no filesystem mutation;
- concurrent source/destination moves cannot deadlock;
- filesystem-success / identity-revalidation failure is explicit and fail-closed;
- no absolute path becomes renderer authority;
- real pointer drag/drop works on macOS WKWebView and Windows WebView2.

The implementation belongs to the R8B lightweight Files-management slice.
