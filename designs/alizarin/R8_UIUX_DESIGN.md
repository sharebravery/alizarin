# Alizarin R8 — Product / UI/UX Design Gate

Status: **APPROVED — Product & UIUX Design Gate PASS; Architecture / Technical Design Gate PASS; current work is a binding R8 UI/UX Delta correction**

Prototype: `Alizarin R8 Prototype v6.html`

This document records the approved R8 Product/UIUX baseline plus the current binding UI/UX Delta. The Product/UIUX Gate and Architecture / Technical Design Gate have both passed. Architecture authority now lives in the binding R8 architecture documents; this design file does not reopen those technical decisions.

## R8 UI/UX Delta — Architecture-aligned correction

Status: **BINDING DESIGN DELTA — derived only from approved R8 Product Amendment + Architecture Review resolutions**

This is a narrow correction to the approved R8 Product/UIUX baseline after Architecture Review. It does not reopen or redesign the Editor, Source Mode, Find/Replace, lifecycle surfaces, themes, or other frozen interaction areas.

When this Delta conflicts with older wording later in this document, this Delta wins. Binding sources, in order:

1. `docs/R8_PRODUCT_AMENDMENT.md`;
2. `docs/R8_ARCHITECTURE_REVIEW_RESOLUTION.md`;
3. `docs/R8_ARCHITECTURE.md`;
4. the original approved R8 Product/UIUX baseline below.

### Settings delta

Keep the existing compact, single-page Settings dialog and the existing four controls:

- Theme — Pure / Paper / Dark / Pompon;
- Editor text size;
- Show word count;
- Remember sidebar state.

Add one approved row:

- **Workspace Folder** — show the configured path/value quietly, with native `Change…`.

Workspace Folder behavior/presentation:

- choosing a directory saves the preference immediately;
- the current process Workspace, current windows, current documents and current FolderContexts do not change;
- the new folder takes effect only on the **next full Alizarin launch**;
- express that with one light helper line, e.g. `Takes effect after restarting Alizarin.`; after a change, a concise `Saved. Takes effect after restarting Alizarin.` state is sufficient;
- no Apply / Save / Reset buttons;
- do not imply file migration, copy, merge, move or deletion from the previous Workspace.

### Files Sidebar delta

Files / Outline remains the approved information architecture. The Sidebar remains quiet and document-oriented, but lightweight Files management is now approved inside the current window's FolderContext:

- New Markdown File;
- New Folder;
- Rename;
- Move to Trash / Move to Recycle Bin;
- Show in Finder / Show in File Explorer;
- Open;
- Open in New Window;
- drag file/folder to move inside the current FolderContext.

Presentation/interaction constraints:

- direct Sidebar divider resize stays `200–360px`, preferred/default `232px`;
- no permanent Files toolbar is added;
- create/rename stays inline or locally anchored to the tree;
- file/folder context menus stay compact;
- Trash/Recycle Bin is separated from ordinary navigation/rename actions but not dramatized;
- drag means Move, never Copy;
- valid drop target uses a quiet target surface/outline based on Alizarin semantic tokens;
- invalid drop target uses a restrained rejection surface + non-drop cursor; no large red alarm fill;
- collisions, self/descendant rejection, active-document rules and other validity come from binding Architecture and are not redefined by the prototype;
- filesystem ordering remains authoritative; do not suggest manual sorting/reordering.

Recommended compact context-menu IA:

Markdown file:

- Open
- Open in New Window
- Rename
- Show in Finder / File Explorer
- Move to Trash / Recycle Bin

Folder:

- New Markdown File
- New Folder
- Rename
- Show in Finder / File Explorer
- Move to Trash / Recycle Bin

Files root/background:

- New Markdown File
- New Folder

### Workspace Home delta

`main` is the stable Workspace Home anchor, not a separate editor product mode.

A file-born secondary `editor-*` window:

- is created from one concrete Markdown file;
- gets that file's parent directory as its initial FolderContext;
- shows that parent directory in Files, Typora-style;
- otherwise uses the same editor, lifecycle, theme, Sidebar and Files management as `main`.

Secondary windows expose one restrained **Go to Workspace** action in titlebar/menu surfaces. It means only:

- restore/focus `main`, or recreate/focus `main` if it does not exist;
- do not convert the secondary into Workspace;
- do not change the invoking window's current FolderContext, active document, dirty state or ownership;
- leave the invoking secondary window open and unchanged.

For a Workspace file intentionally open in a secondary window, expose **Show in Workspace** only in that secondary window's restrained overflow/menu surface:

- availability: only while the current file belongs to the effective Default Workspace;
- external-file secondary windows do not show or enable this action;
- action: focus/restore `main` and reveal/highlight that file in the Workspace Files tree;
- do **not** open the file in `main`;
- do **not** transfer canonical ownership or change the invoking secondary window;
- this is distinct from **Go to Workspace**, which only returns/focuses the Workspace Home without targeting a file.

A shortcut entry for Go to Workspace remains allowed by the approved Product Amendment, but the **exact accelerator is not frozen by this design**, and the prototype must not display an invented concrete key combination. **Before R8C2 implementation begins, ChatGPT / command-design review must freeze the concrete accelerator against the existing shortcut/conflict matrix. The execution agent must not choose the shortcut. Until that accelerator is formally frozen, implementation must not invent a temporary accelerator.**

Window identity remains lightweight:

- `main` may show one restrained Home/Workspace marker in Files root/titlebar;
- secondary windows show ordinary folder identity;
- both use the same selected theme and same full-window visual language;
- do not use different whole-window background colors, role themes, large badges or user-facing modes.

### Routing / menu cleanup delta

The generic `New Window` command and generic `Open Folder…` command are removed from R8.

Binding visible routing:

- Files-row click → current window, FolderContext unchanged;
- Open in New Window → concrete file-born secondary unless target already has an owner;
- app-level Open File…, Open Recent and OS-originated file-open → Workspace target routes to/focuses `main`; external target routes to/focuses a file-born secondary;
- New Document → focus/recreate `main`;
- canonical owner always wins and is focused instead of creating another writer.

Menus/titlebar should reflect the current semantic commands without creating a permanent toolbar. Do not reintroduce generic New Window or Open Folder.

The titlebar and editor remain one continuous visual plane. No full-width divider, contrasting titlebar fill or permanent action strip is added.

### Required prototype review states

The R8 prototype must now visibly review:

1. main Workspace window;
2. external secondary file-born window;
3. Workspace-member secondary window with `Go to Workspace` plus conditional `Show in Workspace` in overflow/menu;
4. Settings including Workspace Folder + `Change…` + next-full-launch messaging;
5. Files context menu with the approved lightweight management actions;
6. Sidebar resize across `200–360px`;
7. drag valid state;
8. drag invalid state.

Prototype scene/theme/platform switches remain design-review-only controls and must not ship.

### Delta non-goals

This correction does not add or redesign:

- Editor/WYSIWYG behavior;
- Source Mode;
- Find / Replace;
- lifecycle/conflict/recovery dialogs;
- tabs;
- Sidebar search;
- tags/collections/backlinks;
- full file-manager breadth or bulk operations;
- manual sort/reorder;
- Workspace migration UI;
- separate Workspace/external visual themes;
- a permanent toolbar;
- any capability not already approved by the binding R8 documents.

## 1. Product direction

Alizarin is a **quiet Markdown document home** with an open filesystem.

- normal launch gives the user a ready-to-write document immediately;
- Alizarin-created daily documents have a Default Workspace home;
- Markdown remains ordinary user-owned `.md` / `.markdown` files;
- external Markdown remains first-class and editable at its original location;
- the default visual contract remains `page + text + caret`.

The intended product principle is:

> document-home convenience without giving up an open filesystem.

Do not expose “Workspace mode”, “External mode”, “Bear mode”, “Typora mode”, or any comparable user-facing mode switch.

## 2. Default Workspace

`Default Workspace` remains a real internal product concept.

It is Alizarin's default Markdown document home:

- normal app launch enters Default Workspace context;
- `New Window` enters Default Workspace context;
- a new window starts with an Untitled document ready to write;
- ordinary Alizarin documents created by quiet persistence default to the Workspace;
- Sidebar `Files` browses the Workspace file tree in the default context;
- Workspace files remain ordinary Markdown files on disk.

The UI does **not** need a permanent `Workspace` title above the file tree. R8 v1 does not add a Workspace chooser, switcher, settings surface, or explicit Workspace mode.

For product discussion, **Workspace Window** means an ordinary Editor Window whose current product context is Default Workspace. It is a scenario name, not a requirement for a separate technical window type.

## 3. Editor Window contexts

R8 describes one Editor Window product surface operating in different contexts.

Useful product scenario names are:

- **Workspace Window** — an Editor Window in Default Workspace context;
- **External File Window / external-file context** — an Editor Window displaying an external Markdown file, often from an OS-originated open;
- **external FolderContext** — the result of explicitly opening an external folder, or an implicit parent context when appropriate.

These names do **not** define separate technical window classes or independent product modes.

Product/UIUX specifically does not require separate `WorkspaceWindow`, `ExternalFileWindow`, or `ExternalFolderWindow` implementations. It must not imply duplicated lifecycle, document ownership, command systems, or window state models. The technical model remains a later Architecture decision.

## 4. Window and routing UX

Freeze these user-visible rules:

### Normal launch

```text
Normal app launch
→ one Workspace Window
→ Untitled document
→ Default Workspace context
→ editor ready to write
```

### New Window

```text
New Window
→ new Workspace Window
→ Untitled document
→ Default Workspace context
```

### Workspace Sidebar navigation

```text
Workspace Sidebar file click
→ current window switches active document
```

If the target canonical file is already owned by another Alizarin window, focus the existing owner instead of creating a competing writer.

### File → Open File…

```text
Open File…
→ current window uses the existing Open lifecycle
→ target file becomes the active document
→ current FolderContext remains unchanged
```

This is app-internal navigation and therefore remains single-window-first.

### File → Open Folder…

```text
Open Folder…
→ current window changes FolderContext
→ current active document remains unchanged
```

FolderContext is navigation context, not a forced document switch.

### Open in New Window

`Open in New Window` is an explicit secondary action. It creates a new Editor Window for the target unless that canonical file is already owned, in which case Alizarin focuses the owner.

### Finder / Explorer / OS-originated open

OS-originated `.md` / `.markdown` opens preserve existing work:

- do not replace a window where the user is currently working;
- by default open the target independently in another Editor Window;
- if the target canonical file is already owned, focus its owner instead of opening a duplicate;
- if Alizarin is cold-started by the OS-open, open only the target-file window and do **not** also create an empty Workspace Window;
- an external-file window may use the target file's parent as an implicit FolderContext.

Product principle:

> **App-internal navigation is single-window-first; OS-originated document opens preserve existing work and open independently.**

## 5. Sidebar information architecture

The Sidebar remains a full-height left split pane and is collapsed by default on a clean first run.

Default Workspace hierarchy:

```text
Alizarin
Files    Outline

<real Default Workspace file tree>

Settings
```

Rules:

- do not repeat a permanent `Workspace` heading above the tree;
- `Files` shows the real Workspace filesystem tree in Default Workspace context;
- `Outline` derives from the active document;
- the middle navigation region scrolls independently;
- `Settings` remains a low-contrast persistent footer action and does not scroll away;
- when expanded, the Sidebar divider is directly draggable to resize the Sidebar;
- default / preferred Sidebar width is `232px`;
- normal resize range is `200px` minimum to `360px` maximum;
- when window space is insufficient, the responsive shell may temporarily clamp the rendered Sidebar below its preferred width; this temporary clamp does not overwrite the remembered preferred width;
- clean first launch remains collapsed;
- no `Pinned`, Favorites, or Recent section is added in R8 v1;
- no permanent status bar is added.

### Platform chrome

macOS:

- traffic lights and Alizarin branding share compact top chrome;
- do not reserve a second empty titlebar-height block below the traffic lights.

Windows:

- do not inherit a macOS traffic-light spacer;
- branding uses the compact Sidebar top chrome normally;
- native caption controls remain in their platform-appropriate right-side area;
- Alizarin's titlebar overflow remains visually separated from native caption controls.

## 6. File tree interaction

The tree should feel like a refined document navigator, not an IDE or full file manager.

- the whole row is a click target;
- folders use a restrained disclosure chevron;
- expand/collapse uses short, low-amplitude easing;
- hover is a light surface change;
- active item uses a quiet surface plus a precise Alizarin state signal;
- long names truncate gracefully;
- avoid connector lines, Git badges, item counts, heavy cards, or decorative color.

R8 context menus provide navigation escape hatches, not file-management breadth.

## 7. Open Recent

Keep `File → Open Recent` as automatic recall without adding Sidebar history.

The list contains:

- recently successfully opened or saved **named Markdown files**;
- both Workspace and external Markdown files;
- no Untitled entries;
- no folders.

Rules:

- canonical file deduplication;
- most recently used first;
- maximum 10 entries;
- retained across app restarts;
- submenu ends with `Clear Recent`;
- selecting an item is app-internal navigation and uses the same current-window Open lifecycle as `Open File…`;
- current FolderContext remains unchanged;
- if the target is already owned by another Alizarin window, focus that owner;
- if Open fails, the current document and FolderContext remain unchanged and the existing Open-failure UX is used;
- do not create a separate Recent-specific lifecycle;
- no `Recent` section in the Sidebar;
- no recent-folders list in R8 v1.

## 8. Settings

R8 uses one compact Alizarin-owned, single-page Settings dialog.

Entry points:

- native menu;
- titlebar overflow;
- persistent low-contrast Sidebar footer;
- `Cmd+,` on macOS / `Ctrl+,` on Windows.

The dialog contains only:

- Theme — Pure / Paper / Dark / Pompon;
- Editor text size;
- Show word count;
- Remember sidebar state.

Behavior:

- Theme, Editor text size, Show word count, and Remember sidebar state are application-wide preferences;
- all four persist across application restart;
- changes live-apply;
- Theme, Editor text size, and Show word count immediately synchronize to all currently open windows;
- Remember sidebar state controls defaults for future windows / launches and does not force-change the current Sidebar state of other already-open windows;
- closing the dialog keeps the applied settings;
- no Apply button;
- no Save button;
- no Reset button.

This section freezes user-visible preference behavior only. It does not choose preference authority, storage format, Rust state, or synchronization implementation.

### Editor text size

- default: `16px`;
- minimum: `13px`;
- maximum: `24px`;
- step: `1px`.

It affects only:

- WYSIWYG content;
- Source Mode content;
- derived heading scale.

It does **not** independently resize Sidebar, menus, Settings, titlebar, or other application chrome.

### Remember sidebar state

Default: **ON**.

The Sidebar's current state remains per-window:

- visible / collapsed state;
- preferred width;
- active `Files` / `Outline` tab.

When **Remember sidebar state = ON**:

- the most recently recorded per-window values become the defaults for future `New Window` windows and the next application launch;
- this does not force-change other already-open windows.

When **Remember sidebar state = OFF**:

- the current window is not immediately reset;
- future `New Window` windows and the next application launch use the baseline defaults: collapsed, `232px`, `Files`.

It does **not** remember:

- file-tree expansion;
- Sidebar scroll position;
- selected row;
- external FolderContext;
- external folder history.

## 9. Themes

Pure remains the default.

R8 activates the existing approved Paper / Dark / Pompon visual directions alongside Pure. Theme is an application preference, not document metadata.

Pompon remains a white writing surface with yellow used only as restrained brand/state signal; do not create a yellow page wash.

## 10. Word count

Word count is **OFF by default**.

When enabled:

- show it in the titlebar's right-side metadata area immediately before the overflow action;
- hide word count before higher-priority titlebar content when the window becomes narrow;
- do not add a permanent status bar.

Lifecycle presentation has higher priority:

1. conflict / error;
2. saving state;
3. word count.

The exact counting algorithm is intentionally left for later technical/acceptance design.

## 11. Export / Print

Export is exposed as three independent File-menu commands:

- `Export as HTML…`;
- `Export as PDF…`;
- `Print…`.

Do not add a unified Export configuration dialog in R8 v1.

Derived output rules:

- use a neutral document presentation;
- do not inherit the current Pure / Paper / Dark / Pompon writing theme;
- do not mutate Markdown source.

Export customization, custom CSS and DOCX are out of scope.

## 12. Native menu information architecture

Native menu presentation follows platform convention while command semantics remain equivalent.

### macOS top-level menus

- Alizarin
- File
- Edit
- View
- Window
- Help

`Settings…` belongs in the macOS **Alizarin** app menu.

### Windows top-level menus

- File
- Edit
- View
- Window
- Help

`Settings…` belongs in **File**. `About Alizarin` belongs in **Help**.

### File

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

### Edit

Retain normal editing commands plus the approved R7 current-document Find / Replace commands.

### View

- Toggle Sidebar
- Files
- Outline
- Source Mode

### Window

Use normal platform-appropriate window commands/presentation without creating new R8 document-mode concepts.

### Help

Keep conventional help/about placement as described above; do not use Help to introduce unrelated product surfaces.

## 13. Context menus

Context menus stay deliberately narrow.

### Markdown file

- Open
- Open in New Window
- Show in Finder / Show in File Explorer

### Folder

- Show in Finder / Show in File Explorer

### Editor body

Use ordinary editing semantics such as:

- Cut
- Copy
- Paste
- Select All

Do not add Pin, Trash/Delete, rename, move, duplicate, or other file-management actions in R8 v1.

`Show in Finder / Show in File Explorer` is the v1 escape hatch for file management outside Alizarin.

## 14. R8 v1 non-goals

Explicitly out of scope:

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

`Workspace Window`, `External File Window`, and external FolderContext remain valid product-scenario names. The non-goal is creating separate user modes/product systems for them. Their technical implementation is intentionally left to Architecture.

## 15. Prototype review contract

`Alizarin R8 Prototype v6.html` is a design-review artifact. Its bottom scene/theme/platform controls are prototype-only and must not ship.

It must allow review of:

- Quiet Workspace / Sidebar collapsed;
- Workspace Sidebar;
- External File opened independently;
- Settings;
- macOS and Windows chrome;
- right-click context menus.

The prototype must not contain R8 v1 Pinned UI or Trash / Recycle Bin confirmation UI.

## 16. Gate result / current status

The original R8 Product & UIUX Design Gate is **APPROVED / PASS**.

The R8 Architecture / Technical Design Gate is also **APPROVED / PASS**. This document now carries only the binding UI/UX Delta needed to keep visible design artifacts aligned with those approved R8 decisions. Older baseline wording below remains historical where the Delta or newer binding documents supersede it.
