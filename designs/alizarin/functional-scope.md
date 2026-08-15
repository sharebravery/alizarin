# Alizarin Design Functional Scope

Status: **current design-facing scope; `docs/PRD.md` is authoritative for product scope**

R3.5A design and R3.5B production editor implementation are complete. Prototype v6 is the current editor interaction reference.

## Core product behavior represented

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

## Supported v1 design targets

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

## Brand / shell

- primary mark: simplified pompon chrysanthemum;
- shared floral geometry reused across themes;
- theme-specific color/opacity allowed;
- sidebar floral mark decorative and low contrast;
- floral decoration never enters the writing column;
- minimal titlebar and document-dominant layout.

## Planned settings — R8

- theme;
- editor font size;
- optional word count, off by default;
- remember sidebar state.

Do not add empty settings categories merely because a prototype can show them.

## Explicit non-scope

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

## Current gates

- R3.5 editor design: ✅ approved/implemented;
- Pre-R4 platform foundation: ▶ next implementation checkpoint;
- R4 lifecycle UX: pending small design freeze before R4 business code;
- R4 lifecycle implementation: paused until both gates pass.
