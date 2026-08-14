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
9. Identity transitions block admission of new public Save operations, wait for already-enqueued writes, and keep the actual editor readonly until the transition ends.
10. Async identity work commits only when caller window, epoch, op id, kind and phase are still current.
11. Dirty content is never discarded without Save / Discard / Cancel.
12. Normal Save targets a Rust-issued `session_id`, never a renderer-selected writable path.
13. No global document-state lock is held while waiting for a `PathLane`, native dialog, or filesystem I/O.
14. Open establishes its `FileSession` baseline directly from the `snapshot` returned by that same `read_markdown()` call. Open never re-reads the path with `DiskSnapshot::from_path()` to rebuild its baseline.
15. Normal Save performs its baseline comparison and atomic write while holding the canonical `PathLane`; a mismatch returns typed `conflict` and performs no write.
16. A successful write refreshes the Rust baseline from the exact bytes Alizarin wrote, never from renderer-supplied metadata.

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
| Pending identity operation + target reservation | Rust `Documents.pending_ops` |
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
- a queued Save captures `{ sessionId, markdown, editRevisionAtStart }` synchronously when that queued write actually begins, before its first `await`;
- Save success clears dirty only when current `sessionId` and current `editRevision` still equal the captured values;
- canceled/failed Save never resets revision;
- New/Open successful identity commits reset `editRevision` to `0` and `dirty` to false;
- Save As to a different canonical path is a new file identity and resets `editRevision` to `0` and `dirty` to false after Rust commit;
- Save As to the current canonical path is only a normal Save and does not create a new identity;
- stale results never mutate a newer document descriptor;
- full Markdown never enters this state object.

## 4. DocumentLifecycleController

All New / Open / Sidebar Switch / Save / Save As / guarded Close commands route through one controller.

There are only two renderer serialization lanes:

- **write lane** — serializes public normal Save work started by this window;
- **identity lane** — New/Open/Switch/Save As/guarded Close are mutually exclusive.

The controller also owns one `identityActive` admission flag. This is not a third lane or state authority; it only prevents a public Save from entering the write lane after an identity transition has taken control.

### Public Save

```text
public Save
→ identityActive?
   yes → busy / do not enqueue
   no  → enqueue on write lane
→ when this queued write starts:
     capture sessionId + Markdown + editRevision synchronously
     performSaveCore(...)
→ success clears dirty only if session/revision are unchanged
```

If `sessionId == null`, public Save routes to the public Save As identity flow instead of normal Save.

### Identity transition wrapper

```text
acquire identity lane
→ set identityActive = true
→ setEditable(false)
→ wait for the already-enqueued write lane tail
→ run dirty guard if this transition can discard/switch content
→ perform exactly one identity operation
→ finally setEditable(true)
→ finally set identityActive = false
→ release identity lane
```

Important:

- setting `identityActive` and making the editor readonly happen before the first await inside the identity operation;
- writes that were already queued before the identity transition took control are drained; new public Saves are rejected while `identityActive` is true;
- because the editor is readonly during the identity operation, dirty-guard Save cannot race with a new user edit;
- identity code must never re-enter the public Save or public Save As methods while it already owns the identity lane.

### Private core operations

The controller has private non-reentrant cores used only after the required lane/gate is already owned:

- `performSaveCore(...)` performs one normal Save and never enters the write lane itself;
- `performSaveAsCore(...)` performs one Save As and never enters the identity lane itself.

Dirty guard uses these private cores directly. This is required to prevent self-deadlock.

Dirty guard:

```text
Save / Discard / Cancel
```

- Save with an active `sessionId`: call private `performSaveCore()`; proceed only on success.
- Save with `sessionId == null`: call private `performSaveAsCore()` inside the already-owned identity lane; proceed only if Save As succeeds.
- Discard: continue transition.
- Cancel: leave editor content, renderer descriptor and Rust identity unchanged.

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

struct PendingFileCandidate {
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
    candidate: Option<PendingFileCandidate>,
}
```

Important:

- the active `FileSession` is stored only inside its owning `WindowState`;
- there is no separate global FileSession registry;
- `path_owners` is the only reverse lookup from path to active owner window;
- `PendingDocumentOp` is simultaneously the operation token, pending target reservation and candidate identity record;
- `candidate` contains only Rust-owned file facts (`DiskSnapshot` + `TextEnvelope`), never Markdown;
- Markdown stays in the editor/command payload, not in Rust application state.

Privileged commands derive caller identity from the invoking Tauri `WebviewWindow`.

R4 implements only `DocumentOpKind::Open` and `DocumentOpKind::SaveAs`. Sidebar and OS-originated opens later extend the same model; they do not create parallel pending-op types.

R4 phases are:

```text
Reserved
Prepared
Written
```

Terminal commit/abort removes the op instead of storing terminal phases.

Allowed transitions:

```text
Open:   Reserved → Prepared → commit/remove
                    ↘ abort/remove

SaveAs: Reserved → Written  → commit/remove
                    ↘ abort/remove
```

For Open, `candidate` becomes `Some` only in `Prepared`. For Save As, `candidate` becomes `Some` only in `Written` after the target write has succeeded.

## 7. Epoch, reservations and PendingDocumentOp validation

Each window has a monotonic `epoch`.

Identity-changing async work captures the current epoch when its pending op is inserted. Every advance/commit validates:

```text
window still exists
+ current epoch matches op.epoch
+ op id exists
+ op.window == caller
+ expected kind
+ expected phase
```

Rules:

- a successful New/Open/Save As identity change increments the window epoch;
- pending target reservation is represented only by the op's `canonical_path`; checking reservations means scanning/looking up `pending_ops`, not maintaining a second reservation registry;
- if `path_owners[target]` is another active window, focus that owner and return `already-open`;
- if another pending op reserves the same target, return `busy`;
- a wrong caller must never delete or mutate another window's pending op;
- abort cleanup is idempotent for the caller's own op; if that op is already gone, cleanup is a no-op;
- stale same-caller work returns `superseded` and may remove only its own op;
- window destruction removes that window's own pending ops, releasing their reservations.

## 8. Normal Save

Renderer flow:

```text
queued write begins
→ synchronously capture sessionId + Markdown + editRevisionAtStart
→ performSaveCore(sessionId, markdown)
→ Rust result
→ success: clear dirty only if sessionId/revision still match
→ conflict/error: keep dirty
```

Rust lock/write order is binding:

```text
derive caller from WebviewWindow
→ lock Documents briefly
   validate caller window + active session id
   clone canonical path
→ release Documents
→ acquire canonical PathLane and lock it
→ lock Documents briefly while PathLane is held
   revalidate caller window + same session id + same canonical path
   clone latest Rust baseline + TextEnvelope
→ release Documents
→ DiskSnapshot::from_path(canonical path)
→ compare current snapshot with latest Rust baseline
   mismatch → conflict, no write
→ encode Markdown with cloned TextEnvelope
→ atomic_write(canonical path, encoded bytes)
→ construct refreshed baseline from the exact encoded bytes Alizarin wrote
   plus filesystem metadata for the written target
→ lock Documents briefly while PathLane is still held
   revalidate same caller/session/path
   update active.baseline only
→ release Documents
→ release PathLane
→ success
```

Rules:

- never hold `Documents` while waiting to acquire the `PathLane`;
- never hold `Documents` during disk snapshot, encode or write I/O;
- whenever both are held, lock order is `PathLane` first, then `Documents`;
- the second Documents read happens inside the lane so queued Save 2 sees the baseline refreshed by Save 1;
- renderer metadata can never choose/override the Rust baseline;
- post-write baseline fingerprint comes from the exact encoded bytes written, not from renderer state and not from a normalized reserialization;
- conflict protection is functional in R4; R5 expands/hardens its real-world coverage rather than introducing the first conflict check.

## 9. Save As

Public Save As enters the identity wrapper. Dirty guard does not run merely because the user chose Save As; Save As itself saves the current content.

With the editor already readonly and old writes drained:

```text
capture Markdown + current editRevision
→ privileged native Save dialog
   cancel → no state change
→ canonicalize selected target
→ target == current active canonical path?
   yes → reuse Rust normal-Save internal path with the captured Markdown
         no new FileSession, no pending op, no epoch increment
   no  → continue Save As
→ choose envelope
   active FileSession exists → inherit its TextEnvelope
   Untitled → TextEnvelope::new_default()
→ acquire target PathLane
→ lock Documents briefly
   revalidate caller + epoch
   active owner of target?
      yes → focus owner + already-open
   another pending op reserves target?
      yes → busy
   insert PendingDocumentOp(kind=SaveAs, phase=Reserved, candidate=None)
→ release Documents
→ encode + atomic_write target while target PathLane is held
→ construct candidate baseline from the exact bytes written
→ lock Documents briefly
   revalidate caller + epoch + op id + kind=SaveAs + phase=Reserved
   store candidate baseline/envelope
   phase = Written
→ release Documents
→ lock Documents briefly for commit
   revalidate caller + epoch + op id + kind=SaveAs + phase=Written
   release old path owner if any
   create/attach new FileSession from the pending candidate
   set path_owners[target] = caller
   increment epoch
   remove pending op
→ return new session descriptor
→ renderer resets revision/dirty only after commit success
```

Failure rules:

- cancel or failure before target write leaves both the old session and target unchanged, aside from temp files cleaned by the file kernel;
- failure after the target write but before Rust identity commit leaves the old active session unchanged **and does not try to delete/restore the target file**; the written file is a safe saved copy and destructive rollback is forbidden;
- pending-op cleanup remains idempotent;
- Save As never stores Markdown in `PendingDocumentOp`.

## 10. New Document

New runs inside the identity wrapper, so public Save is blocked, the editor is readonly, old writes are drained, and dirty guard has already succeeded.

```text
capture previous Markdown for exceptional rollback
→ replaceMarkdown('')
→ replacement failed? stop; Rust identity is unchanged
→ Rust clear active
   derive caller
   remove old path_owners entry if active
   WindowState.active = None
   increment epoch (including Untitled → Untitled New)
→ Rust failure? replaceMarkdown(previous Markdown)
→ success: renderer descriptor = Untitled, dirty=false, editRevision=0
```

New does not create a pending op because it has no target filesystem path.

Renderer descriptor changes only after Rust clear succeeds.

## 11. Open File / later Sidebar Switch

R4 implements `Open`. Sidebar switching in R6 changes only target resolution and later reuses this same state machine.

The editor is already readonly and old writes are drained before Open starts.

### Rust prepare

```text
privileged native Open dialog
   cancel → no state change
→ canonicalize selected path
→ acquire canonical target PathLane
→ lock Documents briefly
   validate caller + current epoch
   path_owners[target] exists?
      yes → focus owner + already-open
   another pending op reserves target?
      yes → busy
   insert PendingDocumentOp(kind=Open, phase=Reserved, candidate=None)
→ release Documents
→ read_markdown(target) while target PathLane is held
   returns raw + Markdown + TextEnvelope + snapshot from one open File handle
→ read failure?
   remove caller's reserved op; return typed failure
→ lock Documents briefly
   revalidate caller + epoch + op id + kind=Open + phase=Reserved
   store candidate = { baseline: read.snapshot, envelope: read.envelope }
   phase = Prepared
→ release Documents
→ release target PathLane
→ return prepared Markdown + opId + display path
```

**Do not call `DiskSnapshot::from_path()` after `read_markdown()` to rebuild the Open baseline.** The pending candidate must retain that exact `read.snapshot`.

### Renderer replace + Rust commit

```text
capture previous Markdown
→ replaceMarkdown(prepared Markdown)
→ replacement failed?
   Rust abort Open op
   keep old renderer descriptor/Rust identity
→ replacement succeeded
→ Rust commitOpen(opId)
   validate caller + epoch + op id + kind=Open + phase=Prepared
   release old path owner if any
   attach new FileSession from pending candidate
   set path_owners[target] = caller
   increment epoch
   remove op
→ commit failed?
   replaceMarkdown(previous Markdown) as best-effort content rollback
   keep old renderer descriptor
→ commit success
   renderer descriptor = returned new session
   dirty=false
   editRevision=0
```

The pending reservation prevents another Alizarin window from claiming the target between prepare and commit. If the external filesystem changes after prepare, the attached baseline remains the snapshot actually shown in the editor; the next Save therefore detects the mismatch as a conflict.

## 12. Guarded close, window destruction and later OS open

Dirty close reuses the same identity wrapper and Save / Discard / Cancel guard. Do not invent a second dirty policy.

A platform close request must enter `DocumentLifecycleController`; actual destruction proceeds only after the guard succeeds. The exact Tauri close-event plumbing is implementation detail, but it may not bypass the lifecycle guard.

When a window is destroyed, Rust cleanup is authoritative:

- remove its active `path_owners` entry;
- remove its `WindowState`;
- remove only that window's pending ops/reservations;
- filesystem work that finishes afterward cannot attach a session to the destroyed window;
- unrelated windows are untouched.

OS-originated file opens are not implemented in R4. When added later, they converge on the same canonical ownership + Open prepare/commit rules.

## 13. Rust concurrency and lock-order rules

- never keep `Documents`/global document state locked across a native dialog, while waiting for a `PathLane`, or during filesystem I/O;
- `PathLanes` serialize Alizarin operations only by canonical path;
- different canonical paths may proceed concurrently;
- if code needs both a PathLane lock and Documents lock at the same time, acquire the PathLane first;
- it is valid to read Documents first only to obtain/validate a path, **release it**, then acquire that PathLane, then re-lock/revalidate Documents;
- every async identity advance/commit revalidates epoch/op after filesystem work;
- pending-op cleanup is idempotent and can mutate only the caller's own op;
- do not create service/coordinator layers that merely wrap the same `Documents` maps;
- `PathLanes` is a synchronization primitive, not a second document/session authority.

## 14. Disk baseline and typed outcomes

Conflict detection fingerprints raw disk bytes.

Baseline rules:

```text
Open baseline:
read_markdown(...).snapshot
→ stored in pending Open candidate
→ committed directly into FileSession.baseline

Save conflict check:
DiskSnapshot::from_path(active canonical path)
→ compare with FileSession.baseline inside same PathLane

Save/Save As post-write baseline:
exact encoded bytes Alizarin wrote
+ filesystem metadata for the written target
→ Rust-owned new baseline
```

`TextEnvelope` records BOM presence, line-ending policy and final-newline presence. Existing active files preserve their session envelope on normal Save. Save As inherits the active document envelope; Untitled Save As uses `TextEnvelope::new_default()`.

R4 implements the working baseline/conflict mechanism. R5 adds the larger fidelity corpus, unsupported-loss gate and aggressive external-change/conflict hardening tests.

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
