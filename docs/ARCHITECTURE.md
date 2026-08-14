# Alizarin — Technical Architecture

Status: **Binding for the Tauri rewrite**

This document defines the high-level application shape, authorities, boundaries, and allowed dependency directions. Detailed document state machines live in `DOCUMENT_LIFECYCLE.md`. Detailed filesystem/concurrency safety lives in `FILE_SAFETY.md`.

## 1. Product architecture goal

Alizarin is a local-first Markdown desktop editor whose default experience is quiet writing: launch/open, focus the document, write.

The architecture should remain small enough to reason about directly while preventing silent file loss, duplicate write ownership, stale async identity changes, duplicate document stores, and UI-framework lock-in.

No account, cloud service, database, generic renderer filesystem bridge, service layer, event bus, plugin platform, or block-workspace framework is required for the baseline release.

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

React remains the renderer framework. Milkdown provides first-class React and Vue integrations; changing framework would not improve the editor authority model and would unnecessarily rewrite the existing Tauri/React application and tests.

### WYSIWYG editor

Use:

- `@milkdown/react`
- `@milkdown/kit`
- Milkdown Core
- CommonMark preset
- GFM preset
- selected official Milkdown plugins/components
- ProseMirror underneath as the actual WYSIWYG document/selection/history/IME authority

Do **not** use `@milkdown/crepe` as the production editor UI layer.

Crepe was useful in R2 to validate Milkdown/ProseMirror integration, IME, replacement/history behavior, and the `DocumentPort` boundary. Its stock product controls and interaction model are superseded by R3.5. No active architecture decision may depend on Crepe feature flags, Crepe DOM structure, Crepe themes, or Crepe-specific APIs.

### Source editor

- CodeMirror 6 is introduced later in R7 as Source Mode.
- Source Mode is a second representation of the same logical document, not a second file/session authority.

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
- Milkdown/ProseMirror/CodeMirror internals are not imported by lifecycle/file code;
- `path_owners` is the only active canonical-path reverse lookup;
- active `FileSession` exists only inside the owning `WindowState`;
- one `PendingDocumentOp` is token + reservation + candidate; no parallel registries.

## 4. Dependency direction

There are two separate renderer-facing seams over the same active editor engine:

```text
React app shell / editor UI
          │
          ▼
 editor command/query seam
          │
          ▼
 Milkdown / ProseMirror

DocumentLifecycleController
          │
          ▼
      DocumentPort              application-facing interface
          │
          ▼
  MilkdownDocumentPort          adapter owned by Alizarin
          │
          ▼
 Milkdown / ProseMirror

DocumentLifecycleController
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

The arrows above are dependency/call direction. Milkdown/ProseMirror does **not** depend on `DocumentPort`; `MilkdownDocumentPort` wraps the editor engine and implements the application interface.

Rules:

- React editor UI issues formatting/query actions only through a narrow editor-facing command seam;
- file/lifecycle code depends only on `DocumentPort`, never on Milkdown/ProseMirror internals;
- `DocumentPort` is not a UI command surface and must not grow formatting/table/link actions;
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

## 7. Editor composition and extension seam

### 7.1 One construction path

Milkdown construction, presets, plugins, components, editor-facing commands, user-edit observation, and UI/provider registration are centralized under `src/editor/`.

Conceptual shape:

```text
src/editor/
├─ create-editor.ts          # one Milkdown Editor.make() construction path
├─ document-port.ts          # MilkdownDocumentPort
├─ editor-commands.ts        # narrow formatting/query command seam
├─ plugins/
│  ├─ user-edit.ts
│  ├─ selection-toolbar.ts
│  └─ minimal first-party plugins only when needed
├─ components/               # editor-local React UI where appropriate
└─ editor.css                # Alizarin editor styling
```

Exact filenames may vary; ownership does not.

React mounts the editor through official `@milkdown/react` integration (`MilkdownProvider`, `Milkdown`, `useEditor`). Application features do not independently call `Editor.make()`.

### 7.2 Baseline Milkdown composition

Required baseline foundation:

```text
Milkdown Core
+ CommonMark
+ GFM
+ history
+ clipboard
+ synchronous first-party user-edit observer
```

Use official Milkdown Kit imports rather than installing duplicate low-level Milkdown/ProseMirror packages directly.

Add a plugin/component only when an approved interaction needs it.

### 7.3 UI policy: headless capability, Alizarin presentation

Milkdown's official components/providers are implementation primitives, not Alizarin's product design.

Preferred pattern:

```text
Milkdown schema/command/provider/component capability
→ Alizarin-owned interaction decision
→ Alizarin React/CSS presentation
```

Approved baseline directions:

- **selection toolbar**: custom Alizarin React UI positioned through the official tooltip provider; only Bold / Italic / Link / Inline code;
- **link editing**: contextual link popover using official Milkdown link/tooltip primitives where they fit, with Alizarin presentation;
- **task lists**: use the official headless list-item component if needed for reliable checkbox interaction, styled by Alizarin;
- **tables**: use GFM plus the official headless table component only if required for row/column interaction; controls are visible only while the table is active and are styled by Alizarin;
- **code blocks**: baseline uses normal fenced-code editing/styling; do not add the CodeMirror-powered code-block component merely for richer chrome;
- **images**: retain standard Markdown image support; no upload/asset UI until separately designed;
- **placeholder**: minimal Alizarin behavior; no noisy per-block prompts.

Not in R3.5 baseline:

- Crepe components/features;
- permanent rich-text toolbar;
- Notion-style block drag handle;
- persistent block `+` button;
- slash-command palette;
- AI/editor assistant UI;
- embedded code-block mini-IDE controls.

Milkdown's tooltip/slash/block providers remain available future extension points. Their existence is not a requirement to surface those interactions.

### 7.4 Styling authority

Alizarin semantic CSS variables remain the only visual theme authority.

```text
Alizarin semantic tokens
→ editor.css / editor component styles
→ ProseMirror content + contextual Alizarin controls
```

Do not import a stock Milkdown/Crepe visual theme as the product theme. Import only framework-required structural CSS such as the ProseMirror base stylesheet when needed.

### 7.5 DocumentPort remains stable

The application-facing boundary remains:

```text
DocumentLifecycleController
→ DocumentPort
→ MilkdownDocumentPort
→ active Milkdown/ProseMirror editor
```

R3.5 replaces the current `CrepeDocumentPort` implementation with `MilkdownDocumentPort`; R4 depends only on `DocumentPort`, not on either implementation.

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

### R3.5 — Editor UX recomposition

R3.5 is inserted before file lifecycle work because the final editor surface must be confirmed before R4 wires production document lifecycle/E2E around it.

R3.5A freezes and accepts Prototype v6 plus the editor UX contract. Acceptance is followed by a Design Freeze documentation update so v6 becomes the sole current editor interaction reference and v5 is demoted to history/reference. Only then does R3.5B replace Crepe with the approved Milkdown Kit composition while preserving the existing `DocumentPort` safety boundary and R2 behavioral learnings.

### R4 — Document lifecycle

R4 remains a required release phase. The interrupted pre-R3.5 implementation attempt is discarded; R4 restarts from the clean post-R3.5 baseline and binds only to the stable `DocumentPort` contract.

### R5 — Markdown fidelity/conflict hardening

R5 proves the real production Milkdown parse/serialize path is safe and hardens the already-working R4 conflict mechanism. It does not introduce a parallel file lifecycle.

Unsupported WYSIWYG constructs must be detected before a writable WYSIWYG identity can silently lose them. The exact fidelity classifier contract is designed/frozen before R5 implementation.

### R6 — Folder/sidebar

Folder context remains directly on `WindowState`; no FolderManager/service authority. Explicit vs implicit root semantics are frozen before R6 implementation. Sidebar switching reuses Open lifecycle.

### R7 — Source Mode

Mode switch changes active editor representation, not Rust file identity. It does not increment Rust document epoch or change ownership/session path. Exact handoff/rollback is frozen before R7 implementation.

### R8 — OS integration/quit

OS-open routing reuses canonical ownership + Open lifecycle. Application-wide quit is separate from per-window guarded close and requires a multi-window dirty coordination contract before implementation.

## 10. Framework-backed choices

The architecture uses first-party/current capabilities:

- Tauri named commands, managed state, native dialog and window lifecycle APIs;
- `@milkdown/react` first-class React integration;
- `@milkdown/kit` as the supported bundle/re-export surface for Milkdown Core, presets, plugins and components;
- Milkdown CommonMark/GFM presets;
- Milkdown headless components;
- Milkdown tooltip provider for custom framework-rendered contextual UI;
- Milkdown `getMarkdown` / `replaceAll` utilities;
- ProseMirror as Milkdown's editing-state foundation.

Framework APIs provide the primitives. Alizarin's quiet-writing interaction policy, authority split, lane model, pending-op model, field-level lock topology, and fail-closed recovery are application-level design decisions.

## 11. Read order

Before implementation work read:

1. `PRD.md` — product requirements;
2. `ARCHITECTURE.md` — authorities/boundaries/editor composition;
3. `DOCUMENT_LIFECYCLE.md` — identity state machines;
4. `FILE_SAFETY.md` — filesystem/conflict/locking contract;
5. `DESIGN_HANDOFF.md` — UI/UX contract;
6. `IMPLEMENTATION_PLAN.md` — current phase scope/gates.

If documents conflict, stop implementation and resolve the contract rather than inventing a new architecture.
