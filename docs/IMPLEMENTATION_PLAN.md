# Alizarin — Implementation Plan

Status: **R2 — Crepe editor foundation is current**

Progress:

- ✅ R0 — Clean Tauri foundation
- ✅ R1 — Window + command boundary
- ▶ R2 — Crepe editor foundation (current)

Before each phase read: `TAURI_REWRITE.md`, `PRD.md`, `ARCHITECTURE.md`, `STATE_AND_LIFECYCLE.md`, design handoff, then this file.

Execution rules:

- one phase at a time;
- do not pre-implement later phases;
- do not reintroduce archived-runtime compatibility layers;
- no full Markdown in Zustand;
- no generic frontend filesystem capability;
- Rust owns file/session correctness;
- Crepe/Milkdown/ProseMirror stay behind `DocumentPort`;
- prefer configuring/reusing mature Crepe features over rebuilding equivalent editor UI;
- replace a Crepe feature only when it conflicts with an approved Alizarin behavior;
- do not add extra coordinator/service abstractions beyond the approved state model;
- every phase ends with tests and a short handoff.

Testing stack is frozen:

- Rust: `cargo test`
- renderer/controller/editor adapter: Vitest
- desktop integration/E2E: WebdriverIO + `@wdio/tauri-service`
- Markdown fidelity: real fixture corpus
- IME: manual target-platform acceptance

## Phase R0 — Clean Tauri foundation ✅

Goal: turn `rewrite/tauri` into a clean Tauri 2 + Rust application.

Completed baseline:

- Tauri 2 + React + TypeScript + Vite;
- `src-tauri/` config/Rust entrypoint/minimal capabilities;
- archived Electron runtime removed from active application path;
- `src/platform/` is the only frontend invoke boundary;
- WebdriverIO Tauri E2E infrastructure is E2E-only;
- no file lifecycle implemented.

## Phase R1 — Window + command boundary ✅

Goal: prove the native boundary and multi-window model before file work.

Completed baseline:

- minimal managed `AppState`;
- Rust-generated unique editor-window labels;
- New Window from Rust;
- privileged caller identity derived from Tauri `WebviewWindow`;
- typed frontend wrappers for named commands;
- minimal capability shared by `main` and `editor-*`;
- multi-window E2E coverage.

## Phase R2 — Crepe editor foundation

Goal: establish the production WYSIWYG editor boundary before connecting real files.

### R2.1 Integrate the editor stack

Use:

- `@milkdown/crepe`
- `@milkdown/react`
- `@milkdown/kit`

Crepe is the baseline WYSIWYG product layer. Milkdown/ProseMirror remains underneath it and owns the actual document state.

Create one editor instance per Alizarin window and destroy it cleanly on unmount.

### R2.2 Configure Crepe deliberately

R2 baseline feature policy:

- Cursor: enabled
- ListItem: enabled
- LinkTooltip: enabled
- BlockEdit: enabled
- Placeholder: enabled
- Toolbar: enabled
- Table: enabled
- Latex: disabled
- TopBar: disabled
- AI: disabled
- CodeMirror: disabled in R2; Crepe's code-block CodeMirror feature is not Source Mode
- ImageBlock upload UI: disabled until local asset/path behavior is designed; standard Markdown image parse/render support remains required

Use Alizarin design tokens/CSS. Crepe supplies interaction primitives, not the final visual identity.

Keep the selection toolbar restrained to the approved high-frequency actions and style it to the design handoff.

### R2.3 Implement the WYSIWYG DocumentPort adapter

Use the binding interface from `STATE_AND_LIFECYCLE.md`:

```ts
interface DocumentPort {
  getMarkdown(): string
  replaceMarkdown(markdown: string): EditorResult
  setEditable(editable: boolean): EditorResult
  getMode(): 'wysiwyg' | 'source'
  onUserEdit(listener: () => void): () => void
}
```

Behavior:

- `getMarkdown()` reads from the live Crepe document;
- `replaceMarkdown()` replaces the document through the underlying Milkdown editor action, without recreating Crepe;
- `setEditable(false)` maps to real Crepe readonly behavior;
- `getMode()` returns `'wysiwyg'` in R2;
- `onUserEdit()` fires only for actual user content changes, not focus/selection-only activity;
- lifecycle callers never import Crepe/Milkdown/ProseMirror directly.

### R2.4 Programmatic replacement and dirty preparation

Use Crepe/Milkdown content-update notifications to prepare the later dirty/revision lifecycle.

Programmatic `replaceMarkdown()` must suppress user-edit notification with `try/finally`:

```text
suppression on
→ replace document
→ finally suppression off
```

Failure must never leave suppression stuck. Do not store the current Markdown in React state or Zustand just to detect changes.

### R2.5 Editing behavior and styling

Validate the PRD WYSIWYG baseline:

- paragraphs
- H1–H6
- bold / italic / strikethrough
- inline code
- fenced code blocks
- links
- images
- blockquotes
- ordered / unordered lists
- task lists
- tables
- horizontal rules

Style the actual editor states against the approved design handoff, including Chinese/English mixed text. Do not add a permanent rich-text toolbar.

### R2.6 R2 tests

Vitest must cover at least:

- editor adapter ready/unavailable/destroyed behavior;
- `getMarkdown()`;
- `replaceMarkdown()`;
- programmatic replacement does not emit `onUserEdit()`;
- suppression recovers after replacement failure;
- real user content update emits `onUserEdit()`;
- selection/focus-only changes do not emit user-edit;
- `setEditable(false/true)`;
- `getMode() === 'wysiwyg'`;
- instance/subscription cleanup.

Desktop E2E must cover at least:

- real Crepe editor loads and receives focus;
- ordinary typing and paste;
- undo/redo;
- selection + approved toolbar behavior;
- programmatic replacement;
- two windows have independent content/history;
- closing one window does not affect the other.

Manual acceptance:

- Chinese pinyin IME composition;
- mixed Chinese/English input;
- punctuation;
- selection replacement;
- undo/redo around composition.

Gate: Crepe/Milkdown/ProseMirror is a stable WYSIWYG authority behind `DocumentPort`, with deterministic replacement/edit-lock/change-notification behavior and no second Markdown store.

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

Goal: connect `DocumentPort` to the Rust file kernel using the final simple state model. R4 must not depend on Crepe APIs directly.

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
- connect `DocumentPort.onUserEdit()` to dirty/editRevision state;
- Save / Discard / Cancel dirty guard;
- two-phase Open: prepare → `DocumentPort.replaceMarkdown()` → Rust commit/abort;
- New/Open editor locking through `DocumentPort.setEditable()`;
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

## Phase R5 — Crepe/Milkdown Markdown fidelity + external conflict gate

Goal: prove the real production WYSIWYG pipeline cannot silently damage Markdown and Rust cannot silently overwrite external changes.

Tasks:

- test the actual Crepe/Milkdown/ProseMirror parse/serialize boundary used by `DocumentPort`, not a parallel test-only parser;
- build 20+ realistic fixtures: Chinese/mixed language, code, lists, tasks, tables, links/images, LF/CRLF, BOM/final newline, frontmatter/raw HTML loss detection;
- classify safe canonicalization vs semantic loss;
- verify disabled Crepe UI features do not accidentally remove required parse/serialize support;
- block destructive WYSIWYG Save for unsupported lossy constructs instead of pretending they round-trip safely;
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
- Outline derives headings from active editor state through an editor-facing query, not a second Markdown store;
- OS-open router uses the same canonical/session rules.

Gate: same-window navigation, parallel windows, folder stability and duplicate-owner behavior use the same lifecycle invariants.

## Phase R7 — Source Mode + find/replace

Goal: add a second editing representation without creating a second logical document.

Tasks:

- introduce CodeMirror 6 as the Source Mode adapter behind the existing `DocumentPort` contract;
- keep Crepe/ProseMirror authoritative only while WYSIWYG mode is active;
- keep CodeMirror authoritative only while Source Mode is active;
- transfer content through the controlled Markdown handoff when switching modes;
- never use Crepe's optional fenced-code `CodeMirror` feature as a substitute for Source Mode;
- safe WYSIWYG ↔ Source conversion with no silent loss;
- current-document find/replace using the active editor engine;
- test mode switching around dirty state, selection expectations and Save.

Gate: mode switching never creates two logical documents, two active editor authorities or content loss.

## Phase R8 — Settings, themes, export, packaging

Tasks:

- one app-level preferences authority;
- Pure / Paper / Dark / Pompon themes;
- theme Crepe components through Alizarin semantic tokens rather than stock Crepe visual identity;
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
- Crepe/Milkdown Markdown fixtures and conflict tests pass;
- multi-window ownership tests pass;
- manual Chinese IME checks pass on target platforms;
- no generic frontend filesystem capability exists;
- no known silent data-loss path remains;
- no redundant document/editor state store exists;
- no redundant state registry/coordinator was added beyond the approved architecture.
