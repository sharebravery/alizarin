# Alizarin — Technical Architecture

Status: **Approved architecture baseline for the Tauri rewrite**

This document is binding for `rewrite/tauri`. The goal is a small, explicit desktop architecture that an execution agent can implement phase by phase without inventing extra layers.

## 1. Technology stack

### Desktop core

- Tauri 2
- Rust
- Tauri/Wry desktop webview runtime
- named `#[tauri::command]` APIs for privileged application operations
- minimal Tauri capabilities/permissions as defense-in-depth

### Frontend

- React
- TypeScript
- Vite
- Tailwind CSS
- existing Alizarin semantic design tokens/themes

### Editor

- `@milkdown/crepe` is the baseline WYSIWYG product layer
- `@milkdown/react` + `@milkdown/kit` provide the React/Milkdown integration below Crepe
- Milkdown remains the extensible editor framework; ProseMirror remains the actual WYSIWYG document/selection/history/composition authority
- Crepe is an implementation detail behind `DocumentPort`, not an application-wide API
- CodeMirror 6 is introduced later as the separate Source Mode editor

Crepe-first means Alizarin reuses mature editor interaction primitives instead of recreating standard toolbar/list/table/link/block UI. It does **not** move document ownership into React state or lifecycle code.

R2 uses an explicit Crepe feature policy rather than blindly accepting all defaults:

- enable and theme the useful baseline features: Cursor, ListItem, LinkTooltip, BlockEdit, Placeholder, Toolbar, Table;
- keep Latex, TopBar and AI disabled because they are outside the approved baseline;
- keep Crepe's CodeMirror feature disabled in R2; it is code-block UI, not Alizarin Source Mode;
- keep ImageBlock upload UI disabled until local-asset/path behavior is defined; standard Markdown image parse/render support remains required;
- prefer Alizarin CSS/tokens over shipping a stock Crepe visual identity.

If a Crepe feature later blocks an approved product behavior, disable/replace only that feature and use the underlying Milkdown/ProseMirror extension points. Do not abandon `DocumentPort`.

#### Editor construction and extension seam

Crepe construction, enabled features, `featureConfigs`, theme bridging and future custom Milkdown plugins must be centralized in the editor layer. Use one explicit construction path such as:

```text
src/editor/
├─ create-editor.ts
├─ crepe-config.ts
├─ document-port.ts
└─ theme bridge / editor styles
```

Exact filenames may vary, but the boundary does not:

- React components do not instantiate/configure Crepe ad hoc;
- settings/lifecycle/file code do not call `crepe.editor.use(...)` directly;
- new first-party editor extensions enter through the centralized editor construction/config path;
- no plugin manager, extension registry, marketplace or third-party JavaScript runtime is added for the baseline release.

This is the only extension seam required now. It keeps future customization cheap without creating an extension platform before one is needed.

#### Theme contract

Alizarin semantic CSS variables are the theme authority. Crepe must be themed through a small bridge from Alizarin tokens to Crepe variables/styles rather than hard-coded per-theme component CSS.

Conceptually:

```text
Alizarin semantic tokens
        ↓
Crepe theme-variable/style bridge
        ↓
Crepe components + editor content
```

R2 establishes this bridge and keeps editor/component styles theme-neutral. R8 adds the full user-facing theme preference, switching and persistence for Pure / Paper / Dark / Pompon. Do not build the full settings/theme feature in R2.

### Testing

- `cargo test` for Rust file/session/path logic
- Vitest for renderer/controller/editor-adapter logic
- WebdriverIO + `@wdio/tauri-service` for Tauri desktop integration/E2E
- real Markdown fixture corpus
- manual Chinese IME acceptance checks on target platforms

Do not replace the E2E stack with another framework without review.

## 2. Architecture shape

```text
React UI / menu / sidebar
          │
          ▼
DocumentLifecycleController
          │
          ▼
      DocumentPort
      ├─ WYSIWYG adapter
      │      │
      │      ▼
      │    Crepe
      │      │
      │      ▼
      │ Milkdown / ProseMirror
      │
      └─ Source adapter (R7)
             │
             ▼
         CodeMirror 6
          │
          ▼
 typed platform client
          │
          ▼
 Tauri named commands
          │
          ▼
      Rust Core
  ├─ Documents
  ├─ PathLanes
  └─ Preferences
          │
          ▼
 filesystem / dialogs / OS
```

There are only three important application authorities:

1. editor state → active editor engine (ProseMirror via Crepe/Milkdown in WYSIWYG; CodeMirror in Source Mode later);
2. renderer lifecycle/presentation → `DocumentLifecycleController` + Zustand;
3. filesystem/session correctness → Rust.

Do not create extra sources of truth.

## 3. Repository shape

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
│       ├── documents/
│       ├── files/
│       ├── windows/
│       ├── preferences/
│       └── lib.rs
└── test/
```

This is one application repository, not a monorepo.

## 4. Frontend ↔ Rust boundary

Renderer code calls only typed wrappers under `src/platform/`.

Conceptual surface:

```ts
platform.documents.prepareOpen()
platform.documents.commitOpen(opId)
platform.documents.abortOpen(opId)
platform.documents.save({ sessionId, markdown })
platform.documents.saveAs({ markdown, suggestedName })
platform.documents.clearActive()
platform.folders.openFolder()
platform.windows.newWindow()
```

Rules:

- do not scatter raw `invoke()` command strings through components/features;
- do not expose generic filesystem APIs to the renderer;
- privileged commands derive the caller from Tauri `WebviewWindow` context;
- renderer-provided window labels never override caller identity;
- renderer never supplies an arbitrary writable path for normal Save;
- Rust command failures remain typed discriminated outcomes at the platform boundary;
- capabilities/permissions are defense-in-depth, not a substitute for Rust ownership checks.

## 5. Rust state model

Keep one simple managed state model:

```rust
struct AppState {
    documents: Documents,
    path_lanes: PathLanes,
    preferences: PreferencesState,
}

struct Documents {
    windows: HashMap<WindowLabel, WindowState>,
    path_owners: HashMap<PathBuf, WindowLabel>,
    pending_ops: HashMap<Uuid, PendingDocumentOp>,
}

struct WindowState {
    epoch: u64,
    active: Option<FileSession>,
    folder: Option<FolderContext>,
}

struct FileSession {
    id: Uuid,
    canonical_path: PathBuf,
    baseline: DiskSnapshot,
    envelope: TextEnvelope,
}

struct PendingFileCandidate {
    baseline: DiskSnapshot,
    envelope: TextEnvelope,
}

struct PendingDocumentOp {
    id: Uuid,
    window: WindowLabel,
    epoch: u64,
    kind: DocumentOpKind,
    phase: DocumentOpPhase,
    canonical_path: PathBuf,
    candidate: Option<PendingFileCandidate>,
}
```

Important simplification:

- a window directly owns its active `FileSession`;
- there is no second global FileSession registry;
- `FileSession` does not store an owner window back-reference;
- global `path_owners` answers which window owns a canonical path;
- pending candidate file facts stay in the one `PendingDocumentOp`; there is no second candidate/session registry;
- Markdown is never stored in `Documents`, `WindowState`, `FileSession` or `PendingDocumentOp`.

This removes bidirectional state that could drift out of sync.

## 6. PendingDocumentOp

`PendingDocumentOp` is simultaneously:

- the operation token;
- the pending canonical-path reservation;
- the Rust-owned candidate identity record.

R4 uses only `Open` and `SaveAs`. Later Sidebar/OS open work extends the same enum/model instead of adding a second lifecycle.

R4 phases are deliberately small:

```text
Open:   Reserved → Prepared → commit/remove
                    ↘ abort/remove

SaveAs: Reserved → Written  → commit/remove
                    ↘ abort/remove
```

Terminal states are represented by removing the op, not by retaining committed/aborted entries.

`candidate` is `None` while merely reserved. It becomes `Some(PendingFileCandidate)` only when the candidate identity is materialized:

- Open `Prepared`: candidate uses the exact `TextEnvelope` + `DiskSnapshot` returned by the same `read_markdown()` call whose Markdown is sent to the renderer;
- Save As `Written`: candidate uses the chosen envelope + baseline for the exact bytes that were written.

Do not call `DiskSnapshot::from_path()` after Open read to rebuild the Open candidate baseline.

Only the exact op id, expected caller, epoch, kind and phase may advance or commit that operation. A foreign caller never mutates another window's op. Abort cleanup is idempotent for the caller's own op.

## 7. Locking and concurrency

The binding lock order is:

- never hold `Documents` while waiting for a `PathLane`;
- never hold `Documents` across native dialog or filesystem I/O;
- if both a canonical PathLane lock and Documents lock are held at once, acquire **PathLane first, then Documents**;
- it is valid to read Documents first only to obtain/validate a path, release Documents, acquire that PathLane, then re-lock/revalidate Documents;
- same canonical path operations serialize through `PathLanes`;
- different canonical paths may proceed concurrently;
- all async identity work revalidates caller/epoch/op/kind/phase after filesystem work;
- commit sections stay short;
- cleanup is idempotent.

`PathLanes` is a synchronization primitive, not a second document/session authority.

Renderer serialization is also fixed:

- one write lane for public normal Saves;
- one identity lane for New/Open/Switch/Save As/guarded Close;
- when identity takes control it blocks admission of new public Saves, makes the editor readonly, drains already-enqueued writes, then runs the identity operation;
- dirty-guard Save calls private non-reentrant save cores instead of re-entering the public write/identity methods.

## 8. Window model

One application instance may own multiple editor windows.

Each window has:

- exactly one active logical document;
- zero or one folder context;
- independent editor history/selection/dirty state;
- a monotonic `epoch` used only to reject stale identity operations.

One canonical file may have at most one active Alizarin writer. `path_owners` enforces this rule.

Closing one window removes its active ownership and its own pending reservations safely and never mutates unrelated windows.

## 9. Editor ownership

### WYSIWYG

Crepe provides the baseline editing UI and components. Its underlying Milkdown/ProseMirror editor owns:

- WYSIWYG document tree
- selection
- transactions
- undo/redo
- IME composition
- editor/plugin state

Do not continuously mirror `crepe.getMarkdown()` into React or Zustand. Content is pulled through `DocumentPort` only when lifecycle operations need it.

Crepe may be accessed directly only inside the editor implementation/adapter and centralized editor construction/configuration path. Components, settings, file features and lifecycle code do not import Crepe APIs.

### Source Mode later

CodeMirror owns Source Mode text/selection/history while Source Mode is active. Crepe's optional CodeMirror feature for fenced code blocks is not Source Mode and must not be treated as the Source Mode authority.

### Zustand owns only

- `sessionId` and display path/name
- dirty/edit revision
- save/transition/error presentation
- sidebar UI state
- other non-document UI state

Zustand never continuously mirrors full Markdown, editor selection, history or composition.

## 10. DocumentPort

```ts
type EditorResult = { ok: true } | { ok: false; message: string }
type Unsubscribe = () => void

interface DocumentPort {
  getMarkdown(): string
  replaceMarkdown(markdown: string): EditorResult
  setEditable(editable: boolean): EditorResult
  getMode(): 'wysiwyg' | 'source'
  onUserEdit(listener: () => void): Unsubscribe
}
```

Lifecycle/file code never imports Crepe/Milkdown/ProseMirror/CodeMirror internals.

R2 WYSIWYG adapter behavior:

- `getMarkdown()` reads from the live Crepe instance;
- `replaceMarkdown()` uses the underlying Milkdown editor action for full replacement rather than recreating the editor;
- `setEditable()` maps to Crepe readonly state and must actually block editing;
- `onUserEdit()` is driven by document-content changes, not selection/focus-only changes;
- programmatic replacement suppresses `onUserEdit()` with `try/finally` so failure cannot leave suppression stuck;
- editor-unavailable/destroyed states fail explicitly;
- component unmount destroys the Crepe instance and subscriptions cleanly.

Dangerous identity transitions lock actual editor input and always restore it in `finally` while the window still exists.

## 11. Normal Save authority

Normal Save sends only:

```ts
save({ sessionId, markdown })
```

Renderer captures `sessionId`, Markdown and edit revision synchronously when the queued Save actually starts. Rust then resolves the writable identity itself.

Binding Rust flow:

```text
caller window
→ short Documents validation, clone active canonical path
→ release Documents
→ canonical PathLane
→ short Documents revalidation inside lane, clone latest baseline + envelope
→ current DiskSnapshot::from_path()
→ compare current snapshot to latest active baseline
   mismatch → conflict, no write
→ encode with active TextEnvelope
→ atomic write
→ refresh baseline from the exact bytes Alizarin wrote
→ short Documents revalidation/update inside same lane
→ success
```

The renderer never chooses the writable path for an already-active session and never supplies disk baseline metadata.

Save 2 reads the baseline refreshed by Save 1 from Rust state while holding the same PathLane. This prevents false self-conflict between queued in-app saves.

R4 implements this working conflict check. R5 later expands and hardens external-change coverage; it does not introduce the first baseline comparison.

## 12. Canonical path policy

Existing file:

1. resolve absolute path;
2. canonicalize/realpath filesystem aliases;
3. use the canonical path for `path_owners`, pending ops, path lanes and writes.

Non-existing Save As target:

1. canonicalize the existing parent directory;
2. append the chosen basename safely;
3. coordinate the resulting canonical target identity.

Hard-link identity detection is out of scope for the initial release.

Save As selecting the currently active canonical path is treated as normal Save: no new `FileSession`, no pending Save As op and no epoch increment.

## 13. DiskSnapshot and TextEnvelope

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

Read raw bytes, fingerprint raw bytes, then decode logical Markdown.

Baseline sources are fixed:

```text
Open:
read_markdown(...).snapshot
→ pending Open candidate
→ FileSession.baseline

Normal Save pre-write:
DiskSnapshot::from_path(active canonical path)
→ compare with FileSession.baseline

Save/Save As post-write:
exact encoded bytes Alizarin wrote
+ filesystem metadata for written target
→ new Rust-owned baseline
```

Existing active files preserve their session `TextEnvelope` on normal Save. Save As inherits the active document envelope; Untitled Save As uses `TextEnvelope::new_default()`.

## 14. Atomic write and conflict safety

Existing-file Save inside the path lane:

1. read current disk snapshot;
2. compare against the latest active FileSession baseline;
3. mismatch → typed `conflict`, no write;
4. encode Markdown with the session TextEnvelope;
5. prepare temp file in the same directory;
6. preserve relevant metadata such as POSIX mode where supported;
7. atomically replace target;
8. build the refreshed baseline from the exact bytes written plus target metadata;
9. revalidate active caller/session/path and update only that FileSession baseline;
10. return success.

Failure/conflict removes temp artifacts. Renderer metadata never overrides the Rust baseline.

Save As writes the selected target before attaching a new FileSession. If the disk write succeeds but the later identity commit is superseded/fails, the old session remains active and Alizarin **does not delete or restore the written target**; destructive disk rollback is forbidden.

## 15. Folder context

Folder context lives directly on `WindowState`.

Rust owns the canonical root. Renderer receives safe navigation entries, not arbitrary traversal authority. Sidebar file switching in R6 resolves a target under the current root and then reuses the normal Open lifecycle.

Do not create a separate folder state authority unless later requirements prove it necessary.

## 16. Preferences and OS integration

Application preferences have one logical authority under `PreferencesState`.

OS-originated file opens are not implemented in R4. When added later they converge into the same document lifecycle:

```text
incoming file
→ canonicalize
→ current owner?
   yes → focus owner
   no  → choose/create window
          → normal prepare/load/commit
```

Do not invent a second set of file identity rules for OS integration.
