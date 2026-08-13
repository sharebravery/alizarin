# Alizarin — Implementation Plan

Status: **Approved execution sequence for the Tauri rewrite**

Before each phase read: `TAURI_REWRITE.md`, `PRD.md`, `ARCHITECTURE.md`, `STATE_AND_LIFECYCLE.md`, design handoff, then this file.

Rules: one phase at a time; no archived-runtime compatibility layer; no full Markdown in Zustand; no generic frontend filesystem capability; Rust owns file/session correctness; every phase ends with tests and a short handoff.

## Phase R0 — Clean Tauri foundation

Goal: turn `rewrite/tauri` into a clean Tauri 2 + Rust app.

- initialize Tauri 2 + React + TypeScript + Vite;
- create `src-tauri/` config, Rust entrypoint, capabilities;
- remove archived-runtime directories/dependencies/preload/channel/builder code from this branch;
- preserve approved docs/design assets and only runtime-independent renderer code;
- create `src/platform/` as the only frontend command boundary;
- grant no broad filesystem access to the webview;
- add Rust/Vitest smoke tests and build/typecheck scripts.

Gate: Tauri dev app boots; Rust compiles; React shell loads; no archived runtime remains in the active application path.

## Phase R1 — Window + Rust command boundary

- create Rust managed `AppState`;
- unique editor-window labels and multi-window creation;
- commands derive caller from Tauri `WebviewWindow`;
- typed frontend wrappers for named commands;
- minimal capabilities by window/platform;
- common typed domain errors/results.

Gate: two independent windows work and privileged commands cannot act as a renderer-selected different window.

## Phase R2 — Editor foundation

- integrate Milkdown Core + ProseMirror;
- implement `DocumentPort`: `getMarkdown`, `replaceMarkdown`, `setEditable`, `getMode`;
- keep document/selection/history/composition inside editor state;
- keep full Markdown out of Zustand;
- style approved Markdown elements/themes;
- validate undo/redo, paste, keyboard, selection, Chinese IME;
- unit-test replacement suppression and editor failure paths.

Gate: editor replacement/edit lock/failure behavior is deterministic before real file lifecycle work.

## Phase R3 — Rust FileSession + lifecycle

Implement the final model directly:

- `WindowSession`, `FileSession`, canonical path helper;
- UUID operation reservations and per-path operation coordinator;
- raw-byte `DiskSnapshot` + `TextEnvelope` from first Open;
- native Open/Save dialogs in privileged flow;
- normal Save uses `session_id + markdown`, never renderer path;
- global single-owner rule for canonical files;
- document epoch + token/kind/phase validation;
- atomic writes and relevant metadata preservation;
- centralized renderer `DocumentLifecycleController`;
- write lane, identity mutex, Save/Discard/Cancel dirty guard;
- two-phase Open: prepare → editor load → Rust commit/abort;
- New/Open lock editor during dangerous identity windows.

Required tests: New/Open/Save/Save As all outcomes; dirty guard; overlapping saves; duplicate owner; stale epoch/token; window close during async work; reservation cleanup; rollback/edit-lock restoration.

## Phase R4 — Markdown fidelity + conflict gate

- production Markdown parse/serialize boundary;
- 20+ realistic fixtures: Chinese/mixed language, code, lists, tasks, tables, links/images, LF/CRLF, BOM/final newline, frontmatter/raw HTML loss detection;
- classify safe canonicalization vs semantic loss;
- block destructive WYSIWYG save for unsupported lossy constructs;
- raw disk conflict check against Rust FileSession baseline inside the same per-path lane;
- typed `conflict`, never overwrite on conflict;
- temp cleanup and permission preservation tests.

Gate: no supported fixture loses semantic content and material external changes cannot be silently overwritten.

## Phase R5 — Folder/sidebar + multi-window routing

- Rust-owned explicit/implicit folder context;
- safe recursive Markdown listing with exclusions;
- renderer gets navigation entries, not arbitrary traversal;
- sidebar selection reuses Open lifecycle;
- one identity transition handles rapid clicks safely;
- Open in New Window inherits folder context;
- Outline derives headings from active editor;
- OS-open router uses the same canonical/session rules.

Gate: same-window navigation, parallel windows, dirty guard, folder stability, and duplicate-owner behavior share one lifecycle model.

## Phase R6 — Source Mode + find/replace

- add CodeMirror 6 through existing `DocumentPort`;
- safe WYSIWYG ↔ Source conversion with no silent loss;
- current-document find/replace;
- test mode switching around dirty state and Save.

## Phase R7 — Settings, export, packaging

- one app-level preferences authority;
- Pure / Paper / Dark / Pompon themes;
- font size, optional word count, sidebar persistence;
- HTML export and reliable PDF/print path;
- `.md` / `.markdown` association metadata;
- production single-instance/OS-open wiring;
- updater only after packaging is stable;
- window-state persistence where useful;
- platform release checks.

## Release gate

Rust tests, renderer tests, desktop E2E, Markdown fixtures, conflict tests, multi-window ownership tests, and manual Chinese IME checks must pass. No generic frontend filesystem capability or known silent data-loss path may remain.
