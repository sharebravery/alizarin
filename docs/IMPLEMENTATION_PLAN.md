# Alizarin — Implementation Plan

Status: **R3.5B — Milkdown Kit production editor is current**

Progress:

- ✅ R0 — Clean Tauri foundation
- ✅ R1 — Window + command boundary
- ✅ R2 — Milkdown/Crepe foundation experiment
- ✅ R3 — Rust file kernel
- ✅ R3.5A — Prototype v6 UX/design freeze
- ▶ R3.5B — Replace Crepe with Milkdown Kit + Alizarin UI
- ⏸ R4 — Document lifecycle + FileSession (restart only after R3.5B gate passes)
- ○ R5 — Markdown fidelity + conflict hardening
- ○ R6 — Folder/sidebar + multi-window routing
- ○ R7 — Source Mode + find/replace
- ○ R8 — Settings/themes/export/OS integration/packaging

## 1. Execution contract

Before implementation read, in order:

1. `PRD.md`
2. `ARCHITECTURE.md`
3. `DOCUMENT_LIFECYCLE.md`
4. `FILE_SAFETY.md`
5. `DESIGN_HANDOFF.md`
6. this file

Rules:

- one phase at a time;
- execution AI implements the frozen design and does not redesign editor architecture, state ownership, lifecycle, lock order, APIs, or phase boundaries;
- no full Markdown mirror in Zustand/React/Rust application state;
- no generic renderer filesystem bridge;
- no second FileSession/reservation/candidate registry;
- no unnecessary service/coordinator/event-bus layer;
- Milkdown/ProseMirror/CodeMirror internals stay inside the editor layer;
- `@milkdown/crepe` must not remain a production dependency after R3.5B;
- if an official framework constraint conflicts with a binding contract, report the concrete conflict instead of inventing a workaround;
- every phase ends with tests and a short handoff;
- any phase that changes visible UI must also run the real application and complete visual self-check before handoff; automated tests do not substitute for visual acceptance.

Testing stack:

- Rust: `cargo test`
- renderer/editor: Vitest
- desktop E2E: WebdriverIO + `@wdio/tauri-service`
- Markdown fidelity: real fixture corpus
- IME: manual target-platform acceptance

## 2. Completed foundation

### R0 ✅

Tauri 2 + React + TypeScript + Vite foundation, typed platform boundary, E2E setup.

### R1 ✅

Rust window identity/allocation and typed renderer↔Rust command boundary.

### R2 ✅ — Milkdown/Crepe foundation experiment

Useful results retained:

- Milkdown/ProseMirror works in Tauri/React;
- one editor authority per window;
- `DocumentPort` boundary;
- programmatic replacement/history isolation;
- synchronous real-edit observation;
- semantic round-trip smoke corpus;
- Chinese IME acceptance.

Superseded by R3.5:

- Crepe as product UI layer;
- Crepe feature policy;
- Crepe toolbar/block/link/table UI;
- Crepe theme bridge.

### R3 ✅

Rust file kernel: canonical paths, snapshots, envelopes, atomic replacement, PathLanes and typed file errors.

R4 file-safety handoff remains unchanged.

## 3. R3.5A — UX/design freeze ✅

Approved deliverable:

- `designs/alizarin/Alizarin Prototype v6.html`

Accepted product feeling:

> open → caret ready → write

> 安安静静，打开即用。

Frozen interaction rules:

- quiet Typora-like writing surface;
- no permanent rich-text toolbar;
- no block handle;
- no persistent `+`;
- no baseline slash menu;
- controls appear only for relevant context;
- selection toolbar = Bold / Italic / Link / Inline code;
- link/table controls are contextual;
- code blocks remain lightweight;
- app starts directly in a writable document.

Design Freeze completed:

- Prototype v6 = approved/current;
- Prototype v5 = superseded historical reference;
- `DESIGN_HANDOFF.md` = binding v6 implementation contract;
- design metadata updated;
- existing tokens/functional scope remain valid; no artificial revision required.

## 4. R3.5B — Replace Crepe with Milkdown Kit ▶

Goal: implement the approved v6 quiet-writing editor using official Milkdown Kit while preserving the editor safety boundary proven in R2.

### 4.1 Package/runtime cleanup

- keep `@milkdown/react`;
- keep `@milkdown/kit`;
- remove `@milkdown/crepe` dependency;
- remove Crepe runtime imports/config/theme bridges/DOM assumptions;
- remove or rewrite Crepe-specific tests;
- do not add duplicate low-level Milkdown/ProseMirror packages unless an official API truly requires it and architecture review approves it.

### 4.2 Editor construction

One centralized construction path under `src/editor/`:

```text
Milkdown Editor
+ CommonMark
+ GFM
+ history
+ clipboard
+ synchronous first-party user-edit observer
+ only approved contextual plugins/components
```

Mount through official `@milkdown/react` integration.

### 4.3 DocumentPort

Replace `CrepeDocumentPort` with `MilkdownDocumentPort` while preserving the application contract:

- `getMarkdown()` returns explicit success/failure;
- unavailable/destroyed editor never becomes synthetic empty Markdown;
- `replaceMarkdown()` performs identity-safe full replacement with history reset semantics;
- programmatic replacement does not emit user-edit events;
- `setEditable(false)` is real readonly behavior;
- synchronous user-edit observation;
- deterministic cleanup;
- no Markdown mirror state.

Formatting/query UI uses a separate narrow editor command seam; do not expand `DocumentPort` into a formatting API.

### 4.4 Alizarin editor UI

Implement only the approved v6 interaction:

- custom React selection toolbar using Milkdown tooltip positioning/provider;
- contextual link editing;
- task-list mechanics only as needed for reliable checkbox behavior;
- table mechanics only as needed for contextual row/column operations;
- Alizarin semantic tokens/CSS for every visible component;
- simple fenced-code presentation;
- standard Markdown image rendering;
- no slash/block providers in baseline merely because they exist.

Do not reproduce prototype DOM literally. Match the interaction intent and visual hierarchy.

For third-party Milkdown components, inspect their actual current DOM/structural CSS before styling them. Do not infer inner structure from class names. Official component mechanics may be reused; stock visual appearance is not the target.

### 4.5 R3.5B tests

Must cover at least:

- typing and paste;
- Chinese IME;
- selection and keyboard selection;
- undo/redo;
- programmatic replacement/history isolation;
- real edit vs selection-only update;
- readonly;
- independent editor windows;
- semantic round-trip smoke corpus;
- destroyed/unavailable editor explicit failure;
- selection toolbar visibility rules;
- contextual link UI;
- contextual table controls;
- no persistent block/toolbar UI at rest.

Visibility tests must check actual user-visible state (`isDisplayed()` / `waitForDisplayed()` or equivalent), not only element existence or `data-show` attributes.

### 4.6 Pre-PR visual self-check

Before an execution AI reports a UI phase complete or hands off a PR, it must launch the real Tauri application and visually compare the running result with the current approved prototype/design contract.

For R3.5B, capture and inspect at least these five real-app states:

1. **Empty** — placeholder + caret only; no selection toolbar, link UI, block handle, slash menu, persistent `+`, or editor-wide focus outline.
2. **Writing** — normal Markdown document at rest; content visually dominates and no contextual chrome remains visible.
3. **Selection** — real text selection shows only the compact Bold / Italic / Link / Inline code toolbar, positioned without covering content unnecessarily.
4. **Link** — only the compact link context UI is visible; no detached controls, oversized blank surfaces, or stock component layout leaks.
5. **Table** — table stays document-like; row/column controls appear only in active table context and do not dominate the page.

Also inspect normal and narrow window widths where the phase changes responsive UI.

Rules:

- obvious visual mismatch must be fixed before PR handoff;
- green unit/E2E tests are necessary but cannot be used as evidence that visual acceptance passed;
- PR handoff must include the visual self-check result and screenshots (or exact screenshot artifact paths) for the required states;
- independent ChatGPT review remains required after the execution AI self-check; execution self-check does not replace design review.

R3.5B gate:

> Crepe is absent from production runtime/dependencies; the Milkdown Kit editor matches the approved v6 quiet-writing UX in the real Tauri application; DocumentPort, IME, history, replacement and smoke-fidelity behavior remain safe; no second document store exists.

Only after this gate passes should R3.5 merge into `rewrite/tauri`.

## 5. R4 — Document lifecycle + FileSession ⏸

The interrupted pre-R3.5 R4 implementation is discarded and must not be resumed/cherry-picked wholesale.

R4 itself remains required and restarts from the clean post-R3.5 `rewrite/tauri` baseline.

Scope remains:

- finalized explicit `DocumentPort` failure contract;
- field-level AppState lock topology;
- Documents / WindowState / FileSession / PendingDocumentOp;
- renderer write + identity lanes;
- Normal Save conflict protection;
- Open two-phase identity;
- Save As;
- New;
- dirty guard;
- guarded Close;
- fail-closed recovery.

Binding algorithms remain in `DOCUMENT_LIFECYCLE.md` and `FILE_SAFETY.md`.

## 6. R5 — Markdown fidelity + conflict hardening

- 20+ realistic fixtures;
- Chinese/mixed text, code, lists/tasks, tables, links/images;
- unsupported-loss classification;
- BOM/EOL/final-newline integration;
- external-change conflict hardening.

Gate: no supported fixture silently loses semantic content and no realistic external material change is silently overwritten.

## 7. R6 — Folder/sidebar + multi-window routing

- explicit/implicit folder context;
- Markdown file navigation;
- symlink/containment safety;
- sidebar switch reuses Open lifecycle;
- Outline derived from active editor, never a Markdown mirror.

## 8. R7 — Source Mode + find/replace

- CodeMirror 6 behind the editor boundary;
- controlled WYSIWYG ↔ Source handoff;
- same Rust FileSession/path ownership across mode switches;
- current-document find/replace.

## 9. R8 — Settings/themes/export/OS integration/packaging

- one preferences authority;
- Pure / Paper / Dark / Pompon;
- font size, optional word count, sidebar persistence;
- HTML/PDF/print export;
- `.md` / `.markdown` associations;
- OS-open routing;
- single-instance behavior;
- multi-window guarded app quit;
- packaging/release checks.

## 10. Release gate

Before release:

- Rust/Vitest/E2E tests pass;
- production Markdown fixture/fidelity tests pass;
- manual Chinese IME checks pass;
- no `@milkdown/crepe` production dependency;
- no generic renderer filesystem capability;
- no known silent data-loss path;
- no redundant document/session/path authority;
- no binding contract remains ambiguous for implemented functionality.
