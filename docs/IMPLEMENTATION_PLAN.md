# Alizarin — Implementation Plan

Status: **R3.5 — Milkdown Kit editor UX recomposition is current**

Progress:

- ✅ R0 — Clean Tauri foundation
- ✅ R1 — Window + command boundary
- ✅ R2 — Milkdown/Crepe foundation experiment
- ✅ R3 — Rust file kernel
- ▶ R3.5 — Milkdown Kit + Alizarin editor UX
- ⏸ R4 — Document lifecycle + FileSession (restart only after R3.5 gate passes)
- ○ R5 — Markdown fidelity + conflict hardening
- ○ R6 — Folder/sidebar + multi-window routing
- ○ R7 — Source Mode + find/replace
- ○ R8 — Settings/themes/export/OS integration/packaging

## 1. Execution contract

Before each phase read, in order:

1. `PRD.md`
2. `ARCHITECTURE.md`
3. `DOCUMENT_LIFECYCLE.md`
4. `FILE_SAFETY.md`
5. `DESIGN_HANDOFF.md`
6. this file

Execution rules:

- one phase at a time;
- binding algorithms live in the architecture contracts above, not in this plan;
- execution AI implements the frozen design and does not redesign state ownership, editor architecture, lock order, lifecycle ordering, APIs, or phase boundaries;
- if an actual framework/API constraint conflicts with a binding contract, report the concrete conflict instead of inventing an alternate architecture;
- do not pre-implement later phases;
- no full Markdown in Zustand/React mirror state or Rust application state;
- no generic renderer filesystem bridge;
- no second FileSession/reservation/candidate registry;
- no extra coordinator/service/event-bus layer around the approved model;
- Milkdown/ProseMirror/CodeMirror internals remain behind the editor layer / `DocumentPort` boundary;
- do not reintroduce `@milkdown/crepe` as the production editor UI;
- every phase ends with automated tests and a short handoff.

Testing stack:

- Rust: `cargo test`
- renderer/controller/editor adapter: Vitest
- desktop integration/E2E: WebdriverIO + `@wdio/tauri-service`
- Markdown fidelity: real fixture corpus
- IME: manual target-platform acceptance

## 2. R0 — Clean Tauri foundation ✅

Completed:

- Tauri 2 + React + TypeScript + Vite baseline;
- Rust entrypoint/config/minimal capabilities;
- archived Electron runtime removed from active path;
- `src/platform/` established as renderer↔native boundary;
- WebdriverIO Tauri E2E infrastructure established.

Gate passed: clean Tauri runtime with no legacy desktop compatibility layer.

## 3. R1 — Window + command boundary ✅

Completed:

- monotonic Rust editor-window label allocator;
- New Window from Rust;
- caller identity derived from invoking `WebviewWindow`;
- typed platform wrappers;
- multi-window E2E.

Gate passed: privileged command/window boundary works without trusting renderer-supplied owner identity.

## 4. R2 — Milkdown/Crepe foundation experiment ✅

R2 used Crepe as a fast integration vehicle. The useful results remain binding:

- Milkdown/ProseMirror works in the Tauri/React runtime;
- one WYSIWYG editor authority per window;
- `DocumentPort` boundary established;
- programmatic full replacement can suppress user-edit notification;
- `replaceAll(..., true)` prevents undo history from crossing document identities;
- synchronous document-change observation works;
- semantic round-trip smoke corpus exists;
- Chinese IME was manually accepted.

Superseded by R3.5:

- Crepe as product UI layer;
- Crepe feature policy;
- Crepe toolbar/block/link/table visual behavior;
- Crepe theme bridge as the editor styling strategy.

R2 remains historical evidence, not the active editor architecture.

## 5. R3 — Rust file kernel ✅

Completed under `src-tauri/src/files/`:

- canonical path helpers;
- single-handle raw Markdown read;
- `DiskSnapshot` raw-byte fingerprint;
- `TextEnvelope` BOM/EOL/final-newline behavior;
- atomic same-directory replacement + cleanup + supported mode preservation;
- `PathLanes` same-path serialization;
- typed pure file-kernel errors.

R4 handoff rules remain unchanged:

- Open baseline is exactly `read_markdown().snapshot`;
- Open does not re-read a second baseline;
- `DiskSnapshot::from_path()` is current-disk observation for Save conflict comparison;
- R4 adds explicit `materially_matches()` semantics;
- post-write baseline derives material fields from exact encoded bytes Alizarin wrote.

Gate passed: deterministic independently-tested file primitives.

## 6. R3.5 — Milkdown Kit + Alizarin editor UX ▶

Goal: replace the Crepe product layer with the final quiet-writing editor composition **before** production file lifecycle is wired to it.

R3.5 uses the `r35-editor-kit` branch and has two gates.

### R3.5A — UX/design freeze

No production editor rewrite yet.

Produce and review a new high-fidelity **Alizarin Prototype v6** covering the actual interaction states in `DESIGN_HANDOFF.md`:

- empty/new document and immediate focus;
- normal paragraph/headings;
- selection toolbar;
- links;
- lists/task lists;
- tables;
- fenced code;
- blockquotes;
- images;
- keyboard behavior;
- Chinese IME;
- undo/redo;
- paste;
- narrow/normal window behavior.

Binding product decisions:

- quiet Typora-like surface;
- no permanent rich-text toolbar;
- no default block handle;
- no persistent block `+` button;
- no slash-command palette in the baseline;
- controls appear only for active context;
- writing never requires workspace/mode/setup ceremony.

R3.5A acceptance requires both:

1. explicit visual/interaction approval of Prototype v6;
2. a **Design Freeze documentation update** that makes v6 the sole current editor-interaction reference, demotes v5 to history/reference, and reconciles `DESIGN_HANDOFF.md`, design metadata, tokens and functional scope.

R3.5A gate:

> Prototype v6 and its updated design contracts are explicitly accepted as quiet, useful and non-intrusive before production editor code is rewritten.

### R3.5B — Replace Crepe with Milkdown Kit

Only after the R3.5A Design Freeze commit, implement the frozen architecture.

#### Package/runtime cleanup

- keep `@milkdown/react`;
- keep `@milkdown/kit`;
- remove `@milkdown/crepe` dependency;
- remove Crepe runtime imports, feature config, theme imports/bridges, Crepe-specific tests and DOM assumptions;
- do not add duplicate low-level Milkdown/ProseMirror packages already re-exported by `@milkdown/kit` unless a concrete official API requires it and architecture review approves it.

#### Editor construction

Create one centralized official Milkdown construction path:

```text
Editor.make()
+ CommonMark
+ GFM
+ history
+ clipboard
+ first-party synchronous user-edit observer
+ only approved contextual plugins/components
```

Mount through official `@milkdown/react` integration.

#### DocumentPort

Replace `CrepeDocumentPort` with `MilkdownDocumentPort` while preserving/finalizing the application contract:

- explicit `getMarkdown()` success/failure;
- unavailable/destroyed editor never returns synthetic empty Markdown;
- `replaceMarkdown()` through official Milkdown action with history flush semantics required by lifecycle identity changes;
- real readonly behavior;
- synchronous content-change observation;
- no Markdown mirror state;
- deterministic cleanup.

#### Alizarin editor UI

Implement only approved contextual interaction:

- custom React selection toolbar positioned by Milkdown tooltip provider;
- contextual link editing using official Milkdown primitives where appropriate;
- task-list interaction using headless list component only if needed;
- table mechanics using headless table component only if needed;
- Alizarin CSS/tokens for all visible UI;
- simple fenced code styling without adding the CodeMirror-powered code-block component;
- standard Markdown image rendering; no upload UI.

Do not implement slash/block providers merely because Milkdown exposes them.

#### Preserve R2 behavioral evidence

Tests must continue to prove:

- IME composition;
- typing/paste;
- selection;
- undo/redo;
- programmatic replacement/history isolation;
- real user edit vs selection-only update;
- readonly;
- independent editor windows;
- semantic round-trip smoke corpus;
- destroyed/unavailable editor fails explicitly.

R3.5B gate:

> Crepe is absent from production runtime/dependencies; the running Milkdown Kit editor matches the accepted v6 quiet-writing UX; `DocumentPort`, IME, history, replacement and smoke-fidelity behavior remain safe; no second document store exists.

Only after this gate passes and R3.5 is merged into `rewrite/tauri` may R4 restart.

## 7. R4 — Document lifecycle + FileSession ⏸

Goal: connect the final `DocumentPort` implementation to Rust file/session authority with safe New/Open/Save/Save As/Close and working external-conflict protection.

The interrupted pre-R3.5 R4 implementation attempt is **discarded**, not resumed or cherry-picked as a partial implementation. GitHub currently has no R4 PR/branch to preserve. Any unpushed local R4 work should be treated as disposable reference only.

R4 itself remains a required phase and restarts from the clean post-R3.5 `rewrite/tauri` baseline.

All lifecycle/file algorithms remain binding in `DOCUMENT_LIFECYCLE.md` and `FILE_SAFETY.md`. The editor rewrite does not redesign them.

R4 scope remains:

- consume the finalized explicit `DocumentPort` read-failure contract from R3.5;
- field-level AppState lock topology;
- Documents/WindowState/FileSession/PendingDocumentOp;
- renderer write + identity lanes;
- Normal Save baseline conflict;
- Open two-phase identity;
- Save As;
- New;
- dirty guard;
- guarded Close;
- fail-closed recovery.

R4 gate remains:

> Renderer/editor identity and Rust FileSession identity agree after every success/failure/cancel/stale path; Normal Save cannot silently overwrite material external changes; editor unavailability or failed identity rollback fails closed rather than writing ambiguous content.

## 8. R5 — Markdown fidelity + conflict hardening

Goal: prove production WYSIWYG parse/serialize safety and aggressively exercise the R4 conflict path.

Before implementation, freeze a dedicated fidelity-classifier contract using the final Milkdown Kit production path.

Tasks:

- 20+ realistic production fixtures;
- Chinese/mixed language, code, lists/tasks, tables, links/images;
- frontmatter/raw HTML and unsupported-loss classification;
- BOM/EOL/final-newline integration;
- external edit/delete/replacement/raw-byte-only conflict hardening;
- no force-overwrite baseline shortcut;
- temp/durability hardening where justified by platform testing.

Gate: no supported fixture silently loses semantic content and no realistic external material change is silently overwritten.

## 9. R6 — Folder/sidebar + multi-window routing

Before implementation, freeze `FolderContext` exact semantics.

Tasks:

- recursive `.md` / `.markdown` navigation with exclusions and symlink-cycle safety;
- target containment under canonical root;
- sidebar switching reuses Open lifecycle;
- active-file indicator / Open in New Window;
- implicit/explicit root rules from PRD;
- Outline derived through editor-facing query, never a Markdown mirror.

Gate: folder navigation introduces no second lifecycle or path authority.

## 10. R7 — Source Mode + find/replace

Before implementation, freeze exact mode-switch handoff/rollback.

Core invariant:

- mode switch changes editor representation, not Rust file identity;
- no Rust epoch/path-owner/FileSession change merely because mode changes;
- exactly one editor representation is authoritative at a time.

Tasks:

- CodeMirror 6 Source Mode behind application editor boundary;
- controlled WYSIWYG ↔ Source handoff;
- fidelity check when entering WYSIWYG as required;
- current-document find/replace through the active engine.

Gate: mode switching never creates two logical documents or silent content loss.

## 11. R8 — Settings/themes/export/OS integration/packaging

Before implementation, freeze:

- OS-open window-selection policy;
- application-wide multi-window dirty quit flow using Tauri exit-request handling.

Tasks:

- one preferences authority;
- Pure / Paper / Dark / Pompon themes;
- font size, optional word count, sidebar persistence;
- HTML export + reliable PDF/print;
- `.md` / `.markdown` associations;
- OS-open routing reusing canonical ownership/Open lifecycle;
- single-instance behavior;
- multi-window guarded app quit;
- useful window persistence;
- updater only after packaging is stable;
- platform release checks.

## 12. Release gate

Before release:

- `cargo test` passes;
- Vitest passes;
- WebdriverIO Tauri E2E passes;
- production Markdown fixture/fidelity tests pass;
- conflict and multi-window ownership tests pass;
- manual Chinese IME checks pass on target platforms;
- no `@milkdown/crepe` production dependency;
- no generic renderer filesystem capability;
- no known silent data-loss path;
- no redundant document/session/path authority;
- no binding contract remains ambiguous for implemented functionality.
