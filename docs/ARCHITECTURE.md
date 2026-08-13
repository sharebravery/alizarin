# Alizarin — Technical Architecture

Status: **Approved baseline for v0.1**

This document freezes the architectural direction for the first implementation. Execution agents must not replace core technologies or introduce a different application architecture without an explicit product/technical review.

## 1. Technology stack

### Desktop shell

- Electron
- Base project: `electron-vite/electron-vite-react`
- Vite
- TypeScript
- React
- `electron-builder` for packaging
- `electron-updater` retained for later release/update work; do not make updater work block early editor phases

### Editor

- Milkdown Core + `@milkdown/react`
- ProseMirror as the underlying editor model
- CodeMirror 6 for Source Mode (Phase 7)

The v0.1 WYSIWYG editor layer is Milkdown Core composed via `@milkdown/react`, not Crepe. Crepe was evaluated as the high-level layer but pulls dependencies v0.1 does not need. Alizarin requires a lighter, more controllable editor foundation, so Milkdown Core + `@milkdown/react` is the frozen v0.1 editor base. CodeMirror 6 remains the chosen tool for Source Mode and is introduced there rather than bundled with the WYSIWYG editor.

### UI

- Tailwind CSS
- shadcn/ui + Base UI for application chrome where useful
- semantic editor DOM + editor/theme CSS for document rendering

Do not wrap every editor element in generic application components merely to reuse shadcn styling.

### Application state

- Zustand for renderer-local UI/current-document/folder-context presentation metadata
- ProseMirror/Milkdown owns WYSIWYG document, selection, transactions, history and composition state
- CodeMirror owns Source Mode editor state while Source Mode is active
- app-level preferences are logically shared across windows and must not become contradictory per-window copies

### Testing

- Vitest for units and pure logic
- Playwright for Electron/application end-to-end flows
- real Markdown fixture corpus for round-trip tests

## 2. Application, window and folder-context model

Alizarin uses **one application instance/process with multiple BrowserWindows**, but does not force one file per window.

`app.requestSingleInstanceLock()` is an application-process constraint only. It must never be treated as a single-window product requirement.

Each BrowserWindow has one `WindowContext`:

```ts
type WindowContext = {
  windowId: number
  folderPath: string | null       // canonical folder context for Files sidebar
  folderIsExplicit: boolean       // true when chosen through Open Folder
  activeFile: FileSession | null  // exactly one active document at a time
}
```

v0.1 behavior:

- multiple BrowserWindows may exist simultaneously;
- each window has exactly one active document/editor at a time;
- Files sidebar navigation may replace the active document **inside the same window** after the dirty-document guard succeeds;
- a window may have a folder context containing many Markdown files even though only one is active in the editor;
- **Open in New Window** / **New Window** are explicit parallel-work actions, not the default result of every file selection;
- ProseMirror/CodeMirror/editor history/selection/dirty state are local to the active document in that window;
- closing one window does not close unrelated windows;
- application-level preferences may be shared across windows;
- one canonical file should have at most one active Alizarin editing authority in v0.1; opening the same canonical file again focuses its existing owner window instead of creating a competing editor.

Main process owns a `WindowRegistry` rather than a singleton global `win`:

```text
WindowRegistry
windowId/webContentsId -> BrowserWindow + WindowContext
```

Do not encode application logic around “the window”. APIs requiring a parent window must resolve the BrowserWindow from the trusted IPC/event sender or an explicit trusted internal window id.

### Folder-context rules

1. **Open Folder** sets `folderPath` explicitly and `folderIsExplicit = true`.
2. Opening a single file when no explicit folder context exists initializes `folderPath` from that file's parent directory.
3. If an explicit folder context already contains the opened/selected file, keep the explicit root; do not shrink it to the file's immediate parent.
4. Saving an untitled document may initialize the parent directory as the folder context if none exists.
5. Switching files through the Files sidebar keeps the current folder context stable.
6. An OS-originated file open should normally route to its existing owner window or an appropriate new window rather than replace unrelated work in the currently focused window.

Folder context is navigation metadata, not document content and not a proprietary workspace format.

## 3. Repository shape

Initial repository is a single application repository, not a monorepo.

```text
alizarin/
├── docs/
├── designs/
│   └── alizarin/
├── electron/
│   ├── main/
│   ├── preload/
│   └── shared/
├── src/
│   ├── editor/
│   ├── components/
│   ├── features/
│   ├── stores/
│   └── styles/
├── test/
│   ├── fixtures/
│   └── e2e/
└── README.md
```

Do not introduce a pnpm workspace/monorepo until a second independently deployable product and meaningful shared packages actually exist.

## 4. Electron security boundary

Required BrowserWindow posture:

```text
sandbox: true
contextIsolation: true
nodeIntegration: false
```

Renderer code must not have arbitrary Node.js or Electron access.

Required flow:

```text
Renderer UI
    ↓
Typed preload API (`window.desktop`)
    ↓
Narrow typed IPC handlers
    ↓
trusted sender/window resolution
    ↓
Electron main process
    ↓
Filesystem / native dialogs / OS integration
```

### IPC policy versus the base template

Alizarin **does use Electron IPC internally**, but must not restore the base template's generic renderer-facing `window.ipcRenderer` bridge.

The template's generic `on/off/send/invoke(channel, ...)` surface is demonstration scaffolding, not Alizarin's production capability model.

Renderer code should call named business capabilities such as:

```ts
window.desktop.files.openFile()
window.desktop.files.openFolder()
window.desktop.files.openFileInNewWindow(...)
window.desktop.files.saveFile(...)
window.desktop.app.newWindow()
```

Exact names may vary, but the renderer must never choose arbitrary IPC channel names.

### Required navigation policy

An Alizarin renderer window is for Alizarin content only.

- deny unexpected main-frame navigation (`will-navigate` or equivalent policy);
- deny creation of arbitrary in-app browser windows;
- user-activated safe external links may be handed to the system browser;
- never let an external webpage inherit Alizarin's preload capabilities.

### Required IPC sender policy

Every privileged IPC handler must validate that the event came from a trusted Alizarin main frame/window before filesystem or OS work occurs.

With multiple windows, sender validation is also a correctness boundary: one renderer must not operate another window's file or folder capability accidentally.

### Prohibited

Do not expose:

```text
window.ipcRenderer.invoke(channel, ...)
```

or any generic channel escape hatch to the renderer.

Do not expose raw `fs`, `path`, `shell`, arbitrary directory traversal, or arbitrary command execution through preload.

## 5. Preload responsibilities

Preload is a narrow capability bridge.

It should:

- expose typed, named methods through `contextBridge`;
- validate/normalize responses crossing the boundary where practical;
- contain no application UI/document state;
- expose only capabilities required by current product scope.

Conceptual API:

```ts
window.desktop = {
  files: {
    openFile(): Promise<OpenOutcome>
    openFolder(): Promise<OpenFolderOutcome>
    openFileInNewWindow(pathOrEntry: FileEntryRef): Promise<OpenOutcome>
    saveFile(request: SaveFileRequest): Promise<SaveOutcome>
    saveFileAs(request: SaveFileAsRequest): Promise<SaveOutcome>
    listFolderContext(): Promise<FolderListingOutcome>
  },
  app: {
    getPlatform(): Promise<PlatformInfo>
    newWindow(): Promise<void>
  }
}
```

This is conceptual. Exact names and whether a sidebar entry uses an opaque ref or validated canonical path may vary. Never accept arbitrary IPC operation names from the renderer.

## 6. Main process responsibilities

The main process owns:

- application and BrowserWindow lifecycle;
- `WindowRegistry` and `WindowContext`;
- window-scoped file/folder authorization and session registry;
- native Open / Save / Open Folder dialogs;
- validated filesystem reads/writes and folder listings;
- external file metadata/fingerprint checks;
- canonical-path duplicate-open routing;
- OS file-open routing;
- app menu integration;
- packaging/update integration later;
- OS-specific behavior that should not run in the renderer.

It does **not** own editor document state.

## 7. Renderer responsibilities

Each renderer owns only the state for its BrowserWindow:

- React application shell;
- Milkdown Core editor UI;
- CodeMirror Source Mode UI;
- sidebar and outline presentation;
- current folder-context presentation;
- dirty/save/error presentation metadata;
- contextual formatting controls;
- non-privileged window-local interaction state.

Renderer requests native/file actions only through `window.desktop`.

## 8. State ownership

### 8.1 ProseMirror / Milkdown owns

For the active document in a window:

- current WYSIWYG document tree;
- current selection;
- transaction flow;
- undo/redo history;
- composition/IME interaction;
- editor-specific plugin state.

Switching the active file in the same window replaces the editor document only after lifecycle/dirty protection allows the switch.

### 8.2 CodeMirror owns

While Source Mode is active in a window:

- source text editing state;
- source selection;
- Source Mode undo history.

### 8.3 Zustand owns

Window-local application state such as:

- sidebar open/collapsed;
- active sidebar view: Files / Outline;
- current file presentation metadata;
- current folder-context presentation metadata;
- dirty/save/error metadata;
- non-document navigation/UI state.

Application preferences such as theme/font-size should have one logical app-level value and be persisted/shared consistently across windows once Phase 8 implements them.

### 8.4 Zustand must never mirror

Do not continuously copy into Zustand:

- full Markdown document text;
- ProseMirror selection;
- editor undo/redo history;
- composition state.

Avoid two competing sources of truth for a document.

## 9. Markdown ownership and editor boundary

Persisted Markdown text is the durable source of truth.

The real production parse/serialize behavior should be localized under `src/editor/`, including a `markdown.*` boundary introduced during Phase 5. Round-trip tests must exercise the same Markdown pipeline used by the actual editor, not a separate test-only parser.

Suggested responsibilities:

```text
src/editor/
├── create-editor.*
├── markdown.*
├── source-mode.*
├── commands.*
├── selection.*
└── theme.*
```

### WYSIWYG → Source

1. serialize the current ProseMirror/Milkdown document through the approved Markdown pipeline;
2. initialize/update CodeMirror with that Markdown;
3. enter Source Mode.

### Source → WYSIWYG

1. obtain Source Mode Markdown;
2. parse through the same approved Markdown pipeline;
3. replace/update WYSIWYG only if parse/update succeeds;
4. never discard Source Mode content silently on failure.

By Phase 7, file actions should depend on an editor/document port that returns the authoritative Markdown for the currently active mode rather than branching on Milkdown/CodeMirror details outside `src/editor/`.

## 10. File and folder session model

Filesystem consistency authority belongs to the **main process**, not Zustand and not the renderer.

The active file session is conceptually:

```ts
type FileSession = {
  path: string | null              // canonical resolved path
  knownMtimeMs: number | null
  knownSize: number | null
  knownFingerprint: string | null
}
```

It is owned through the window's `WindowContext`, while the canonical-path ownership index lets main answer “is this file already active elsewhere?”.

Rules:

- a path becomes writable for a window only through an approved native Open/Save As/sidebar selection/OS-open flow;
- folder listing capability is scoped to the approved folder context, not arbitrary filesystem traversal;
- canonical paths are used for session identity, duplicate-open checks, write-queue keys and actual writes;
- switching the active file releases/replaces the previous active file authority only after dirty-state lifecycle rules permit it;
- opening an already-active canonical file focuses its existing owner window rather than granting a second competing editing session;
- renderer metadata may mirror known values for UI purposes, but main is the final filesystem authority.

## 11. Save safety and concurrency

All operations for the same canonical path that participate in conflict/write decisions must run inside the same per-path serialized operation queue.

Before replacing an existing file:

1. enter the per-path queue;
2. compare current disk state/fingerprint with main's last known baseline for that active file session;
3. distinguish a real external material change from an earlier Alizarin save in the same queue;
4. if materially changed externally, return a typed `conflict` outcome and do not overwrite;
5. prepare/write the intended Markdown safely;
6. perform the final conflict check as close as practical to replacement to minimize the check→rename race window;
7. atomically replace the target;
8. refresh the main-owned file-session baseline;
9. only then return success so the renderer may mark clean.

A simple renderer-supplied `expectedFingerprint` must not be the sole authority because two overlapping in-app saves can legitimately have the same old renderer baseline and must not become a false external conflict.

Save outcomes should be explicit discriminated results, e.g. success / canceled / conflict / write-failed.

## 12. Atomic write requirements

Atomic/safer write mechanics are preferred.

When replacing an existing file, preserve relevant existing file metadata that would otherwise be lost by creating a fresh temp inode, especially POSIX permission mode where supported.

Required properties:

- temp file in the same directory;
- collision-safe temp name;
- cleanup on failure/conflict;
- same-path writes serialized;
- successful metadata returned only after the actual target is replaced;
- existing target permissions are preserved where applicable.

## 13. Open/read error model

Open/read failures should cross the preload boundary as typed outcomes rather than becoming unhandled renderer promise rejections.

Conceptually:

```ts
type OpenOutcome =
  | { ok: true; file: OpenedFile }
  | { ok: false; error: 'canceled' | 'read-failed'; message?: string }
```

The same principle applies to folder/list/read operations.

## 14. Markdown round-trip strategy

Create a fixture corpus under `test/fixtures/markdown/` with real documents rather than tiny synthetic-only examples.

Target roughly 20+ fixtures before release, including:

- Chinese article;
- Chinese/English mixed article;
- README-style document;
- heading-heavy document;
- code-heavy document;
- nested lists;
- task lists;
- tables;
- links with query strings/fragments;
- relative and absolute image paths;
- CRLF / LF cases;
- UTF-8 BOM and no-final-newline loss detection;
- blockquotes;
- frontmatter/raw HTML samples for loss-detection even if advanced editing support is deferred.

Tests should distinguish acceptable canonicalization from semantic damage. Byte-for-byte identity is not always required; content loss or structural corruption is never acceptable.

Relative image paths must remain relative in persisted Markdown. Rendering local assets may later use a controlled resolver/protocol, but display convenience must never rewrite portable Markdown paths into machine-specific absolute paths.

## 15. Theme architecture

Use semantic CSS variables as the theme contract.

Examples:

```css
--paper
--paper-raised
--paper-soft
--ink
--ink-2
--muted
--faint
--accent
--accent-strong
--accent-soft
--floral
--floral-strong
```

`designs/alizarin/tokens.md` is the binding visual source for initial values.

Pure is default. Paper, Dark and Pompon override semantic tokens rather than forking component implementations.

## 16. OS file-open and file-association architecture

v0.1 packaging should register `.md` and `.markdown` as file types Alizarin can open. Do not register generic `.txt` in v0.1, and do not intentionally force Alizarin as the user's default handler.

OS open requests must be normalized into one main-process routing path:

```text
OS open request / launch argv / second-instance / macOS open-file
    ↓
canonicalize Markdown path
    ↓
existing active owner?
    ├─ yes -> focus owning window
    └─ no  -> create appropriate new window
              -> initialize parent folder context
              -> authorize/read
              -> make file active
```

Do not put OS argument parsing in renderer code, and do not replace unrelated work in the currently focused editor window merely because the OS delivered another file-open request.

## 17. Updater architecture

Keep the template's update dependency/file available for later packaging work, but the updater must remain operationally dormant before Phase 10.

Do not call updater initialization from every `createWindow()` and do not register template raw-string update IPC handlers during early editor phases.

When update UI is intentionally implemented, integrate it once at application scope through the same typed preload/IPC security model. A future updater may use GitHub Releases/static release metadata; it must not require a custom backend.

## 18. Privacy and telemetry

No Sentry or product analytics are required in early implementation phases.

If telemetry is introduced during a later beta phase:

- never upload Markdown document content;
- never upload filenames or full paths;
- never upload clipboard contents;
- never upload arbitrary user text;
- product analytics should be optional/appropriate to product policy.

## 19. Architectural change rule

An execution agent may make local implementation choices inside this architecture, but must not independently change:

- Electron → Tauri or another shell;
- Milkdown Core + `@milkdown/react`/ProseMirror → another editor stack;
- Markdown source-of-truth policy;
- typed preload/IPC security model or restore generic renderer-facing `ipcRenderer`;
- single application instance + hybrid window/sidebar document model;
- one canonical file / one active editing authority rule for v0.1;
- main-process filesystem/session authority;
- folder-context semantics into a proprietary workspace/project model;
- state ownership boundaries;
- local-first/no-backend core architecture;
- repository into a monorepo;
- approved v0.1 product scope.

If a blocker appears, document it and propose the smallest compatible adjustment for review rather than rewriting the architecture.
