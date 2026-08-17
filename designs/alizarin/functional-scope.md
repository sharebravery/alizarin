# Alizarin Design Functional Scope

Status: **current approved design baseline plus R8 Product / UI/UX additions APPROVED — Product & UIUX Design Gate PASS. `docs/PRD.md` is authoritative for product scope; Architecture / Technical Design has not started.**

R3.5–R7 production work is complete. `Alizarin Prototype v6.html` remains the approved editor interaction reference. `Alizarin R8 Prototype v6.html` is the approved R8 Workspace / desktop UX artifact.

## Existing approved / binding design baseline

Core behavior already established before R8:

- WYSIWYG / Live Preview Markdown editing;
- ordinary `.md` / `.markdown` files;
- New / Open / Save / Save As with dirty/conflict-safe local lifecycle;
- Open Folder with lightweight Files / Outline sidebar;
- Source Mode as a secondary capability;
- Chinese IME-safe editing as a release requirement;
- selection-triggered formatting toolbar only for meaningful selection;
- contextual link editing;
- direct task-list checkbox interaction;
- contextual table controls only while a table is active;
- sidebar collapsed by default;
- transient save/dirty feedback, not a permanent status bar;
- Pure production theme plus shared theme-token architecture;
- Paper / Dark / Pompon runtime themes later in R8;
- settings from menu/shortcut, never required before writing.

Supported v1 design targets remain:

- Windows 11;
- macOS 14+;
- Linux deferred.

Native window chrome may differ by platform. Writing behavior, lifecycle semantics and contextual editor interaction must remain equivalent.

## Quiet-writing interaction contract

At rest:

```text
page + text + caret
```

Baseline excludes:

- permanent formatting toolbar;
- default block drag handles;
- persistent block `+`;
- baseline slash menu;
- current-block boxes/hover chrome around ordinary paragraphs;
- persistent table/link controls outside active context;
- startup workspace chooser/editor-mode chooser.

Alizarin is closer to Typora than to Notion, an IDE, a CMS, or a block workspace.

## Brand / shell baseline

- primary mark: simplified pompon chrysanthemum;
- shared floral geometry reused across themes;
- theme-specific color/opacity allowed;
- sidebar floral mark decorative and low contrast;
- floral decoration never enters the writing column;
- minimal titlebar and document-dominant layout;
- titlebar and editor form one continuous visual plane with no full-width horizontal divider/shadow between them.

## Approved R8 Product / UIUX additions

### Default Workspace / external context boundary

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

> **App-internal navigation is single-window-first; OS-originated document opens preserve existing work and open independently.**

### Sidebar / desktop shell

- full-height left split pane;
- Files / Outline remain the primary views;
- no permanent `Workspace` heading above the Default Workspace tree;
- expanded divider is draggable;
- preferred width `232px`, normal min `200px`, max `360px`;
- responsive shell may temporarily clamp rendered width without overwriting remembered preferred width;
- clean first launch remains collapsed;
- middle navigation area scrolls independently;
- Settings is a stable low-contrast footer action;
- macOS traffic lights share compact top chrome with the Sidebar brand layout;
- Windows does not inherit a blank macOS traffic-light spacer;
- titlebar/editor remain visually quiet and continuous;
- no Pinned/Favorites or Recent section in R8 v1.

### Open Recent — R8

`File → Open Recent` contains recently successfully opened/saved named Markdown files:

- Workspace and external files may appear;
- no Untitled entries;
- no folders;
- canonical-file dedupe;
- most-recent-first;
- maximum 10;
- retained across restart;
- `Clear Recent` at submenu bottom;
- selecting an item uses the same current-window Open lifecycle as `Open File…`;
- current FolderContext remains unchanged;
- target already owned → focus owner;
- Open failure leaves current document and FolderContext unchanged and uses the existing Open-failure UX;
- no Recent-specific lifecycle;
- no recent folders and no Sidebar Recent section.

### Settings / preferences — R8

Compact single-page dialog, live apply, no Apply / Save / Reset:

- Theme — Pure / Paper / Dark / Pompon;
- Editor text size — default `16px`, range `13–24px`, step `1px`;
- Show word count — off by default;
- Remember sidebar state — on by default.

Theme, Editor text size, Show word count, and Remember sidebar state are application-wide preferences and persist across restart. Theme, Editor text size, and Show word count immediately synchronize to all currently open windows.

Editor text size changes only WYSIWYG/Source content and derived heading scale, not application chrome.

Sidebar current state remains per-window:

- visible/collapsed;
- preferred width;
- Files/Outline active tab.

Remember sidebar state ON makes the most recently recorded values defaults for future New Window windows and the next launch without forcing other already-open windows to change. OFF does not reset the current window; future windows / launches use `collapsed / 232px / Files`.

It does not remember tree expansion, scroll position, selected row, external FolderContext or external-folder history.

### Word count — R8

- off by default;
- when enabled, appears in the titlebar right-side metadata area immediately before overflow;
- hides before higher-priority metadata on narrow windows;
- lifecycle saving/conflict/error presentation outranks word count;
- no permanent status bar.

### Export / Print — R8

File menu commands are independent:

- Export as HTML…
- Export as PDF…
- Print…

Use neutral derived presentation, do not inherit the active writing theme, and never mutate Markdown source. No unified Export configuration dialog.

### Native menu IA — R8

macOS top level: Alizarin / File / Edit / View / Window / Help. Windows top level: File / Edit / View / Window / Help.

File contains New Document, New Window, Open File…, Open Folder…, Open Recent, Save, Save As…, Export as HTML…, Export as PDF…, Print…, Close Window. Edit retains normal editing plus R7 Find / Replace. View contains Toggle Sidebar / Files / Outline / Source Mode. macOS Settings belongs in the app menu; Windows Settings belongs in File; Windows About belongs in Help.

### Context-menu scope — R8

Markdown file: Open / Open in New Window / Show in Finder or File Explorer. Folder: Show in Finder or File Explorer. Editor: normal Cut / Copy / Paste / Select All semantics.

No Pin, Trash/Delete, rename, move, duplicate or other file-management actions.

## Existing explicit non-scope — preserved

Do not design or imply implementation without future approval:

- full workspace/project management;
- general file-manager rename/move/drag-drop workflows;
- command palette as baseline;
- focus/typewriter mode;
- frontmatter editor UI;
- Mermaid/Math/lint/broken-link systems;
- plugin/extension marketplace;
- AI/chat/collaboration/cloud/account features;
- database/canvas/backlink/graph concepts;
- Linux release support in v1.

## Additional explicit R8 v1 non-scope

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
- Pre-R4 platform foundation: ✅ complete;
- R4 lifecycle UX: ✅ approved;
- R4 lifecycle implementation: ✅ complete;
- R5 Markdown fidelity / lifecycle hardening: ✅ complete;
- R6 folder/sidebar + quiet persistence: ✅ complete;
- R7 Source Mode / Find / Replace: ✅ complete;
- R8 Product & UIUX Design Gate: ✅ **PASS / APPROVED**;
- R8 Architecture / Technical Design: ○ next gate after Product & UIUX Design Gate PASS;
- R8 binding RFC / implementation tasks: ○ after Architecture approval.
