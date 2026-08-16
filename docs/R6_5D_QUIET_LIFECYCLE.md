# Alizarin — R6.5D Recovery Access + Quiet Lifecycle

Status: **Binding Plan / Design Gate**

Parent phase: `docs/R6_5_QUIET_PERSISTENCE.md`.

R6.5B1/B2/C are complete. D is split into two reviewable PRs because journal-only durability must be actually recoverable before New/Open/Close are allowed to rely on it silently.

- **R6.5D1 — Recovery Access**
- **R6.5D2 — Quiet New/Open/Close**

This split does not expand product scope. It only orders the safety dependency correctly.

---

# R6.5D1 — Recovery Access

## 1. Goal

A Recovery Journal record must be user-recoverable through Alizarin before D2 treats that record as sufficient protection for a destructive identity transition.

D1 does **not** yet remove the existing Dirty Guard.

The recovery path is a detached recovered document. Restoring recovery content must never silently overwrite or reattach to the original source file.

## 2. Product behavior

When the app discovers one or more recovery records:

- normal editing still opens as today;
- show one quiet, non-modal recovery notice: **Recovered changes are available** with a **Review** action;
- add **Recover Changes…** to the Document menu while candidates exist;
- Review opens one compact Alizarin-owned dialog listing recovery candidates newest-first;
- each usable row shows a Rust-derived display name and timestamp plus **Open**;
- unreadable/corrupt records remain visible as unavailable recovery items and are never auto-deleted;
- closing the dialog means **Later**, not discard.

D1 does not add a destructive “Discard recovery” action. Records are cleared only after their content has another durable representation through the normal persistence rules.

Use existing shadcn/Base UI primitives and semantic tokens. No new UI library.

## 3. Rust read-only recovery APIs

Add exactly two named privileged recovery commands:

```text
list_recovery_candidates()
read_recovery(recoveryId)
```

Caller identity comes from `WebviewWindow`; validate the caller before accessing private recovery storage.

Do not accept arbitrary paths, source paths, window labels, baselines or session ids from renderer.

### Candidate metadata

Conceptual renderer result:

```ts
type RecoveryCandidate = {
  recoveryId: string
  status: 'ready' | 'unreadable'
  displayName: string
  updatedAtUnixMs: number
}
```

Rules:

- `displayName` is Rust-derived presentation data only: source file basename when available, otherwise `Untitled`; never return canonical source path;
- list recovery records newest-first;
- missing recovery directory => empty list;
- only UUID-named record files are considered recovery records;
- malformed/version-mismatched/identity-mismatched records are not deleted;
- one bad record must not hide unrelated valid records; expose it as `unreadable` using safe filename/metadata-derived presentation where possible;
- listing is read-only and creates no recovery directory.

### Read result

```ts
type ReadRecoveryResult = {
  recoveryId: string
  markdown: string
  editRevision: number
  displayName: string
}
```

`read_recovery`:

- parses `recoveryId` as UUID;
- derives the exact private record path in Rust;
- reuses the B2 internal read helper and identity/version validation;
- returns logical Markdown and presentation metadata only;
- never returns canonical source path/baseline/sourceSessionId to renderer;
- read failure preserves the record.

The original source path is provenance only and is never used as write authority during recovery restore.

## 4. Renderer platform boundary

Add only:

```text
platform.recovery.listCandidates()
platform.recovery.read(recoveryId)
```

Keep existing checkpoint/clear APIs.

No generic filesystem API.

## 5. Recovery UI state

Candidate list/dialog visibility is presentation state local to the recovery UI/App composition. Do not add recovery records or Markdown to Zustand.

Refresh candidates:

- once after the current window/editor is ready;
- when the user opens Recover Changes…;
- after a successful recovery record clear that is already known to the renderer.

Do not poll the recovery directory.

## 6. Restore lifecycle

Add one controller entry:

```text
restoreRecovery(recoveryId)
```

It uses the existing identity lane and, in D1 only, the existing Dirty Guard if the current document is dirty.

Use the existing `opening` transition presentation; do not add a new transition enum solely for recovery.

After readonly admission + write-lane drain + existing D1 dirty guard:

```text
read_recovery(recoveryId)
→ replace editor Markdown with recovered Markdown
→ clear current Rust active FileSession using the existing clearActive path
→ commit renderer as a detached recovered logical document
```

If editor replacement fails, current identity/content stays active.

If `clearActive` fails after editor replacement, use the same rollback/fail-closed rule as New: restore previous Markdown best-effort and enter recovery-error if authority cannot be reconciled.

On successful restore:

```text
sessionId = null
displayPath = "Recovered — <displayName>"
dirty = true
editRevision = max(1, recovered editRevision)
saveState = idle
recoveryId = null
recoveryOriginId = recovered recoveryId (origin token only)
```

The programmatic restore must not emit a user-edit signal.

The existing recovery record remains in place after Open as an immutable origin token (`recoveryOriginId`). It is the durable copy until another durable representation exists. The active mutable `recoveryId` is reset to `null` so that Rust generates a fresh, distinct UUID for this window/lineage on its next autosave or explicit save checkpoint. Multiple windows restoring the same candidate therefore never share a mutable journal id or race against each other's checkpoints/clears.

The recovered document is detached from its original source. Explicit Save therefore follows the existing no-session Save As path. A later real user edit may use the existing B1 materialization path because this is now a new recovered logical document, not an Open of the original external file.

## 7. Clearing recovery after durable representation

D1 closes stale-record holes introduced by restoring an existing lineage.

### Successful Fresh Checkpoint

When a restored document performs its first checkpoint and receives a new active `recoveryId`:
- if the captured revision is still the latest revision, the new checkpoint is now the durable representation;
- await `platform.recovery.clear(recoveryOriginId)` in the same write-lane task;
- ordinary typed read/write clear failure leaves the stale origin record without failing the cycle;
- `recovery-error` or unknown clear error enters fail-closed recovery.

### Successful Save As / Save / Materialization

If a current recovery lineage (`recoveryId` and/or `recoveryOriginId`) exists and Save As / Save / Materialization successfully persists the exact current revision:

- clear the set of active `recoveryId` and `recoveryOriginId` tokens;
- await `platform.recovery.clear(id)` before leaving the owned identity / write-lane task;
- ordinary typed read/write clear failure does not undo the successful durable save;
- `recovery-error` or unknown clear error enters fail-closed recovery.

If materialization or save saved an older revision while a newer edit exists, do **not** clear the journal.

No fire-and-forget clear is allowed.

## 8. D1 non-goals

Do not implement in D1:

- quiet New/Open/Close;
- removal of Dirty Guard;
- auto-overwrite/reattach to original recovery source;
- merge/conflict resolution UI;
- automatic deletion of corrupt/stale recovery records;
- watcher/polling;
- Workspace UI/settings;
- Source Mode/R7;
- new dependency;
- generic filesystem access;
- unrelated UI refactor.

## 9. D1 targeted verification

Rust targeted tests:

- missing recovery directory => empty list and no directory creation;
- valid records list newest-first;
- candidate exposes basename/Untitled only, never canonical path;
- unreadable/corrupt/version mismatch remains on disk and does not hide other candidates;
- read by valid recoveryId returns exact markdown/revision;
- read identity mismatch/version mismatch => typed read failure and no deletion;
- invalid/unregistered caller fails before filesystem side effect.

Renderer/platform tests:

- exact list/read invoke shape contains no path/session/baseline/window label;
- startup notice appears only when candidates exist;
- Review/menu opens candidate dialog;
- unreadable candidate cannot be opened but remains visible;
- restore uses identity lane and existing D1 Dirty Guard;
- restore success becomes detached session-null dirty recovered identity, preserves recoveryOriginId, active recoveryId resets to null and receives a fresh Rust-issued id;
- restore clearActive failure rolls back/fails closed correctly;
- successful Save As clears current recovery record without losing durable save on ordinary clear failure;
- restored first-edit materialization clears journal only when its revision is latest;
- no automatic write to original source.

Use targeted renderer/editor/Rust tests only. A single focused desktop E2E may be added only if the recovery dialog cannot be meaningfully verified below desktop runtime; do not run the full E2E suite.

Do not run full regression, production build, host-level real-input acceptance or system accessibility here. Those belong to R6.5E.

---

# R6.5D2 — Quiet New / Open / Close

## 10. Goal

Remove the routine Save / Don’t Save / Cancel interruption from New/Open/Folder-entry Open/Recovery Restore/Close **only after** the exact latest revision is durably protected.

`dirty` remains an internal “current editor revision not confirmed at source” state. It is not itself a reason to show a routine modal.

## 11. Protection result

Refactor the existing persistence core minimally so identity code can distinguish source outcome from durability.

Conceptual private result:

```ts
type PersistenceCycleResult = {
  outcome: NormalSaveOutcome
  latestProtected: boolean
}
```

`latestProtected = true` only when the captured revision is still the current revision and at least one is true:

1. that revision was successfully checkpointed to Recovery Journal; or
2. that revision was successfully persisted to the real source file.

Public Cmd/Ctrl+S keeps its existing public `NormalSaveOutcome`; it may map from the private detailed result. Do not create a second save algorithm.

No persistent “protected revision” registry/state is needed. D2 re-evaluates protection from the stabilized current snapshot when a destructive identity transition needs it.

## 12. Quiet identity admission

For New/Open/Folder-entry Open/Recovery Restore and Close:

```text
acquire existing identity lane
→ identityActive = true
→ set editor readonly
→ promote any timer/composition-suspended autosave into write lane
→ drain write lane
→ re-check recovery-error
→ if current document clean: protected, continue
→ if dirty: run one forced current persistence cycle while editor is stabilized
→ inspect latestProtected
```

The forced cycle reuses the same checkpoint → conflict-safe Normal Save logic and same single snapshot rules from R6.5C. No new queue/service.

Because identity admission is readonly and the write lane has drained, the private persistence core may execute directly inside the owned identity operation without re-entering the public write-lane API. Public Save remains blocked by `identityActive`.

## 13. Proceed rules

### Source save succeeds

```text
latestProtected = true
source is current
dirty may clear
journal may clear
→ continue New/Open/Close quietly
```

### Journal succeeds, source conflicts or source write/read fails

```text
latestProtected = true
source remains untouched
dirty may remain true
saveState remains conflict/error while old document is active
recovery record remains
→ continue New/Open/Close quietly
```

This is the core quiet-persistence behavior. Never force overwrite the source.

When New/Open commits a new identity, normal identity state replacement makes the old dirty/conflict presentation irrelevant. The old recovery record remains discoverable through D1.

When Close destroys the window, the recovery record remains discoverable on the next launch.

### Journal fails, source save succeeds

```text
latestProtected = true
→ continue quietly
```

A successfully persisted source is sufficient durability.

### Neither journal nor source protects the latest revision

```text
latestProtected = false
→ DO NOT discard/switch/close
```

No Discard bypass is allowed here.

This is an actual error state, not routine dirty state. Reuse the existing recoverable conflict/write-error surface so the user can choose Save As where available or keep editing. Save As success may then allow the pending transition to continue; dismiss/Keep Editing cancels the pending transition.

Unknown/recovery-error still enters the existing fail-closed recovery state.

## 14. Dirty Guard after D2

Routine Dirty Guard is no longer invoked by:

- New;
- native Open;
- Files-sidebar Open;
- Close.

Do not simply delete dirty checks. Replace them with the protection gate above.

The Dirty Guard component/presenter may be removed from active wiring if no remaining production path uses it, but do not perform unrelated component cleanup/refactoring in the same PR.

Save As remains an explicit user preservation action and keeps its current native-dialog behavior.

## 15. Cancellation/focus

If native Open is canceled after the old revision was protected:

- keep the current document active;
- keep its current dirty/conflict/error state as appropriate;
- restore editable/focus through the existing identity wrapper;
- re-arm autosave if still dirty.

If a protection failure dialog is dismissed/Keep Editing:

- cancel the pending New/Open/Close;
- keep current content and identity;
- restore editable/focus;
- re-arm autosave if dirty.

No routine focus change or toast is added on successful quiet transitions.

## 16. Close

Close follows the same protection gate.

- clean => destroy;
- dirty + latestProtected => destroy quietly;
- dirty + not protected => keep window open and surface the actual protection failure;
- existing fail-closed `recovery-error` window may still use the existing **Close Window** destroy path; do not try to resume document operations from recovery-error.

Destroy failure still enters recovery-error.

## 17. D2 non-goals

Do not add:

- recovery merge/overwrite into original source;
- force overwrite;
- new recovery store/registry;
- watcher/polling;
- Workspace UI/settings;
- Source Mode/R7;
- new dependencies;
- unrelated UI redesign.

## 18. D2 targeted verification

Use deterministic targeted lifecycle tests for at least:

- clean New/Open/Close has no Dirty Guard;
- dirty + source-save success proceeds quietly;
- dirty + journal success + source conflict proceeds quietly and keeps journal;
- dirty + journal success + source write failure proceeds quietly and keeps journal;
- journal failure + source success proceeds quietly;
- journal failure + source failure blocks transition;
- journal failure + source conflict blocks transition;
- protection failure Save As success allows pending transition;
- protection failure dismiss/Keep Editing cancels transition and restores editing;
- latest revision stale guard: older checkpoint/save cannot authorize transition if a newer revision exists;
- pending timer and composition-suspended persistence are promoted/drained before protection decision;
- native Open cancel after successful protection leaves old document active;
- Files-sidebar Open uses same protection semantics;
- Close with journal-only durability destroys and leaves recovery record;
- recovery-error Close keeps the existing direct-destroy behavior;
- no routine Dirty Guard presenter call on the quiet paths.

Run only targeted lifecycle/UI tests and typecheck. Add a focused desktop E2E only for a specific cross-runtime behavior that cannot be covered deterministically otherwise.

Full regression, complete desktop E2E, adversarial review, real macOS app, native dialogs, crash/restart/recovery and actual Documents/Alizarin behavior remain R6.5E.

## 19. Acceptance boundary

D1 PASS means journal content is genuinely accessible to the user without source overwrite authority.

D2 PASS means routine New/Open/Close may rely on journal/source durability without routine Save/Discard/Cancel interruption.

Neither individually completes R6.5. R6.5E remains the integration/adversarial/real-app gate.