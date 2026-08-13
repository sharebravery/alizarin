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

The v0.1 WYSIWYG editor layer is Milkdown Core composed via `@milkdown/react`, not Crepe. Crepe was evaluated as the high-level layer but currently pulls CodeMirror, KaTeX, and Vue into the renderer - dependencies v0.1 does not need. Alizarin requires a lighter, more controllable editor foundation, so Milkdown Core + `@milkdown/react` is the frozen v0.1 editor base. CodeMirror 6 remains the chosen tool for Source Mode and is introduced there (Phase 7) rather than bundled with the WYSIWYG editor.

### UI

- Tailwind CSS
- shadcn/ui + Base UI for application chrome where useful
- semantic editor DOM + editor/theme CSS for document rendering

Do not wrap every editor element in generic application components merely to reuse shadcn styling.

### Application state

- Zustand for app/UI/preferences/current-file metadata
- ProseMirror/Milkdown owns editor document, selection, transactions, history, composition state
- CodeMirror owns Source Mode editor state while Source Mode is active

### Testing

- Vitest for units and pure logic
- Playwright for Electron/application end-to-end flows
- real Markdown fixture corpus for round-trip tests

## 2. Repository shape

Initial repository is a single application repository, not a monorepo.

Suggested structure:

```text
alizarin/
├── docs/
├── designs/
│   └── alizarin/
├── electron/
│   ├── main/
│   └── preload/
├── src/
│   ├── editor/
│   ├── components/
│   ├── features/
│   ├── stores/
│   └── styles/
├── tests/
│   ├── fixtures/
│   ├── unit/
│   └── e2e/
└── README.md
```

Do not introduce a pnpm workspace/monorepo until a second independently deployable product and meaningful shared packages actually exist.

## 3. Electron security boundary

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
Electron main process
    ↓
Filesystem / native dialogs / OS integration
```

### Prohibited

Do not expose:

```text
window.ipcRenderer.invoke(channel, ...)
```

or any equivalent generic channel escape hatch to the renderer.

Do not expose raw `fs`, `path`, `shell`, or arbitrary command execution through preload.

### Preferred preload shape

Conceptual API only; exact names may be refined without changing the boundary:

```ts
window.desktop = {
  files: {
    openFile(): Promise<OpenedFile | null>
    openFolder(): Promise<OpenedFolder | null>
    saveFile(request: SaveFileRequest): Promise<SaveResult>
    saveFileAs(request: SaveFileAsRequest): Promise<SaveResult>
    readFile(path: FileHandle): Promise<OpenedFile>
  },
  app: {
    getPlatform(): Promise<PlatformInfo>
  }
}
```

Prefer opaque/validated file metadata where practical. Never accept arbitrary IPC operation names from the renderer.

## 4. Main process responsibilities

The main process owns:

- BrowserWindow lifecycle;
- native Open / Save dialogs;
- validated filesystem reads/writes;
- external file metadata checks;
- app menu integration;
- packaging/update integration later;
- OS-specific behavior that should not run in the renderer.

It does **not** own editor document state.

## 5. Preload responsibilities

Preload is a narrow capability bridge.

It should:

- expose typed, named methods through `contextBridge`;
- validate/normalize responses crossing the boundary;
- contain no application UI state;
- expose only capabilities required by current product scope.

Every new preload capability should be treated as an API/security decision, not as a convenience shortcut.

## 6. Renderer responsibilities

Renderer owns:

- React application shell;
- Milkdown Core editor UI;
- CodeMirror Source Mode UI;
- sidebar and outline presentation;
- Settings UI;
- theme tokens and visual behavior;
- contextual formatting controls;
- non-privileged state and interaction logic.

Renderer requests native/file actions only through `window.desktop`.

## 7. State ownership

### 7.1 ProseMirror / Milkdown owns

- current WYSIWYG document tree;
- current selection;
- transaction flow;
- undo/redo history;
- composition/IME interaction;
- editor-specific plugin state.

### 7.2 CodeMirror owns

While Source Mode is active:

- source text editing state;
- source selection;
- Source Mode undo history.

### 7.3 Zustand owns

Only application state such as:

- sidebar open/collapsed;
- active sidebar view: Files / Outline;
- theme preference;
- editor font-size preference;
- word-count visibility;
- current file metadata;
- dirty/save/error metadata;
- non-document navigation/UI state.

### 7.4 Zustand must never mirror

Do not copy into Zustand:

- full Markdown document text as a continuously synchronized duplicate of ProseMirror;
- ProseMirror selection;
- editor undo/redo history;
- composition state.

Avoid two competing sources of truth for the document.

## 8. Markdown ownership and mode switching

Persisted Markdown text is the durable source of truth.

### WYSIWYG → Source

1. serialize current ProseMirror/Milkdown document to Markdown;
2. initialize/update CodeMirror with that Markdown;
3. enter Source Mode.

### Source → WYSIWYG

1. obtain Source Mode Markdown;
2. parse through the approved Markdown pipeline;
3. replace/update the WYSIWYG document only if parse succeeds;
4. never discard Source Mode content silently on parse failure.

Mode switching must be covered by round-trip fixtures and E2E tests.

## 9. File model

Current-file metadata should be separate from editor document state.

Conceptually:

```ts
type CurrentFile = {
  path: string | null
  displayName: string
  lastKnownMtimeMs: number | null
  lastSavedFingerprint: string | null
  isDirty: boolean
}
```

Exact implementation may vary, but the design must support external-change protection.

## 10. Save safety

Before overwriting an existing file:

1. compare current on-disk metadata/fingerprint with the version last read/saved by Alizarin;
2. if the file materially changed externally, do not silently overwrite;
3. surface a conflict decision path;
4. write the intended Markdown;
5. only mark clean after the write succeeds;
6. refresh known metadata/fingerprint.

Atomic/safer write mechanics should be preferred when practical for the target OS and library stack.

Do not mark `Saved` optimistically before the filesystem operation succeeds.

## 11. Markdown round-trip strategy

Create a fixture corpus under `tests/fixtures/markdown/` with real documents rather than tiny synthetic-only examples.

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
- blockquotes;
- frontmatter/raw HTML samples for loss-detection even if advanced editing support is deferred.

Tests should distinguish:

- acceptable canonicalization;
- semantic damage.

Byte-for-byte identity is not always required. Content loss or structural corruption is never acceptable.

## 12. Editor integration boundary

Create an editor-facing module boundary under `src/editor/` so application chrome does not directly depend on scattered Milkdown/ProseMirror internals.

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

The goal is not abstraction for its own sake. It is to keep library-specific behavior localized enough that editor debugging and testing remain tractable.

## 13. Theme architecture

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

Pure is the default theme. Paper and Dark override the semantic tokens rather than forking the entire component implementation.

## 14. Privacy and telemetry

No Sentry or product analytics are required in early implementation phases.

If telemetry is introduced during a later beta phase:

- never upload Markdown document content;
- never upload filenames or full paths;
- never upload clipboard contents;
- never upload arbitrary user text;
- product analytics should be optional/appropriate to product policy.

## 15. Update architecture

Keep the template's update capability available for later packaging work, but do not build a custom backend.

A future updater can use release/static metadata infrastructure such as GitHub Releases. Update work must not delay the editor vertical slice.

## 16. Architectural change rule

An execution agent may make local implementation choices inside this architecture, but must not independently change:

- Electron → Tauri or another shell;
- Milkdown Core + @milkdown/react (ProseMirror) → another editor stack;
- Markdown source-of-truth policy;
- preload/IPC security model;
- state ownership boundaries;
- local-first/no-backend core architecture;
- repository into a monorepo;
- approved v0.1 product scope.

If a blocker appears, document the blocker and propose the smallest compatible adjustment for review rather than rewriting the architecture.
