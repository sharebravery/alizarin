# Alizarin R8 — Architecture / Technical Design

Status: **PROPOSED — awaiting Architecture / Technical Design review**

This RFC translates the approved R8 Product / UIUX baseline into a minimal technical model. It also records the small Product/UIUX amendment agreed after PR #54: the Default Workspace location is user-selectable and takes effect on the next full app launch, and the Files sidebar gains basic filesystem organization actions.

R8 keeps the existing document/file-safety architecture. It adds application preferences, recent files, native application integration, lightweight file-management commands, export/print, and startup/window coordination without creating a second document lifecycle or workspace system.

## 1. Architecture goals

R8 should preserve the existing model:

- one active logical document per editor window;
- ProseMirror/CodeMirror remain content authorities;
- Rust remains canonical file identity, ownership, and privileged filesystem authority;
- `DocumentLifecycleController` remains the renderer lifecycle authority;
- `FolderContext` remains per-window navigation context;
- `path_owners` remains the only canonical-file → editing-window ownership map;
- renderer code reaches privileged behavior only through typed `src/platform/` seams.

The R8 additions should fit around those authorities rather than replace them.

## 2. Default Workspace

### 2.1 Representation

Default Workspace is a product concept, not a new state model.

A normal Workspace-context editor window continues to use the existing `WindowState` shape:

```text
WindowState
├── epoch
├── active: Option<FileSession>
└── folder: Option<FolderContext>
```

The Default Workspace is represented by a normal `FolderContext` whose canonical root is the current configured Workspace directory.

No separate `WorkspaceState`, `WorkspaceWindow`, or document authority is required.

### 2.2 Shared resolver

R8 introduces one Rust workspace-path authority used by:

- normal app launch;
- `New Window`;
- quiet-persistence materialization;
- Workspace Files sidebar bootstrap.

The current default remains the existing platform Documents directory plus `Alizarin`.

The existing quiet-persistence path resolution in `materialize.rs` should be refactored to call this shared resolver instead of maintaining a second implementation.

### 2.3 Configurable Workspace location

Settings adds `Workspace Folder` with a native folder picker.

Behavior is intentionally simple:

```text
choose existing directory
→ validate/canonicalize
→ persist as next-launch Workspace directory
→ current windows remain unchanged
→ next full app launch uses the new directory
```

Changing the setting does not migrate or copy files. The previous directory remains ordinary user-owned filesystem content.

The renderer receives display-safe Workspace location information for Settings presentation; the canonical path stays in Rust/store authority.

If the configured Workspace path cannot be used on a later launch, startup falls back to the default `Documents/Alizarin` Workspace and exposes one concise recoverable notice.

## 3. Application state and lock domains

The existing `Documents` and `PathLanes` architecture remains binding.

R8 adds separate application-wide state domains rather than extending `Documents`:

```text
AppState
├── next_editor_index
├── documents: Mutex<Documents>
├── path_lanes: PathLanes
├── preferences: RwLock<PreferencesState>
├── recent_files: Mutex<RecentFiles>
└── external_open: Mutex<ExternalOpenCoordinator>
```

The exact Rust lock primitive may be finalized during implementation, but these domains remain independent. No preference/store I/O occurs while holding `Documents`; no `Documents` lock crosses await or filesystem work.

`PreferencesState`, `RecentFiles`, and external-open queues are not document/session authorities and never store Markdown.

## 4. Preferences

### 4.1 Authority

Rust owns application-wide persisted preferences. Renderer windows hold only projections needed for presentation.

Persisted R8 preferences:

```text
PreferencesV1
├── theme: Pure | Paper | Dark | Pompon
├── editor_text_size: integer 13..24
├── show_word_count: bool
├── remember_sidebar_state: bool
├── sidebar_seed
│   ├── open: bool
│   ├── preferred_width: integer 200..360
│   └── view: Files | Outline
└── workspace_folder: configured folder identity/location
```

Default values follow the approved Product/UIUX baseline.

### 4.2 Persistence

Use official `tauri-plugin-store` from Rust.

Rust validates persisted values on load. Invalid individual values fall back to their defaults rather than becoming renderer state.

The renderer does not receive a raw Store API.

Typed platform surface:

```text
get_preferences()
update_preferences(patch)
preferences-changed event
choose_workspace_folder()
```

Theme, editor text size, and word count changes live-sync to all open editor windows. Workspace-folder changes are persisted immediately but applied only on the next full launch.

### 4.3 Sidebar state

Current sidebar UI state remains per-window renderer state in Zustand:

- open/collapsed;
- Files/Outline view;
- preferred width.

`Remember sidebar state` only controls whether the latest current-window values update the persisted future-window seed.

Sidebar resizing uses a direct divider interaction. During drag, only renderer state changes. The remembered preferred width is persisted when the resize interaction completes, not on every pointer move.

Responsive layout may render a narrower effective width without changing the preferred width.

## 5. Lightweight Files sidebar management

R8 upgrades Files from a read-only navigator to lightweight Markdown-folder management while keeping Rust authoritative over real paths.

Supported commands:

- New Markdown File;
- New Folder;
- Rename file/folder;
- Move file/folder to system Trash / Recycle Bin;
- Show in Finder / Show in File Explorer.

Renderer tree entries continue to use Rust-issued relative entry IDs under the current `FolderContext`. Filesystem mutation commands take those IDs or a Rust-selected parent target rather than arbitrary absolute paths.

### 5.1 Create

Creation is scoped to the current FolderContext and validated in Rust.

`New Markdown File` creates a real `.md` file with no-clobber semantics and refreshes the affected tree branch. Opening the created file uses the existing Open lifecycle.

`New Folder` creates a directory under the selected/current FolderContext location and refreshes the affected branch.

### 5.2 Rename

Rename is a Rust filesystem identity operation.

For an unopened item:

```text
validate entry
→ perform rename
→ refresh tree
```

For an actively owned Markdown file, rename must update the owning `FileSession.canonical_path` and `path_owners` atomically with respect to Alizarin's document identity model. The owning window keeps the same logical document/session lineage.

Renaming a folder that contains active Alizarin documents must preserve ownership identities for those active descendants or reject the operation until the implementation can update them safely as one coherent operation. This behavior is part of the architecture review and test matrix.

### 5.3 Trash

Use the platform system Trash / Recycle Bin rather than permanent deletion.

An unopened item can be moved to Trash after Rust validation.

If the target is the current or another owned document, the product flow first coordinates with that owning window's existing dirty guard. After approval, ownership/session state is cleared consistently and the filesystem item is moved to Trash.

The renderer never performs raw delete operations directly.

## 6. Recent files

Recent files are application-wide Rust state persisted with app-private metadata.

Persistent item:

```text
RecentFile
├── id: opaque stable id
├── canonical_path: Rust-only
└── display_name
```

Rules:

- maximum 10;
- MRU ordering;
- canonical identity deduplication;
- successful named Markdown opens/saves/materialization update the list;
- `Clear Recent` clears only history metadata.

Renderer-facing list contains only opaque id + display name.

`open_recent(id)` resolves the canonical path in Rust and delegates to the existing Open preparation/core. Missing targets return the normal Open failure surface and may be removed from Recent after the failed resolution.

## 7. Window bootstrap and geometry

R8 introduces one editor-window bootstrap sequence for both `main` and dynamic `editor-*` windows.

```text
create hidden editor window
→ load validated preference projection
→ restore supported window geometry
→ establish initial FolderContext
→ attach optional pending OS-open request
→ renderer/editor ready
→ show window
→ editor receives supported focus
```

There is no startup splash screen or loading animation. The hidden bootstrap exists to avoid theme, geometry, Untitled, or OS-open visual flashes.

Use official `tauri-plugin-window-state` for window geometry. Persist only position, size, and maximized state. R8 does not restore a prior document session or prior window count.

## 8. Single instance and OS-open routing

Use official `tauri-plugin-single-instance`.

OS file requests converge into one small Rust `ExternalOpenCoordinator` and then into the existing Open authority.

Sources:

- Windows cold start: process arguments;
- Windows while already running: single-instance callback arguments;
- macOS file-open events: Tauri `RunEvent::Opened`.

Only `.md` / `.markdown` targets enter document-open routing.

Routing:

```text
canonical target already owned
→ focus owner

cold-start target not owned
→ use main editor window
→ parent directory becomes implicit FolderContext
→ no extra empty Workspace window

running app target not owned
→ create independent standard editor window
→ parent directory becomes implicit FolderContext
```

A pending external-open request stores only the information needed to bridge Rust application startup/window creation to the existing Open prepare/commit lifecycle. It does not create a second file read, session model, or renderer lifecycle.

Destroyed windows and stale pending requests are discarded safely; a target already claimed by another window at commit time resolves through the normal existing-owner rule.

## 9. Native menus and commands

Use Tauri core native Menu APIs from Rust.

Shared semantic product commands include:

- New Document;
- New Window;
- Open File;
- Open Folder;
- Open Recent;
- Save / Save As;
- Export HTML;
- Export PDF / Print;
- Close Window;
- Settings;
- Find / Replace;
- Toggle Sidebar / Files / Outline / Source Mode;
- Quit.

Standard platform edit commands may use native predefined menu items where appropriate.

Product menu events are routed as narrow semantic events to the relevant focused editor window. Titlebar actions, keyboard shortcuts, and native menu actions ultimately call the same existing renderer handlers/controllers.

## 10. App-wide Quit

R8 needs coordinated multi-window quit without duplicating the document dirty-guard algorithm.

A small app-level quit coordinator runs an approval phase first:

```text
Quit requested
→ each editor window asks its existing DocumentLifecycleController for close approval
→ Save/Discard/Cancel semantics remain the existing dirty guard
→ no window is destroyed during approval phase
→ any Cancel aborts whole app quit
→ all approve → application exits
```

Window destruction remains authoritative cleanup for Rust `WindowState` and path ownership.

## 11. Reveal in file manager

Use official `tauri-plugin-opener` from Rust for Finder / Explorer reveal.

Renderer commands stay task-oriented:

```text
reveal_active_document()
reveal_folder_entry(entry_id)
```

Rust resolves the real canonical path from `FileSession` or `FolderContext + entry_id` and invokes the native reveal operation.

## 12. Word count

Word count is renderer/editor-derived presentation state, not Rust document state.

Implement one pure metrics seam over the current logical Markdown text. WYSIWYG and Source Mode query the same logical document content through the existing editor/document boundary and therefore produce the same result.

No second Markdown store is introduced.

## 13. Export and print

### 13.1 HTML

HTML export is derived output:

```text
current logical Markdown
→ existing Markdown schema/parser
→ ephemeral neutral export document
→ sanitized/controlled HTML
→ Rust native Save dialog
→ atomic .html write
```

Export never updates `FileSession`, dirty state, source Markdown, or document identity.

### 13.2 Print and PDF

Use a neutral print presentation and the standard webview print path.

`Print…` opens the operating-system print UI.

For R8 v1, `Export as PDF…` uses the system print-to-PDF capability from the same neutral print surface. This keeps PDF behavior on the supported public webview/OS path and avoids adding a second browser/PDF rendering engine.

## 14. File associations and packaging

Use Tauri bundle file associations for:

- `.md`;
- `.markdown`.

The packaged app advertises support for these document types without taking generic `.txt` ownership.

File association routing feeds the OS-open coordinator described above.

## 15. Approved R8 production dependencies

R8 may add these official Rust-side Tauri plugins:

- `tauri-plugin-store`;
- `tauri-plugin-single-instance`;
- `tauri-plugin-opener`;
- `tauri-plugin-window-state`.

Basic file create/rename operations use Rust standard filesystem APIs within the existing narrow command/core architecture. System Trash / Recycle Bin integration may use one focused, maintained Rust crate if no suitable official Tauri API exists; the dependency must remain Rust-side and task-specific.

No new renderer runtime dependency is required by this RFC.

## 16. Failure and concurrency rules

Architecture acceptance must explicitly cover:

- corrupt/missing preference store;
- configured Workspace missing or inaccessible at next launch;
- concurrent preference updates from multiple windows;
- stale sidebar resize persistence;
- Recent target missing/renamed externally;
- Recent open racing another window claiming the same path;
- OS-open arriving before renderer readiness;
- OS-open arriving while a target is being opened elsewhere;
- target window destroyed during pending external-open work;
- create/rename/trash racing external filesystem changes;
- active-file rename preserving owner identity;
- folder rename containing active descendant documents;
- trash of active dirty document;
- app Quit with multiple dirty windows and a later Cancel;
- export save failure leaving source state untouched;
- window geometry invalid after monitor/layout changes.

Existing file-safety lock ordering and fail-closed behavior remain binding.

## 17. Acceptance and test matrix

### Rust unit/integration

- workspace resolver/default/fallback;
- preference validation and store serialization;
- Recent MRU/canonical dedupe;
- file create/folder create/rename/trash identity behavior;
- active-owner rename updates;
- external-open routing and stale-request cleanup;
- app-wide quit coordinator state machine;
- export write failure isolation.

### Renderer Vitest

- preference projection and cross-window event handling;
- sidebar width/view/current-state behavior;
- Workspace setting restart-required presentation;
- word count consistency across editor modes;
- native-menu semantic event routing to existing handlers;
- Files sidebar create/rename/trash presentation and refresh behavior.

### Desktop E2E

- Sidebar resize and remembered seed;
- Settings live theme/text/word-count sync;
- create Markdown file / folder / rename;
- Open Recent lifecycle reuse;
- native menu actions;
- reveal in Finder/Explorer;
- HTML export;
- Print/PDF system flow entry;
- multi-window dirty Quit approval/cancel.

### Packaged real-app acceptance — macOS and Windows

- clean launch with no visual bootstrap flash;
- configured Workspace applies after restart;
- file associations install correctly;
- double-click Markdown cold start;
- double-click Markdown while app is running;
- already-owned OS-open focuses owner;
- system Trash / Recycle Bin behavior;
- native menus and shortcuts;
- Finder / Explorer reveal;
- window geometry restore across normal relaunch;
- PDF/Print OS flow.

## 18. Implementation slices after Architecture PASS

Recommended sequence:

1. **R8A — Preferences + Workspace bootstrap**
   - store authority;
   - configurable next-launch Workspace;
   - shared resolver;
   - hidden bootstrap;
   - sidebar persistence/resize;
   - runtime themes/text size/word count.

2. **R8B — Lightweight Files management + Recent + Reveal**
   - create Markdown/folder;
   - rename;
   - system Trash/Recycle Bin;
   - Recent files;
   - Finder/Explorer reveal.

3. **R8C — Native menus + single instance + OS-open**
   - native menu IA;
   - file associations;
   - external-open coordinator;
   - app-wide Quit.

4. **R8D — Export / Print**
   - neutral HTML export;
   - neutral Print/PDF system flow.

5. **R8E — Packaging / Integration / Acceptance Gate**
   - window-state persistence;
   - packaged macOS/Windows verification;
   - full cross-PR user-flow integration and adversarial acceptance.

No implementation slice begins until this Architecture / Technical Design Gate is explicitly approved.
