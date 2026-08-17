# Alizarin Design Functional Scope

Status: **R8 Product / UI/UX Design Gate approved; architecture / technical design pending. `docs/PRD.md` remains the binding product baseline until the R8 RFC updates it.**

R3.5–R7 production work is complete. `Alizarin Prototype v6.html` remains the approved editor interaction reference. `Alizarin R8 Prototype v6.html` is the approved R8 Workspace / desktop UX reference.

## Core product behavior represented

- quiet WYSIWYG Markdown writing with Source Mode as a secondary representation;
- ordinary `.md` / `.markdown` files;
- existing quiet New / Open / Save / Save As / autosave / recovery lifecycle;
- Workspace-first default document home while remaining editor-first visually;
- real Workspace file tree in the Files Sidebar;
- Files / Outline navigation;
- explicit Pinned references for long-lived external Markdown files;
- automatic Recent external files through `File → Open Recent`, not the Sidebar;
- external single-file and folder contexts without copying external files into Workspace;
- single-window-first document navigation with secondary multi-window capability;
- contextual right-click menus for files/folders/pinned items/editor;
- Workspace Move to Trash / Recycle Bin as the only R8 destructive file action;
- native menu + OS integration direction;
- optional word count without permanent status bar;
- Pure / Paper / Dark / Pompon runtime themes;
- compact Settings dialog with a persistent low-contrast Sidebar footer entry.

## Quiet-writing interaction contract

At rest:

```text
page + text + caret
```

Workspace-first does **not** add a dashboard, welcome screen, library homepage, permanent toolbar, or always-visible file navigator. The Sidebar may remain collapsed.

Alizarin's R8 direction is a quiet Markdown document home: low-friction daily document navigation while preserving ordinary user-owned files and direct external-file editing.

## Workspace / external-file design boundary

Workspace:

- normal app home;
- real filesystem tree;
- new edited documents materialize into the default Workspace through existing quiet persistence.

Pinned:

- external Markdown only;
- persistent reference to the original file;
- no copy, move or symlink;
- separate from the Workspace tree;
- no red status dot or notification styling.

Recent:

- automatic short-term recall;
- native File menu only;
- never an automatic Sidebar collection.

External files/folders:

- remain at original locations;
- are not silently added to Workspace;
- may use secondary windows / folder contexts as defined by the later architecture contract.

## Sidebar / desktop shell

- full-height left split pane;
- Files / Outline remain the primary views;
- no permanent `Workspace` heading above the tree;
- Pinned is hidden when empty;
- middle navigation area scrolls independently;
- Settings is a stable low-contrast footer action;
- macOS traffic lights share compact top chrome with brand layout;
- Windows does not inherit a blank macOS traffic-light spacer;
- titlebar/editor remain visually quiet and continuous.

## Planned settings — R8

- theme;
- editor text size (Visual + Source content only);
- optional word count, off by default;
- remember sidebar state.

Do not add separate Sidebar/menu/UI font-size controls in R8.

## Context-menu scope — R8

Workspace file/folder:

- Open where applicable;
- Open in New Window where applicable;
- Show in Finder / File Explorer;
- Move to Trash / Recycle Bin.

Pinned external file:

- Open;
- Open in New Window;
- Show in Finder / File Explorer;
- Remove from Pinned.

External file:

- Pin to Workspace / Remove from Pinned;
- Open in New Window;
- Show in Finder / File Explorer.

No permanent delete command.

## Explicit non-scope

Do not design or imply implementation without a future approved scope change:

- multiple workspaces / workspace chooser;
- tags / collections / database-backed library;
- Sidebar Recent section;
- Workspace-file Favorites;
- import/copy-to-workspace or symlink workflows;
- drag/drop, arbitrary move, rename, bulk selection or full file-manager behavior;
- Sidebar search;
- command palette as baseline;
- focus/typewriter mode;
- frontmatter editor UI;
- Mermaid/Math/lint/broken-link systems;
- plugin/extension marketplace;
- AI/chat/collaboration/cloud/account features;
- database/canvas/backlink/graph concepts;
- Linux release support in v1.

## Current gates

- R3.5 editor design / production editor: ✅ approved and implemented;
- R4 lifecycle UX / implementation: ✅ complete;
- R5 Markdown fidelity / lifecycle hardening: ✅ complete;
- R6 folder/sidebar + quiet persistence: ✅ complete;
- R7 Source Mode / Find / Replace: ✅ complete;
- R8 Product / UI/UX Design Gate: ✅ approved;
- R8 Architecture / Technical Design: ▶ next;
- R8 binding RFC / implementation tasks: ○ after architecture approval.
