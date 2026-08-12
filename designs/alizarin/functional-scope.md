# Alizarin Prototype Functional Scope — v4

This prototype is intended to guide real implementation. Every visible control is classified below so prototype convenience does not accidentally become product scope.

## Real core product behavior represented

- WYSIWYG / Live Preview Markdown editing.
- Markdown `.md` remains the source of truth.
- Open local files/folders and save back to disk.
- Source Mode.
- Chinese IME-safe editing as a release requirement.
- Selection-triggered formatting toolbar.
- Optional Files / Outline sidebar.
- Sidebar is collapsed by default; the app may remember the user's last state.
- Save/dirty state is transient, not a permanent status-bar element.
- Pure / Paper / Dark first-party themes.
- Settings page opened from app menu / `Cmd/Ctrl + ,`.

## Real planned settings shown in v4

The Settings screen is a product design direction, but not all controls must ship in the first editor slice.

- Theme selection.
- Editor font size.
- Optional word count (off by default).
- Remember sidebar state.

Future settings categories may include Editor, Files and Shortcuts. Do not implement empty categories merely because the prototype labels exist.

## Later real functionality

- Full workspace/folder management.
- File rename/move/drag-drop/conflict handling.
- Search and Command Palette.
- Advanced theme customization.
- Focus/typewriter mode.
- Frontmatter, Mermaid, Math, lint/broken links.
- Extension/plugin system.

## Prototype-only / not product UI

- The bottom `PROTOTYPE ONLY` scene selector.
- Browser mock traffic lights.
- Scene switching implemented through DOM classes.
- Sample filenames, sample article and placeholder image.

## Deliberately absent from the core window

- Permanent bottom status bar.
- Permanent theme switcher.
- Permanent Source Mode button.
- Permanent formatting toolbar.
- Account, cloud sync, collaboration, AI Chat/Agent, Git GUI, graph/backlinks/database/canvas, marketplace, CMS.
