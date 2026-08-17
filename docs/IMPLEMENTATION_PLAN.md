# Alizarin — Implementation Plan

Status: **R7 complete; R8 Product / UIUX baseline PROPOSED — awaiting review; Architecture / Technical Design not started**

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
- ✅ UI Foundation checkpoint — shadcn/ui primitives + visual convergence
- ✅ R5C — External-change conflict hardening
- ◐ R5 platform compatibility acceptance — Windows 11/WebView2 remainder explicitly deferred by owner; **not passed**
- ✅ R6 — Folder/sidebar + multi-window routing
- ✅ R6.5 — quiet persistence / recovery lifecycle
- ✅ R7 — Source Mode + find/replace
- ◐ R8 Product / UIUX Design Gate — **PROPOSED, awaiting review**
- ○ R8 Architecture / Technical Design — after Product/UIUX approval
- ○ R8 binding RFC / implementation slices — after Architecture approval

R3.5B is complete and accepted in the real macOS Tauri application, including manual pointer/IME acceptance. P0 historically passed the Windows + macOS platform gate. R4 is complete. R5A/R5B characterized the real production Markdown/file round-trip and resolved the two LOSSY items recorded by R5A. R5C completed the external-change conflict hardening checkpoint with no production save/lifecycle algorithm change required.

Owner decision — 2026-08-16: the remaining R5 Windows 11/WebView2 Phase / Integration Gate is explicitly deferred and no longer blocks R6 implementation. This is a scheduling/risk decision, **not** evidence that the gate passed. The Windows/WebView2 obligation remains binding before v1 release and may be pulled forward earlier if R6/R7 exposes platform-sensitive behavior.

The UI Foundation checkpoint and R5 fidelity/conflict work are complete. R6/R6.5/R7 are now complete. Draft PR #54 is the current R8 Product / UIUX review gate. Do not reopen completed UI Foundation, product design, lifecycle architecture, editor architecture, or R5A/R5B/R5C work unless a new regression is reproduced. Do not begin R8 implementation or make Architecture decisions from this plan until that Product/UIUX gate is explicitly approved.

## 2. Execution contract

Before implementation read, in order:

1. `PRD.md`
2. `REVIEW_PROCESS.md`
3. `ARCHITECTURE.md`
4. `DOCUMENT_LIFECYCLE.md`
5. `FILE_SAFETY.md`
6. `DESIGN_HANDOFF.md`
7. this file
8. `E2E_TESTING.md` when desktop interaction/testing is in scope
9. the binding phase specification for the current phase (`R6_FOLDER_SIDEBAR.md` for R6); completed phase specifications remain historical binding references.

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
- keep app-owned lifecycle copy behind the existing renderer-owned message boundary; localization infrastructure remains R8 or separately approved scope;
- platform integration follows `ARCHITECTURE.md §10.1`: shared product semantics, native OS presentation/integration behind `src/platform/` or Rust;
- do not scatter `isMac` / `isWindows` branches through feature/editor code;
- native OS entry points must reuse the same lifecycle/file-safety algorithms rather than create platform-specific document flows.

For the current visual baseline, `DESIGN_HANDOFF.md §8` and `designs/alizarin/tokens.md` are binding: the titlebar and editor are one continuous visual plane and must not be separated by a full-width bottom border/divider/shadow.

## 3. Supported v1 platform matrix

Release targets:

- Windows 11 + Evergreen WebView2;
- macOS 14+ + WKWebView;
- Linux deferred.

Current hosted-CI policy is intentionally smaller than the release matrix: `.github/workflows/ci.yml` is manual `workflow_dispatch` on `ubuntu-latest` to control hosted-runner usage while still providing typecheck, Vitest, frontend build and Rust-test verification on demand.

This manual Ubuntu workflow is a convenience verification path, **not** cross-platform acceptance. Windows 11/WebView2 and macOS 14+/WKWebView remain the binding product matrix and must receive explicit target-platform verification before release. The deferred R5 Windows/WebView2 gate does not weaken this release requirement.

Desktop E2E uses WebdriverIO + `@wdio/tauri-service`. Editor-sensitive phases additionally use the shared compatibility corpus on both supported engines when their phase/release gate requires it.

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
7. a Windows + macOS CI/platform baseline was established and passed for the P0 gate;
8. the platform-dependent R3 canonical-path test exposed by Windows CI was corrected without changing production canonicalization behavior.

P0 passed on both `windows-latest` and `macos-latest` at the checkpoint. Automatic cross-platform hosted runs are not currently enabled; the current verification policy is defined in §3.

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

R4 is complete, including the R4F command closeout: the titlebar overflow menu + keyboard shortcuts for New Document / Open File… / Save / Save As… / New Window, and the full titlebar status (Saving… / warning indicator / dirty dot / clean).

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

## 7. R5 — Markdown fidelity + conflict hardening / platform acceptance deferred

### Completed: R5A / R5B

- realistic production round-trip fixture corpus established;
- Markdown constructs classified as SUPPORTED / NORMALIZED / UNSUPPORTED / LOSSY;
- BOM/EOL/final-newline behavior characterized through the Rust file envelope;
- YAML frontmatter LOSSY behavior resolved with a read-only WYSIWYG node and preserved source content;
- attribute-less inline `<br>` LOSSY behavior resolved through stable hard-break normalization;
- the current requested corpus has no remaining LOSSY construct;
- exact current behavior is recorded in `R5_FIDELITY_MATRIX.md`.

### Completed checkpoint: UI Foundation convergence ✅

The UI Foundation checkpoint stabilized the application shell and lifecycle surfaces before R5 conflict work and R6 navigation UI.

Completed scope:

- initialized shadcn/ui only for production UI that needed it;
- added the required project-owned generic primitives on Base UI;
- kept Alizarin semantic tokens + Tailwind as the visual authority;
- migrated lifecycle dialogs and titlebar menu without changing their product contracts;
- removed the titlebar/editor horizontal separator so both remain one continuous visual plane;
- kept Sidebar/editor vertical separation as the navigation/content boundary;
- preserved lifecycle/file/editor architecture boundaries;
- completed real macOS Tauri interaction acceptance for the checkpoint.

### Completed: R5C conflict hardening ✅

- every current Normal Save-capable path was mapped to automated conflict evidence;
- repeated conflicts preserve disk bytes, dirty state and authoritative baseline;
- Dirty Guard New/Open/Close cannot continue through an unresolved Save conflict;
- same-target Save As remains Normal Save rather than force overwrite;
- conflict → different-target Save As preserves the external original and moves identity to the new target;
- deletion, replacement and raw-byte-only changes are pinned;
- Open prepare→commit external-change behavior is pinned;
- no watcher, polling, force overwrite, second lifecycle authority or new dependency was introduced.

### Deferred platform acceptance

The remaining Windows 11/WebView2 R5 compatibility acceptance was explicitly deferred by the owner on 2026-08-16 to avoid blocking R6 implementation. It is **not marked PASS** and remains part of the v1 release/platform verification obligation.

## 8. R6 / R6.5 — Folder/sidebar + quiet persistence ✅

Binding implementation specification: `docs/R6_FOLDER_SIDEBAR.md`. Historical binding specifications remain authoritative for completed implementation, including that R6 plan and the R6.5 quiet-persistence/recovery plans.

Completed product baseline includes:

- FolderContext navigation;
- Files / Outline Sidebar;
- active document switching through the existing lifecycle;
- multi-window canonical-file ownership behavior;
- quiet persistence / recovery lifecycle;
- ordinary Alizarin-created documents materializing into the default document home.

Historical R6 implementation slices were:

- **R6A** — Rust `FolderContext` + typed folder APIs;
- **R6B** — Files sidebar + existing lifecycle routing;
- **R6C** — ProseMirror-derived Outline;
- **R6D** — R6 integration / acceptance.

The completed R6 binding constraints remain in force:

- one FolderContext per window;
- FolderContext is navigation context, not writable-file ownership;
- Markdown file navigation reuses the existing Open lifecycle;
- symlink/containment safety stays Rust-authoritative;
- Outline derives from active ProseMirror state, never a Markdown mirror;
- no general file manager, watcher, polling, generic renderer filesystem bridge or workspace architecture.

R6 remains document-navigation scope. Native menus, file associations, application lifecycle and broad OS polish remain R8.

Do not rewrite historical R6 binding plans merely to describe R8 Product/UIUX terminology.

## 9. R7 — Source Mode + find/replace ✅

R7 is complete. Its binding constraints remain:

- CodeMirror 6 behind the editor boundary;
- controlled WYSIWYG ↔ Source handoff;
- same Rust FileSession/path ownership across mode switches;
- current-document find/replace;
- Windows/macOS editor compatibility gate.

The completed product result is still one logical Markdown document across modes with platform-appropriate shortcuts and UI behavior.

## 10. R8 — Product / UIUX scope proposal

Status: **PROPOSED — awaiting Product/UIUX review. Do not implement yet.**

R8 route-level scope remains:

- Settings / Preferences UX;
- Pure / Paper / Dark / Pompon runtime themes;
- Editor text size;
- optional Word Count;
- Sidebar-state persistence;
- HTML / PDF / Print export;
- native menus / OS integration;
- `.md` / `.markdown` file associations;
- OS-open routing;
- single-instance behavior;
- packaging / release integration.

This section freezes only Product/UIUX behavior. It deliberately does **not** choose API shape, Rust state, Tauri plugins, preferences authority, single-instance implementation, persistence format, or window/state architecture.

### 10.1 Default Workspace / window context UX

`Default Workspace` is the internal default Markdown document home.

- normal launch → one Workspace Window, Untitled, Default Workspace context;
- New Window → new Workspace Window, Untitled, Default Workspace context;
- quiet-persistence-created ordinary Alizarin documents default to Workspace;
- Sidebar Files browses Workspace in default context;
- no visible Workspace heading, chooser, switcher, settings surface or user mode.

`Workspace Window`, `External File Window`, and external FolderContext describe product scenarios of the same Editor Window surface. They do not imply separate technical window classes or duplicate lifecycle/document/command systems.

### 10.2 Routing UX

- Workspace Sidebar file click → current window switches document;
- `Open File…` → current window uses the existing Open lifecycle and keeps current FolderContext;
- `Open Folder…` → current window changes FolderContext and keeps current document;
- `Open in New Window` → explicit secondary new-window action;
- already-owned canonical file → focus owner;
- Finder / Explorer / OS-originated `.md` / `.markdown` open → preserve existing work and open independently by default;
- already-owned OS-open target → focus owner;
- OS-open cold start → target-file window only, no extra empty Workspace Window;
- external-file window may use target parent as implicit FolderContext.

> **App-internal navigation is single-window-first; OS-originated document opens preserve existing work and open independently.**

### 10.3 Open Recent

`File → Open Recent`:

- recently successfully opened/saved named Markdown files;
- Workspace + external files;
- no Untitled;
- no folders;
- canonical dedupe;
- most recent first;
- maximum 10;
- retained across restart;
- `Clear Recent` at submenu bottom;
- selecting an item is app-internal navigation and uses the same current-window Open lifecycle as `Open File…`;
- current FolderContext remains unchanged;
- target already owned → focus owner;
- Open failure leaves current document and FolderContext unchanged and uses the existing Open-failure UX;
- no Recent-specific lifecycle;
- no Sidebar Recent or recent folders.

### 10.4 Settings / preferences UX

Compact single-page dialog, available from native menu, titlebar overflow, Sidebar footer and `Cmd/Ctrl+,`.

- Theme — Pure / Paper / Dark / Pompon;
- Editor text size — `16px` default, `13–24px`, `1px` step, editor content + derived headings only;
- Show word count — off by default;
- Remember sidebar state — on by default.

Theme, Editor text size, Show word count, and Remember sidebar state are application-wide preferences, live-apply, and persist across application restart. Theme, Editor text size, and Show word count immediately synchronize to all currently open windows.

Sidebar current state remains per-window: visible/collapsed, preferred width, and Files/Outline active tab. Expanded Sidebar is resizable with preferred width `232px`, normal min `200px`, max `360px`; responsive shell may temporarily clamp rendered width without overwriting the remembered preferred width. Clean first launch remains collapsed.

With Remember sidebar state ON, the most recently recorded per-window values seed future New Window windows and the next launch without forcing other already-open windows to change. With it OFF, the current window is not reset; future New Window windows and the next launch use `collapsed / 232px / Files`. Tree expansion, scroll position, selected row, external FolderContext, and external-folder history are not remembered.

Settings live-apply; no Apply / Save / Reset. These are Product/UIUX behavior rules only; preference authority, storage format, Rust state, and synchronization implementation remain Architecture scope.

### 10.5 Word count

When enabled, word count appears in the titlebar right-side metadata area before overflow. Narrow windows hide it first. Conflict/error and saving status outrank it. No permanent status bar.

### 10.6 Export / Print

File menu uses separate commands:

- Export as HTML…
- Export as PDF…
- Print…

No unified Export configuration dialog. Use neutral presentation, do not inherit the active writing theme, and do not mutate Markdown source.

### 10.7 Native menu IA

macOS top level:

- Alizarin
- File
- Edit
- View
- Window
- Help

Windows top level:

- File
- Edit
- View
- Window
- Help

File:

- New Document
- New Window
- Open File…
- Open Folder…
- Open Recent
- Save
- Save As…
- Export as HTML…
- Export as PDF…
- Print…
- Close Window

Edit retains normal editing + R7 Find / Replace. View contains Toggle Sidebar / Files / Outline / Source Mode. macOS Settings belongs in the app menu; Windows Settings belongs in File; Windows About belongs in Help.

### 10.8 Context menus

Markdown file:

- Open
- Open in New Window
- Show in Finder / Show in File Explorer

Folder:

- Show in Finder / Show in File Explorer

Editor body:

- normal Cut / Copy / Paste / Select All semantics.

No Pin, Trash/Delete, rename, move, duplicate, drag/drop or bulk file-management commands in R8 v1.

### 10.9 R8 v1 non-goals

- Pinned / Favorites;
- in-app Trash / Recycle Bin / Delete;
- multiple workspaces;
- Workspace chooser / switcher;
- separate user-facing Workspace / External modes or product systems;
- Sidebar Recent;
- recent folders;
- external FolderContext persistence / external folder history;
- tree expansion / Sidebar scroll-position persistence;
- rename / move / duplicate / drag-drop / bulk file operations;
- Sidebar search;
- tags / collections / backlinks / database library;
- tabs;
- import / copy-to-workspace;
- symlink management UI;
- custom theme editor;
- UI/chrome font-size settings;
- Export customization / custom CSS / DOCX;
- account/cloud;
- auto-updater UI;
- Linux v1;
- language selector / full localization UI.

Do not achieve visual parity by replacing native Windows controls with macOS-like controls or vice versa. Platform chrome may differ while Alizarin behavior remains equivalent.

### 10.10 Gate rule

Draft PR #54 remains Product/UIUX review. Do not write or hand off implementation tasks from this section until Product/UIUX is explicitly approved and a subsequent R8 Architecture / Technical Design gate freezes the technical model.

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

Follow the staged verification policy in `REVIEW_PROCESS.md`: targeted during development/review, one appropriate final gate after code freeze, and real-product acceptance at the phase gate rather than after every small fix.

## 12. Release gate

Before v1 release:

- Windows 11 and macOS 14+ target-platform verification passes at the agreed release matrix, including the deferred Windows/WebView2 compatibility obligation;
- Rust/Vitest/E2E tests pass at the agreed matrix;
- production Markdown fixture/fidelity tests pass;
- manual Chinese IME/editor compatibility acceptance passes on both supported platforms;
- no `@milkdown/crepe` production dependency;
- no generic renderer filesystem capability;
- no known silent data-loss path;
- no redundant document/session/path authority;
- no binding contract remains ambiguous for implemented functionality;
- native Windows/macOS integration routes through the approved platform boundary and does not fork product semantics.
