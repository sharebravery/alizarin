# Alizarin — Implementation Plan

Status: **R4 — Document lifecycle + FileSession is current**

Progress:

- ✅ R0 — Clean Tauri foundation
- ✅ R1 — Window + command boundary
- ✅ R2 — Crepe editor foundation
- ✅ R3 — Rust file kernel
- ▶ R4 — Document lifecycle + FileSession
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
- execution AI implements the frozen design and does not redesign state ownership, lock order, lifecycle ordering, APIs, or phase boundaries;
- if an actual framework/API constraint conflicts with a binding contract, report the concrete conflict instead of inventing an alternate architecture;
- do not pre-implement later phases;
- no full Markdown in Zustand/React mirror state or Rust application state;
- no generic renderer filesystem bridge;
- no second FileSession/reservation/candidate registry;
- no extra coordinator/service/event-bus layer around the approved model;
- Crepe/Milkdown/ProseMirror remain behind `DocumentPort`;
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

## 4. R2 — Crepe editor foundation ✅

Completed:

- centralized Crepe construction/configuration;
- approved feature policy/theme bridge;
- `DocumentPort` WYSIWYG adapter;
- programmatic replacement suppression;
- `replaceAll(..., true)` identity-safe history reset;
- real user-edit observation;
- semantic round-trip smoke corpus;
- Chinese IME manually accepted.

R4 must update the adapter contract so `getMarkdown()` returns explicit success/failure instead of silently returning empty text when unavailable.

Gate passed: one WYSIWYG authority behind `DocumentPort`, no second Markdown store.

## 5. R3 — Rust file kernel ✅

Completed under `src-tauri/src/files/`:

- canonical path helpers;
- single-handle raw Markdown read;
- `DiskSnapshot` raw-byte fingerprint;
- `TextEnvelope` BOM/EOL/final-newline behavior;
- atomic same-directory replacement + cleanup + supported mode preservation;
- `PathLanes` same-path serialization;
- typed pure file-kernel errors.

R4 handoff rules:

- Open baseline is exactly `read_markdown().snapshot`;
- Open does not re-read a second baseline;
- `DiskSnapshot::from_path()` is the current-disk observation used by Normal Save conflict comparison;
- R4 adds explicit `materially_matches()` semantics so mtime-only changes do not create false conflicts;
- post-write baseline derives material fields from the exact encoded bytes Alizarin wrote.

Gate passed: deterministic independently-tested file primitives.

## 6. R4 — Document lifecycle + FileSession ▶

Goal: connect `DocumentPort` to Rust file/session authority with safe New/Open/Save/Save As/Close and working external-conflict protection.

All algorithms are binding in `DOCUMENT_LIFECYCLE.md` and `FILE_SAFETY.md`.

### R4.1 — State/contract foundations

Implement:

- R2 `DocumentPort.getMarkdown()` → explicit `EditorReadResult` failure contract;
- field-level `AppState` lock topology from `ARCHITECTURE.md` / `FILE_SAFETY.md`;
- `Documents`, `WindowState`, `FileSession`, `PendingFileCandidate`, `PendingDocumentOp`;
- main/dynamic window registration and window-local destruction cleanup;
- typed lifecycle command results/errors at Rust and `src/platform/` boundaries.

Do not add folder/settings implementation beyond minimal state placeholders required by the approved shape.

### R4.2 — Pending ops and ownership

Implement only R4 kinds:

- `Open`
- `SaveAs`

Implement the exact Reserved/Prepared/Written transitions, epoch validation, active-owner lookup, pending-target reservation, idempotent own-op cleanup, and foreign-op protection from `DOCUMENT_LIFECYCLE.md`.

### R4.3 — Renderer controller and lanes

Implement one `DocumentLifecycleController` with:

- one write lane;
- one identity lane;
- one `identityActive` admission flag;
- private non-reentrant Save/Save As cores;
- lane-tail recovery so a failed operation never poisons later queued work;
- `onUserEdit()` → dirty/editRevision only;
- `recovery-error` fail-closed state.

### R4.4 — Normal Save + conflict

Implement exactly the Save and lock order in `FILE_SAFETY.md`:

- Rust-issued session identity only;
- explicit `DiskSnapshot::materially_matches()`;
- current-disk vs latest Rust baseline inside canonical PathLane;
- conflict → no write;
- envelope encoding + atomic write;
- refreshed baseline from exact encoded bytes;
- overlapping Save correctness;
- dirty clears only if captured renderer identity/revision is still current.

### R4.5 — Open two-phase identity

Implement:

- official native dialog from privileged Rust path;
- owner/reservation checks;
- exact single-read candidate baseline;
- prepare → renderer replace → Rust commit/abort;
- renderer descriptor changes only after commit;
- rollback on commit failure;
- rollback failure → read-only `recovery-error` instead of unlocking mismatched editor/Rust identity.

### R4.6 — Save As / New / dirty guard / guarded Close

Implement the binding contracts:

- Save As writes target before attaching new identity;
- current canonical target reuses Normal Save;
- active document envelope inheritance / Untitled default envelope;
- write-success/commit-failure keeps the written copy and old active session;
- New has no pending op;
- Discard does not clear dirty before the new identity actually commits;
- Untitled dirty-guard Save uses private Save As core;
- Rust intercepts registered editor `CloseRequested`, prevents immediate close, signals controller guard, and force-destroys exact caller only after guard success;
- `Destroyed` performs authoritative Rust cleanup.

Application-wide quit remains R8.

### R4.7 — Acceptance

Automated tests must include at least:

- unavailable editor read cannot become empty-file Save;
- lane failure does not poison later work;
- window registration/failed creation/destruction cleanup;
- New/Open/Save/Save As success/cancel/failure;
- Untitled Save routes to Save As;
- Save As current path reuses Normal Save;
- dirty guard Save/Discard/Cancel;
- Discard then canceled dialog preserves original dirty state;
- no dirty-guard self-deadlock;
- public Save blocked during identity transition;
- pre-existing Save drains before identity transition;
- overlapping Saves use latest Rust baseline;
- mtime-only change does not conflict;
- external raw-byte change conflicts and is not overwritten;
- Open baseline equals exact read candidate;
- duplicate owner / duplicate pending target;
- stale/foreign op protection;
- rollback recovery and rollback-failure fail-closed behavior;
- guarded Close cannot bypass dirty guard;
- same-path PathLane serialization and binding lock order;
- no second state registry.

R4 gate:

> Renderer/editor identity and Rust FileSession identity agree after every success/failure/cancel/stale path; Normal Save cannot silently overwrite material external changes; editor unavailability or failed identity rollback fails closed rather than writing ambiguous content.

## 7. R5 — Markdown fidelity + conflict hardening

Goal: prove production WYSIWYG parse/serialize safety and aggressively exercise the R4 conflict path.

Before implementation, freeze a dedicated fidelity-classifier contract. The intended direction is:

```text
prepared source Markdown
→ temporary in-operation source copy
→ load into active editor representation
→ serialize through production DocumentPort
→ classify safe canonicalization vs semantic loss
→ unsafe writable WYSIWYG identity is blocked
```

The temporary comparison source is operation-local and does not become a second document store.

Tasks:

- 20+ realistic production fixtures;
- Chinese/mixed language, code, lists/tasks, tables, links/images;
- frontmatter/raw HTML and other unsupported-loss classification;
- BOM/EOL/final-newline integration;
- external edit/delete/replacement/raw-byte-only conflict hardening;
- no force-overwrite baseline shortcut;
- temp/durability hardening where justified by platform testing.

Gate: no supported fixture silently loses semantic content and no realistic external material change is silently overwritten.

## 8. R6 — Folder/sidebar + multi-window routing

Before implementation, freeze `FolderContext` exact semantics. Expected minimal shape:

```text
canonical_root
+ kind: Explicit | Implicit
```

Tasks:

- recursive `.md` / `.markdown` navigation with exclusions and symlink-cycle safety;
- target containment under canonical root;
- sidebar switching reuses Open lifecycle;
- active-file indicator / Open in New Window;
- implicit/explicit root rules from PRD;
- Outline derived through editor-facing query, never a Markdown mirror.

Gate: folder navigation introduces no second lifecycle or path authority.

## 9. R7 — Source Mode + find/replace

Before implementation, freeze the exact mode-switch handoff/rollback contract.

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

## 10. R8 — Settings/themes/export/OS integration/packaging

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

## 11. Release gate

Before release:

- `cargo test` passes;
- Vitest passes;
- WebdriverIO Tauri E2E passes;
- production Markdown fixture/fidelity tests pass;
- conflict and multi-window ownership tests pass;
- manual Chinese IME checks pass on target platforms;
- no generic renderer filesystem capability;
- no known silent data-loss path;
- no redundant document/session/path authority;
- no binding contract remains ambiguous for implemented functionality.