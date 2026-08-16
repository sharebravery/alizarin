# Alizarin — R6.5C Autosave + Recovery Journal Wiring

Status: **Binding Plan / Design Gate**

Parent phase: `docs/R6_5_QUIET_PERSISTENCE.md`.

R6.5B1/B2 are complete. R6.5C wires the existing editor revision stream, Recovery Journal and conflict-safe Normal Save into one quiet persistence pipeline.

R6.5C does **not** remove the Dirty Guard or implement quiet destructive transitions. That belongs to R6.5D after this persistence path is proven.

## 1. Goal

For a real editor content edit:

```text
user edit
→ debounce/coalesce
→ capture one logical snapshot at write-lane task start
→ checkpoint that exact snapshot to Recovery Journal
→ attempt conflict-safe Normal Save of that same snapshot when a FileSession exists
```

The editor remains the only live Markdown authority. Markdown is pulled only when a queued persistence task begins and remains local to that task.

No Markdown is stored in lifecycle state, Zustand, Rust managed state or a scheduler service.

## 2. Authority and queues

Keep the existing two renderer lanes only:

```text
write lane
identity lane
```

Autosave/checkpoint runs exclusively on the existing `DocumentLifecycleController` write lane.

Do not add:

- a third queue;
- a persistence service/event bus;
- a worker;
- a Rust autosave loop;
- watcher/polling;
- a Markdown mirror.

The Recovery Journal is a durable fallback copy, not a fourth document authority.

## 3. Scheduler

Use one controller-owned timer.

Constants for R6.5C:

```text
trailing debounce = 700 ms
max wait = 5000 ms
```

Rules:

- first pending edit starts a 5-second max-wait window;
- every later edit inside that window moves the trailing deadline to 700 ms after the latest edit;
- the actual deadline is the earlier of trailing deadline and max-wait deadline;
- when the timer fires, it enqueues one persistence task onto the existing write lane;
- timer callbacks never read Markdown and never call Rust directly;
- the queued task reads the current editor snapshot only when the task actually starts;
- edits that occur while a persistence task is queued/in-flight start a new pending debounce window;
- no `setInterval`, no background polling and no parallel persistence tasks.

Use deterministic fake-timer tests. Do not test debounce timing with real sleeps.

## 4. IME / composition

Autosave must not intentionally checkpoint/save a live composition snapshot just because max-wait expires.

Add one narrow editor-boundary query if needed:

```ts
DocumentPort.isComposing(): boolean
DocumentPort.onCompositionEnd(listener: () => void): Unsubscribe
```

For the current Milkdown/ProseMirror adapter, implement it through the editor view's supported composition state and ProseMirror plugin event seam (`handleDOMEvents.compositionend`); lifecycle code must not inspect DOM composition events directly.

A normal timer-fired autosave that finds the editor still composing defers the pending persistence window instead of saving an intermediate composition.

The pending max-wait window is suspended while composition remains active; when composition ends, `onCompositionEnd` notifies the controller to re-arm the trailing debounce (without faking a user edit or advancing `editRevision`), completing the save.

A forced persistence after identity admission has already made the editor readonly may proceed with the stabilized editor snapshot.

Do not add DOM polling or custom window events.

## 5. One captured snapshot per persistence cycle

At write-lane task start:

```text
re-check not recovery-error
→ require DocumentPort
→ if normal autosave and nothing is dirty, skip
→ read markdown once
→ capture editRevision
→ capture current renderer sessionId
```

The same captured:

```text
markdown + editRevision
```

must be used for both journal checkpoint and source save in that cycle.

Do not checkpoint revision R and then re-read/save revision R+1 inside the same cycle.

Edits made during I/O remain a newer revision and are handled by a later scheduled cycle.

## 6. Recovery lineage in renderer

`DocumentLifecycleController` may own exactly one private opaque field:

```text
recoveryId: string | null
```

It is lifecycle coordination metadata only, not document content or filesystem authority.

Rules:

- first successful checkpoint with `recoveryId = null` stores the Rust-issued id;
- later checkpoints for the same active logical document reuse that id;
- it is never exposed through Zustand/UI and never used as a filesystem path;
- successful New/Open identity replacement starts a new logical document and resets renderer `recoveryId` to null;
- Save As and first-edit materialization preserve the logical document lineage;
- a stale journal file left by failed cleanup is safer than deleting recoverable content and does not authorize source writes.

R6.5D will finalize recovery discovery/dismissal semantics. C does not expose recovery list/restore UI.

## 7. Persistence cycle order

Conceptual cycle:

```text
capture snapshot S = { markdown, revision, sessionId }

1. checkpoint Recovery Journal for S
2. if S has a FileSession, attempt existing conflict-safe Normal Save using the SAME markdown S
3. update renderer dirty/save state only with revision/session stale guards
4. if source successfully persists the latest current revision, best-effort clear the journal record
```

### 7.1 Journal checkpoint

Call:

```text
platform.recovery.checkpoint(recoveryId, revision, markdown)
```

On success:

- store/reuse returned `recoveryId`;
- continue to source save if a session exists.

On `read-failed` / `write-failed`:

- do not enter fail-closed recovery solely for an ordinary journal I/O failure;
- if a FileSession exists, still attempt conflict-safe source save because a successful source save durably protects the revision;
- if there is no FileSession, keep dirty and surface the existing compact error state.

On `recovery-error` or unknown error:

- enter existing fail-closed recovery state;
- do not continue to source save from untrusted authoritative state.

### 7.2 Source save

For an active captured FileSession, call the existing named Normal Save platform command with the exact captured markdown.

Do not alter the R5C Rust save/conflict algorithm.

Never:

- force overwrite;
- invent a renderer writable path;
- route autosave through Save As;
- copy external files into Workspace.

Existing results remain authoritative:

```text
saved
conflict
read-failed
write-failed
invalid-session
recovery-error
```

### 7.3 Revision stale guard

A successful source save for captured revision R clears `dirty` only when both are still true:

```text
current sessionId == captured sessionId
current editRevision == R
```

If the user typed revision R+1 during I/O:

- source save R is still valid;
- dirty remains true;
- journal record for R is not cleared;
- the later scheduled cycle persists R+1.

This is mandatory.

## 8. Journal clearing

If source save succeeds and the captured revision is still the current latest revision:

```text
if recoveryId != null:
    best-effort platform.recovery.clear(recoveryId)
```

Keep the opaque `recoveryId` token in memory for the same logical document even after a successful clear; a future checkpoint may recreate that record using the same lineage id.

Clear behavior:

- ordinary read/write clear failure does not turn a successfully saved document dirty and does not block editing;
- leave the stale journal record in place;
- `recovery-error` from clear enters fail-closed recovery because authoritative Rust state is no longer trusted;
- never clear the journal when a newer editor revision exists than the source-saved snapshot.

## 9. Conflict and failure behavior

Autosave never opens a modal or native dialog.

### Source conflict

```text
journal checkpoint succeeds
→ Normal Save returns conflict
→ source file untouched
→ dirty remains true
→ saveState = conflict
→ recovery record remains
```

Later edits may checkpoint a newer recovery revision and retry the conflict-safe save. No force overwrite.

### Source read/write failure

```text
journal checkpoint succeeds
→ source save fails
→ dirty remains true
→ saveState = error
→ recovery record remains
```

### Journal failure + source success

A failed journal checkpoint does not invalidate a successful conflict-safe source save.

If source save succeeds for the current latest revision:

- dirty may clear under the normal revision/session guard;
- saveState returns idle;
- stale older recovery data may be best-effort cleared when an id exists.

### Journal failure + no successful source persistence

Keep dirty and the existing compact error/conflict state. R6.5D will decide whether a destructive transition may proceed; C does not weaken the Dirty Guard.

## 10. Explicit Save

Cmd/Ctrl+S becomes an immediate persistence flush, not a separate persistence algorithm.

Rules:

- cancel/promote any pending debounce timer so it cannot later duplicate/cross identity;
- preserve B1 behavior: if first-edit materialization is in flight, await it and re-check session state;
- enqueue the same checkpoint → source-save persistence cycle immediately;
- with a FileSession, return the resulting Normal Save outcome to the existing command/UI path;
- with no FileSession after materialization, perform a recovery checkpoint attempt for the current dirty snapshot, then return `needs-save-as`; existing Save As UI behavior remains;
- never let explicit Save race a queued autosave or materialization into multiple source identities.

## 11. Identity-transition interaction

A timer that has not yet fired is not part of `writeTail`. Therefore it must never be allowed to cross a document identity transition.

For New/Open/Save As and Close admission:

```text
set editor readonly
→ promote any pending autosave timer into the write lane
→ await drainWriteLane()
→ re-check recovery state
→ continue existing dirty/guard/identity behavior
```

This rule applies to both:

- shared `runIdentityOperation(...)`;
- `runCloseIdentity()`.

If the timer had already fired and its task is already on the write lane, normal `drainWriteLane()` is sufficient.

Do not merely cancel a pending timer and discard that persistence opportunity before the drain.

After a canceled identity operation restores editing, if the current document is still dirty and no persistence work is pending, re-arm autosave.

R6.5C otherwise preserves the existing Dirty Guard behavior. R6.5D is the phase that removes routine Save / Discard / Cancel prompts once journal durability is used as a transition guarantee.

## 12. First-edit materialization interaction

Keep R6.5B1 materialization unchanged as the first persistence action for a new Untitled document.

Typical path:

```text
first edit
→ materialization queued immediately
→ autosave debounce also becomes pending
```

Because both ultimately use the same write lane:

- materialization runs first;
- if it persists the exact latest revision and clears dirty, the later normal autosave task may skip as clean;
- if the user typed newer edits while materialization was in flight, dirty remains true and autosave persists the newer revision;
- if materialization fails and the document remains Untitled, autosave still checkpoints the current Markdown to Recovery Journal but does not invent a source path or invoke Save As.

## 13. UI behavior in C

No new UI.

Routine successful autosave is silent:

- no Saved toast;
- no Saving toast;
- no spinner;
- no modal;
- no focus movement.

Keep the existing dirty dot/saveState presentation for R6.5C so implementation state remains observable during this high-risk slice. Final quiet presentation cleanup belongs to R6.5D after transition semantics are proven.

Conflict/error continues using the existing compact non-destructive state; autosave itself does not open the existing lifecycle error dialog.

## 14. Non-goals

R6.5C does not implement:

- quiet New/Open/Close;
- removal of Dirty Guard;
- recovery discovery/list/restore UI;
- Workspace UI/settings/switching;
- source watcher/polling;
- force overwrite;
- source-mode/CodeMirror/R7;
- settings/themes/export/R8;
- new dependency;
- unrelated UI refactor.

## 15. Targeted verification only

Do not run full regression or system-level acceptance in this slice.

Use targeted renderer tests, primarily `test/document-lifecycle.test.ts`, with fake timers.

Must cover at least:

- 700 ms trailing debounce coalesces rapid edits;
- continuous edits trigger persistence by the 5000 ms max wait;
- normal autosave defers while IME composition is active;
- timer callback only enqueues; Markdown is read at write-task start;
- one captured markdown/revision is used for journal and source save;
- checkpoint occurs before Normal Save;
- no parallel persistence tasks;
- edit during in-flight persistence schedules a later cycle;
- checkpoint success stores/reuses one recoveryId;
- successful New/Open reset recoveryId; Save As/materialization preserve lineage;
- journal failure + source success still clears dirty for the matching revision;
- journal failure + source failure/no source keeps dirty/error;
- checkpoint recovery-error fails closed and does not source-save;
- source conflict leaves source untouched semantics represented as dirty/conflict and keeps journal;
- source write failure keeps journal + dirty/error;
- source save success with no newer edit best-effort clears journal;
- source save success with newer edit does not clear journal and does not clear dirty;
- ordinary clear failure does not undo a successful source save;
- clear recovery-error fails closed;
- pending debounce is promoted into write lane before New/Open/Save As/Close drain;
- canceled identity operation re-arms autosave when still dirty;
- Cmd/Ctrl+S immediately flushes the same persistence path;
- failed materialization can still checkpoint Untitled without Save As;
- clean materialized revision does not cause unnecessary duplicate source write.

If `DocumentPort.isComposing()` is added, run the targeted editor-port tests covering that narrow adapter behavior too.

Suggested commands only:

```text
pnpm vitest run test/document-lifecycle.test.ts
pnpm vitest run test/document-port.test.ts   # only if that file is affected/present
pnpm typecheck
```

Run a narrower equivalent if test filenames differ.

Do not run for ordinary R6.5C implementation/review:

- full `pnpm test`;
- full `cargo test`;
- production build;
- full desktop E2E;
- host-level accessibility/real-input acceptance.

Those return at R6.5E Phase Gate.

## 16. Acceptance boundary

R6.5C PASS means the persistence pipeline is architecturally and deterministically tested.

It does **not** mean R6.5 is complete.

R6.5D must still use journal durability to implement quiet New/Open/Close safely, and R6.5E must perform integration/adversarial/full real-app acceptance.