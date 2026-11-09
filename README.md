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

R8 — Desktop Integration, Routing & Convergence.

Current implementation covers:
- R8A: Multi-window architecture, main window bootstrap lifecycle, zero-window startup/re-creation
- R8B: Workspace integration, folder tree, and single-instance open routing
- R8C: Keyboard shortcuts, native menus, and two-phase app-wide quit barrier
- R8D: HTML export and system print surface
- R8E: Window geometry persistence and packaging convergence

The binding implementation contract is `docs/R8_IMPLEMENTATION_PLAN.md` and `docs/R8_ARCHITECTURE_RECONCILIATION.md`.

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
