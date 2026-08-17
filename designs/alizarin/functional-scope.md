# Alizarin Design Functional Scope

Status: **R8 Product / UI/UX baseline PROPOSED — awaiting review. `docs/PRD.md` remains the product baseline; Architecture / Technical Design has not started.**

R3.5–R7 production work is complete. `Alizarin Prototype v6.html` remains the approved editor interaction reference. `Alizarin R8 Prototype v6.html` is the proposed R8 Workspace / desktop UX review artifact.

## Core product behavior represented

- quiet WYSIWYG Markdown writing with Source Mode as a secondary representation;
- ordinary `.md` / `.markdown` files;
- existing quiet New / Open / Save / Save As / autosave / recovery lifecycle;
- `Default Workspace` as Alizarin's internal default Markdown document home;
- normal launch / New Window into Default Workspace context with Untitled ready to write;
- real Workspace file tree in Sidebar `Files`, without a permanent `Workspace` heading;
- Files / Outline navigation;
- app-internal navigation that is single-window-first;
- OS-originated Markdown opens that preserve existing work and open independently by default;
- external single-file and FolderContext scenarios without inventing separate user-facing modes;
- `File → Open Recent` for up to 10 recent named Markdown files, without Sidebar Recent;
- compact desktop context menus limited to open/open-new-window/reveal and normal editor editing commands;
- native menu / OS integration Product/UIUX direction;
- optional word count without permanent status bar;
- Pure / Paper / Dark / Pompon R8 theme direction;
- compact single-page Settings dialog with native-menu, titlebar-overflow, Sidebar-footer, and shortcut entry points.

## Quiet-writing interaction contract

At rest:

```text
page + text + caret
```

Workspace-first does **not** add a dashboard, welcome screen, library homepage, permanent toolbar, always-visible file navigator, or user-facing Workspace mode.

## Default Workspace / external context boundary

`Default Workspace`:

- real internal product concept and default Markdown document home;
- normal launch context;
- `New Window` context;
- default materialization home for ordinary Alizarin-created documents;
- Sidebar `Files` root in the default context.

Product scenario names may include `Workspace Window`, `External File Window`, and external FolderContext. They describe one Editor Window product surface in different contexts and do not require separate technical window classes, lifecycle copies, document ownership systems, command systems, or state models.

Routing UX:

- Workspace Sidebar file click → current window switches document;
- `Open File…` → current window opens the target through the existing Open lifecycle and keeps current FolderContext;
- `Open Folder…` → current window changes FolderContext and keeps current document;
- `Open in New Window` → explicit secondary window action;
- already-owned canonical file → focus owner;
- Finder / Explorer / OS-open → independent target-file window by default, without replacing current work;
- OS-open cold start → target-file window only, no extra empty Workspace Window;
- external-file window may use target parent as implicit FolderContext.

Product principle:

> **App-internal navigation is single-window-first; OS-originated document opens preserve existing work and open independently.**

## Sidebar / desktop shell

- full-height left split pane;
- Files / Outline remain the primary views;
- no permanent `Workspace` heading above the Default Workspace tree;
- middle navigation area scrolls independently;
- Settings is a stable low-contrast footer action;
- macOS traffic lights share compact top chrome with the Sidebar brand layout;
- Windows does not inherit a blank macOS traffic-light spacer;
- titlebar/editor remain visually quiet and continuous;
- no Pinned/Favorites or Recent section in R8 v1.

## Open Recent — R8

`File → Open Recent` contains recently successfully opened/saved named Markdown files:

- Workspace and external files may appear;
- no Untitled entries;
- no folders;
- canonical-file dedupe;
- most-recent-first;
- maximum 10;
- retained across restart;
- `Clear Recent` at submenu bottom;
- no recent folders and no Sidebar Recent section.

## Planned settings — R8

Compact single-page dialog, live apply, no Apply / Save / Reset:

- Theme — Pure / Paper / Dark / Pompon;
- Editor text size — default `16px`, range `13–24px`, step `1px`;
- Show word count — off by default;
- Remember sidebar state — on by default.

Editor text size changes only WYSIWYG/Source content and derived heading scale, not application chrome.

Remember sidebar state stores only:

- visible/collapsed;
- Sidebar width;
- Files/Outline active tab.

It does not store tree expansion, scroll position, selected row, external FolderContext or external-folder history.

## Word count — R8

- off by default;
- when enabled, appears in the titlebar right-side metadata area immediately before overflow;
- hides before higher-priority metadata on narrow windows;
- lifecycle saving/conflict/error presentation outranks word count;
- no permanent status bar.

## Export / Print — R8

File menu commands are independent:

- Export as HTML…
- Export as PDF…
- Print…

Use neutral derived presentation, do not inherit the active writing theme, and never mutate Markdown source. No unified Export configuration dialog.

## Native menu IA — R8

macOS top level:

- Alizarin
- File
- Edit
- View
- Window
- Help

Windows top level:

- File
- Edit
- View
- Window
- Help

File:

- New Document
- New Window
- Open File…
- Open Folder…
- Open Recent
- Save
- Save As…
- Export as HTML…
- Export as PDF…
- Print…
- Close Window

Edit retains normal editing plus R7 Find / Replace. View contains Toggle Sidebar / Files / Outline / Source Mode. macOS Settings belongs in the app menu; Windows Settings belongs in File; Windows About belongs in Help.

## Context-menu scope — R8

Markdown file:

- Open;
- Open in New Window;
- Show in Finder / Show in File Explorer.

Folder:

- Show in Finder / Show in File Explorer.

Editor:

- normal Cut / Copy / Paste / Select All semantics.

No Pin, Trash/Delete, rename, move, duplicate or other file-management actions.

## Explicit R8 v1 non-scope

- Pinned / Favorites;
- in-app Trash / Recycle Bin / Delete;
- multiple workspaces;
- Workspace chooser / switcher;
- independent user-facing Workspace / External modes or separate product systems for those scenarios;
- Sidebar Recent;
- recent folders;
- external FolderContext persistence;
- external folder history;
- tree expansion persistence;
- Sidebar scroll-position persistence;
- rename / move / duplicate / drag-drop / bulk file operations;
- Sidebar search;
- tags / collections / backlinks / database library;
- tabs;
- import / copy-to-workspace;
- symlink management UI;
- custom theme editor;
- UI / chrome font-size settings;
- Export customization / custom CSS / DOCX;
- account / cloud;
- auto-updater UI;
- Linux v1;
- language selector / full localization UI.

Do not list `Workspace Window`, `External File Window`, or external FolderContext themselves as non-goals; only separate user modes/product systems for those scenarios are excluded. Technical implementation is deferred to Architecture.

## Current gates

- R3.5 editor design / production editor: ✅ approved and implemented;
- R4 lifecycle UX / implementation: ✅ complete;
- R5 Markdown fidelity / lifecycle hardening: ✅ complete;
- R6 folder/sidebar + quiet persistence: ✅ complete;
- R7 Source Mode / Find / Replace: ✅ complete;
- R8 Product / UI/UX Design Gate: ◐ **PROPOSED — awaiting review**;
- R8 Architecture / Technical Design: ○ after Product/UIUX approval;
- R8 binding RFC / implementation tasks: ○ after Architecture approval.
