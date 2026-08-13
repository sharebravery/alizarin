# Alizarin Prototype Functional Scope — v5

The v5 design is a brand/theme refinement of the approved v4 product direction. It does **not** expand product scope.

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
- Pure / Paper / Dark / Pompon first-party themes.
- Settings page opened from app menu / `Cmd/Ctrl + ,`.

## Brand system represented

- Primary logo: one simplified pompon chrysanthemum symbol.
- Shared floral signature: one fixed pompon cluster composition reused across themes.
- Theme-specific color/opacity is allowed; different flowers or different compositions are not.
- Sidebar floral mark is decorative only and must remain extremely low contrast.
- Floral decoration never appears behind the writing column.

## Real planned settings shown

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
