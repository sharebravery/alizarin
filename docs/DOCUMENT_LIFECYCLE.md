# Alizarin — Document Lifecycle Contract

Status: **Binding for R4; Lifecycle UX Gate approved**

This file is the single authority for document identity transitions, renderer lifecycle state, pending operations, dirty protection, rollback, focus ownership and window-close behavior. Filesystem primitives, canonical identity, Save As target resolution, conflict comparison, atomic replacement and lock ordering are defined in `FILE_SAFETY.md`. Exact lifecycle presentation and keyboard/focus behavior are frozen in `DESIGN_HANDOFF.md §23–24`.

R4 is unblocked after the completed Pre-R4 platform foundation and approved Lifecycle UX Gate.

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
12. Business/lifecycle decisions use stable semantic states/outcomes, never localized display strings.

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

`DocumentPort` messages are diagnostic editor-adapter failures, not localization/business-state keys.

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
- `recovery-error` keeps editor readonly and rejects Save/New/Open/Save As until close/restart;
- `saveState = 'conflict'` may remain after the conflict dialog is dismissed so the titlebar can retain the compact actionable warning until a later successful save/identity action makes it irrelevant;
- routine successful Save returns to quiet `idle`; no success toast/state is required.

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

The finally-focus step must not run between a lifecycle dialog and an immediately-following native Open/Save dialog. A still-open blocking UI remains the focus owner.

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

Binding UX from `DESIGN_HANDOFF.md`:

- one compact Alizarin dialog;
- initial/default focus is Save;
- Escape is Cancel;
- Enter on initial state is Save;
- Discard is destructive and requires explicit focus/click; it is never an implicit Enter action;
- Save conflict/error aborts the pending transition and leaves the current document/window active.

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

Open/read failure shows the R4 recoverable error UI; the old document remains unchanged and receives focus again after dismissal.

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

Save As is also the only R4 preservation action offered from a Save conflict; it never means force overwrite.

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

UX semantics:

- clean → close directly;
- dirty → same Save / Discard / Cancel guard used by other identity transitions;
- Untitled Save → native Save dialog; cancel returns to the same dirty window;
- Save conflict/error → close is aborted and the relevant actionable UI is shown;
- Discard → close;
- Cancel/Escape → keep window open and restore editor focus.

Destroyed cleanup:

- remove active `path_owners` entry;
- remove that `WindowState`;
- remove only that window's pending ops/reservations;
- later async completion cannot attach to a destroyed window;
- unrelated windows are untouched.

Application-wide quit remains R8.

## 12. Focus ownership during lifecycle

Normal sequence:

```text
editor
→ lifecycle dialog (if needed)
→ native Open/Save dialog (if needed)
→ editor after cancel/success when the document is active again
```

Rules:

- the mounted editor owns initial caret-ready focus;
- `onReady` / `onDocumentPort` only registers the current port;
- dirty dialog initially focuses Save;
- conflict dialog initially focuses Save As…;
- recoverable read/write error uses its safe primary action;
- native dialogs own OS focus while visible;
- do not restore editor focus between a lifecycle dialog and an immediately-following native dialog;
- after cancel/success, restore editor focus only when no blocking surface remains and the document is again the intended active target;
- conflict/error dialog retains focus until dismissed/actioned;
- recovery-error is persistent/read-only but must not continuously steal focus from readonly document selection/copy;
- do not use editor remount, wrapper click interception, timers or DOM probing as focus restoration.

## 13. Typed outcomes and localization boundary

Keep semantic meanings explicit:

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

R4 localization-readiness rules:

- Rust/Tauri returns stable semantic `kind` / `reason` values and structured context required by renderer decisions;
- technical `message` strings may exist for diagnostics but are not final user-facing copy;
- renderer UI maps semantic outcomes to one renderer-owned lifecycle message/copy boundary;
- components/state machines never branch on rendered/localized strings;
- filenames/paths remain structured data;
- no i18n dependency/language selector is added in R4 solely for future-proofing.

`already-open`, `busy` and `superseded` are operational outcomes, not automatically modal errors. Surface UI only when the user needs an action/explanation. `canceled` normally produces no extra feedback.

## 14. Recovery-error UX

When rollback cannot reconcile editor content with Rust identity:

- set `transitionState = 'recovery-error'`;
- editor remains readonly;
- reject Save/New/Open/Save As;
- show the persistent recovery surface from `DESIGN_HANDOFF.md` with Close Window as the R4 recovery action;
- do not dismiss back into writable editing;
- do not auto-retry rollback, guess identity or force-save;
- keep visible document content selectable/copyable where the editor/runtime supports readonly selection;
- Close Window routes through the typed close/destroy path without pretending the mismatched window recovered.

## 15. R4 acceptance

R4 is blocked unless tests cover at least:

- unavailable editor read never becomes empty-file Save;
- lane failure does not poison later operations;
- public Save blocked while identity owns the window;
- already-enqueued Save drains before identity work;
- dirty guard Save/Discard/Cancel for active and Untitled docs;
- Dirty default focus/Enter → Save, Escape → Cancel, Discard never implicit;
- Discard + later native-dialog cancel leaves original doc dirty;
- no dirty-guard lane re-entry deadlock;
- New/Open/Save As success/cancel/failure;
- Open uses exact `read_markdown().snapshot` baseline;
- duplicate active owner / duplicate final pending target;
- Save As case/spelling aliases on the same filesystem cannot create competing Alizarin owners;
- Save As final identity is re-canonicalized after creating a previously missing target;
- stale epoch/op and foreign-op protection;
- Save conflict offers no force-overwrite route and preserves dirty edits;
- read/write failure preserves the correct current/old identity and dirty state;
- rollback restoration and rollback-failure fail-closed behavior;
- recovery-error keeps editor readonly, blocks document operations and preserves visible selection/copy access;
- guarded close cannot bypass/reimplement dirty guard;
- Destroyed cleanup is window-local;
- lifecycle focus restoration does not steal focus from active blocking/native UI;
- user-facing lifecycle components do not render/branch on raw Rust diagnostic messages;
- no second session/reservation/candidate registry.

## 16. Framework support

Use supported/current primitives:

- Tauri commands and invoking `WebviewWindow`;
- Tauri managed state;
- Tauri window close/destroy events;
- official native dialog plugin;
- `@milkdown/react`;
- `@milkdown/kit`;
- Milkdown `getMarkdown` / `replaceAll`.

The two-lane lifecycle, Rust identity authority, pending-op model and fail-closed recovery are Alizarin application-level safety decisions.
