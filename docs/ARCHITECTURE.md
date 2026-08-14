# Alizarin — Technical Architecture

Status: **Binding for `rewrite/tauri`**

This document defines the high-level application shape, authorities, boundaries, and allowed dependency directions. Detailed document state machines live in `DOCUMENT_LIFECYCLE.md`. Detailed filesystem/concurrency safety lives in `FILE_SAFETY.md`.

## 1. Product architecture goal

Alizarin is a local-first Markdown desktop editor. The architecture should remain small enough to reason about directly while preventing silent file loss, duplicate write ownership, stale async identity changes, and duplicate document stores.

No account, cloud service, database, generic renderer filesystem bridge, service layer, event bus, or plugin platform is required for the baseline release.

## 2. Technology stack

### Desktop core

- Tauri 2
- Rust
- Tauri/Wry desktop webview runtime
- named `#[tauri::command]` APIs for privileged application actions
- official `tauri-plugin-dialog` for native file dialogs
- minimal Tauri capabilities as defense-in-depth

### Frontend

- React
- TypeScript
- Vite
- Tailwind CSS
- Alizarin semantic design tokens

### Editor

- `@milkdown/crepe` as the baseline WYSIWYG product layer
- `@milkdown/react` + `@milkdown/kit`
- Milkdown/ProseMirror as WYSIWYG document/selection/history/IME authority
- CodeMirror 6 later as the separate Source Mode editor

Crepe is hidden behind `DocumentPort`; it is not an application-wide API.

## 3. Three authorities

There are only three important application authorities:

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
- Crepe/Milkdown/CodeMirror internals are not imported by lifecycle/file code;
- `path_owners` is the only active canonical-path reverse lookup;
- active `FileSession` exists only inside the owning `WindowState`;
- one `PendingDocumentOp` is token + reservation + candidate; no parallel registries.

## 4. Dependency direction

```text
React UI / menus / sidebar
          │
          ▼
DocumentLifecycleController
          │
          ├──────────────► DocumentPort
          │                  │
          │                  ├─ WYSIWYG adapter → Crepe → Milkdown/ProseMirror
          │                  └─ Source adapter later → CodeMirror 6
          │
          ▼
 typed platform client (`src/platform/`)
          │
          ▼
 named Tauri commands / narrow events
          │
          ▼
 Rust core
   ├─ Documents
   ├─ PathLanes
   └─ Preferences
          │
          ▼
 filesystem / native dialogs / OS lifecycle
```

Rules:

- components/features never scatter raw `invoke()` strings;
- renderer filesystem access is task-oriented (`Open`, `Save`, `Save As`), never generic read/write/path APIs;
- privileged commands derive caller identity from the invoking Tauri `WebviewWindow`;
- renderer-supplied window labels never override caller identity;
- OS/window lifecycle integration stays behind `src/platform/` or Rust event handling rather than leaking Tauri APIs through feature components.

## 5. Rust managed state and lock domains

Binding logical shape:

```rust
struct AppState {
    next_editor_index: AtomicU64,
    documents: Mutex<Documents>,
    path_lanes: PathLanes,
    preferences: Mutex<PreferencesState>,
}

struct Documents {
    windows: HashMap<WindowLabel, WindowState>,
    path_owners: HashMap<PathBuf, WindowLabel>,
    pending_ops: HashMap<Uuid, PendingDocumentOp>,
}
```

Do **not** replace this with one coarse `Mutex<AppState>`.

The lock domains are intentionally separate:

- monotonic window-label allocation is atomic;
- `Documents` is one short-lived identity/session mutation domain;
- `PathLanes` serialize only same-canonical-path filesystem work;
- preferences are unrelated application state.

Detailed lock order and filesystem rules are binding in `FILE_SAFETY.md`.

## 6. Renderer lifecycle boundary

All New/Open/Save/Save As/guarded Close operations route through one `DocumentLifecycleController`.

The controller owns exactly:

- one public Save write lane;
- one identity lane;
- one `identityActive` Save-admission flag.

It does not own full Markdown. It pulls content from the active `DocumentPort` only when an operation begins.

`DocumentPort.getMarkdown()` is explicitly fallible at the adapter boundary; unavailable/destroyed editor state must never be represented as an empty document.

The binding lifecycle algorithms are in `DOCUMENT_LIFECYCLE.md`.

## 7. Editor extension seam

Crepe construction, feature flags, `featureConfigs`, Alizarin theme bridging, and first-party Milkdown plugins are centralized under `src/editor/`.

Allowed direction:

```text
Alizarin semantic tokens
→ editor theme bridge
→ Crepe/editor components
```

React components do not instantiate/configure independent Crepe instances. Lifecycle/file/settings code does not call Milkdown/ProseMirror internals directly.

R7 Source Mode implements the same application-facing document boundary; mode switching must never create two simultaneous logical document authorities.

## 8. Repository shape

```text
alizarin/
├─ docs/
│  ├─ PRD.md
│  ├─ ARCHITECTURE.md
│  ├─ DOCUMENT_LIFECYCLE.md
│  ├─ FILE_SAFETY.md
│  ├─ DESIGN_HANDOFF.md
│  ├─ IMPLEMENTATION_PLAN.md
│  └─ TAURI_REWRITE.md
├─ src/
│  ├─ editor/
│  ├─ features/
│  ├─ components/
│  ├─ stores/
│  ├─ platform/
│  └─ styles/
├─ src-tauri/
│  └─ src/
│     ├─ commands/
│     ├─ documents/
│     ├─ files/
│     ├─ windows/
│     └─ preferences/
└─ test/
```

One repository, not a monorepo.

## 9. Future-phase boundaries

### R5 — Markdown fidelity/conflict hardening

R5 proves the real editor parse/serialize path is safe and hardens the already-working R4 conflict mechanism. It does not introduce a parallel file lifecycle.

Unsupported WYSIWYG constructs must be detected before a writable WYSIWYG identity can silently lose them. The exact fidelity classifier contract is designed/frozen before R5 implementation.

### R6 — Folder/sidebar

Folder context remains directly on `WindowState`; no FolderManager/service authority. Explicit vs implicit root semantics are frozen before R6 implementation. Sidebar switching reuses Open lifecycle.

### R7 — Source Mode

Mode switch changes active editor representation, not Rust file identity. It does not increment Rust document epoch or change ownership/session path. Exact handoff/rollback is frozen before R7 implementation.

### R8 — OS integration/quit

OS-open routing reuses canonical ownership + Open lifecycle. Application-wide quit is separate from per-window guarded close and requires a multi-window dirty coordination contract before implementation.

## 10. Framework-backed choices

The architecture is intentionally built on first-party/current capabilities:

- Tauri commands and caller `WebviewWindow`: https://v2.tauri.app/develop/calling-rust/
- Tauri managed state: https://v2.tauri.app/develop/state-management/
- Tauri native dialogs: https://v2.tauri.app/plugin/dialog/
- Tauri window events/close/destroy: https://docs.rs/tauri/latest/tauri/enum.WindowEvent.html and https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindow.html
- Milkdown React integration: https://milkdown.dev/docs/recipes/react
- Milkdown editor macros: https://milkdown.dev/docs/api/utils

These sources validate the underlying APIs. Alizarin's authority split, lane model, pending-op model, field-level lock topology, and fail-closed recovery are application-level design decisions chosen to keep this local-first editor simple and safe.

## 11. Read order

Before implementation work read:

1. `PRD.md` — product requirements;
2. `ARCHITECTURE.md` — authorities/boundaries;
3. `DOCUMENT_LIFECYCLE.md` — identity state machines;
4. `FILE_SAFETY.md` — filesystem/conflict/locking contract;
5. `DESIGN_HANDOFF.md` — UI/UX contract;
6. `IMPLEMENTATION_PLAN.md` — current phase scope/gates.

If documents conflict, stop implementation and resolve the contract rather than inventing a new architecture.