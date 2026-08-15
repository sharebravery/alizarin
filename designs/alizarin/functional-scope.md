# Alizarin Design Functional Scope — R3.5

Status: **current design-facing scope; `docs/PRD.md` is authoritative for product scope**

This file describes what the current design should represent. It must not add product functionality beyond the approved PRD.

## Core product behavior represented

- WYSIWYG / Live Preview Markdown editing.
- Markdown `.md` / `.markdown` files remain ordinary source files.
- New / Open / Save / Save As and dirty/conflict-safe local file lifecycle.
- Open Folder with a lightweight Files / Outline sidebar.
- Source Mode as a secondary capability.
- Chinese IME-safe editing as a release requirement.
- Selection-triggered formatting toolbar only for meaningful text selection.
- Contextual link editing.
- Direct task-list checkbox interaction.
- Contextual table controls only while a table is active.
- Sidebar collapsed by default; the app may remember intentional user preference later.
- Save/dirty feedback is transient, not a permanent status-bar element.
- Pure / Paper / Dark / Pompon first-party themes.
- Settings opened from app menu / shortcut, never required before writing.

## Quiet-writing interaction contract

At rest the editor shows essentially:

```text
page + text + caret
```

The baseline deliberately excludes:

- permanent formatting toolbar;
- default block drag handles;
- persistent block `+` controls;
- baseline slash-command palette;
- current-block boxes or hover chrome around ordinary paragraphs;
- persistent table/link controls outside their active context;
- startup workspace chooser or editor-mode chooser.

Alizarin is closer to Typora than to Notion, an IDE, a CMS, or a block workspace.

## Brand / shell represented

- Primary logo: one simplified pompon chrysanthemum symbol.
- Shared floral signature: one fixed pompon cluster composition reused across themes.
- Theme-specific color/opacity is allowed; different flowers/compositions are not.
- Sidebar floral mark is decorative only and must remain very low contrast.
- Floral decoration never appears behind the writing column.
- Minimal titlebar and document-dominant layout.

## Initial settings represented

- Theme selection.
- Editor font size.
- Optional word count, off by default.
- Remember sidebar state.

Do not add empty settings categories solely because a prototype can display them.

## Explicit non-scope for current design

Do not design or imply implementation of these without a future approved product decision:

- full workspace/project management;
- general file-manager rename/move/drag-drop workflows;
- command palette as a baseline requirement;
- focus/typewriter mode;
- frontmatter editor UI;
- Mermaid/Math/lint/broken-link systems;
- plugin/extension marketplace;
- AI/chat/collaboration/cloud/account features;
- database/canvas/backlink/graph concepts.

Some may be reconsidered after the baseline editor is stable, but they are not current planned functionality.

## Prototype status

`Alizarin Prototype v5.html` remains a shell/layout/theme reference during R3.5A. Its editor interactions are superseded by `docs/DESIGN_HANDOFF.md`.

R3.5A will produce Prototype v6. After v6 is accepted, this file must be reconciled once more before R3.5B implementation is considered design-frozen.
