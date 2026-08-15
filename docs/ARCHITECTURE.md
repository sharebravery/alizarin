# Alizarin — Technical Architecture

Status: **Binding for the Tauri v1 implementation**

This document defines system authorities, dependency boundaries, platform policy, editor composition and phase ownership. Detailed document state machines live in `DOCUMENT_LIFECYCLE.md`; filesystem/concurrency safety lives in `FILE_SAFETY.md`.

## 1. Architecture goal

Alizarin is a local-first Markdown desktop editor whose default experience is:

> launch/open → caret ready → write.

The architecture must stay small enough to reason about directly while preventing silent file loss, duplicate write ownership, stale async identity changes, duplicate document stores and UI-framework lock-in.

No account, cloud service, database, generic renderer filesystem bridge, service layer, event bus, plugin platform, or block-workspace framework is required for v1.

## 2. Runtime decision and supported platforms

The v1 desktop runtime is **Tauri 2**.

Supported release targets:

- Windows 11 → WebView2 / Chromium;
- macOS 14+ → WKWebView / WebKit;
- Linux → deferred, not in the v1 compatibility/release matrix.

The archived Electron implementation remains historical reference only. Do not maintain a dual-runtime compatibility layer.

The reason for retaining Tauri is explicit: the production Milkdown/ProseMirror editor has passed real macOS WKWebView acceptance, the Rust file/session foundation is already established, and the remaining cross-engine risk is manageable with a two-platform compatibility gate. A single WebKit bug is not by itself a reason to reopen the runtime decision.

Reopen Electron/Tauri architecture review only if one of these becomes true:

- repeated production WKWebView editor defects require accumulating runtime-specific workarounds;
- a core editing behavior cannot be implemented reliably on supported macOS versions using supported ProseMirror/Milkdown/Tauri APIs;
- macOS editor QA becomes a sustained phase-level delivery blocker;
- user evidence shows materially worse editor reliability on macOS than Windows.

## 3. Technology stack

### Desktop core

- Tauri 2
- Rust
- Tauri/Wry system webview runtime
- named `#[tauri::command]` APIs for privileged application actions
- official Tauri plugins only when required, e.g. native dialogs
- minimal Tauri capabilities as defense-in-depth

### Frontend

- React
- TypeScript
- Vite
- Tailwind CSS
- Alizarin semantic design tokens
- shadcn/ui source components added **on demand** for ordinary application UI primitives

Application UI rule:

> **When a conventional UI component is needed and shadcn/ui has an appropriate primitive, prefer shadcn/ui + Tailwind CSS over hand-rolling the primitive.**

This does not make shadcn/ui a visual-design authority. Added components are project-owned source and must be styled through Alizarin tokens/Tailwind to match the approved design. Add only components required by the current feature; do not pre-install or generate the whole catalog.

### WYSIWYG editor

- `@milkdown/react`
- `@milkdown/kit`
- Milkdown Core
- CommonMark + GFM
- selected official Milkdown plugins/components
- ProseMirror as the actual document/selection/history/composition authority

Do not use `@milkdown/crepe` as the production editor UI layer.

### Source editor

- CodeMirror 6 enters in R7;
- Source Mode is a second representation of the same logical document, not a second file/session authority.

## 4. Three authorities

There are exactly three important application authorities:

```text
1. Active editor engine
   → full document content
   → selection/history/composition

2. Renderer DocumentLifecycleController
   → session/display descriptor
   → dirty/edit revision
   → save/transition presentation

3. Rust core
   → canonical file identity
   → FileSession/baseline/envelope
   → path ownership
   → pending identity operations
   → file conflict decisions
```

Do not create a fourth source of truth.

Consequences:

- full Markdown is not mirrored into Zustand/React state;
- Rust application state does not store full Markdown;
- renderer does not choose the writable path for Normal Save;
- editor internals are not imported by lifecycle/file code;
- `path_owners` is the only active canonical-path reverse lookup;
- active `FileSession` exists only inside the owning `WindowState`;
- one `PendingDocumentOp` is token + reservation/candidate state; no parallel registries.

## 5. Dependency direction

Two renderer-facing seams sit over the same active editor engine:

```text
React shell / editor-local UI
          ↓
editor command/query seam
          ↓
Milkdown / ProseMirror

DocumentLifecycleController
          ↓
DocumentPort
          ↓
MilkdownDocumentPort
          ↓
Milkdown / ProseMirror

DocumentLifecycleController
          ↓
typed platform client (`src/platform/`)
          ↓
named Tauri commands / narrow events
          ↓
Rust core
          ↓
filesystem / native dialogs / OS lifecycle
```

Rules:

- formatting/query actions use the editor-facing command seam, not `DocumentPort`;
- lifecycle code depends only on `DocumentPort`;
- components/features do not scatter raw `invoke()` strings;
- renderer filesystem access is task-oriented (`Open`, `Save`, `Save As`), never generic read/write/path APIs;
- privileged commands derive caller identity from the invoking `WebviewWindow`;
- renderer-supplied window labels never override caller identity;
- OS/window lifecycle integration stays behind `src/platform/` or Rust event handling.

## 6. R4 Rust managed state

R4 implements only state required by document lifecycle:

```rust
struct AppState {
    next_editor_index: AtomicU64,
    documents: Mutex<Documents>,
    path_lanes: PathLanes,
}

struct Documents {
    windows: HashMap<WindowLabel, WindowState>,
    path_owners: HashMap<PathBuf, WindowLabel>,
    pending_ops: HashMap<Uuid, PendingDocumentOp>,
}

struct WindowState {
    epoch: u64,
    active: Option<FileSession>,
}
```

Do **not** pre-build future empty state:

- `FolderContext` enters in R6;
- `PreferencesState` enters in R8.

Do not replace this with one coarse `Mutex<AppState>`.

Lock domains:

- window-label allocation is atomic;
- `Documents` is one short-lived identity/session mutation domain;
- `PathLanes` serialize relevant filesystem identity/work;
- future preferences remain unrelated application state.

Exact lock order is binding in `FILE_SAFETY.md`.

## 7. Renderer lifecycle boundary

All New/Open/Save/Save As/guarded Close operations route through one `DocumentLifecycleController`.

The controller owns exactly:

- one public Save write lane;
- one identity lane;
- one `identityActive` Save-admission flag.

It never owns full Markdown. It pulls content from the active `DocumentPort` only when an operation actually begins.

`DocumentPort.getMarkdown()` is explicitly fallible; unavailable/destroyed editor state must never become synthetic empty Markdown.

Binding algorithms are in `DOCUMENT_LIFECYCLE.md`.

## 8. Editor composition and extension seam

### 8.1 One construction path

Milkdown construction, presets, plugins, components, editor-facing commands, user-edit observation and UI/provider registration are centralized under `src/editor/`.

Application features do not independently call `Editor.make()`.

### 8.2 Baseline composition

```text
Milkdown Core
+ CommonMark
+ GFM
+ history
+ clipboard
+ synchronous first-party user-edit observer
+ only approved contextual components
```

Use official Milkdown Kit imports rather than duplicate low-level package dependencies unless architecture review proves a need.

### 8.3 UI policy

Framework capability does not define product UI.

```text
product/design decision
→ appropriate interaction primitive
→ Alizarin tokens + Tailwind presentation
```

For ordinary application UI such as buttons, dialogs, dropdown menus, popovers, selects and similar conventional controls, use an appropriate shadcn/ui primitive by default when one exists. Business components remain Alizarin components and own product semantics; shadcn/ui supplies the reusable interaction primitive rather than a second product architecture.

Do not duplicate accessibility/focus/menu/dialog mechanics by hand without a concrete reason when the approved shadcn/ui primitive already satisfies the required behavior. Conversely, do not force shadcn/ui into editor-internal interaction where Milkdown/ProseMirror positioning, selection, composition or node-view integration requires an editor-native extension point.

Baseline editor UI:

- selection toolbar: Bold / Italic / Link / Inline code only;
- contextual link editing;
- task-list mechanics only as needed for reliable checkbox behavior;
- contextual table mechanics only while active;
- calm fenced-code presentation;
- standard Markdown image rendering;
- no permanent rich-text toolbar, block handle, persistent `+`, baseline slash menu or AI UI.

### 8.4 Styling authority

Alizarin semantic CSS variables remain the visual theme authority. Tailwind CSS is the primary styling mechanism for application UI, with shared semantic tokens preferred over scattered arbitrary visual values.

shadcn/ui defaults are implementation starting points, not accepted product styling. Restyle component radius, border, shadow, fill, spacing and state treatment wherever required by `DESIGN_HANDOFF.md` and `designs/alizarin/tokens.md`.

Do not introduce another general-purpose component library without explicit review. Do not add speculative UI dependencies for future phases.

Stock Crepe themes must not return.

R3.5B production acceptance covers Pure. Paper/Dark/Pompon runtime themes remain R8 scope.

## 9. Focus ownership

Focus is a product/lifecycle concern and must not become scattered imperative behavior.

Rules:

- initial editor mount owns the `open → caret ready` focus;
- `onReady` / `onDocumentPort` only exposes/registers the port and must not focus unrelated UI;
- contextual editor controls preserve or intentionally transfer editor selection/focus through supported editor APIs;
- native Open/Save dialogs temporarily own platform focus;
- after lifecycle completion/cancel, the lifecycle/UI flow may restore editor focus when the document remains the active interaction target;
- dirty/conflict/recovery UI owns focus while it is the active blocking interaction;
- do not remount the editor merely to restore focus;
- do not add wrapper mouse listeners, timers or DOM probing to force caret/focus behavior.

React StrictMode development remounts are not a second production focus authority; each destroyed editor/port must be cleaned up before the replacement instance is used.

## 10. Platform and webview compatibility policy

The application uses standard Milkdown/ProseMirror/Tauri behavior first. Platform-specific code is allowed only at the narrowest appropriate boundary.

Preferred order:

```text
standard Milkdown / ProseMirror / Tauri API
        ↓
shared product code
        ↓
`src/platform/` or Rust for genuine OS differences
        ↓
editor compatibility code only for a reproducible real-engine defect
```

Do not scatter `isMac`, `isWindows`, `isWebKit` conditions through feature/editor code.

A WebKit/Chromium workaround requires:

1. real supported-platform reproduction;
2. proof the behavior is not only a WebDriver/synthetic-input artifact;
3. use of supported first-party extension points;
4. a regression test or documented manual acceptance case;
5. architecture review if it changes editor semantics.

Window chrome may differ by platform. Windows should prefer normal native decorated-window behavior; macOS may use overlay titlebar treatment. Cross-platform equivalence means document behavior and product flow, not pixel-identical OS chrome.

### 10.1 Native platform integration principle

Binding product/architecture rule:

> **Core behavior consistent; system experience native.**
>
> Native where it matters, identical where it matters.

The following stay shared across Windows and macOS:

- Markdown/editor semantics;
- document lifecycle and file-safety invariants;
- command meanings (`new`, `open`, `save`, `save-as`, `close`, `find`, etc.);
- Alizarin visual language inside the application surface;
- typed renderer↔Rust contracts;
- localization/message semantics.

The following may intentionally differ by platform behind the platform boundary:

- native window chrome and titlebar geometry;
- native application/menu-bar presentation;
- platform accelerator display and conventions (`Cmd` vs `Ctrl`);
- native Open/Save dialogs;
- Finder vs Explorer integration;
- OS file association/open routing;
- window/task/application lifecycle details.

Platform integration must be systematic, not ad hoc:

```text
shared product command
        ↓
`src/platform/` semantic adapter
        ↓
Tauri/Rust privileged integration
        ↓
macOS or Windows native behavior
```

Rules:

- feature components call semantic actions, not platform-specific APIs directly;
- do not duplicate lifecycle/file-safety algorithms per OS;
- platform-specific labels/accelerators are presentation, not business-state branches;
- native dialogs and OS-open/file-association flows must route back through the same approved document lifecycle;
- native file-manager reveal/open behavior must use stable OS/Tauri APIs, not shell-string hacks;
- do not create custom Windows window controls merely to imitate macOS, or custom macOS controls merely to imitate Windows;
- new platform dependencies require a concrete approved integration requirement.

Phase allocation:

- R4 keeps platform work limited to document lifecycle/native dialogs/guarded window behavior required for correctness;
- R6 may add file-navigation-adjacent native entry points only when they reuse the same Open lifecycle, such as approved Markdown file drop;
- R8 is the main native-integration phase: native menus, file associations, OS-open routing, single-instance/app-wide quit, window-state persistence, Finder/Explorer reveal and final platform polish.

## 11. Compatibility and QA gate

Testing layers:

- Rust: `cargo test`;
- renderer/editor: Vitest;
- desktop E2E: WebdriverIO + `@wdio/tauri-service`;
- Markdown fidelity: shared fixture corpus;
- native editor behavior: targeted real-device acceptance.

CI baseline from the Pre-R4 platform checkpoint:

- `macos-latest` and `windows-latest`;
- install dependencies;
- typecheck;
- Vitest;
- Rust tests.

Desktop E2E should run on both supported platforms when stable/practical; editor-sensitive phases must not claim cross-platform acceptance from one engine alone.

Shared editor compatibility corpus covers at least:

- English typing;
- Chinese IME + composition confirm/cancel;
- emoji;
- click, drag, double-click and keyboard selection;
- clipboard;
- Enter/Backspace/Delete;
- undo/redo;
- headings, lists/tasks, links, tables, code, images;
- contextual toolbar/link/table UI;
- readonly;
- programmatic document replacement/history isolation.

Synthetic WebDriver input does not replace manual IME/physical-pointer acceptance when behavior differs.

## 12. Platform foundation rules before R4

Before R4 document lifecycle begins:

- dynamic window creation must be an async Tauri command;
- dynamic editor windows must reuse the configured main `WindowConfig` via supported Tauri configuration APIs rather than restating macOS-only builder options;
- WDIO binary selection must account for `.exe` on Windows;
- Electron-only `-webkit-app-region` CSS must be removed in favor of Tauri drag-region behavior;
- Rust MSRV and Tauri plugin requirements must agree;
- macOS minimum system version must be configured to the supported v1 baseline;
- Windows/macOS CI must exist.

These are platform-foundation changes, not R4 lifecycle implementation.

## 13. Future phase boundaries

- **R4 — Document lifecycle:** FileSession, Save/Open/Save As/New/dirty guard/guarded close. No folder/preferences prebuild.
- **R5 — Markdown fidelity/conflict hardening:** realistic fixtures, unsupported-loss classification, external-change hardening.
- **R6 — Folder/sidebar:** adds `FolderContext`; sidebar switching and any approved file-drop entry reuse Open lifecycle.
- **R7 — Source Mode/find-replace:** CodeMirror behind the same editor boundary; same Rust file identity.
- **R8 — Settings/themes/export/OS integration:** adds preferences authority, Paper/Dark/Pompon, export, native menus, file association, OS-open, single-instance, window-state persistence, Finder/Explorer reveal, app-wide quit and platform polish.

## 14. Read order

Before implementation work read:

1. `PRD.md`
2. `ARCHITECTURE.md`
3. `DOCUMENT_LIFECYCLE.md`
4. `FILE_SAFETY.md`
5. `DESIGN_HANDOFF.md`
6. `IMPLEMENTATION_PLAN.md`

If binding documents conflict, stop implementation and resolve the contract rather than letting the execution agent invent policy.
