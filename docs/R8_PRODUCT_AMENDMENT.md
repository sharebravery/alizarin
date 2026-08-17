# Alizarin R8 — Product / UIUX Amendment

Status: **APPROVED — owner-confirmed amendment before R8 Architecture Gate**

This small amendment supersedes only conflicting R8 v1 statements from PR #54 and the draft R8 Architecture RFC. All other approved R8 Product / UIUX behavior remains unchanged.

## Workspace Folder

Settings includes a `Workspace Folder` row with a native `Change…` action.

- Default remains the system Documents directory + `Alizarin`.
- The user may choose an existing directory as the Default Workspace.
- The chosen directory is saved immediately and takes effect on the next full Alizarin launch.
- Current windows and their FolderContext stay unchanged until restart.
- Changing the Workspace does not move, copy, merge, or delete files from the previous directory.
- On next launch, Files shows Markdown content from the configured Workspace directory using the normal folder-navigation rules.

## Window model

R8 uses one Workspace anchor and document-specific secondary windows.

- `main` is the only Default Workspace window when it is present.
- Normal app launch opens `main` with the Default Workspace.
- Workspace tree navigation switches documents inside `main`.
- `New Document` belongs to `main`.
- The generic `New Window` command and its shortcut are removed.
- Alizarin does not create blank secondary windows.
- Additional `editor-*` windows are created only for a concrete Markdown file that is intentionally opened separately, including `Open in New Window` and OS/Finder/Explorer file-open flows.
- App-internal `Open File…` keeps Workspace files in `main`; a file outside the Default Workspace opens in an `editor-*` document window.
- If a target is already owned by any window, Alizarin focuses that owner instead of creating another editing authority.
- An external document window may use the file parent as its FolderContext, but it is not another Default Workspace window.
- Closing `main` does not require closing independent document windows. If the Workspace is needed again while `main` is absent, Alizarin may recreate/focus the single `main` Workspace window.

A cold OS-open of a Markdown file should show the requested document without also showing an unnecessary Workspace window. The implementation may defer creation/display of `main` until the Workspace is actually needed.

This is a routing role, not a second document architecture: all windows continue to use the same `WindowState`, `FileSession`, `FolderContext`, ownership rules, editor stack, and document lifecycle.

## Files sidebar basic management

The Files sidebar supports lightweight organization of the current folder tree:

- New Markdown File;
- New Folder;
- Rename;
- drag file/folder to move within the current FolderContext;
- Move to Trash / Recycle Bin;
- Show in Finder / Show in File Explorer.

File rows retain Open and Open in New Window. Folder/blank-space context menus expose the relevant create actions.

Drag-to-move behavior is intentionally direct:

- a file may be dragged into a folder or back to the current tree root;
- a folder may be dragged into another folder or back to the current tree root;
- the operation is Move, not Copy;
- same-name destination conflicts do not overwrite existing content;
- moving a folder into itself or one of its descendants is rejected;
- file-tree ordering remains filesystem-derived rather than manually sortable.

These actions remain part of the existing filesystem/document model rather than introducing a separate project/workspace system.

## Startup presentation

Alizarin does not add a splash screen or loading animation.

- Normal launch may keep `main` hidden while preferences, Workspace context and geometry are prepared, then show the ready Workspace editor.
- A cold OS-open may prepare the requested document window first and show only that requested document.

The goal is a ready editor with no intermediate theme, Untitled, Workspace, or routing flash.
