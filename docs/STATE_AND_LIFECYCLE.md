# Alizarin — State and Document Lifecycle Model

Status: **Binding for the Tauri rewrite**

This document defines the only lifecycle model for the rewrite. Keep the implementation linear: one controller in the renderer, one editor boundary, one document/file authority in Rust, and one pending-operation model for identity transitions.

## 1. Invariants

1. Each editor window has exactly one active logical document.
2. One canonical file has at most one active Alizarin editing authority.
3. In WYSIWYG mode, Crepe supplies the editing UI while its underlying Milkdown/ProseMirror state owns document, selection, history and IME composition.
4. In Source Mode later, CodeMirror owns Source Mode text, selection and history while that mode is active.
5. Crepe/Milkdown/CodeMirror are hidden behind `DocumentPort`; lifecycle/file code never depends on their internals.
6. Zustand never stores a second full Markdown copy.
7. Rust owns file identity, canonical paths, disk baselines, path ownership, pending identity operations, folder roots and conflict decisions.
8. Only one document-identity transition runs per window at a time.
9. Identity transitions wait for already-started writes and block new public Save operations until complete.
10. Async work commits only when caller window, epoch, op id, kind and phase are still current.
11. Dirty content is never discarded without Save / Discard / Cancel.
12. Normal Save targets a Rust-issued `session_id`, never a renderer-selected writable path.
13. No global state lock is held across long dialog/filesystem awaits.

## 2. State authority

| State | Authority |
|---|---|
| WYSIWYG document / selection / history / composition | ProseMirror via Crepe/Milkdown |
| WYSIWYG interaction components | Crepe, configured by Alizarin |
| Source Mode text / selection / history | CodeMirror while active |
| Active editor mode | DocumentLifecycleController |
| Dirty / edit revision / save/transition presentation | Renderer lifecycle state |
| Active FileSession / canonical path / disk baseline | Rust `WindowState.active` |
| Canonical-path owner | Rust `Documents.path_owners` |
| Pending identity operation | Rust `Documents.pending_ops` |
| Folder root | Rust `WindowState.folder` |
| Sidebar UI state | Zustand |
| App preferences | one application-level preferences authority |

Crepe does not become a fourth application state authority. It is the WYSIWYG implementation layer over Milkdown/ProseMirror.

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

- every real user content edit increments `editRevision` and sets dirty;
- selection/focus-only changes do not mark dirty;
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
type Unsubscribe = () => void

interface DocumentPort {
  getMarkdown(): string
  replaceMarkdown(markdown: string): EditorResult
  setEditable(editable: boolean): EditorResult
  getMode(): 'wysiwyg' | 'source'
  onUserEdit(listener: () => void): Unsubscribe
}
```

File/lifecycle code never imports Crepe/Milkdown/ProseMirror/CodeMirror internals.

### R2 WYSIWYG adapter

The R2 implementation uses Crepe behind this interface:

- `getMarkdown()` reads the live Crepe document;
- `replaceMarkdown()` performs a full document replacement through the underlying Milkdown editor action; it does not recreate the Crepe instance;
- `setEditable(false)` uses Crepe readonly behavior so the actual editor cannot accept input;
- `getMode()` returns `'wysiwyg'` in R2;
- `onUserEdit()` is backed by content-update notifications and emits no Markdown payload to lifecycle state.

Programmatic replacement must not look like a user edit:

```text
set programmatic-replace suppression
→ perform replacement
→ finally clear suppression
```

The suppression flag lives inside the editor adapter, not Zustand. It must be restored even if replacement throws/fails. Editor-unavailable/destroyed is an explicit failure state. Unmount destroys the Crepe instance and subscriptions.

Crepe feature components may produce UI interactions, but every document change still resolves through the same ProseMirror document authority and user-edit notification path.

### R7 Source adapter

Source Mode later implements the same `DocumentPort` contract with CodeMirror 6. Exactly one adapter is active as document authority at a time. Crepe's optional CodeMirror feature for fenced code blocks is unrelated to Source Mode.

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
