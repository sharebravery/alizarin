# Alizarin — R6 Folder / Sidebar / Multi-window Routing

Status: **Binding R6 Plan / Design Gate; implementation approved**

Owner decision — 2026-08-16: the remaining R5 Windows 11/WebView2 Phase / Integration Gate is explicitly **deferred, not passed**. It is no longer an entry blocker for R6 implementation and remains a release/platform-compatibility obligation. Do not reinterpret this deferral as cross-platform acceptance evidence.

This phase adds lightweight local-folder navigation without turning Alizarin into an IDE or workspace manager. Existing editor, document lifecycle, file-safety, UI Foundation and R5 fidelity/conflict contracts remain authoritative.

## 1. Goal

R6 adds one calm navigation surface:

```text
open folder
→ browse Markdown files in Files
→ select a file
→ existing Open lifecycle safely switches the document
```

Files and Outline share the existing single sidebar region. The sidebar remains collapsed by default.

## 2. Product scope

In scope:

- Open Folder… through a native folder picker;
- one folder context per editor window;
- Files / Outline tabs in the existing sidebar;
- lightweight nested folder navigation for `.md` / `.markdown` documents;
- current file restrained active emphasis;
- clicking a file routes through the existing dirty guard / Open / rollback / conflict-safe lifecycle;
- Outline derived from the active ProseMirror document;
- multi-window routing when the selected file is already owned by another Alizarin window;
- containment/symlink safety for folder navigation.

Out of scope:

- workspace/project system;
- multiple folder roots in one window;
- rename, move, delete, duplicate or create-file tree operations;
- general file manager;
- file watcher / automatic refresh;
- filesystem polling;
- search across folder contents;
- Git/source-control UI;
- drag-to-reorder/move files;
- generic renderer filesystem APIs;
- recent folders/favorites;
- folder-state persistence (R8);
- Source Mode/find-replace (R7);
- OS file associations / OS-open / Finder/Explorer reveal (R8).

Markdown file drop remains optional. Do not implement it in R6 unless separately approved.

## 3. Folder authority

`FolderContext` enters Rust authoritative per-window state in R6.

Conceptual shape:

```rust
struct FolderContext {
    canonical_root: PathBuf,
    display_name: String,
}

struct WindowState {
    epoch: u64,
    active: Option<FileSession>,
    folder: Option<FolderContext>,
}
```

Rules:

- each editor window may have zero or one FolderContext;
- multiple windows may browse the same folder;
- FolderContext does not own files and does not replace `path_owners`;
- `FileSession` / `path_owners` remain the only active writable-file identity authority;
- Rust stores canonical folder root, not renderer-controlled absolute navigation state;
- full Markdown is never stored in FolderContext;
- changing folder context does not change the active document or dirty state.

Opening a folder while editing a document outside that folder is valid. The current document remains open; the Files tab simply has no active-file highlight until a document inside the folder becomes active.

## 4. Folder API boundary

Keep renderer filesystem access task-oriented. Do not add generic read-directory/read-file/path APIs.

R6 should expose narrow semantic platform actions equivalent to:

```text
openFolder()
listFolderChildren(parentEntryId?)
prepareOpenFolderEntry(entryId)
```

`openFolder()`:

- native folder picker on privileged side;
- canonicalize selected existing directory;
- update only the caller window's FolderContext;
- return folder display metadata and immediate children.

`listFolderChildren(parentEntryId?)`:

- list only inside the caller window's authoritative FolderContext;
- immediate children only (lazy tree, not eager full recursive scan);
- return folders plus `.md` / `.markdown` regular files;
- deterministic name ordering: folders first, then files. Compare folder names and Markdown names before the extension case-insensitively, ordering digit runs by number. Use the case-insensitive full name, then the original name, to break ties;
- the main Workspace root presents newly materialized drafts at the top for that window, most recently created first. The renderer matches the exact first-write completion to a listed root file and keeps other entries in their existing order. Ordinary Open and Save keep the listing order. Reopening the Workspace window starts from the normal name order;
- hidden/system entries are not a special product feature in R6; follow normal directory listing unless unsafe/unreadable, but never expose unsupported files as selectable documents.

`prepareOpenFolderEntry(entryId)`:

- resolve entry against the Rust FolderContext;
- validate containment/canonical identity again at action time;
- require an existing regular `.md` / `.markdown` file;
- delegate into the same existing Open preparation core used by native Open;
- return the existing prepared/already-open/busy/read-failed semantics;
- never accept a renderer-supplied absolute writable path.

An entry id is a navigation identifier, not file authority. The renderer may retain it for UI expansion/selection, but Rust must re-resolve and revalidate every filesystem action.

## 5. Symlink and containment policy

R6 uses the conservative MVP rule:

- do not traverse directory symlinks in the Files tree;
- symlink entries are not selectable folder-navigation documents in R6;
- every folder child/action is resolved under the canonical FolderContext root;
- `..`, malformed ids, escaped paths and canonical targets outside the root are rejected;
- no string lowercasing/case-folding is used as filesystem identity;
- existing `FileSession` canonical-path rules remain unchanged.

This deliberately favors safety and simplicity over advanced symlink workspace behavior.

## 6. Open lifecycle reuse

Sidebar selection must not create a second document-switch path.

Add one explicit public lifecycle entry such as:

```text
openFolderEntry(entryId)
```

but implement it by reusing the existing controller identity lane and Open machinery:

```text
identity lane
→ readonly admission
→ drain queued Saves
→ Dirty Guard if needed
→ prepareOpenFolderEntry(entryId)
→ replaceMarkdown(prepared Markdown)
→ existing commitOpen(opId)
→ existing applyCommittedFileIdentity(...)
→ existing rollback / recovery behavior on failure
```

Native Open and folder-entry Open may have different preparation sources, but after preparation they must share the same lifecycle implementation.

Do not duplicate:

- Dirty Guard;
- Open replacement/commit logic;
- rollback;
- FileSession/path ownership;
- focus restoration;
- recovery-error handling.

If a folder entry is already actively owned by another window, preserve existing `already-open` semantics and focus that owner window through the existing platform window boundary. Do not open a second writable copy.

Selecting the active file again preserves the editor history, caret, and scroll position. The lifecycle queue checks the Rust folder snapshot before starting another Open. A successful switch through Files opens the new document at its start.

## 7. Files UI

Files and Outline remain tabs in the existing 232px-reference sidebar.

Files tab behavior:

- no folder: one quiet `Open Folder…` action and minimal empty state;
- folder open: show folder display name plus the tree;
- folders expand/collapse in place;
- file row shows filename only by default;
- active file uses restrained emphasis / small Alizarin signal;
- hover is neutral;
- no IDE connector lines, Git badges, file-operation toolbar, context-menu feature set, drag handles or status decorations;
- loading/error states remain compact inside the sidebar.

Expanded/collapsed tree state is renderer UI state only and may be React/Zustand-owned. It is not persisted in R6.

Opening/changing FolderContext must not automatically replace the document.

## 8. Outline

Outline is derived from the active editor document, never from a Markdown mirror or second parser.

Use an editor-facing query/subscription seam under `src/editor/` based on ProseMirror state.

Outline items contain only presentation/navigation data such as:

```ts
type OutlineItem = {
  level: 1 | 2 | 3 | 4 | 5 | 6
  text: string
  position: number
}
```

Rules:

- H1–H6 only;
- update from the active ProseMirror document when document content changes;
- no full Markdown is copied into React/Zustand;
- clicking an item scrolls/repositions the active editor through supported ProseMirror/editor APIs;
- heading navigation returns focus to the document/caret;
- empty document/no headings → quiet `No headings` state;
- active/nearest heading may use restrained accent, but no persistent line through the editor surface.

Do not import Milkdown/ProseMirror internals into general lifecycle/platform code.

## 9. Multi-window semantics

- FolderContext is per window and independent.
- New Window starts with no FolderContext in R6; folder persistence/inheritance is not automatic.
- one canonical file still has at most one active Alizarin editing authority.
- selecting a file already owned by another window focuses the owner instead of duplicating ownership.
- closing one window removes only its document/window/folder state; other windows and their FolderContexts remain intact.
- changing folder in one window never changes another window.

## 10. Error behavior

Folder errors must not enter document recovery-error unless authoritative document identity/content actually becomes unsafe.

Examples:

- folder picker canceled → no change;
- folder unreadable/list failure → compact Files-tab error; current document untouched;
- entry disappeared before click/open → typed folder-entry unavailable/read failure; current document untouched;
- containment violation/unsafe symlink → reject entry/action; current document untouched;
- document Open commit/rollback failure → existing lifecycle rules apply.

Do not render raw Rust/OS diagnostics as primary user copy.

## 11. Implementation slices

R6 should be implemented in small PRs:

### R6A — Rust FolderContext + typed folder APIs

- per-window FolderContext;
- native Open Folder;
- lazy children listing;
- containment/symlink safety;
- prepare folder entry through existing Open core;
- Rust tests only plus narrow platform-wrapper tests.

No final Files UI in this slice.

### R6B — Files sidebar + lifecycle routing

- Files empty/folder/tree UI;
- `openFolderEntry()` integrated into the existing DocumentLifecycleController identity/Open path;
- active-file presentation;
- already-open owner focus;
- targeted lifecycle + desktop E2E.

### R6C — Outline

- ProseMirror-derived heading query/subscription;
- Outline tab rendering;
- click-to-heading navigation;
- no Markdown mirror.

### R6D — R6 integration / acceptance

- multi-window isolation;
- dirty sidebar switch flows;
- folder errors/entry disappearance;
- responsive/sidebar interaction;
- phase-level real-product acceptance once after code freeze.

Do not combine R6 with R7/R8 work.

## 12. Verification

Follow `docs/REVIEW_PROCESS.md` and `docs/E2E_TESTING.md`.

During development/review:

- targeted Rust tests for folder identity/containment/listing;
- targeted lifecycle tests for folder-entry Open reuse;
- targeted UI tests for Files/Outline;
- targeted desktop E2E for representative real folder navigation and dirty switching.

Do not repeatedly run the full suite after each R6 slice.

At the R6 Phase Gate after all R6 PRs are code-review clear:

- one risk-appropriate automated regression;
- one real application acceptance over the complete folder → file switch → outline → multi-window journey;
- supported-platform checks only for R6 behaviors whose risk is platform/WebView-sensitive.

## 13. Acceptance criteria

R6 passes only when:

- opening/changing FolderContext never discards or changes the active document;
- Files shows only safe navigable folder/document entries;
- folder navigation cannot escape the selected canonical root;
- sidebar file switching reuses the existing dirty guard/Open lifecycle and cannot bypass file-safety/path ownership;
- already-open files do not create duplicate writable ownership;
- one window's FolderContext cannot mutate another's;
- Outline derives from ProseMirror and does not introduce a Markdown mirror;
- quiet-writing/sidebar visual contract remains intact;
- no generic filesystem bridge, watcher, polling loop, second lifecycle authority or new workspace architecture is introduced.
