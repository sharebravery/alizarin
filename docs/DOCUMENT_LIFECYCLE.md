# Alizarin — Document Lifecycle Contract

Status: **Binding for R4**

This file is the single authority for document identity transitions, renderer lifecycle state, pending operations, dirty protection, rollback, focus ownership and window-close behavior. Filesystem primitives, canonical identity, Save As target resolution, conflict comparison, atomic replacement and lock ordering are defined in `FILE_SAFETY.md`.

R4 begins only after the Pre-R4 platform foundation and the R4 Lifecycle UX Gate pass.

## 1. Core invariants

1. Each editor window has exactly one active logical document.
2. One canonical file has at most one active Alizarin editing authority.
3. The active editor engine owns full document content, selection, history and IME state.
4. Renderer lifecycle state owns only identity presentation, dirty/edit revision and transition presentation; it never mirrors full Markdown.
5. Rust owns `FileSession`, canonical path ownership, disk baseline, pending identity operations and stale-result decisions.
6. Only one identity transition runs per window at a time.
7. Identity transitions block admission of new public Saves, make the editor readonly and drain already-enqueued Saves before changing identity.
8. Dirty content is never discarded without Save / Discard / Cancel.
9. Renderer identity changes only after the corresponding Rust identity commit succeeds.
10. If editor content and Rust identity cannot be reconciled after a failed transition, fail closed: keep the editor readonly and block document operations until the window is closed/restarted.
11. Focus changes are deliberate lifecycle/UI outcomes; port registration is not a second focus authority.

## 2. Editor boundary

Lifecycle code depends only on `DocumentPort`:

```ts
type EditorReadResult =
  | { ok: true; markdown: string }
  | { ok: false; message: string }

type EditorResult =
  | { ok: true }
  | { ok: false; message: string }

type Unsubscribe = () => void

interface DocumentPort {
  getMarkdown(): EditorReadResult
  replaceMarkdown(markdown: string): EditorResult
  setEditable(editable: boolean): EditorResult
  getMode(): 'wysiwyg' | 'source'
  onUserEdit(listener: () => void): Unsubscribe
}
```

Rules:

- unavailable/destroyed editor is an explicit failure, never synthetic empty Markdown;
- any `getMarkdown()` failure stops file/lifecycle work before Rust write commands;
- `replaceMarkdown()` is programmatic and must not emit user-edit signals;
- identity replacement flushes editor history so undo cannot cross document identities;
- `setEditable(false)` must really block editing;
- Milkdown/ProseMirror/CodeMirror internals stay inside the editor layer.

## 3. Renderer lifecycle state

```ts
type DocumentLifecycleState = {
  sessionId: string | null
  displayPath: string | null
  dirty: boolean
  editRevision: number
  saveState: 'idle' | 'saving' | 'conflict' | 'error'
  transitionState:
    | 'idle'
    | 'new'
    | 'opening'
    | 'save-as'
    | 'closing'
    | 'recovery-error'
}
```

Rules:

- each real user content edit increments `editRevision` and sets `dirty = true`;
- selection/focus-only changes do not mark dirty;
- New/Open/Save As to a different final canonical path reset revision to `0` and dirty to false only after Rust identity commit succeeds;
- Save As to the current final canonical path is Normal Save;
- stale results never mutate a newer renderer descriptor;
- `recovery-error` keeps editor readonly and rejects Save/New/Open/Save As until close/restart.

## 4. Renderer serialization

Exactly two lanes:

- **write lane** — public Normal Save operations;
- **identity lane** — New/Open/Save As/guarded Close.

`identityActive` is only an admission flag.

A failed operation must not poison either queue; queue tails recover to resolved continuations so later work can run.

### Public Normal Save

```text
public Save
→ no session? public Save As identity flow
→ identityActive? busy / do not enqueue
→ enqueue write lane
→ when queued work begins, before first await:
     getMarkdown()
     capture sessionId + markdown + editRevisionAtStart
→ performSaveCore(...)
→ success clears dirty only if current sessionId/revision still match capture
→ conflict/error keeps dirty
```

`performSaveCore()` never re-enters the public write lane.

### Identity wrapper

```text
acquire identity lane
→ identityActive = true
→ setEditable(false)
   failure → stop; no identity/file work
→ drain already-enqueued write lane tail
→ run dirty guard if operation may discard/switch content
→ perform exactly one identity operation
→ finally, unless recovery-error/window destroyed:
     setEditable(true)
     restore editor focus only when lifecycle UX says document is again the active target
→ identityActive = false
→ release identity lane
```

Dirty-guard Save/Save As uses private non-reentrant cores and never calls public lane-entry methods while identity owns the lane.

## 5. Dirty guard

Choices:

```text
Save / Discard / Cancel
```

- **Save with active session** → private `performSaveCore()`; proceed only on success and clean state;
- **Save while Untitled** → private `performSaveAsCore()` inside the already-owned identity lane; proceed only on success;
- **Discard** → authorizes only the pending transition to discard old content; it does not immediately clear dirty or identity;
- **Cancel** → content, descriptor, dirty/revision and Rust identity stay unchanged.

Example:

```text
Dirty X
→ Open
→ Discard
→ native Open dialog canceled
→ still X, still dirty
```

Only successful identity commit makes the old dirty document cease to be active.

The exact visual prompt and keyboard/focus behavior are frozen by the R4 Lifecycle UX Gate in `DESIGN_HANDOFF.md` before implementation.

## 6. R4 Rust document state

```rust
struct Documents {
    windows: HashMap<WindowLabel, WindowState>,
    path_owners: HashMap<PathBuf, WindowLabel>,
    pending_ops: HashMap<Uuid, PendingDocumentOp>,
}

struct WindowState {
    epoch: u64,
    active: Option<FileSession>,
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
    target_path: PathBuf,
    kind: DocumentOpKind,
    phase: DocumentOpPhase,
    candidate: Option<PendingFileCandidate>,
}
```

For Open and for Save As once the target exists, `target_path` is the final canonical existing path. For Save As to a non-existing target, Reserved may temporarily carry the canonical-parent + selected-basename provisional path; after the write it must be replaced with `canonicalize_existing()` of the actual target before Written/commit. Active `FileSession` and `path_owners` always use final canonical existing paths.

R4 does **not** pre-build `FolderContext` or `PreferencesState`.

Rules:

- active `FileSession` exists only inside its owning `WindowState`;
- no second FileSession registry;
- `path_owners` is the only final canonical-path → active-owner reverse lookup;
- one `PendingDocumentOp` remains token + target state + candidate; no second candidate/token registry;
- Markdown is never stored in Rust application state;
- privileged commands derive caller identity from the invoking `WebviewWindow`.

R4 implements only `DocumentOpKind::Open` and `DocumentOpKind::SaveAs`.

## 7. Epoch and pending-op validation

Each window has a monotonic identity `epoch`.

```text
Open:   Reserved → Prepared → commit/remove
                    ↘ abort/remove

SaveAs: Reserved → Written  → commit/remove
                    ↘ abort/remove
```

Every advance/commit validates:

```text
window exists
+ current epoch == op.epoch
+ op id exists
+ op.window == caller
+ expected kind
+ expected phase
```

Rules:

- final target actively owned by another window → focus owner + `already-open`;
- conflicting final pending reservation → `busy`;
- Save As provisional targets are additionally serialized by the canonical-parent resolution lane described in `FILE_SAFETY.md`;
- wrong caller never mutates/removes a foreign op;
- own-op abort is idempotent;
- stale same-caller work returns `superseded` and may remove only its own op;
- window destruction removes only that window's pending ops.

## 8. Open

Open uses the official native dialog through the privileged side; renderer does not own the selected path.

```text
native Open dialog
→ cancel: no identity change
→ canonicalize existing target
→ acquire final target file PathLane
→ short Documents validation
→ insert Open/Reserved
→ read_markdown(target) while lane held
   returns Markdown + TextEnvelope + DiskSnapshot from one opened file
→ store candidate from that exact read
→ phase Prepared
→ release lane
→ return prepared Markdown + opId + display path
```

Never rebuild the Open baseline with a second independent path snapshot.

Renderer:

```text
capture previous Markdown via getMarkdown()
→ replaceMarkdown(prepared Markdown)
→ replacement failure: abort Open; old identity remains
→ replacement success: commitOpen(opId)
→ commit success:
     attach FileSession
     move path ownership
     increment epoch
     remove op
     renderer updates descriptor, dirty=false, revision=0
→ commit failure:
     best-effort replaceMarkdown(previous Markdown)
     rollback success → old identity remains
     rollback failure → recovery-error/read-only
```

A reservation survives prepare→commit. If an external process changes the file after prepare, the committed baseline still describes the content shown; a later Save sees the mismatch at pre-write validation.

## 9. Save As

Public Save As enters the identity wrapper and does not run a separate dirty guard merely because Save As was explicitly chosen.

High-level flow:

```text
getMarkdown()
→ native Save dialog
→ cancel: no identity change
→ resolve target through canonical-parent Save As resolution lane
→ if final target is current active canonical path: Normal Save core
→ otherwise write/resolve final target safely
→ commit new identity only after final canonical target is known and ownership checks pass
```

The binding cross-platform target-resolution algorithm is in `FILE_SAFETY.md`.

Important outcomes:

- existing target owned/reserved by another window is rejected before write where its final canonical identity is already knowable;
- non-existing targets are serialized by canonical parent so two Alizarin Save As operations cannot race only because filename case/spelling aliases differ;
- after a new target is written, Rust calls `canonicalize_existing()` and uses that final canonical path for the pending op, `FileSession`, `path_owners` and subsequent file lane;
- if the disk write succeeds but final identity commit cannot proceed, old active session stays active and the written target remains a valid saved copy; do not delete/restore it.

Do not implement filename identity by lowercasing strings or guessing filesystem case-sensitivity.

## 10. New

Inside identity wrapper after dirty guard:

```text
getMarkdown() for exceptional rollback
→ replaceMarkdown('')
→ replacement failure: stop; Rust unchanged
→ Rust clearActive:
     remove old path owner if any
     active = None
     increment epoch, including Untitled → Untitled New
→ Rust failure:
     best-effort restore previous Markdown
     rollback failure → recovery-error/read-only
→ success:
     renderer = Untitled, dirty=false, revision=0
```

New has no pending op because it has no filesystem target.

## 11. Guarded window close

Binding Tauri flow:

```text
WindowEvent::CloseRequested for registered document window
→ Rust prevents close
→ Rust signals that exact window
→ platform wrapper delivers signal to DocumentLifecycleController
→ controller enters identity wrapper + dirty guard
→ Cancel → keep window open
→ Save/Discard success → typed Rust confirm-close command
→ Rust derives caller from WebviewWindow and destroy()s that exact window
→ WindowEvent::Destroyed
→ Rust authoritative cleanup
```

Use `destroy()` after guard because `close()` would re-enter `CloseRequested`.

Destroyed cleanup:

- remove active `path_owners` entry;
- remove that `WindowState`;
- remove only that window's pending ops/reservations;
- later async completion cannot attach to a destroyed window;
- unrelated windows are untouched.

Application-wide quit remains R8.

## 12. Focus ownership during lifecycle

- the mounted editor owns initial caret-ready focus;
- `onReady` / `onDocumentPort` only registers the current port;
- native dialogs own OS focus while visible;
- dirty/conflict/error/recovery UI owns focus while it blocks interaction;
- after cancel/success, restore editor focus only when the document is again the intended active target;
- do not use editor remount, wrapper click interception, timers or DOM probing as focus restoration;
- a lifecycle focus rule must not overwrite a still-open blocking UI or contextual input.

Exact prompt/popover focus order is finalized in the R4 Lifecycle UX Gate.

## 13. Typed outcomes

Keep meanings explicit:

- `canceled`
- `already-open`
- `busy`
- `superseded`
- `conflict`
- `read-failed`
- `write-failed`
- `invalid-session`
- `editor-unavailable`
- `recovery-error`

Do not collapse them into one generic failure.

## 14. R4 acceptance

R4 is blocked unless tests cover at least:

- unavailable editor read never becomes empty-file Save;
- lane failure does not poison later operations;
- public Save blocked while identity owns the window;
- already-enqueued Save drains before identity work;
- dirty guard Save/Discard/Cancel for active and Untitled docs;
- Discard + later native-dialog cancel leaves original doc dirty;
- no dirty-guard lane re-entry deadlock;
- New/Open/Save As success/cancel/failure;
- Open uses exact `read_markdown().snapshot` baseline;
- duplicate active owner / duplicate final pending target;
- Save As case/spelling aliases on the same filesystem cannot create competing Alizarin owners;
- Save As final identity is re-canonicalized after creating a previously missing target;
- stale epoch/op and foreign-op protection;
- rollback restoration and rollback-failure fail-closed behavior;
- guarded close cannot bypass dirty guard;
- Destroyed cleanup is window-local;
- lifecycle focus restoration does not steal focus from active blocking UI;
- no second session/reservation/candidate registry.

## 15. Framework support

Use supported/current primitives:

- Tauri commands and invoking `WebviewWindow`;
- Tauri managed state;
- Tauri window close/destroy events;
- official native dialog plugin;
- `@milkdown/react`;
- `@milkdown/kit`;
- Milkdown `getMarkdown` / `replaceAll`.

The two-lane lifecycle, Rust identity authority, pending-op model and fail-closed recovery are Alizarin application-level safety decisions.
