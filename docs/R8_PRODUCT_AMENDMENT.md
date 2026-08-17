# Alizarin R8 — Product / UIUX Amendment

Status: **APPROVED — owner-confirmed amendment before R8 Architecture Gate**

This small amendment supersedes only the conflicting R8 v1 statements from PR #54. All other approved R8 Product / UIUX behavior remains unchanged.

## Workspace Folder

Settings includes a `Workspace Folder` row with a native `Change…` action.

- Default remains the system Documents directory + `Alizarin`.
- The user may choose an existing directory as the Default Workspace.
- The chosen directory is saved immediately and takes effect on the next full Alizarin launch.
- Current windows and their FolderContext stay unchanged until restart.
- Changing the Workspace does not move, copy, merge, or delete files from the previous directory.
- On next launch, Files shows Markdown content from the configured Workspace directory using the normal folder-navigation rules.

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

Alizarin does not add a splash screen or loading animation. Startup may keep the editor window hidden while required preferences, Workspace context, geometry, and an optional OS-open target are prepared, then show the ready editor window.
