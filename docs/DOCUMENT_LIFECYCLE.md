# Alizarin — Document Lifecycle Contract

Status: **Binding for the Tauri rewrite**

This file is the single authority for document identity transitions, renderer lifecycle state, pending operations, dirty protection, rollback, and window-close behavior. Filesystem primitives, conflict comparison, atomic replacement, and lock ordering are defined in `FILE_SAFETY.md`.

## 1. Core invariants

1. Each editor window has exactly one active logical document.
2. One canonical file has at most one active Alizarin editing authority.
3. The active editor engine owns full document content, selection, history, and IME state.
4. Renderer lifecycle state owns only identity presentation, dirty/edit revision, and transition presentation; it never mirrors full Markdown.
5. Rust owns `FileSession`, canonical path ownership, disk baseline, pending identity operations, and stale-result decisions.
6. Only one identity transition runs per window at a time.
7. Identity transitions block admission of new public Saves, make the editor readonly, and drain already-enqueued Saves before changing identity.
8. Dirty content is never discarded without Save / Discard / Cancel.
9. Renderer identity changes only after the corresponding Rust identity commit succeeds.
10. If editor content and Rust identity cannot be made consistent after a failed transition, fail closed: keep the editor readonly and block further document operations until the window is closed/restarted.

## 2. Editor boundary

Lifecycle code depends only on `DocumentPort`.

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

- editor unavailable/destroyed is an explicit read failure; it is never represented as empty Markdown;
- any `getMarkdown()` failure stops Save/Save As/identity work before Rust file commands are called;
- `replaceMarkdown()` is programmatic and must not emit user-edit signals;
- `replaceMarkdown()` for identity replacement flushes editor state/history so undo cannot cross document identities;
- `setEditable(false)` must actually block editing, not just change presentation;
- Crepe/Milkdown/ProseMirror/CodeMirror internals stay inside the editor adapter/construction layer.

The current Crepe implementation uses supported Milkdown/Crepe APIs (`getMarkdown`, `replaceAll(..., true)`, readonly behavior). Alizarin adds the explicit `EditorReadResult` wrapper because file safety requires adapter unavailability to fail closed.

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
- New/Open/Save As to a different canonical path reset revision to `0` and dirty to false only after Rust identity commit succeeds;
- Save As to the current canonical path is Normal Save and does not replace identity;
- stale results never mutate a newer renderer descriptor;
- `recovery-error` means editor/Rust identity reconciliation failed; keep the editor readonly and reject Save/New/Open/Save As until the window closes/restarts.

## 4. Renderer serialization

There are exactly two serialization lanes:

- **write lane** — public Normal Save operations;
- **identity lane** — New/Open/Save As/guarded Close.

`identityActive` is one admission flag, not a third lane or state authority.

### Lane implementation rule

A failed operation must not poison either queue. Queue tails must always recover to a resolved continuation after recording the operation result, so Save B can still run after Save A fails and a later identity operation can still run after an earlier one fails.

### Public Normal Save

```text
public Save
→ sessionId == null ? public Save As identity flow
→ identityActive ? busy / do not enqueue
→ enqueue on write lane
→ when queued work actually begins, before first await:
     getMarkdown()
     capture sessionId + markdown + editRevisionAtStart
→ performSaveCore(...)
→ success clears dirty only if current sessionId/revision still match capture
→ conflict/error keeps dirty
```

`performSaveCore()` never enters the write lane itself.

### Identity wrapper

```text
acquire identity lane
→ identityActive = true
→ setEditable(false)
   failure → stop and release admission/lane; no identity/file work
→ drain already-enqueued write lane tail
→ run dirty guard if operation can discard/switch content
→ perform exactly one identity operation
→ finally, if not in recovery-error and window still exists:
     setEditable(true)
→ identityActive = false
→ release identity lane
```

No public Save can enter after identity takes control. Dirty-guard Save/Save As uses private non-reentrant cores and never calls public lane-entry methods while identity lane is owned.

## 5. Dirty guard

Choices:

```text
Save / Discard / Cancel
```

- **Save with active session** → private `performSaveCore()`; proceed only on success and clean state;
- **Save while Untitled** → private `performSaveAsCore()` inside the already-owned identity lane; proceed only on success;
- **Discard** → grants permission for the pending identity transition to discard old content, but does **not** immediately clear `dirty` or change the descriptor;
- **Cancel** → content, renderer descriptor, dirty/revision, and Rust identity remain unchanged.

Important example:

```text
Dirty X
→ Open
→ user chooses Discard
→ native Open dialog canceled
→ still X, still dirty
```

Only a successful New/Open identity commit actually makes the old dirty document cease to be active.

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

Rules:

- active `FileSession` exists only inside owning `WindowState`;
- there is no second FileSession registry;
- `path_owners` is the only canonical-path → active-owner reverse lookup;
- `PendingDocumentOp` is token + target reservation + Rust-owned candidate record;
- no second reservation/candidate/token registry;
- Markdown is never stored in Rust application state;
- privileged commands derive caller identity from the invoking Tauri `WebviewWindow`, never from a renderer-supplied owner label.

R4 implements only `DocumentOpKind::Open` and `DocumentOpKind::SaveAs`.

## 7. Epoch and pending-op state machine

Each window has a monotonic identity `epoch`.

R4 phases:

```text
Open:   Reserved → Prepared → commit/remove
                    ↘ abort/remove

SaveAs: Reserved → Written  → commit/remove
                    ↘ abort/remove
```

Terminal states are represented by removing the op.

Every advance/commit validates:

```text
window still exists
+ current epoch == op.epoch
+ op id exists
+ op.window == caller
+ expected kind
+ expected phase
```

Reservation rules:

- active `path_owners[target]` owned by another window → focus owner + `already-open`;
- another pending op reserves target → `busy`;
- wrong caller never mutates/removes foreign op;
- own-op abort is idempotent;
- stale same-caller work returns `superseded` and may remove only its own op;
- window destruction removes only that window's pending ops.

## 8. Open

R4 Open uses the official native dialog through the privileged Rust side. The renderer requests an Open operation; it does not select or own the path.

Inside the identity wrapper:

```text
native Open dialog
→ cancel: no state change
→ canonicalize selected target
→ acquire target PathLane
→ short Documents owner/reservation validation
→ insert Open/Reserved
→ read_markdown(target) while lane held
   returns Markdown + TextEnvelope + DiskSnapshot from one opened file
→ store candidate { exact read.snapshot, exact read.envelope }
→ phase Prepared
→ release lane
→ return prepared Markdown + opId + display path
```

Open must never call `DiskSnapshot::from_path()` after `read_markdown()` to rebuild the baseline.

Renderer phase:

```text
capture previous Markdown via getMarkdown()
→ replaceMarkdown(prepared Markdown)
→ replacement failure: abort Open; old identity/descriptor remain
→ replacement success: commitOpen(opId)
→ commit success:
     Rust attaches FileSession from pending candidate
     moves path ownership
     increments epoch
     removes op
     renderer then updates descriptor, dirty=false, revision=0
→ commit failure:
     best-effort replaceMarkdown(previous Markdown)
     rollback success → old identity remains; unlock normally
     rollback failure → transitionState=recovery-error; keep readonly; block document operations
```

Because the pending reservation survives prepare→commit, another Alizarin window cannot claim the target in that gap. If an external process changes the file after prepare, the committed baseline still describes the content shown in the editor, so the next Save conflicts instead of silently overwriting the external change.

## 9. Save As

Public Save As enters the identity wrapper. It saves current content and therefore does not run a separate dirty guard merely because Save As was chosen.

```text
getMarkdown()
→ native Rust Save dialog
→ cancel: no state change
→ canonicalize selected target
→ target == current active canonical path?
   yes → use normal Save core; no pending op/session/epoch change
→ choose envelope:
   active FileSession → inherit current envelope
   Untitled → TextEnvelope::new_default()
→ acquire target PathLane
→ short Documents owner/reservation validation
→ insert SaveAs/Reserved
→ encode + atomic_write target
→ build candidate baseline for exact written bytes
→ advance op to Written with candidate
→ commit Written:
     release old owner if any
     attach new FileSession
     set target owner
     increment epoch
     remove op
→ renderer updates descriptor/revision/dirty only after commit success
```

Failure after the target write but before identity commit leaves the old active session unchanged and **must not delete or restore the written target**. The target is a valid saved copy; destructive disk rollback is forbidden.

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

Window close is not left as an execution detail.

Binding Tauri flow:

```text
Tauri WindowEvent::CloseRequested for a registered editor window
→ Rust prevents close
→ Rust emits a close-requested signal to that exact window
→ platform wrapper delivers signal to DocumentLifecycleController
→ controller enters identity wrapper + dirty guard
→ Cancel → keep window open
→ Save/Discard success → typed Rust confirm-close command
→ Rust derives caller from WebviewWindow and calls destroy() on that exact window
→ WindowEvent::Destroyed
→ Rust authoritative cleanup
```

Why `destroy()` after guard: Tauri `close()` emits `CloseRequested` again; `destroy()` force-closes without re-entering the close-request flow.

Rust should intercept `CloseRequested` for registered document windows rather than relying on a frontend listener being mounted at exactly the right instant. If the renderer cannot complete the guard, the safe failure is to leave the window open.

Destroyed cleanup:

- remove active `path_owners` entry;
- remove that `WindowState`;
- remove only that window's pending ops/reservations;
- later async completion cannot attach to a destroyed window;
- unrelated windows are untouched.

Application-wide quit is a separate R8 concern and must coordinate dirty state across windows using Tauri's app exit-request mechanism; R4 only freezes per-window close.

## 12. Typed outcomes

Keep lifecycle meanings explicit:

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

Do not collapse these into one generic failure.

## 13. R4 acceptance

R4 is blocked unless tests cover at least:

- unavailable editor read never becomes empty-file Save;
- lane failure does not poison later operations;
- public Save blocked while identity owns the window;
- already-enqueued Save drains before identity work;
- dirty guard Save/Discard/Cancel for active and Untitled docs;
- Discard + later dialog cancel leaves original doc dirty;
- no dirty-guard lane re-entry deadlock;
- New/Open/Save As success/cancel/failure;
- Open uses exact `read_markdown().snapshot` baseline;
- duplicate owner / duplicate pending target;
- stale epoch/op and foreign-op protection;
- rollback restoration and rollback-failure fail-closed behavior;
- guarded close cannot bypass dirty guard;
- Destroyed cleanup is window-local;
- no second session/reservation/candidate registry.

## 14. Framework support

These mechanisms intentionally use first-party/current APIs:

- Tauri commands and injected invoking `WebviewWindow`: https://v2.tauri.app/develop/calling-rust/
- Tauri managed state: https://v2.tauri.app/develop/state-management/
- Tauri window close/destroy semantics: https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindow.html
- Tauri `WindowEvent::CloseRequested` / `Destroyed`: https://docs.rs/tauri/latest/tauri/enum.WindowEvent.html
- Tauri native dialog plugin: https://v2.tauri.app/plugin/dialog/
- Milkdown React recipe: https://milkdown.dev/docs/recipes/react
- Milkdown `getMarkdown` / `replaceAll`: https://milkdown.dev/docs/api/utils

Framework APIs provide the primitives; the two-lane lifecycle, Rust identity authority, pending-op model, and fail-closed recovery are Alizarin's application-level safety design.