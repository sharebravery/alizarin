# Alizarin — Technical Architecture

Status: **Approved architecture baseline for the Tauri rewrite**

This document is binding for the `rewrite/tauri` line. Execution agents must not reintroduce the archived runtime architecture or invent a second state model.

## 1. Technology stack

### Desktop core

- Tauri 2
- Rust
- Tauri/Wry desktop webview runtime
- named `#[tauri::command]` APIs for privileged application operations
- Tauri capabilities/permissions kept minimal per window/platform
- native dialog, single-instance, updater, and window-state capabilities only when the active phase requires them

### Frontend

- React
- TypeScript
- Vite
- Tailwind CSS
- existing Alizarin semantic design tokens and themes

### Editor

- Milkdown Core + `@milkdown/react`
- ProseMirror as WYSIWYG document/selection/history/composition authority
- CodeMirror 6 later for Source Mode

### State

- Rust managed application state for filesystem/session/window consistency
- Zustand only for renderer presentation/lifecycle metadata
- ProseMirror/CodeMirror own editable document state

### Testing

- Rust unit/integration tests for file/session/path logic
- Vitest for renderer/controller logic
- Playwright or an equivalent desktop integration harness for end-to-end flows
- real Markdown fixture corpus
- explicit manual IME checks on macOS, Windows, and Linux targets before release

## 2. Architecture shape

```text
React UI / keyboard / menu / sidebar
                │
                ▼
     DocumentLifecycleController
          │                 │
          ▼                 ▼
 typed command client    DocumentPort
          │              ├─ Milkdown
          │              └─ CodeMirror later
          ▼
      Tauri invoke
          │
          ▼
     named Rust commands
          │
          ▼
       Rust services
  ├─ WindowSessionRegistry
  ├─ FileSessionCoordinator
  ├─ PathReservationCoordinator
  ├─ PathOperationCoordinator
  ├─ FolderContextCoordinator
  └─ Preferences/OS integration
          │
          ▼
 filesystem / native dialogs / OS
```

The renderer never receives raw filesystem authority and never decides the canonical path for an existing active file session.

## 3. Repository shape

The rewrite remains one application repository:

```text
alizarin/
├── docs/
├── designs/alizarin/
├── src/
│   ├── editor/
│   ├── features/
│   ├── components/
│   ├── stores/
│   ├── platform/
│   └── styles/
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/
│   └── src/
│       ├── commands/
│       ├── app_state/
│       ├── files/
│       ├── folders/
│       ├── windows/
│       └── lib.rs
└── test/
```

Do not introduce a monorepo until a second independently deployable product exists.

## 4. Tauri boundary and security model

Renderer code may call only named application commands through a small typed client under `src/platform/`.

Example conceptual surface:

```ts
platform.documents.prepareOpen()
platform.documents.commitOpen(candidateId)
platform.documents.abortOpen(candidateId)
platform.documents.save({ sessionId, markdown })
platform.documents.saveAs({ markdown, suggestedName })
platform.documents.newDocument()
platform.folders.openFolder()
platform.windows.newWindow()
```

Do not scatter raw `invoke()` strings through features/components. Only the platform client knows command names.

Rust commands derive the calling window from Tauri's command context (`WebviewWindow`) instead of accepting a renderer-selected window id for privileged decisions.

Tauri capabilities/permissions are defense-in-depth. Do not grant broad filesystem/plugin access to the frontend merely because Tauri supports it. File selection, canonicalization, reads, writes, ownership, folder enumeration, and external-change decisions stay inside dedicated Rust commands/services.

## 5. Rust application state

Conceptual managed state:

```rust
struct AppState {
    windows: WindowSessionRegistry,
    files: FileSessionCoordinator,
    reservations: PathReservationCoordinator,
    path_ops: PathOperationCoordinator,
    preferences: PreferencesState,
}

struct WindowSession {
    window_label: String,
    document_epoch: u64,
    active_session_id: Option<Uuid>,
    folder_context: Option<FolderContext>,
}

struct FileSession {
    id: Uuid,
    owner_window_label: String,
    canonical_path: PathBuf,
    baseline: DiskSnapshot,
    envelope: TextEnvelope,
}
```

State types may be split internally, but there must be one logical authority for each concern.

### Locking rule

Do not hold a global `Mutex` guard across filesystem/dialog `await` points. Read/validate the minimum state, release the guard, perform async work, then reacquire and commit only after epoch/token validation.

Per-path serialization belongs in a dedicated coordinator, not in one giant application lock.

## 6. Window model

One application instance may own multiple editor windows. Window labels are unique runtime identities.

Each window has:

- one active logical document;
- one optional folder context;
- independent editor state/history/selection/dirty state;
- one `document_epoch` used to reject stale identity-changing operations.

A Rust command that needs caller identity uses the invoking `WebviewWindow` label. Renderer-provided labels never override that identity.

Closing one window releases its active session/folder association safely but must not disturb unrelated windows.

## 7. Editor ownership

### ProseMirror/Milkdown owns

- WYSIWYG document tree
- selection
- transactions
- undo/redo
- IME composition
- editor plugin state

### CodeMirror owns later

- Source Mode text
- Source selection/history while Source Mode is active

### Zustand owns only

- current display descriptor (`sessionId`, display path/name)
- dirty/edit revision
- save/transition/error presentation state
- sidebar view/open state
- other non-document UI state

Zustand must never continuously mirror full Markdown, ProseMirror history, selection, or composition state.

## 8. DocumentPort

Lifecycle/file features depend on one editor boundary:

```ts
type EditorResult = { ok: true } | { ok: false; message: string }

interface DocumentPort {
  getMarkdown(): string
  replaceMarkdown(markdown: string): EditorResult
  setEditable(editable: boolean): EditorResult
  getMode(): 'wysiwyg' | 'source'
}
```

Phase-specific implementation may start with only WYSIWYG mode, but the interface must remain mode-neutral.

Programmatic replacement uses `try/finally` dirty suppression. Identity transitions lock actual editor input during dangerous async windows.

## 9. FileSession is the normal Save authority

Normal Save uses an opaque Rust-issued session id:

```ts
save({ sessionId, markdown })
```

Rust resolves:

```text
sessionId
→ owning caller window?
→ canonical path
→ current Main/Rust disk baseline
→ per-path operation queue
→ conflict check
→ atomic write
→ refreshed baseline
```

The renderer does not send a writable path for normal Save.

`FileSession` includes:

```rust
struct DiskSnapshot {
    exists: bool,
    size: Option<u64>,
    modified: Option<SystemTime>,
    raw_fingerprint: Option<String>,
}

struct TextEnvelope {
    bom: bool,
    line_ending: LineEnding,
    final_newline: bool,
}
```

Disk conflict authority is always Rust-owned.

## 10. Canonical path policy

Existing file identity:

1. make path absolute;
2. resolve filesystem aliases using canonicalize/realpath behavior;
3. use canonical path for ownership, reservations, operation queue keys, sessions, and writes.

Save As target that does not yet exist:

1. canonicalize the existing parent directory;
2. append the chosen basename safely;
3. use that canonical target identity for reservation/write coordination.

Do not attempt hard-link identity detection in the initial release.

## 11. Operation reservations

Identity-changing operations use opaque UUID reservation/candidate tokens.

```text
reserve(path, caller-window, epoch, kind)
→ token | already-open | busy
```

Only the exact token and protocol kind may advance/commit/release itself.

Kinds may include:

- open
- save-as
- sidebar-open
- os-open

Window destruction does not allow an operation to attach a new active session. In-flight filesystem work owns its cleanup path.

## 12. Per-path operation coordinator

All operations whose results participate in disk baseline or conflict decisions for the same canonical path must serialize through one coordinator.

At minimum:

- open snapshot/read
- normal Save conflict-check/write
- Save As to an existing target
- sidebar/OS open when creating a session

Different paths may proceed concurrently.

Two sequential saves from one session compare against the latest Rust-owned baseline, not the renderer's old fingerprint.

## 13. Atomic write and conflict safety

Normal existing-file Save:

1. enter canonical-path operation lane;
2. read current raw disk snapshot;
3. compare against FileSession baseline;
4. conflict → return typed conflict, no write;
5. encode logical Markdown with TextEnvelope;
6. perform final safety check as close to replacement as practical;
7. write temp file in same directory;
8. preserve relevant existing metadata such as POSIX mode where applicable;
9. atomically replace target;
10. refresh FileSession baseline;
11. return success.

Failures/conflicts clean temp artifacts.

## 14. Text fidelity

On read:

- read raw bytes;
- fingerprint raw bytes;
- decode UTF-8;
- record BOM, line-ending style, and final-newline policy;
- send logical Markdown to the editor.

On Save:

- receive logical Markdown;
- reapply the session's approved text envelope;
- write bytes safely.

New files default to UTF-8 without BOM and LF unless product policy changes.

## 15. Folder context

Rust owns canonical folder root/capability. Renderer receives display/navigation entries, not arbitrary traversal authority.

A sidebar file selection should identify an entry from the current folder context (opaque entry id or validated relative path). Rust resolves it under the approved root before creating an Open candidate.

Do not expose a generic directory read command that accepts arbitrary renderer paths.

## 16. Preferences

Application-level preferences have one logical authority. The initial implementation may persist them in a small Rust-owned store or approved Tauri storage mechanism, but windows must observe one consistent value.

Theme rendering remains CSS-variable based.

## 17. OS integration

OS file-open inputs, launch arguments, second-instance events, and platform-specific open events converge into one Rust routing service:

```text
incoming file
→ canonicalize
→ active owner exists?
   yes → focus owner
   no  → choose/create window
          → prepare/load/commit session
```

Do not create separate identity rules for OS opens.

## 18. Official Tauri references

Architecture choices should be checked against current Tauri 2 official documentation before implementation, especially:

- commands and managed state;
- `WebviewWindow` command context;
- capabilities/permissions;
- native dialogs;
- multiple windows;
- single-instance and updater plugins.
