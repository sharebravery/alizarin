# Alizarin R8 — Architecture / Technical Design

Status: **PROPOSED — awaiting Architecture / Technical Design review**

This RFC translates the approved R8 Product / UIUX baseline into one minimal technical model. R8 keeps the existing document/file-safety architecture and adds application preferences, Default Workspace routing, lightweight Files management, recent files, native integration, export/print, and startup coordination.

The central R8 simplification is:

> All editor windows use the same state, editor stack and lifecycle. The only difference is how their initial `FolderContext` is chosen when the window is born.

There is no second Workspace document model and no persistent external-window type.

## 1. Existing authorities remain binding

R8 preserves the current authority split:

1. active editor engine — current Markdown/selection/history/composition;
2. renderer `DocumentLifecycleController` — session/display projection, dirty/edit revision, transition presentation;
3. Rust — canonical file identity, `FileSession`, ownership, baseline/envelope, pending identity operations and privileged filesystem work.

Existing structures remain the basis:

```text
Documents
├── windows: label -> WindowState
├── path_owners: canonical file -> owner window label
└── pending_ops

WindowState
├── epoch
├── active: Option<FileSession>
└── folder: Option<FolderContext>
```

`path_owners` remains the only canonical-file → editing-window ownership map.

No full Markdown is added to Rust, Zustand, preferences or recent-file state.

Renderer → Rust privileged calls continue to go through typed `src/platform/` seams.

## 2. Unified window model

### 2.1 No `WindowKind`

R8 does not add `WorkspaceWindow`, `ExternalFileWindow`, `WindowKind`, separate controllers, or separate lifecycle implementations.

The reserved Tauri label `main` is only the application anchor used for Default Workspace routing and presentation. Dynamic windows continue to use `editor-*` labels.

After bootstrap, every visible editor window behaves through the same:

- `WindowState`;
- `DocumentLifecycleController`;
- `FileSession`;
- Files/Outline sidebar implementation;
- editor stack;
- save/open/dirty/conflict lifecycle;
- filesystem-management commands.

A window is not reclassified when its active document later changes path through Save As, rename, move, or sidebar navigation.

### 2.2 The only birth-time difference

Normal application launch:

```text
main
├── active = writable Untitled / normal main lifecycle state
└── folder = Default Workspace FolderContext
```

A new secondary window created for a concrete Markdown file:

```text
editor-N
├── active = target FileSession after normal Open commit
└── folder = target file's canonical parent FolderContext
```

The secondary window is created hidden, receives its parent `FolderContext`, runs the existing Open prepare/replace/commit lifecycle, and is shown only when ready. If target preparation fails, the hidden secondary window is destroyed rather than exposing a blank secondary window.

Visible `editor-*` windows therefore originate from a concrete Markdown file; Alizarin does not expose a generic blank `New Window` command.

### 2.3 Sidebar identity

Both `main` and `editor-*` use the same Files/Outline sidebar.

- `main` Files root is the effective Default Workspace root.
- `editor-*` Files root is the parent directory captured when that window was created.

This is Typora-style directory context: opening a file externally gives that document window a sidebar for the file's containing directory.

Window role is not communicated through a second theme/background color. `main` may use one restrained Workspace/Home root marker in the sidebar/titlebar; secondary windows use the ordinary folder identity. Theme remains Pure/Paper/Dark/Pompon in both.

## 3. Default Workspace runtime

### 3.1 Effective root

R8 factors the existing `Documents/Alizarin` resolver out of quiet materialization into one Rust Workspace resolver.

At process startup Rust resolves one canonical **effective Workspace root**. It is used by:

- `main` bootstrap;
- quiet materialization;
- normal Open routing;
- OS/file-association routing;
- recreation of `main` after it has been closed.

This root is application routing state only; it is not document content/session authority.

A minimal application-wide shape is sufficient:

```text
WorkspaceRuntime
└── effective_root: CanonicalPath
```

### 3.2 Configurable Workspace Folder

Settings includes `Workspace Folder → Change…` using a native folder picker.

```text
choose existing directory
→ validate/canonicalize
→ persist as next-launch Workspace preference
→ current effective_root and all current windows remain unchanged
→ next full launch resolves the new effective_root
```

There is no migration, copy, merge, scan or conversion step.

If the configured directory is unavailable on the next launch, Alizarin uses the default Workspace and shows a single dismissible notice in the main window. Alizarin tries the system Documents/Alizarin directory first. If that directory cannot be resolved or created, it tries Alizarin in the user’s home directory.

The persisted next-launch path and the current process `effective_root` are deliberately separate so changing Settings cannot silently reroute an already-running app.

## 4. One open-routing seam

R8 separates **window selection** from the existing **document Open lifecycle**.

A small Rust routing seam chooses the destination window; after that, the target is opened by the existing prepare/replace/commit lifecycle. It never becomes a second file reader or session authority.

### 4.1 Ownership always wins

For every route that targets a canonical file:

```text
target already in path_owners
→ focus existing owner
→ do not create a second editing authority
```

This check has higher priority than Workspace membership.

### 4.2 Sidebar navigation

A normal Files-row click is local navigation:

```text
current window FolderContext + Rust-issued entry id
→ existing current-window Open lifecycle
→ FolderContext unchanged
```

This rule is identical in `main` and `editor-*`.

Therefore a secondary window can browse and switch among Markdown files in the directory shown by its sidebar without creating additional windows.

### 4.3 Explicit `Open in New Window`

For a Files-row `Open in New Window`:

```text
resolve canonical target
→ owner exists? focus owner
→ otherwise create hidden editor-N
→ initial FolderContext = target canonical parent
→ run existing Open lifecycle
→ show ready window
```

If the file is already the active/owned file in another window, R8 does not transfer ownership merely to satisfy `Open in New Window`.

### 4.4 App-level Open File / Open Recent / OS-open

For a normal app-level target:

```text
resolve canonical target
→ owner exists? focus owner
→ target belongs to effective Workspace?
   yes → ensure/focus main and open there
   no  → create editor-N with target parent FolderContext and open there
```

Workspace membership is computed from canonical identities under the canonical effective root; renderer path strings do not decide it.

This means a Finder/Explorer double-click of a file inside the Default Workspace routes to `main`. A double-click of an unowned file outside the Workspace creates a secondary document window whose Files sidebar shows that file's directory.

`Open Recent` uses the same routing seam after resolving its opaque recent id.

### 4.5 New Document

`New Document` always targets `main`:

```text
main exists → focus main → existing dirty guard/new-document lifecycle
main absent → recreate main with effective Workspace FolderContext → new document lifecycle
```

There is no secondary Untitled-window lifecycle.

### 4.6 Generic New Window / Open Folder

R8 removes the generic user-facing `New Window` command.

The simplified R8 directory model also does not require a generic `Open Folder` command: FolderContext is established at window birth from either the Default Workspace root or a concrete file's parent directory. Arbitrary directories are entered by opening a Markdown file in them.

This keeps `FolderContext` stable as navigation context rather than turning it into a second project/workspace state machine.

## 5. Startup and OS integration

### 5.1 Normal launch

```text
resolve preferences + effective Workspace
→ create main hidden
→ establish Workspace FolderContext
→ restore supported main geometry
→ renderer/editor ready
→ show
→ focus editor
```

No splash or loading animation is introduced.

### 5.2 Cold OS-open

Cold file-association launch does not first show an Untitled Workspace window.

- target inside effective Workspace → bootstrap `main` directly around that target;
- target outside effective Workspace → bootstrap only an `editor-*` window around that target;
- target already becoming owned through a concurrent route → converge on that owner.

### 5.3 Running-app OS-open

Use official single-instance/file-open integration and feed requests into one small pending `ExternalOpenCoordinator`.

It stores only pending routing requests needed to bridge Tauri app events to renderer readiness. It does not own documents.

Sources remain:

- Windows cold-start arguments;
- Windows already-running single-instance callback arguments;
- macOS `RunEvent::Opened` file URLs.

Only local `.md` / `.markdown` targets enter Markdown routing.

## 6. Preferences and sidebar state

Rust owns application-wide persisted preferences using official `tauri-plugin-store`.

```text
PreferencesV1
├── theme: Pure | Paper | Dark | Pompon
├── editor_text_size: 13..24
├── show_word_count: bool
├── remember_sidebar_state: bool
├── sidebar_seed
│   ├── open
│   ├── preferred_width: 200..360
│   └── view: Files | Outline
└── workspace_folder: next-launch configured directory
```

Renderer windows receive typed projections only.

Theme, text size and word count live-sync to all open windows through a narrow `preferences-changed` event.

Current sidebar state remains per-window Zustand state. Because all windows use the same sidebar shell, the same remembered seed can initialize future windows; R8 does not need separate Workspace/external sidebar preference models.

Resize behavior remains:

- default 232px;
- min 200px;
- max 360px;
- responsive effective clamp never overwrites preferred width;
- persist preferred width on pointer-up rather than every pointer move.

## 7. Lightweight Files management

The Files sidebar is a lightweight filesystem organizer for the current window's `FolderContext`, regardless of whether the window is `main` or `editor-*`.

Supported R8 actions:

- New Markdown File;
- New Folder;
- Rename;
- drag-to-move within the current FolderContext;
- Move to system Trash / Recycle Bin;
- Show in Finder / File Explorer;
- Open;
- Open in New Window.

Renderer tree entries remain Rust-issued relative IDs. Rust re-resolves source and destination against the current FolderContext at operation time.

### 7.1 Shared move core

Rename and drag-to-move should converge on one Rust path-mutation core:

```text
source entry id + destination parent/root + requested basename
→ re-resolve/canonicalize under FolderContext
→ serialize relevant source/destination identities
→ validate no overwrite / no self-descendant move
→ filesystem rename/move
→ update affected active single-file ownership identity when applicable
→ typed result
→ refresh affected tree branches
```

The renderer never submits an authoritative absolute path.

For v1, if a folder rename/move/trash would affect one or more active descendant `FileSession`s, reject the folder operation instead of implementing a multi-document identity transaction. A directly active single Markdown file may be renamed/moved after the operation safely updates its `FileSession.canonical_path` and `path_owners` under the existing file-safety lock order.

Filesystem success followed by an unexpected in-memory identity revalidation failure is fail-closed and must surface as an explicit consistency error; implementation must not invent an unverified filesystem rollback.

### 7.2 Trash

Use native system Trash / Recycle Bin semantics, not permanent deletion.

An owned active file first goes through the existing dirty/close approval flow. Folder trash containing active descendant sessions is rejected in v1.

### 7.3 Create

`New Markdown File` uses no-clobber semantics and then opens through the existing Open lifecycle if the UI requests it.

`New Folder` creates beneath the selected/current FolderContext location and refreshes the affected branch.

## 8. Recent files

Recent files are separate Rust-owned persistent metadata, not part of `Documents`.

```text
RecentFile
├── id: opaque renderer-facing id
├── canonical_path: Rust-only
└── display_name
```

Rules:

- max 10 MRU;
- canonical dedupe;
- successful named Open/Save/Save As/quiet materialization update the list;
- Untitled/folders excluded;
- Clear Recent clears only history metadata.

`open_recent(id)` resolves the target in Rust, then calls the same open-routing seam in §4. Failed/missing targets leave current document/window context untouched.

## 9. Application state and lock domains

R8 keeps application domains separate:

```text
AppState
├── next_editor_index
├── documents: Mutex<Documents>
├── path_lanes: PathLanes
├── workspace_runtime: WorkspaceRuntime
├── preferences: PreferencesState
├── recent_files: RecentFiles
└── external_open: ExternalOpenCoordinator
```

Exact lock wrappers may follow existing conventions, but authority boundaries are fixed.

Rules:

- never hold `Documents` while waiting on dialogs, filesystem I/O or preference-store I/O;
- existing File Safety lock ordering remains binding;
- preferences/recent/workspace runtime never store Markdown;
- `WorkspaceRuntime` is routing configuration only;
- file mutation reuses `PathLanes` rather than adding an unrelated global filesystem mutex.

## 10. Native menus and semantic commands

Use Tauri native Menu APIs.

R8 menu commands include:

- New Document;
- Open File;
- Open Recent;
- Save / Save As;
- Export HTML;
- Export PDF / Print;
- Close Window;
- Settings;
- Find / Replace;
- Toggle Sidebar / Files / Outline / Source Mode;
- Quit.

The generic `New Window` and `Open Folder` items are removed from the R8 command model.

`Open in New Window` remains a Files-row/context action.

Product commands are narrow semantic events routed to the relevant renderer handler/controller; menu/titlebar/shortcut paths do not duplicate Save/Open implementations.

## 11. App-wide Quit

A small app-level Quit coordinator performs approval before destruction:

```text
Quit
→ ask every visible editor window's existing DocumentLifecycleController for close approval
→ Save/Discard/Cancel use existing dirty semantics
→ destroy none during approval phase
→ any Cancel aborts whole Quit
→ all approve → app exits
```

Previously approved Discard choices are not destructive until the final app exit, so a later Cancel cannot silently lose another window's dirty document.

## 12. Reveal, word count, export and print

### Reveal

Use official `tauri-plugin-opener` from Rust. Rust derives real paths from `FileSession` or `FolderContext + entry id`.

### Word count

Renderer-only presentation derived from the current logical Markdown seam. WYSIWYG and Source query the same logical document. No Rust document state is added.

### HTML export

```text
current logical Markdown
→ existing Markdown parser/schema
→ ephemeral neutral export representation
→ derived HTML
→ native Save
→ atomic .html write
```

Derived output never mutates source identity/dirty state.

### Print / PDF

Use the neutral print surface and standard system print path. R8 `Export as PDF…` uses system print-to-PDF rather than introducing a second browser/PDF engine.

## 13. Window geometry

Use official `tauri-plugin-window-state` for supported geometry restoration without document/session restoration.

Persist only position, size and maximized state. Do not persist visibility/fullscreen/document identity/window count.

Normal launch recreates only the Workspace anchor. Secondary editor windows are created only in response to concrete file-open actions, never because an old dynamic label existed in stored geometry.

## 14. File associations and dependencies

Bundle file associations:

- `.md`;
- `.markdown`.

Approved official Rust-side Tauri plugins:

- `tauri-plugin-store`;
- `tauri-plugin-single-instance`;
- `tauri-plugin-opener`;
- `tauri-plugin-window-state`.

Basic create/rename/move uses Rust filesystem APIs within the existing command/core boundary. System Trash may use one focused maintained Rust crate if no suitable official Tauri API exists.

No new renderer runtime dependency is required by this RFC. Internal sidebar drag may start with standard browser drag/pointer behavior; any DnD library requires evidence from real WKWebView/WebView2 behavior before addition.

## 15. Failure and concurrency rules

Architecture acceptance must cover at least:

- corrupt/missing preferences;
- configured next-launch Workspace unavailable;
- current effective Workspace remaining stable after Settings change until restart;
- concurrent preference updates;
- Recent target missing/renamed;
- ownership race before Open commit;
- workspace-member OS-open routing to `main`;
- external OS-open routing to `editor-*`;
- cold external OS-open showing no blank Workspace window;
- `main` absent and later recreated for New Document/workspace target;
- secondary window Open preparation failure destroys the hidden window;
- sidebar navigation staying in the current secondary window;
- Rename/drag sharing safe source/destination serialization;
- active-file rename/move identity update;
- folder mutation with active descendants rejected;
- filesystem move succeeds but identity revalidation unexpectedly fails;
- trash of dirty active file;
- app-wide Quit with multiple dirty windows and a later Cancel;
- export failure leaving source state untouched;
- invalid persisted geometry after monitor changes.

## 16. Test matrix

### Rust unit/integration

- workspace resolver and immutable per-process effective root;
- Workspace membership routing;
- normal/Open Recent/OS-open routing decision table;
- owner-first routing;
- hidden secondary bootstrap failure cleanup;
- preference validation/persistence;
- Recent MRU/canonical dedupe;
- create/rename/move/trash mutation core;
- active-file ownership update;
- active-descendant folder mutation rejection;
- external-open pending request cleanup;
- app-wide Quit coordinator;
- export write-failure isolation.

### Renderer tests

- preference projection/live sync;
- same Files/Outline shell in `main` and `editor-*`;
- Workspace root marker only on `main`;
- per-window sidebar state and remembered seed;
- sidebar click reuses current-window lifecycle;
- drag target presentation and refresh;
- word-count mode equivalence;
- native semantic command → existing handler mapping;
- neutral export rendering.

### Desktop E2E

- normal launch → main + Workspace FolderContext;
- Open File Workspace target → main;
- Open File external target → secondary + parent FolderContext;
- secondary sidebar switches sibling file in same window;
- Open in New Window creates secondary for a concrete file;
- no generic blank New Window;
- New Document from secondary routes to main;
- create/rename/drag/trash filesystem actions;
- Open Recent routing;
- native menus;
- reveal;
- HTML export;
- Print/PDF system-flow entry;
- multi-window dirty Quit.

### Packaged real-app acceptance — macOS and Windows

- no startup theme/Untitled routing flash;
- configured Workspace applies only after restart;
- file association installation;
- Workspace file OS double-click → main;
- external file OS double-click → secondary with parent directory sidebar;
- owner target → focus existing owner;
- cold external double-click → no extra Workspace window;
- real pointer drag/drop in WKWebView/WebView2;
- Trash / Recycle Bin;
- native menu shortcuts;
- Finder / Explorer reveal;
- geometry restoration without session/window restoration;
- Print/PDF dialogs and output.

## 17. Implementation slices after Architecture PASS

1. **R8A — Preferences + Workspace runtime + unified bootstrap**
   - store authority;
   - effective/next-launch Workspace separation;
   - main/secondary FolderContext birth rules;
   - hidden bootstrap;
   - sidebar persistence/resize;
   - themes/text size/word count.

2. **R8B — Files management + Recent + Reveal**
   - create Markdown/folder;
   - shared rename/move core;
   - drag-to-move;
   - system Trash;
   - Recent;
   - Finder/Explorer reveal.

3. **R8C — Unified Open routing + native menus + OS integration**
   - owner-first router;
   - Workspace membership routing;
   - Open in New Window;
   - file associations/single instance/OS-open;
   - native menu command routing;
   - app-wide Quit.

4. **R8D — Export / Print**
   - neutral HTML export;
   - neutral Print/PDF system flow.

5. **R8E — Packaging / Integration / Acceptance Gate**
   - window-state integration;
   - packaged macOS/Windows verification;
   - full cross-PR user-flow and adversarial acceptance.

No production implementation slice begins until the Architecture / Technical Design Gate is explicitly approved.
