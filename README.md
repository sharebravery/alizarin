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

Immediate next checkpoint: UI Foundation convergence for the approved shadcn/ui + Tailwind strategy and the continuous titlebar/editor visual plane. The binding implementation contract is `docs/UI_FOUNDATION.md`; execution must follow it rather than choosing UI base, focus behavior, styling boundaries, or migration scope independently.

After that, finish the remaining R5 external-change conflict hardening and Windows/macOS compatibility acceptance before moving to R6 folder/sidebar work.

## Execution rule

Small, low-risk changes may use a short linear task prompt. Architecture-sensitive or failure-prone work must be specified before implementation with the relevant decisions, data/state structures, API/ownership boundaries, ordered execution steps, non-goals, and acceptance criteria. The execution AI implements that frozen contract; it does not invent missing architecture policy.

Do not start implementation from this README alone. Read, in order:

1. `docs/PRD.md`
2. `docs/ARCHITECTURE.md`
3. `docs/DOCUMENT_LIFECYCLE.md`
4. `docs/FILE_SAFETY.md`
5. `docs/DESIGN_HANDOFF.md`
6. `docs/IMPLEMENTATION_PLAN.md`
7. the current phase/checkpoint execution specification when one exists (currently `docs/UI_FOUNDATION.md`)

Runtime decision/history constraints are in `docs/TAURI_REWRITE.md`.
