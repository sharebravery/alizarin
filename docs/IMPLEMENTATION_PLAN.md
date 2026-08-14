# Alizarin — Implementation Plan

Status: **R2 — Editor foundation is current**

Progress:

- ✅ R0 — Clean Tauri foundation
- ✅ R1 — Window + command boundary
- ▶ R2 — Editor foundation (current)

Before each phase read: `TAURI_REWRITE.md`, `PRD.md`, `ARCHITECTURE.md`, `STATE_AND_LIFECYCLE.md`, design handoff, then this file.

Execution rules:

- one phase at a time;
- do not pre-implement later phases;
- do not reintroduce archived-runtime compatibility layers;
- no full Markdown in Zustand;
- no generic frontend filesystem capability;
- Rust owns file/session correctness;
- do not add extra coordinator/service abstractions beyond the approved state model;
- every phase ends with tests and a short handoff.

Testing stack is frozen:

- Rust: `cargo test`
- renderer/controller: Vitest
- desktop integration/E2E: WebdriverIO + `@wdio/tauri-service`
- Markdown fidelity: real fixture corpus
- IME: manual target-platform acceptance

## Phase R0 — Clean Tauri foundation

Goal: turn `rewrite/tauri` into a clean Tauri 2 + Rust application.

Tasks:

- initialize Tauri 2 + React + TypeScript + Vite;
- create `src-tauri/` config, Rust entrypoint and minimal capabilities;
- remove archived-runtime directories/dependencies/preload/channel/builder code from the active application path;
- preserve approved docs/design assets and only runtime-independent renderer code;
- create `src/platform/` as the only frontend command boundary;
- grant no broad filesystem capability to the webview;
- configure `cargo test`, Vitest and WebdriverIO Tauri smoke infrastructure;
- update build/typecheck/dev scripts for the new runtime.

Gate:

- Tauri dev app boots;
- Rust compiles;
- React shell loads;
- smoke tests run;
- no archived runtime remains in the active application path.

Do not implement file lifecycle yet.

## Phase R1 — Window + command boundary

Goal: prove the native boundary and multi-window model before file work.

Tasks:

- create minimal managed `AppState`;
- create unique editor-window labels;
- support New Window;
- derive privileged caller identity from Tauri `WebviewWindow`;
- create typed frontend wrappers for named commands;
- add common typed command errors/results;
- keep capabilities minimal.

Required tests:

- two independent windows can coexist;
- closing one does not affect the other;
- a privileged command cannot act as a renderer-selected different window;
- raw `invoke()` strings stay inside `src/platform/`.

Gate: window identity and command boundary are stable.

## Phase R2 — Editor foundation

Goal: establish the editor authority before connecting real files.

Tasks:

- integrate Milkdown Core + ProseMirror;
- implement `DocumentPort`: `getMarkdown`, `replaceMarkdown`, `setEditable`, `getMode`;
- keep document/selection/history/composition inside editor state;
- keep full Markdown out of Zustand;
- style approved Markdown elements/themes;
- implement programmatic dirty suppression with `try/finally`;
- validate undo/redo, paste, keyboard, selection and Chinese IME;
- unit-test replacement, editor-unavailable and editing-lock failure paths.

Gate: editor replacement/edit lock/failure behavior is deterministic before real file lifecycle work.

## Phase R3 — Rust file kernel

Goal: build pure filesystem primitives without document lifecycle complexity.

Implement:

- canonical path helper;
- `DiskSnapshot` from raw bytes;
- `TextEnvelope` detection/encoding;
- raw Markdown file read helper;
- atomic write helper;
- relevant metadata preservation such as POSIX mode where supported;
- temp-file cleanup on failure;
- `PathLanes` same-canonical-path serialization;
- pure Rust typed errors/results.

Do not implement `FileSession`, dirty guard, PendingDocumentOp, Open lifecycle or renderer identity transitions in this phase.

Required tests:

- symlink/alias canonicalization where supported;
- LF / CRLF;
- BOM/no BOM;
- final newline/no final newline;
- atomic replacement;
- permission preservation;
- temp cleanup;
- same-path serialization;
- different paths can proceed independently.

Gate: file primitives are deterministic and independently testable.

## Phase R4 — Document lifecycle + FileSession

Goal: connect the editor to the Rust file kernel using the final simple state model.

Implement exactly the approved model:

```text
AppState
├─ Documents
│  ├─ windows
│  ├─ path_owners
│  └─ pending_ops
├─ PathLanes
└─ Preferences
```

Tasks:

- `WindowState` directly owns `active: Option<FileSession>` and folder context;
- normal Save uses `session_id + markdown`, never renderer path;
- global single-owner rule through `path_owners`;
- one `PendingDocumentOp` model for Open/Save As/sidebar/OS identity operations;
- document epoch stale-result protection;
- native Open/Save dialogs in privileged flow;
- centralized renderer `DocumentLifecycleController`;
- renderer write lane + identity lane;
- Save / Discard / Cancel dirty guard;
- two-phase Open: prepare → editor load → Rust commit/abort;
- New/Open editor locking across dangerous identity windows;
- Save As commits a new FileSession only after write success and validation.

Required tests:

- New/Open/Save/Save As success/cancel/failure paths;
- dirty guard Save/Discard/Cancel;
- overlapping Saves preserve revision semantics;
- duplicate canonical owner focuses/rejects competing writer;
- stale epoch/op cannot attach;
- PendingDocumentOp kind/phase/caller validation;
- window close during async work cleans safely;
- rollback/edit-lock restoration;
- no second FileSession registry exists.

Gate: renderer and Rust agree on document identity after every success/failure/cancel/stale path.

## Phase R5 — Markdown fidelity + external conflict gate

Goal: prove the editor cannot silently damage or overwrite real Markdown.

Tasks:

- production Markdown parse/serialize boundary;
- build 20+ realistic fixtures: Chinese/mixed language, code, lists, tasks, tables, links/images, LF/CRLF, BOM/final newline, frontmatter/raw HTML loss detection;
- classify safe canonicalization vs semantic loss;
- block destructive WYSIWYG save for unsupported lossy constructs;
- compare current raw disk snapshot against Rust FileSession baseline inside the same PathLane;
- return typed `conflict` and never overwrite on mismatch;
- update baseline only after successful write;
- clean temp artifacts on conflict/failure.

Required concurrency tests:

- Save B then Save C from one session succeeds in order without false self-conflict;
- external edit after Open causes conflict;
- external delete/replacement is detected;
- raw-byte-only changes are detected;
- renderer metadata cannot override Rust baseline authority.

Gate: no supported fixture loses semantic content and external material changes cannot be silently overwritten.

## Phase R6 — Folder/sidebar + multi-window routing

Goal: add document navigation without adding a second lifecycle model.

Tasks:

- folder context stays directly on `WindowState`;
- Rust owns canonical explicit/implicit folder root;
- recursively list `.md` / `.markdown` with approved exclusions;
- renderer receives safe navigation entries, not arbitrary traversal;
- sidebar selection reuses the same Open lifecycle;
- rapid clicks are serialized/ignored by the existing identity lane;
- Open in New Window inherits appropriate folder context;
- Outline derives headings from active editor state;
- OS-open router uses the same canonical/session rules.

Gate: same-window navigation, parallel windows, folder stability and duplicate-owner behavior use the same lifecycle invariants.

## Phase R7 — Source Mode + find/replace

Tasks:

- add CodeMirror 6 through the existing `DocumentPort`;
- define one authority at a time: ProseMirror in WYSIWYG, CodeMirror in Source Mode;
- safe WYSIWYG ↔ Source conversion with no silent loss;
- current-document find/replace;
- test mode switching around dirty state and Save.

Gate: mode switching never creates two logical documents or loses content.

## Phase R8 — Settings, themes, export, packaging

Tasks:

- one app-level preferences authority;
- Pure / Paper / Dark / Pompon themes;
- font size, optional word count, sidebar persistence;
- HTML export and reliable PDF/print flow;
- `.md` / `.markdown` association metadata;
- production single-instance/OS-open wiring;
- updater only after packaging is stable;
- useful window-state persistence;
- platform release checks.

## Release gate

Before release:

- `cargo test` passes;
- Vitest passes;
- WebdriverIO Tauri E2E passes;
- Markdown fixtures and conflict tests pass;
- multi-window ownership tests pass;
- manual Chinese IME checks pass on target platforms;
- no generic frontend filesystem capability exists;
- no known silent data-loss path remains;
- no redundant state registry/coordinator was added beyond the approved architecture.
