# Alizarin — State and Document Lifecycle Model

Status: **Binding for the Tauri rewrite**

This document defines the only lifecycle model for the rewrite. Keep the implementation linear: one controller in the renderer, one document/file authority in Rust, and one pending-operation model for identity transitions.

## 1. Invariants

1. Each editor window has exactly one active logical document.
2. One canonical file has at most one active Alizarin editing authority.
3. ProseMirror/Milkdown owns WYSIWYG document, selection, history and IME composition.
4. CodeMirror owns Source Mode editing state while Source Mode is active.
5. Zustand never stores a second full Markdown copy.
6. Rust owns file identity, canonical paths, disk baselines, path ownership, pending identity operations, folder roots and conflict decisions.
7. Only one document-identity transition runs per window at a time.
8. Identity transitions wait for already-started writes and block new public Save operations until complete.
9. Async work commits only when caller window, epoch, op id, kind and phase are still current.
10. Dirty content is never discarded without Save / Discard / Cancel.
11. Normal Save targets a Rust-issued `session_id`, never a renderer-selected writable path.
12. No global state lock is held across long dialog/filesystem awaits.

## 2. State authority

| State | Authority |
|---|---|
| WYSIWYG document / selection / history / composition | ProseMirror/Milkdown |
| Source Mode text / selection / history | CodeMirror while active |
| Active editor mode | DocumentLifecycleController |
| Dirty / edit revision / save/transition presentation | Renderer lifecycle state |
| Active FileSession / canonical path / disk baseline | Rust `WindowState.active` |
| Canonical-path owner | Rust `Documents.path_owners` |
| Pending identity operation | Rust `Documents.pending_ops` |
| Folder root | Rust `WindowState.folder` |
| Sidebar UI state | Zustand |
| App preferences | one application-level preferences authority |

## 3. Renderer lifecycle state

```ts
type DocumentLifecycleState = {
  sessionId: string | null
  displayPath: string | null
  dirty: boolean
  editRevision: number
  saveState: 'idle' | 'saving' | 'conflict' | 'error'
  transitionState: 'idle' | 'new' | 'opening' | 'switching' | 'save-as'
}
```

Rules:

- every user edit increments `editRevision` and sets dirty;
- Save captures `editRevisionAtStart`;
- Save success clears dirty only when current revision still equals the captured revision;
- canceled/failed Save never resets revision;
- stale results never mutate a newer document descriptor;
- full Markdown never enters this state object.

## 4. DocumentLifecycleController

All New / Open / Sidebar Switch / Save / Save As commands route through one controller.

There are only two lanes:

- **write lane** — serializes Save work started by this window;
- **identity lane** — New/Open/Switch/Save As are mutually exclusive.

Identity transition rules:

1. wait for already-started writes;
2. block new public Save commands;
3. run dirty guard where required;
4. perform exactly one identity transition;
5. restore editor availability/state in `finally`;
6. release the identity lane.

Dirty guard:

```text
Save / Discard / Cancel
```

- Save: save current document; proceed only when successful and actually clean. If newer edits keep it dirty, evaluate the guard again.
- Discard: continue transition.
- Cancel: leave editor and Rust identity unchanged.

## 5. DocumentPort

```ts
type EditorResult = { ok: true } | { ok: false; message: string }

interface DocumentPort {
  getMarkdown(): string
  replaceMarkdown(markdown: string): EditorResult
  setEditable(editable: boolean): EditorResult
  getMode(): 'wysiwyg' | 'source'
}
```

File/lifecycle code never imports Milkdown/CodeMirror internals.

Programmatic replacement uses `try/finally` dirty suppression. Editor-unavailable is an explicit error. Dangerous identity windows lock actual editor input.

## 6. Rust document state

```rust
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

struct PendingDocumentOp {
    id: Uuid,
    window: WindowLabel,
    epoch: u64,
    canonical_path: PathBuf,
    kind: DocumentOpKind,
    phase: DocumentOpPhase,
}
```

Important:

- the active FileSession is stored only inside its owning `WindowState`;
- there is no separate global FileSession registry;
- `path_owners` is the only reverse lookup from path to owner window;
- `PendingDocumentOp` replaces separate reservation/candidate/token concepts.

Privileged commands derive caller identity from the invoking Tauri `WebviewWindow`.

## 7. Epoch and PendingDocumentOp

Each window has a monotonic `epoch`.

Identity-changing async work captures the current epoch when the pending op is created. Before commit, Rust validates:

```text
window still exists
+ current epoch matches
+ op id exists
+ op.window == caller
+ expected kind
+ expected phase
```

If validation fails, return `superseded` and clean only that op's own state.

`PendingDocumentOp` also reserves its canonical path while active. Another operation that needs the same target sees `busy` or `already-open` as appropriate.

## 8. Normal Save

```text
Cmd+S
→ controller write lane
→ DocumentPort.getMarkdown()
→ capture editRevision
→ save(sessionId, markdown)
→ Rust derives caller window
→ caller WindowState.active exists and id == sessionId?
→ canonical PathLane
→ disk snapshot vs active FileSession baseline
   conflict → no write
→ encode TextEnvelope
→ atomic write
→ refresh WindowState.active.baseline
→ success
→ clear dirty only if revision unchanged
```

Save 2 compares against the baseline refreshed by Save 1, not against renderer metadata.

## 9. Save As

```text
enter identity lane
→ wait writes
→ get Markdown + revision
→ native Save dialog
→ canonicalize target
→ create PendingDocumentOp(kind=SaveAs)
→ target PathLane
→ safe write
→ revalidate caller + epoch + op
→ commit:
     release old path owner if any
     set WindowState.active = new FileSession
     set path_owners[target] = caller
     increment epoch
     remove pending op
→ return sessionId/display path
```

Cancel/failure before commit leaves the old active document/session unchanged.

## 10. New Document

```text
enter identity lane
→ wait writes
→ dirty guard
→ lock editor
→ capture rollback Markdown
→ replace editor with empty document
→ Rust clear active:
     remove old path_owners entry
     WindowState.active = None
     increment epoch
→ success: renderer descriptor = Untitled clean
→ Rust failure: rollback previous Markdown
→ finally unlock editor
```

Do not create a pending op for New unless implementation proves it necessary; New has no target filesystem path.

## 11. Open File / Sidebar Switch

Use one two-phase flow:

```text
enter identity lane
→ wait writes
→ dirty guard
→ lock editor before dialog/read
→ Rust prepare target
   choose/validate target
   canonicalize
   current path owner?
      yes → focus owner + already-open
   create PendingDocumentOp(kind=Open/SidebarOpen)
   PathLane read + raw snapshot
   return prepared markdown + opId
→ renderer captures previous Markdown
→ replaceMarkdown(candidate)
→ replacement failed? abort op
→ Rust commit(opId)
   revalidate caller + epoch + kind + phase
   release old owner
   attach new FileSession to WindowState.active
   set path_owners[target]
   increment epoch
   remove op
→ commit failed? rollback previous Markdown
→ success: renderer descriptor = new session
→ finally unlock editor
```

Sidebar switching changes only how the target is resolved. It does not get its own lifecycle implementation.

## 12. Window close and OS open

Dirty close reuses Save / Discard / Cancel. Do not invent a second dirty policy.

When a window is destroyed:

- remove its active `path_owners` entry;
- remove its WindowState;
- pending filesystem work may finish cleanup but cannot attach a session to the destroyed window;
- unrelated windows are untouched.

OS-originated file opens converge on the same prepare/load/commit rules.

## 13. Rust concurrency rules

- never keep global state locked across dialog or filesystem awaits;
- `PathLanes` serialize operations only by canonical path;
- different paths may proceed concurrently;
- every commit revalidates epoch/op after async work;
- pending-op cleanup is idempotent;
- do not create service/coordinator layers that merely wrap the same `Documents` maps.

## 14. Disk baseline and typed outcomes

Conflict detection fingerprints raw disk bytes.

`TextEnvelope` records BOM presence, line-ending policy and final-newline presence. Existing files preserve approved envelope characteristics. New files default to UTF-8 without BOM and LF.

Typed outcomes stay explicit:

- `canceled`
- `already-open`
- `busy`
- `superseded`
- `conflict`
- `read-failed`
- `write-failed`
- `invalid-session`

Do not collapse distinct lifecycle meanings into a generic failure.