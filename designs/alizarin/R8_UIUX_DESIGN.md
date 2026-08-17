# Alizarin R8 — Product / UI/UX Design Gate

Status: **APPROVED UI/UX DESIGN GATE — architecture / technical design pending**

Prototype: `Alizarin R8 Prototype v6.html`

This document freezes the R8 product and interaction direction that the architecture work must implement. It does **not** choose storage APIs, native plugins, persistence formats, or other implementation details.

## 1. Product direction

Alizarin is a **quiet Markdown document home**:

- default use should feel as low-friction as a document library: open Alizarin and write;
- Markdown files remain ordinary user-owned files on disk;
- arbitrary external `.md` / `.markdown` files remain first-class and editable in place;
- the default product remains editor-first: at rest, the screen is still `page + text + caret`.

The intended combination is:

> document-home convenience without giving up an open filesystem.

Do not expose “Bear mode”, “Typora mode”, “Workspace mode”, or similar mode switches to users.

## 2. Workspace model

The existing default workspace is promoted from a quiet materialization location into Alizarin's default document home.

Workspace rules:

- normal app launch enters the Workspace context;
- a new document starts focused and pristine;
- after the first real edit it materializes through the existing quiet-persistence rules into the default Workspace;
- the Workspace Sidebar displays the real Workspace directory tree;
- Workspace files stay ordinary Markdown files, not database rows or private document objects;
- the Sidebar may stay collapsed, so Workspace-first does not mean library-first visual chrome.

R8 does not add multiple workspaces, workspace switching, a workspace chooser, tags, collections, or database-backed organization.

## 3. Sidebar information architecture

The Workspace Sidebar is a full-height left split pane.

Visible hierarchy:

```text
Alizarin
Files    Outline

<real Workspace file tree>

Pinned
<explicitly pinned external Markdown files>

Settings
```

Rules:

- do not repeat a permanent `Workspace` heading above the file tree;
- `Files` is the real Workspace filesystem tree;
- `Pinned` is a separate virtual section and never pretends to be part of that tree;
- hide `Pinned` entirely when empty;
- `Settings` remains a low-contrast, persistent footer entry;
- the middle navigation region scrolls independently; Settings does not scroll away;
- no permanent status bar is added.

### Platform chrome

macOS:

- traffic lights and Alizarin branding share the compact top chrome region;
- the Sidebar does not reserve an extra empty titlebar-height block below the traffic lights.

Windows:

- do not reserve macOS-style empty traffic-light space;
- branding occupies the compact Sidebar top chrome normally;
- Windows caption buttons remain in their native right-side area.

## 4. File tree interaction

The tree should feel like a refined document navigator, not an IDE or full file manager.

- the whole row is a click target;
- folders use a restrained disclosure chevron;
- expand/collapse uses short, low-amplitude easing;
- hover is a very light surface change;
- active item uses a quiet surface plus a precise Alizarin state signal;
- long names truncate gracefully;
- avoid connector lines, Git-style badges, folder item counts, heavy cards, or decorative color;
- do not add search, drag/drop, manual sort, bulk selection, or IDE file-management chrome in R8.

## 5. External Markdown and windows

Alizarin is **single-window-first, multi-window-capable**.

Workspace document navigation happens in the Workspace window through the Sidebar.

External filesystem access is isolated by default:

- Finder / Explorer or `Open File…` may open an external Markdown file in an External File window;
- `Open Folder…` opens an External Folder context whose Sidebar represents that real folder;
- an external file does not automatically appear inside the Workspace file tree;
- there is no `Back to Workspace` affordance in the External Sidebar;
- multi-window remains a secondary capability for external context and deliberate side-by-side work, not the primary document-navigation model.

Exact instance reuse / OS-open routing is deferred to the R8 architecture contract.

## 6. Pinned external files

`Pinned` is the long-term memory mechanism for external Markdown that should remain in its original location.

A pinned item:

- points to the original external Markdown file;
- does not copy or move the file;
- is not a filesystem symlink;
- remains editable at its original location;
- is opened from the Workspace Sidebar as a normal active document;
- may show restrained origin context when needed for disambiguation.

Only external Markdown files can be pinned in R8.

Workspace files cannot be pinned because they already have a stable location in the Workspace tree. A future “Favorites” feature, if ever needed, would be a different product concept and is not part of R8.

### Pin entry points

For an External File:

- show a small contextual Pin action in the titlebar;
- keep the same action in the overflow / context menu as a secondary path;
- the pinned state must be visually neutral, without a red notification dot or attention badge.

## 7. Recent external files

Recent and Pinned serve different purposes.

- **Recent** = automatic, short-term recall;
- **Pinned** = explicit, stable, long-term recall.

Recent external files belong under `File → Open Recent`, not in the Sidebar. Do not add a `Recent` / `Recent External Files` Sidebar section in R8.

## 8. Context menus

Right-click menus are part of the R8 desktop interaction design.

### Workspace file

- Open
- Open in New Window
- Show in Finder / Show in File Explorer
- Move to Trash / Move to Recycle Bin

### Workspace folder

- Open
- Show in Finder / Show in File Explorer
- Move to Trash / Move to Recycle Bin

Moving a folder to Trash / Recycle Bin must make the destructive scope clear. R8 does not provide permanent deletion.

### Pinned external file

- Open
- Open in New Window
- Show in Finder / Show in File Explorer
- Remove from Pinned

Do **not** put physical file deletion next to `Remove from Pinned`; the Pinned section manages the reference, not ownership of the external file.

### External file

- Pin to Workspace / Remove from Pinned when applicable
- Open in New Window
- Show in Finder / Show in File Explorer

### Editor body

Use the normal editing context-menu semantics such as Cut / Copy / Paste / Select All. Exact native-vs-app-owned implementation is deferred to technical design.

## 9. Destructive file behavior

Workspace cleanup is a minimum document-home capability.

R8 may support moving Workspace files and folders to the operating system Trash / Recycle Bin.

Rules:

- no permanent delete command;
- use system trash semantics;
- show a lightweight confirmation where accidental removal would be costly;
- active-document identity, quiet persistence, folder state and recovery safety must be addressed explicitly in the architecture / acceptance contract before implementation.

Rename, arbitrary move, drag/drop reorganization and bulk file management remain out of scope for R8.

## 10. Settings

R8 uses a compact Alizarin-owned single-page Settings dialog, not an in-editor route and not a separate Settings window.

Entry points:

- native application menu;
- titlebar overflow;
- persistent low-contrast Sidebar footer entry;
- standard platform shortcut (`Cmd+,` on macOS, `Ctrl+,` on Windows).

Initial settings:

- Theme: Pure / Paper / Dark / Pompon;
- Editor text size;
- Show word count;
- Remember sidebar state.

Settings live-apply and persist. Do not add Apply / Save / Reset controls solely for convention.

### Editor text size

The setting affects writing content only:

- WYSIWYG editor content;
- Source Mode editor content;
- heading scale derived from the editor text-size preference.

It does not independently resize Sidebar, menus, Settings, titlebar or other application chrome. UI scaling and accessibility remain an OS/platform responsibility.

## 11. Themes

Pure remains the default.

R8 activates the already-approved Paper / Dark / Pompon token families. Theme is application-wide, not document metadata.

Pompon remains a white writing surface with yellow used as a restrained state/brand signal; do not create a yellow page wash.

## 12. Word count

Word count is optional and off by default.

When enabled, it may appear next to restrained document identity in the titlebar. It must not create a permanent status bar.

Presentation priority:

1. conflict / error;
2. saving state;
3. word count.

The exact Markdown-aware counting algorithm is deferred to technical design / acceptance criteria.

## 13. Export and native menus

R8 keeps the previously approved direction:

- HTML export;
- reliable PDF / print flow;
- export never mutates the Markdown source;
- export uses a neutral document presentation rather than inheriting the current writing theme;
- native application menus provide the full desktop command catalog;
- the compact titlebar overflow remains a quick cross-platform surface rather than disappearing.

On Windows, the Alizarin overflow remains on the right side of the Alizarin command area but must be visually separated from native caption buttons. It should not move to the left merely to differ from macOS.

## 14. R8 UI/UX non-goals

Do not add in this design phase:

- multiple workspaces or workspace chooser;
- import/copy-to-workspace workflow;
- filesystem symlink workflow;
- drag/drop file organization;
- Sidebar search;
- favorites for Workspace files;
- tags / collections / backlinks / graph;
- rename / arbitrary move / bulk file management;
- separate UI font-size preferences;
- custom theme editor;
- export CSS/customization/DOCX;
- auto-updater or account/cloud UI;
- Linux v1 support.

## 15. Prototype-only controls

The bottom scene/theme/platform review dock in `Alizarin R8 Prototype v6.html` exists only to inspect the design. It is not production UI.

The prototype must allow review of at least:

- quiet default editor;
- Workspace Sidebar;
- Pinned external document;
- External File context and Pin state;
- Settings dialog;
- macOS and Windows chrome variants;
- right-click menus;
- Trash / Recycle Bin confirmation presentation.

## 16. Next gate

Do not implement this design directly from the prototype.

Next phase is **R8 Architecture / Technical Design**, which must resolve at least:

- single preferences authority and cross-window propagation;
- Workspace authority vs FolderContext boundaries;
- persistent external-file reference identity and missing/moved-file behavior;
- Recent storage semantics;
- external/Workspace window ownership and OS-open routing;
- canonical path ownership across pinned and multi-window opens;
- safe Trash / Recycle Bin lifecycle behavior;
- context-menu command routing;
- native menu/platform integration;
- export pipeline;
- test and real-desktop acceptance strategy.

Only after the technical design is approved should the binding R8 RFC / implementation plan be written and handed to the execution AI.
