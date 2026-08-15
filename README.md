# Alizarin

Local-first, Markdown-first desktop editor for quiet daily writing.

> open → caret ready → write

## Current stack

- Tauri 2 + Rust
- React + TypeScript + Vite
- Milkdown Kit / ProseMirror WYSIWYG editor
- CodeMirror 6 planned for Source Mode

## v1 platforms

- Windows 11 + Evergreen WebView2
- macOS 14+
- Linux deferred

## Current phase

R4 — Document lifecycle + FileSession is complete: Save/Open/Save As/New, dirty guard, guarded close, fail-closed recovery, the document command menu + keyboard shortcuts, and the minimal titlebar status.

Next phase: R5 — Markdown fidelity + conflict hardening.

Do not start implementation from this README alone. Read, in order:

1. `docs/PRD.md`
2. `docs/ARCHITECTURE.md`
3. `docs/DOCUMENT_LIFECYCLE.md`
4. `docs/FILE_SAFETY.md`
5. `docs/DESIGN_HANDOFF.md`
6. `docs/IMPLEMENTATION_PLAN.md`

Runtime decision/history constraints are in `docs/TAURI_REWRITE.md`.
