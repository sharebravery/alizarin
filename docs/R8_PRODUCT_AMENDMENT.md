# Alizarin R8 — Product / UIUX Amendment

Status: **APPROVED — owner-confirmed amendment before R8 Architecture Gate**

This amendment supersedes only conflicting R8 v1 statements from PR #54 and earlier drafts of the R8 Architecture RFC. All other approved R8 Product / UIUX behavior remains unchanged.

## Workspace Folder

Settings includes a `Workspace Folder` row with a native `Change…` action.

- Default remains the system Documents directory + `Alizarin`.
- The user may choose an existing directory as the Default Workspace.
- The chosen directory is saved immediately and takes effect on the next full Alizarin launch.
- Current windows and the current process Workspace remain unchanged until restart.
- Changing the Workspace does not move, copy, merge, or delete files from the previous directory.

## Unified window model

R8 uses one editor-window model. The key difference between windows exists only when their initial `FolderContext` is created.

### Workspace anchor

Normal launch creates `main`:

- `FolderContext` = Default Workspace root;
- Files shows the Default Workspace tree;
- `New Document` belongs to `main`;
- Workspace files normally open in `main`.

`main` is the only Default Workspace anchor when present, but it is not a separate editor architecture.

### File-opened secondary window

A secondary `editor-*` window is created only for a concrete Markdown file intentionally opened separately or opened outside the Default Workspace:

- `FolderContext` = that file's parent directory at window creation;
- Files shows that parent directory, Typora-style;
- normal Files-row navigation switches documents inside the same secondary window;
- the window uses the same editor, lifecycle, sidebar and file-management behavior as `main`.

There is no generic blank `New Window` command or secondary Untitled-window flow.

A window is not later converted between “Workspace” and “external” types. Save As, rename, move or later navigation can change the active document path without creating a window-role state transition.

## Workspace as Home

Default Workspace is the stable Home of the application. Every editor window can navigate back to it with one semantic `Go to Workspace` action.

`Go to Workspace` is a pure window-navigation command:

- if `main` exists, restore it if needed, bring it to the front and focus it;
- if `main` does not exist, recreate `main` with the current process effective Default Workspace `FolderContext`, then focus it;
- the invoking window remains completely unchanged;
- the invoking window's `FolderContext`, active `FileSession`, dirty state and ownership are never modified;
- an `editor-*` window is never converted into `main`.

The product model is therefore: **Workspace is a stable place; `main` is its single window anchor; other windows can always return Home without changing their own directory context.**

A restrained Home/Workspace action may be exposed from secondary-window titlebar/menu/shortcut surfaces. All entry points route to the same semantic command.

For a file that belongs to the Default Workspace but is intentionally open in a secondary window, an optional `Show in Workspace` action may focus `main` and reveal/highlight that file in the Workspace Files tree without opening it there or transferring ownership.

## Open routing

Ownership always wins: if the canonical target is already open in any window, Alizarin focuses that owner.

Otherwise:

- Files-row click → open in the current window and keep its FolderContext;
- `Open in New Window` → create `editor-*` with target parent as FolderContext;
- app-level `Open File…`, `Open Recent`, Finder/Explorer double-click or OS file-open:
  - target inside the effective Default Workspace → open/focus `main`;
  - target outside the effective Default Workspace → create `editor-*` with target parent FolderContext;
- `New Document` → focus/recreate `main` and use the normal new-document lifecycle.

Therefore a Markdown file double-clicked inside the Workspace returns to the Workspace main window. A Markdown file double-clicked elsewhere opens a separate document window whose Files sidebar shows that file's directory.

The generic `Open Folder…` command is removed from the R8 command model. A directory context comes from the Default Workspace root or from opening a concrete Markdown file inside that directory.

## Window identification

Workspace and secondary windows use the same selected theme. R8 does not assign different full-window background colors by window role.

The Workspace anchor may use one restrained Home/Workspace marker in the Files root/titlebar. Secondary windows show their ordinary folder identity. This keeps the distinction visible without creating a second visual theme system.

## Files sidebar basic management

The Files sidebar supports lightweight organization of the current window's FolderContext:

- New Markdown File;
- New Folder;
- Rename;
- drag file/folder to move within the current FolderContext;
- Move to Trash / Recycle Bin;
- Show in Finder / Show in File Explorer;
- Open;
- Open in New Window.

Drag-to-move behavior:

- file → folder/root;
- folder → folder/root;
- Move, not Copy;
- destination collisions never overwrite;
- a folder cannot move into itself or its descendant;
- filesystem ordering remains authoritative.

For v1, folder rename/move/trash is rejected if that folder contains active Alizarin documents. A directly active Markdown file can be renamed or moved while preserving its existing logical document/session ownership.

## Startup presentation

Alizarin does not add a splash screen or loading animation.

- Normal launch may prepare `main`, preferences, effective Workspace context and geometry while hidden, then show the ready editor.
- A cold OS-open of a Workspace file may bootstrap `main` directly around that target.
- A cold OS-open of an external file may bootstrap only the corresponding `editor-*` window, without showing an unnecessary blank Workspace window first.

The intended experience remains: click/open → complete ready editor appears → caret ready.
