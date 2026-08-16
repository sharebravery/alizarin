# Alizarin — R6.5 Quiet Persistence

Status: **Binding Plan / Design Gate**

R6 is complete on macOS/WKWebView. Windows 11/WebView2 remains owner-deferred / not passed and is still a v1 release obligation.

R6.5 is inserted before R7 because quiet persistence changes document save/lifecycle behavior and must be stabilized before Source Mode adds a second editor representation.

## 1. Product goal

Alizarin should feel quiet:

> write first; file-management and save state stay out of the user's attention unless something actually needs action.

R6.5 does **not** implement the later full Workspace product mode. The current sidebar model remains: Files / Outline, collapsible as today.

The only lightweight workspace concept introduced here is a **default local destination for new documents that have no user-selected path**.

Existing files remain where they are. Opening an existing file never copies or moves it into the default workspace.

## 2. Frozen product rules

### Existing file

```text
Open existing .md/.markdown
→ keep original canonical path
→ later autosave uses the existing conflict-safe Normal Save path
→ never copy into default workspace
```

### New document

```text
Cmd/Ctrl+N
→ pristine Untitled stays memory-only
→ first real content edit
→ materialize as a real Markdown file in the default workspace
→ become a normal FileSession
→ later edits autosave in R6.5C
```

Creating a pristine New document must not create a file. Repeated New without editing must not produce `Untitled N.md` garbage.

### Default workspace location

For R6.5, Rust derives the default root from the supported Tauri path resolver:

```text
Document directory / Alizarin
```

Example on macOS:

```text
~/Documents/Alizarin
```

The directory is created lazily on first materialization.

R6.5 does **not** add `PreferencesState`, workspace switching, recent workspaces, a workspace settings UI, a `.alizarin-workspace` file, or a second folder authority. A later Workspace phase may replace the derived default root with a user preference without changing FileSession semantics.

### Browse folder remains separate

`FolderContext` remains only the Files sidebar browse context.

Materializing a new document into the default workspace must **not**:

- change `FolderContext`;
- automatically browse the default workspace;
- expand/open the sidebar;
- add workspace state to Zustand.

`FileSession` and `FolderContext` remain independent.

## 3. Authority model

The existing three authorities remain binding:

1. editor engine → live Markdown / selection / history / composition;
2. `DocumentLifecycleController` → session/display/dirty/revision/transition presentation;
3. Rust → canonical file identity / `FileSession` / baseline / envelope / path ownership / conflict decisions.

R6.5 must not create a fourth runtime source of truth.

The later Recovery Journal is a **durable fallback copy only**. It is never a normal document store, never a writable-path authority, never a conflict baseline, and never a Markdown mirror held in Rust application state.

## 4. R6.5 slices

- ✅ **R6.5A — Sidebar quiet correction**
- ▶ **R6.5B1 — Default workspace first-edit materialization**
- ○ **R6.5B2 — Recovery Journal substrate**
- ○ **R6.5C — Autosave scheduler + journal wiring**
- ○ **R6.5D — Quiet New/Open/Close lifecycle**
- ○ **R6.5E — Integration / adversarial / real-app acceptance**

Do not combine B1/B2/C/D into one PR.

---

# R6.5B1 — Default workspace first-edit materialization

## 5. Goal

The first real edit of a pristine Untitled document gives it a real safe Markdown file without showing a Save As dialog.

No autosave loop is added in B1. After materialization, later edits continue to use the current dirty/manual-save behavior until R6.5C.

## 6. Rust API

Add one named privileged command through the existing typed platform boundary:

```text
materialize_untitled(markdown)
```

Input:

```text
caller WebviewWindow identity
+ Markdown payload
```

The renderer must not provide:

- a workspace path;
- target filename;
- canonical path;
- baseline;
- envelope;
- window label override.

Rust derives all of those.

Conceptual result:

```ts
type MaterializeUntitledResult =
  | { kind: 'materialized'; sessionId: string; displayPath: string }
  | { kind: 'superseded' }
```

Operational failures remain typed (`write-failed` / `recovery-error` or equivalent existing stable error boundary); raw OS diagnostics never become product copy.

Do not add a generic renderer filesystem API.

## 7. Default-root and filename allocation

Rust resolves:

```text
app.path().document_dir()
→ join("Alizarin")
→ create_dir_all lazily
→ canonicalize existing root
```

Use the existing Tauri `Manager::path()` / `PathResolver` API. No new path dependency.

Filename allocation is deterministic:

```text
Untitled.md
Untitled 2.md
Untitled 3.md
...
```

Rules:

- allocation happens only in Rust;
- use filesystem no-clobber creation (`create_new`) so an existing user file is never overwritten;
- let the filesystem decide case/collision semantics; do not lowercase/uppercase paths;
- serialize Alizarin allocations in the canonical default-workspace parent using the existing parent-resolution lane concept;
- different windows may materialize concurrently but must never receive the same file;
- no timestamp/random filename in normal UX.

## 8. Materialization algorithm

Conceptual algorithm:

```text
short Documents lock
→ validate caller exists
→ require caller has no active FileSession
→ capture caller epoch
→ release Documents

resolve/create/canonicalize default workspace root
→ acquire canonical-parent resolution lane
→ choose first available Untitled N.md using create_new/no-clobber semantics
→ encode Markdown with TextEnvelope::new_default()
→ write all bytes + sync file
→ canonicalize created file
→ acquire final file PathLane

short Documents lock while final lane held
→ revalidate same caller epoch
→ require active FileSession is still None
→ require final canonical path not owned by another Alizarin window
→ create FileSession from exact created file baseline + default envelope
→ attach_session
→ increment window epoch
→ release Documents

return sessionId + displayPath
```

Safety rules:

- never hold `Documents` across filesystem I/O or lane waits;
- final file identity is canonical existing path;
- `path_owners` remains the only reverse ownership map;
- no new session registry;
- full Markdown is not stored in `Documents` / `WindowState` / `FileSession`;
- materialization never overwrites an existing file;
- if write or canonicalization fails after file creation, do not perform unconditional path-based deletion (a path may have been replaced externally); retain the orphan draft rather than risking deleting user files unless safe cleanup can be proven;
- if post-write caller/epoch revalidation is stale, return `superseded`; do **not** risk deleting a file that may already have become externally visible/modified. An orphan workspace draft is preferable to deleting user content.

Materialization is a direct identity commit because it does not replace editor content. It does not need the Open two-phase editor-replacement protocol.

## 9. Renderer lifecycle integration

First-edit materialization uses the **existing write queue** as a private persistence task. Do not add a third lifecycle queue/service/event bus.

On each real editor user edit, existing behavior still runs first:

```text
editRevision += 1
 dirty = true
```

Then, only when all are true:

```text
sessionId === null
transitionState === idle
not recovery-error
no materialization already in flight
```

schedule one materialization task.

When the queued materialization task actually begins:

```text
re-check session is still null
→ getMarkdown()
→ capture markdown + editRevisionAtStart
→ invoke materialize_untitled(markdown)
```

The editor remains editable during this background materialization. No modal, toast, spinner or focus change is added.

On success:

```text
sessionId = returned sessionId
displayPath = returned displayPath
saveState = idle

if current editRevision === editRevisionAtStart:
    dirty = false
else:
    dirty remains true
```

This revision rule is mandatory: edits typed while disk I/O is in flight must never be falsely marked saved.

On write failure:

- stay on the same Untitled logical document;
- keep dirty = true;
- do not clear editor content;
- do not open Save As automatically;
- expose only the existing compact error/warning presentation; no new modal UX in B1;
- explicit Save may still fall back to the existing Save As flow.

## 10. Serialization with existing lifecycle operations

No third queue is allowed.

Existing identity operations already make the editor readonly and drain the write queue before New/Open/Save As/Close proceeds. Therefore an already-enqueued materialization finishes before the identity operation evaluates dirty/session state.

Additional rule for public Save:

- if the current document has no session but a materialization task is in flight, wait for that materialization result and re-check lifecycle state before deciding to enter Save As;
- if materialization succeeded, Save uses the resulting normal FileSession;
- if materialization failed/stayed Untitled, existing Save As behavior remains.

Do not let Cmd/Ctrl+S race a first-edit materialization into two competing target identities.

## 11. B1 UI behavior

B1 adds no Workspace UI.

Expected visible behavior:

```text
New → Untitled
first typed content
→ shortly becomes Untitled.md in titlebar
→ no dialog / toast / sidebar movement
```

The existing dirty dot semantics remain for B1. Quiet removal of routine dirty/save UX belongs to R6.5C/D after autosave/recovery exists.

Existing external files are completely unchanged in B1.

## 12. B1 verification

Rust tests must cover at least:

- default root is derived under Documents/Alizarin and created lazily;
- pristine New does not create any file (renderer/lifecycle test);
- first materialization creates `Untitled.md` with exact logical Markdown;
- collision → `Untitled 2.md` without overwrite;
- case/collision behavior relies on create_new/filesystem, no string normalization;
- two windows cannot allocate the same target;
- caller with active FileSession returns superseded/no mutation;
- stale epoch after I/O returns superseded and does not attach a session;
- write failure leaves no attached FileSession/path owner;
- successful commit attaches exactly one FileSession + path owner and increments epoch;
- default TextEnvelope/baseline are correct;
- FolderContext is unchanged.

Renderer/lifecycle tests must cover:

- first real edit schedules exactly one materialization;
- selection/focus/programmatic replace do not materialize;
- multiple rapid edits while one materialization is in flight do not start parallel materializations;
- success with no newer edit clears dirty;
- success with a newer edit preserves dirty;
- failure keeps Untitled + dirty content;
- explicit Save waits/re-checks an in-flight materialization instead of racing Save As;
- New/Open/Save As/Close write-drain ordering still holds.

Targeted real-app acceptance:

```text
New
→ type real content
→ no native Save dialog
→ title becomes Untitled.md
→ verify ~/Documents/Alizarin/Untitled.md exists with content
→ continue typing during a deliberately slowed test materialization path
→ verify newer edit remains dirty and is not falsely marked saved
```

Use an E2E-only controllable seam for the slow-I/O race if needed; no production timers/delays.

---

# R6.5B2 — Recovery Journal substrate

## 13. Purpose

Recovery Journal exists so later R6.5C/D can close quietly even when the source file cannot currently be updated.

It is **not** the default workspace and is not normal document storage.

Private location:

```text
app.path().app_local_data_dir() / recovery
```

Use one versioned, atomically-replaced record per recovery id. JSON is sufficient for v1; no SQLite/database/new dependency.

A record may contain:

```text
version
recoveryId
sourceSessionId?      // diagnostic/provenance only
sourceDisplayPath?    // provenance only, never write authority
editRevision
markdown
updatedAt
```

Rust may receive Markdown for the duration of a checkpoint command and write it to disk, but must not keep full Markdown in managed application state.

B2 does not yet change Close/New/Open behavior and does not add recovery UI. Those enter only after the journal is wired and tested in R6.5C/D.

## 14. Journal invariants

- checkpoint writes are atomic replacement in the private journal directory;
- checkpoint ordering is serialized by the renderer persistence/write queue; no parallel last-writer race;
- journal path is Rust-derived; renderer never supplies an arbitrary write path;
- journal data never becomes `FileSession.baseline` or conflict authority;
- normal Open never reads from the journal;
- journal restoration never silently overwrites a source file;
- stale journal data is safer than deleting the only recoverable content;
- failure to clear a stale journal is not permission to delete user source content;
- no cloud/account/database is introduced.

---

# Later R6.5 slices — binding direction only

## 15. R6.5C Autosave

R6.5C will wire:

```text
real edit
→ serialized/debounced recovery checkpoint
→ conflict-safe Normal Save to real FileSession path
```

Existing external files use the existing R5C conflict-safe Normal Save algorithm unchanged. No force overwrite, watcher or polling.

Routine successful autosave is silent: no Saved toast/status.

## 16. R6.5D Quiet lifecycle

Only after recovery checkpoint + autosave are proven may normal New/Open/Close stop showing the routine Save / Discard / Cancel guard.

Before an operation can discard the current editor instance, the latest revision must be durably protected either by:

1. successful real-file persistence for that revision; or
2. successful Recovery Journal checkpoint for that revision.

If neither succeeds, fail closed and block the destructive transition/close.

External conflict/source-write failure may remain quiet if the latest editor content is safely checkpointed; the source file must never be overwritten through the conflict.

## 17. Out of R6.5

Do not add:

- full Workspace mode / light-point portal UX;
- workspace switching/recent workspaces/settings;
- multiple workspace roots;
- workspace metadata files;
- rename/move/delete file management;
- watcher/polling;
- Source Mode / CodeMirror / R7;
- themes/export/packaging/R8;
- new database;
- generic filesystem APIs;
- Markdown mirror in Zustand/React/Rust managed state;
- force overwrite;
- unrelated UI refactor.

## 18. Phase gate

R6.5E is high-risk Integration / Acceptance.

Individual B1/B2/C/D PR PASS does not equal R6.5 PASS. Final acceptance must exercise real macOS Tauri file persistence, native lifecycle behavior, crashes/recovery where feasible, external conflict preservation, multi-window ownership and rapid edit/close races.

Windows 11/WebView2 remains explicitly deferred/not passed unless separately executed; nothing in R6.5 may silently mark that release obligation complete.
