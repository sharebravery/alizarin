# Alizarin — Implementation Plan

Status: **R5A/R5B Markdown fidelity complete — next: R5 conflict hardening + compatibility acceptance**

## 1. Progress

- ✅ R0 — Clean Tauri foundation
- ✅ R1 — Window + typed command boundary
- ✅ R2 — Milkdown/Crepe foundation experiment
- ✅ R3 — Rust file kernel
- ✅ R3.5A — Prototype v6 UX/design freeze
- ✅ R3.5B — Milkdown Kit production editor + Alizarin v6 UI
- ✅ P0 — Pre-R4 platform foundation
- ✅ R4 Lifecycle UX Gate
- ✅ R4 — Document lifecycle + FileSession
- ✅ R5A — Markdown fidelity characterization
- ✅ R5B — Markdown fidelity fixes
- ▶ R5 — External-change conflict hardening + Windows/macOS compatibility acceptance
- ○ R6 — Folder/sidebar + multi-window routing
- ○ R7 — Source Mode + find/replace
- ○ R8 — Settings/themes/export/OS integration/packaging

R3.5B is complete and accepted in the real macOS Tauri application, including manual pointer/IME acceptance. P0 is complete with Windows + macOS CI. R4 is complete. R5A/R5B have characterized the real production Markdown/file round-trip and resolved the two LOSSY items recorded by R5A; `R5_FIDELITY_MATRIX.md` is the binding record of current fidelity behavior.

The remaining R5 work is conflict hardening plus the agreed supported-platform compatibility acceptance. Do not redo the completed R5A/R5B fidelity work unless a new regression is reproduced.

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
- for ordinary application UI components, when shadcn/ui provides an appropriate primitive, prefer **shadcn/ui + Tailwind CSS** over hand-rolling the primitive;
- add shadcn/ui components only when the current scope needs them; do not generate/install the whole catalog in advance;
- shadcn/ui is not the visual authority: preserve Alizarin semantic tokens and the approved design, and restyle library defaults as needed;
- business components remain Alizarin components and keep product semantics/callback contracts outside generic UI primitives;
- do not force shadcn/ui into editor-internal UI when Milkdown/ProseMirror selection, positioning, composition or node-view integration requires editor-native APIs;
- UI primitive migrations must preserve established behavior/tests and stay within the explicitly approved scope; do not perform unrelated component-library refactors;
- no platform/browser workaround without a real supported-platform reproduction and review;
- visible UI phases require real-app visual self-check;
- automation does not substitute for manual native IME/pointer acceptance where WebDriver is not faithful;
- user-facing lifecycle copy is derived from semantic outcomes, never from raw Rust/OS error strings;
- do not add an i18n dependency in R4; keep app-owned lifecycle copy behind one renderer-owned message boundary for later localization;
- platform integration follows `ARCHITECTURE.md §10.1`: shared product semantics, native OS presentation/integration behind `src/platform/` or Rust;
- do not scatter `isMac` / `isWindows` branches through feature/editor code;
- native OS entry points must reuse the same lifecycle/file-safety algorithms rather than create platform-specific document flows.

For the current visual baseline, `DESIGN_HANDOFF.md §8` and `designs/alizarin/tokens.md` are binding: the titlebar and editor are one continuous visual plane and must not be separated by a full-width bottom border/divider/shadow.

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

Platform product rule:

> **Core behavior consistent; system experience native.**

Windows and macOS share Markdown semantics, lifecycle/file-safety rules and command meanings. Native window chrome, menus, accelerators, dialogs and Finder/Explorer integration may differ deliberately behind the platform boundary.

## 4. P0 — Pre-R4 platform foundation ✅

Completed scope:

1. `new_window` is an async Tauri command;
2. dynamic windows reuse the configured main `WindowConfig` instead of restating macOS-only builder options;
3. WDIO selects `alizarin.exe` on Windows and `alizarin` on macOS;
4. legacy Electron `-webkit-app-region` CSS was removed; Tauri drag regions remain;
5. Rust MSRV was aligned with the current Tauri/plugin baseline;
6. macOS minimum system version is 14.0;
7. Windows + macOS CI baseline exists;
8. the platform-dependent R3 canonical-path test exposed by Windows CI was corrected without changing production canonicalization behavior.

P0 gate passed on both `windows-latest` and `macos-latest`.

## 5. R4 Lifecycle UX Gate ✅

The minimal lifecycle UX is frozen in `DESIGN_HANDOFF.md §23–24`.

Binding decisions:

- dirty guard uses one compact Alizarin dialog: Save / Discard / Cancel;
- Save is the default safe action; Escape cancels; Discard is never implicitly activated;
- Discard authorizes only the pending transition and does not immediately clear dirty state;
- save conflict offers Save As… / Keep Editing and no force-overwrite path in R4;
- read/write errors preserve the current safe document state and use concise actionable dialogs;
- `recovery-error` is fail-closed/read-only with a persistent recovery surface and Close Window action; visible content remains selectable/copyable;
- guarded Close reuses the same dirty guard;
- titlebar status stays minimal: dirty dot, transient Saving…, compact conflict/error indicator;
- lifecycle/native-dialog focus order is explicit and must not be implemented with remount/timer/DOM hacks;
- semantic outcome codes are separated from user-facing copy so later internationalization does not change lifecycle/Rust APIs.

This gate does not reopen the v6 editor surface.

## 6. R4 — Document lifecycle + FileSession ✅

R4 is complete, including the R4F command closeout: the titlebar overflow
menu + keyboard shortcuts for New Document / Open File… / Save / Save As… /
New Window, and the full titlebar status (Saving… / warning indicator /
dirty dot / clean).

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
- fail-closed recovery;
- minimal lifecycle UI exactly as frozen in `DESIGN_HANDOFF.md`.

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

R4 must not add:

- folder/sidebar behavior;
- preferences/themes beyond existing Pure;
- Source Mode;
- force-overwrite conflict UI;
- Reload-from-disk conflict resolution;
- WebKit-specific workarounds without a reproduced platform defect;
- an i18n framework or language selector;
- native-menu/file-association/window-state polish that belongs to R8.

R4 may use native platform facilities only where lifecycle correctness requires them, especially native Open/Save dialogs and guarded window-close behavior. Those entry points still route through one shared lifecycle contract.

## 7. R5 — Markdown fidelity + conflict hardening ▶

### Completed: R5A / R5B

- realistic production round-trip fixture corpus established;
- Markdown constructs classified as SUPPORTED / NORMALIZED / UNSUPPORTED / LOSSY;
- BOM/EOL/final-newline behavior characterized through the Rust file envelope;
- YAML frontmatter LOSSY behavior resolved with a read-only WYSIWYG node and preserved source content;
- attribute-less inline `<br>` LOSSY behavior resolved through stable hard-break normalization;
- the current requested corpus has no remaining LOSSY construct;
- exact current behavior is recorded in `R5_FIDELITY_MATRIX.md`.

### Remaining R5 scope

- external-change conflict hardening;
- confirm no material conflict path is intentionally bypassed;
- run the agreed editor-sensitive compatibility acceptance on both supported engines;
- keep any new fidelity regression pinned by the real production round-trip path rather than a parallel parser.

Gate: no supported fixture silently loses semantic content and no detected material conflict is intentionally bypassed.

## 8. R6 — Folder/sidebar + multi-window routing

- introduce `FolderContext`;
- explicit/implicit folder context;
- Markdown file navigation;
- symlink/containment safety;
- sidebar switch reuses Open lifecycle;
- Outline derives from active editor, never a Markdown mirror;
- an approved `.md` / `.markdown` native file-drop entry may land here only by routing through the existing Open lifecycle; do not create a second open path.

R6 is still document-navigation scope. Native menus, file associations, application lifecycle and broad OS polish remain R8.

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
- native application/menu-bar integration using platform-appropriate presentation;
- platform accelerator labels/conventions without changing shared command semantics;
- `.md` / `.markdown` associations;
- OS-open routing through the existing document lifecycle;
- single-instance behavior;
- window size/position persistence where supported;
- Reveal in Finder / Show in Explorer through stable platform/Tauri APIs;
- multi-window guarded app quit;
- packaging/release checks;
- final Windows/macOS native-platform polish;
- localization infrastructure/language settings may land here if separately scoped; exact supported language list is not frozen by R4.

Do not achieve visual parity by replacing native Windows controls with macOS-like controls or vice versa. Platform chrome may differ while Alizarin behavior remains equivalent.

## 11. Test stack

- Rust: `cargo test`
- renderer/editor: Vitest
- desktop E2E: WebdriverIO + `@wdio/tauri-service`
- Markdown fidelity: real fixture corpus
- IME/native pointer: manual target-platform acceptance when needed

Visibility tests must test actual user-visible state, not only DOM presence or data attributes. Synthetic input must not define production editor behavior.

Platform-integration review must additionally verify that:

- feature code calls semantic platform actions rather than raw OS-specific branches;
- native entry points reuse the same lifecycle/file-safety core;
- Windows/macOS differences are intentional and localized;
- no shell-string hack or platform-specific workaround replaces a stable public Tauri/OS API without review.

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
- no binding contract remains ambiguous for implemented functionality;
- native Windows/macOS integration routes through the approved platform boundary and does not fork product semantics.
