# Alizarin — Implementation Plan

Status: **Pre-R4 platform/documentation checkpoint**

## 1. Progress

- ✅ R0 — Clean Tauri foundation
- ✅ R1 — Window + typed command boundary
- ✅ R2 — Milkdown/Crepe foundation experiment
- ✅ R3 — Rust file kernel
- ✅ R3.5A — Prototype v6 UX/design freeze
- ✅ R3.5B — Milkdown Kit production editor + Alizarin v6 UI
- ▶ P0 — Pre-R4 platform foundation
- ⏸ R4 — Document lifecycle + FileSession
- ○ R5 — Markdown fidelity + conflict hardening
- ○ R6 — Folder/sidebar + multi-window routing
- ○ R7 — Source Mode + find/replace
- ○ R8 — Settings/themes/export/OS integration/packaging

R3.5B is complete and accepted in the real macOS Tauri application, including manual pointer/IME acceptance. Do not reopen R3.5B unless a concrete regression is found.

## 2. Execution contract

Before implementation read, in order:

1. `PRD.md`
2. `ARCHITECTURE.md`
3. `DOCUMENT_LIFECYCLE.md`
4. `FILE_SAFETY.md`
5. `DESIGN_HANDOFF.md`
6. this file

Rules:

- one phase/checkpoint at a time;
- execution AI implements frozen decisions and does not redesign authorities, APIs, lock order, UX policy or phase boundaries;
- no full Markdown mirror in Zustand/React/Rust application state;
- no generic renderer filesystem bridge;
- no second FileSession/path-owner/reservation registry;
- no unnecessary service/coordinator/event-bus layer;
- Milkdown/ProseMirror/CodeMirror internals stay inside the editor layer;
- no platform/browser workaround without a real supported-platform reproduction and review;
- visible UI phases require real-app visual self-check;
- automation does not substitute for manual native IME/pointer acceptance where WebDriver is not faithful.

## 3. Supported v1 platform matrix

Release targets:

- Windows 11 + Evergreen WebView2;
- macOS 14+ + WKWebView;
- Linux deferred.

CI baseline:

- `windows-latest`;
- `macos-latest`;
- dependency install;
- typecheck;
- Vitest;
- `cargo test`.

Desktop E2E uses WebdriverIO + `@wdio/tauri-service`. Editor-sensitive phases additionally use the shared compatibility corpus on both supported engines.

## 4. P0 — Pre-R4 platform foundation ▶

Goal: make the already-approved Tauri/editor foundation honestly Windows + macOS ready before lifecycle code expands.

Implementation scope:

1. change `new_window` to an async Tauri command;
2. create dynamic windows from the configured main `WindowConfig` using supported Tauri configuration APIs instead of restating macOS-only builder options;
3. make `wdio.conf.ts` choose `alizarin.exe` on Windows and `alizarin` on macOS;
4. remove legacy Electron `-webkit-app-region` CSS; keep `data-tauri-drag-region`;
5. align Rust MSRV with current required Tauri/plugin baseline;
6. configure macOS minimum system version to 14.0;
7. add Windows + macOS CI baseline;
8. fix clearly stale code comments/section references touched by the implementation.

Do not in P0:

- change Milkdown/DocumentPort behavior;
- add WebKit workarounds;
- add Electron compatibility;
- implement R4 lifecycle state;
- redesign R3 file algorithms;
- add folder/preferences state.

P0 gate:

> Windows and macOS both compile/test through the normal project pipeline; window creation uses supported cross-platform Tauri configuration; E2E binary selection is platform-correct; production code contains no archived Electron drag-region compatibility.

## 5. R4 Lifecycle UX Gate — before R4 implementation

R4 adds user-visible lifecycle states, so execution must not invent their UX.

Before R4 code starts, design/review must freeze at least:

- dirty Save / Discard / Cancel prompt;
- save conflict presentation and actions;
- save/read error presentation;
- `recovery-error` fail-closed presentation;
- document title + dirty/saving indication;
- guarded Close flow;
- focus restoration after native dialogs and blocking lifecycle UI.

This gate refines lifecycle UI only; it does not reopen the approved v6 editor surface.

## 6. R4 — Document lifecycle + FileSession ⏸

R4 begins only after P0 and the R4 Lifecycle UX Gate pass.

Scope:

- finalized explicit `DocumentPort` failure contract;
- `Documents` / `WindowState` / `FileSession` / `PendingDocumentOp`;
- renderer write + identity lanes;
- Normal Save conflict protection;
- Open two-phase identity;
- Save As with cross-platform target-resolution safety;
- New;
- dirty guard;
- guarded Close;
- fail-closed recovery.

R4 state is minimal:

```rust
struct AppState {
    next_editor_index: AtomicU64,
    documents: Mutex<Documents>,
    path_lanes: PathLanes,
}

struct WindowState {
    epoch: u64,
    active: Option<FileSession>,
}
```

`FolderContext` is R6. `PreferencesState` is R8.

Binding algorithms remain in `DOCUMENT_LIFECYCLE.md` and `FILE_SAFETY.md`.

## 7. R5 — Markdown fidelity + conflict hardening

- 20+ realistic fixtures;
- Chinese/mixed text, code, lists/tasks, tables, links/images;
- unsupported-loss classification;
- BOM/EOL/final-newline integration;
- external-change conflict hardening;
- both supported webview engines run editor-sensitive compatibility acceptance.

Gate: no supported fixture silently loses semantic content and no detected material conflict is intentionally bypassed.

## 8. R6 — Folder/sidebar + multi-window routing

- introduce `FolderContext`;
- explicit/implicit folder context;
- Markdown file navigation;
- symlink/containment safety;
- sidebar switch reuses Open lifecycle;
- Outline derives from active editor, never a Markdown mirror.

## 9. R7 — Source Mode + find/replace

- CodeMirror 6 behind the editor boundary;
- controlled WYSIWYG ↔ Source handoff;
- same Rust FileSession/path ownership across mode switches;
- current-document find/replace;
- Windows/macOS editor compatibility gate.

## 10. R8 — Settings/themes/export/OS integration/packaging

- introduce one preferences authority;
- Paper / Dark / Pompon runtime themes in addition to existing Pure;
- font size, optional word count, sidebar persistence;
- HTML/PDF/print export;
- `.md` / `.markdown` associations;
- OS-open routing;
- single-instance behavior;
- multi-window guarded app quit;
- packaging/release checks.

## 11. Test stack

- Rust: `cargo test`
- renderer/editor: Vitest
- desktop E2E: WebdriverIO + `@wdio/tauri-service`
- Markdown fidelity: real fixture corpus
- IME/native pointer: manual target-platform acceptance when needed

Visibility tests must test actual user-visible state, not only DOM presence or data attributes. Synthetic input must not define production editor behavior.

## 12. Release gate

Before v1 release:

- Windows 11 and macOS 14+ pipelines pass;
- Rust/Vitest/E2E tests pass at the agreed matrix;
- production Markdown fixture/fidelity tests pass;
- manual Chinese IME/editor compatibility acceptance passes on both supported platforms;
- no `@milkdown/crepe` production dependency;
- no generic renderer filesystem capability;
- no known silent data-loss path;
- no redundant document/session/path authority;
- no binding contract remains ambiguous for implemented functionality.
