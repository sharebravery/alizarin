# Alizarin

Local-first, Markdown-first desktop editor for quiet daily writing.

> open → caret ready → write

## Current stack

- Tauri 2 + Rust
- React + TypeScript + Vite
- Tailwind CSS + Alizarin semantic design tokens
- shadcn/ui as the preferred on-demand source for ordinary application UI primitives
- Milkdown Kit / ProseMirror WYSIWYG editor
- CodeMirror 6 planned for Source Mode

## v1 platforms

- Windows 11 + Evergreen WebView2
- macOS 14+
- Linux deferred

## Current phase

R4 — Document lifecycle + FileSession is complete.

R5A/R5B Markdown fidelity work is complete: the production round-trip corpus is characterized, YAML frontmatter is preserved, inline attribute-less `<br>` is normalized safely, and no requested fixture remains LOSSY.

Current R5 work continues with external-change conflict hardening and the agreed Windows/macOS compatibility acceptance before moving to R6 folder/sidebar work.

Do not start implementation from this README alone. Read, in order:

1. `docs/PRD.md`
2. `docs/ARCHITECTURE.md`
3. `docs/DOCUMENT_LIFECYCLE.md`
4. `docs/FILE_SAFETY.md`
5. `docs/DESIGN_HANDOFF.md`
6. `docs/IMPLEMENTATION_PLAN.md`

Runtime decision/history constraints are in `docs/TAURI_REWRITE.md`.
