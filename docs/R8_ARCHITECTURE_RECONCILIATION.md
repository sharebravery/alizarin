# Alizarin R8 — Architecture Reconciliation

Status: **BINDING — Post-R8C3 reconciliation before R8C4**

This document reconciles the architecture that actually exists on `main` after R8C3 and freezes the transition/ownership contract for R8C4. It does not expand product scope.

## 1. Precedence and purpose

Product behavior remains authoritative in this order:

1. `R8_PRODUCT_AMENDMENT.md`
2. this document for post-R8C3 technical/concurrency semantics
3. `R8_ARCHITECTURE_REVIEW_RESOLUTION.md`
4. `R8_ARCHITECTURE.md` and `R8_DRAG_MOVE_ARCHITECTURE.md`
5. lifecycle/file-safety/design documents where they do not conflict with the above

This document is intentionally implementation-specific enough to prevent execution drift, but it does not authorize a second lifecycle, router, window registry, path-owner registry, or filesystem authority.

## 2. Authority map remains unchanged

### `Documents`

The only authority for:

- `WindowState`;
- `FileSession`;
- canonical `path_owners`;
- `PendingDocumentOp`;
- each registered window's `FolderContext` navigation state.

`FolderContext` is navigation context only. It never owns a file.

### `DocumentLifecycleController`

The only renderer authority for:

- dirty/revision state;
- document transition presentation;
- the existing `recovery-error` latch;
- renderer readonly/editable admission;
- the existing identity lane, write lane, autosave and quiet-protection behavior.

It never becomes canonical path or FileSession authority.

### `PathLanes`

Filesystem serialization only. They never own identity.

### `BootstrapCoordinator`

Synchronization only for:

- `main` bootstrap generation;
- hidden/ready/destroy bootstrap state;
- coordinated secondary bootstrap;
- the C3 main-recovery synchronization seam.

It must not absorb App Quit state.

### `ExternalOpenCoordinator`

Synchronization only for:

- pre-ready ingress handoff;
- strict FIFO external-open requests;
- `Routing` / `Dispatched` / `Recovering` in-flight state;
- external-open liveness/wake;
- the projected `quit_preparing` drain gate.

`quit_preparing` is not App Quit authority.

### `AppQuitCoordinator`

R8C4 adds one synchronization-only `AppQuitCoordinator`.

It may own only:

- the current monotonic opaque quit token;
- app-quit phase;
- window-route admission state and active route-lease count;
- the token's temporary participant/ACK barrier state.

It must never store Markdown, `FileSession`, canonical paths, `FolderContext`, dirty/revision state, `PendingDocumentOp`, or a durable second window registry.

## 3. AppQuitCoordinator state machine

The only steady transitions are:

```text
Idle
  -> Sealing
  -> Preparing
  -> Committing

Preparing
  -> Aborting
  -> Idle
```

A pre-participant sealing failure is the only additional rollback:

```text
Sealing
  -> Idle
```

That rollback is allowed only after route/external admission has been restored. It does not create an `Aborting` participant phase because no participant snapshot was successfully frozen.

`Committing` is terminal for the process lifetime.

The token is process-local, monotonic and opaque. Re-entrant native/menu/OS Quit requests while a token is active coalesce onto the same attempt. They never create a second token or participant snapshot.

## 4. WindowRouteAdmission and the route lease

R8C4 must close the race between a Quit participant snapshot and a route that has already started but has not yet registered/bootstrapped its destination window.

`AppQuitCoordinator` therefore owns a linearizable `WindowRouteAdmission` gate plus an active `WindowRouteLease` count.

### 4.1 Acquisition rule

A top-level semantic route must acquire exactly one route lease before it can enter any path that may:

- transition `main` from `Absent` to `Bootstrapping`;
- register a new `main` or `editor-*` in `Documents.windows`;
- build a new native editor window.

Covered roots include:

- public `ensure_main` / Go to Workspace;
- New Document routing;
- global Open File;
- Open Recent;
- Open in New Window;
- external OS-open routing.

Do not independently reacquire nested leases. Internal `ensure_main` / router helpers reached from a leased top-level route must consume the existing lease/proof. There must be no nested lease deadlock or double counting.

A focus-only / already-owned route may release once it has conclusively established that no new window can be created by that route.

### 4.2 Lease lifetime

A route lease protects **window membership/readiness**, not the entire document-open lifecycle.

For a route that creates a window, the lease remains active until one of these membership-stable outcomes is reached:

1. the newly registered destination has installed all required renderer readiness listeners (including C4 prepare/abort listeners), has reported window ready, and the route is no longer in the external `Routing` phase — it is now `Dispatched`, `Recovering`, or otherwise fixed to that ready destination; or
2. the route failed and every newly registered/native destination created by that route has completed authoritative destroy/remove cleanup.

The lease must not be held through the later renderer document commit, quiet-protection UI, or the full lifetime of an external `Dispatched`/`Recovering` request. Those operations serialize behind the existing renderer identity lane after the participant has become safe to snapshot.

No synchronous mutex guard may be held across an await. Lease waiting/release is event-driven; no timeout, sleep or polling is allowed.

## 5. Sealing and participant freeze

Quit begins:

```text
Idle
-> Sealing
-> atomically close WindowRouteAdmission
-> ExternalOpenCoordinator.set_quit_preparing(true)
-> event-driven wait active WindowRouteLease count == 0
-> short Documents lock
-> snapshot current Documents.windows labels only
-> unlock Documents
-> Preparing
```

Closing route admission happens before projecting `external_open.quit_preparing`. Therefore an external request that slips into `Routing` in that narrow interval still cannot create a late window: it is denied a route lease and retained as described below.

If the `Documents` snapshot cannot be obtained (for example the lock is poisoned), Quit must fail closed before participant dispatch:

```text
Sealing
-> restore route admission
-> ExternalOpenCoordinator.set_quit_preparing(false)
-> wake external drain
-> Idle
```

The process must not exit from an untrusted/unknown participant snapshot.

The participant snapshot copies labels only. It does not copy window identity state, paths, sessions, folder context, dirty state or pending document ops.

## 6. C3 external-open interaction

### Routing request without a lease

If `take_next_for_drain()` already moved request A to `Routing`, but Quit seals before A acquires a route lease:

```text
route lease admission -> typed `quitting`
-> no window registration/build
-> restore exact request A to FIFO head
-> clear its Routing in-flight state
-> wait for the normal abort/reopen wake
```

`quitting` is distinct from ordinary document/path `Busy`; do not overload Busy semantics.

If Quit commits, the process exits and retained requests disappear naturally. If Quit aborts, external drain resumes in original FIFO order.

### Route that already owns a lease

If A acquired its route lease before sealing, Sealing waits for A. A is allowed to reach a membership-stable outcome. Only after its lease releases may the participant snapshot occur, so a destination created by A cannot escape the barrier.

### Already `Dispatched` / `Recovering`

C3 requests already fixed to a ready destination do not hold a route lease and are not canceled merely because Quit starts. Their renderer work may finish while Quit preparation queues behind the same identity lane. Commit does not wait for the external request object itself to disappear; user-approved App Quit may terminate remaining external-open bookkeeping.

## 7. Participant state and prepare-dispatch barrier

After a successful snapshot, the coordinator creates temporary token-local participant entries, initially `AwaitingPrepare`.

Rust then emits one `app-quit-prepare-requested { token }` event to every surviving participant.

Preparation dispatch has a barrier of its own:

- ACKs may be recorded while the emit sweep is in progress;
- the coordinator must not transition to `Aborting` or `Committing` until the full prepare emit sweep is complete;
- after the sweep, evaluate the recorded state once: any rejection/failure -> `Aborting`; otherwise all surviving participants prepared -> `Committing`; otherwise remain `Preparing`.

This guarantees every surviving participant has been offered the prepare event before the first global abort can be emitted.

If prepare emission fails because the participant was authoritatively destroyed, `WindowEvent::Destroyed` removes it. If emission fails while the destination still exists, treat that participant as failed and abort after the dispatch sweep; never silently count it as prepared.

## 8. Renderer quit latch and preparation

C4 adds a controller-private `quitAttempt` latch. It is not added to `DocumentLifecycleState.transitionState` and is not a second document lifecycle.

The latch contains only token-local synchronization such as:

- token;
- phase (`preparing` / `prepared` / `aborting`);
- whether this attempt successfully established editor readonly state.

The prepare listener must install/validate this latch synchronously before enqueueing async identity work. Once installed, new public document/window-affecting commands are rejected/coalesced as `quitting` for the duration of the attempt. An identity/close operation already admitted before the latch was installed may finish ahead of prepare; if it destroys the window, authoritative `Destroyed` removes the participant.

A newly requested normal Close after the latch is installed must not start a second destructive flow during Quit.

### 8.1 Healthy preparation

`prepareAppQuit(token)` queues on the existing identity lane and reuses existing primitives:

```text
install quitAttempt synchronously
-> identity lane
-> setEditable(false)
-> promote pending autosave into write lane
-> drain write lane
-> re-check recovery-error
-> read exact current Markdown
-> existing runQuietProtectionGate()
-> exact latest revision protected
-> mark this quitAttempt Prepared
-> report prepared ACK
-> KEEP editor readonly
```

Do not copy Save, Save As, autosave, dirty guard, recovery journal, or identity algorithms.

If quiet protection needs the existing Save As / error UI, it remains inside the existing identity lane.

### 8.2 Recovery-error

A controller already in `recovery-error` immediately approves preparation without another protection gate or destroy.

If the controller enters `recovery-error` while preparation is draining/protecting, that is also an approved prepared outcome: it remains fail-closed/read-only and reports Prepared. Abort never pretends such a controller became healthy again.

### 8.3 Rejection

Editor-unavailable admission failure or a user/protection cancellation rejects preparation. The rejecting renderer does not independently restore normal command admission. It keeps the quit latch until the global abort event arrives.

## 9. Rust event/ACK protocol

The binding cross-boundary protocol is:

```text
Rust -> window: app-quit-prepare-requested { token }
window -> Rust: report_app_quit_prepared(token)
window -> Rust: report_app_quit_rejected(token)

Rust -> window: app-quit-abort-requested { token }
window -> Rust: report_app_quit_aborted(token)
```

All report commands derive the caller window from the invoking `WebviewWindow`; the renderer never supplies a window label.

Validation requires:

- current token matches;
- caller belongs to the frozen participant set;
- current coordinator phase accepts that report;
- the participant's local barrier state accepts that transition.

Stale token, wrong caller, wrong phase and duplicate reports are side-effect-free. Idempotent same-result duplicates may return success, but they never advance the barrier twice.

A Prepared report that arrives after the coordinator has already entered `Aborting` must not resurrect or commit the attempt.

## 10. Global abort

The first recorded rejection/failure after the prepare dispatch sweep transitions:

```text
Preparing -> Aborting
```

Rust emits `app-quit-abort-requested { token }` to every surviving participant that received Prepare — including participants that are still preparing, already prepared, or were the rejector.

`abortAppQuit(token)` queues on the same renderer identity lane. If preparation is still running, abort waits behind it; it does not run concurrently with the preparation task.

Healthy participant abort:

```text
restore editable only if this attempt established readonly
-> restore focus only when safe
-> re-arm autosave when dirty and needed
-> clear quitAttempt
-> report aborted ACK
```

Recovery-error participant abort:

```text
remain readonly
-> clear quitAttempt
-> report aborted ACK
```

Rust remains in `Aborting` until every surviving participant either reports aborted or is authoritatively destroyed.

Only then:

```text
Aborting
-> Idle
-> reopen WindowRouteAdmission
-> ExternalOpenCoordinator.set_quit_preparing(false)
-> wake external drain
```

No participant may reopen global routing/external admission itself.

If abort event delivery fails to a still-live participant, remain fail-closed in `Aborting`; do not reopen the app around a participant that may still be frozen. Destruction of that participant is an event-driven terminal path.

## 11. Commit and ExitRequested

Only after the full prepare dispatch sweep is complete and every surviving participant is Prepared:

```text
Preparing
-> Committing
-> issue exactly one app.exit
```

During `Committing`:

- prepared healthy windows remain readonly;
- recovery-error windows remain readonly;
- route admission remains closed;
- external drain remains closed;
- no abort/reopen path exists.

Native menu Quit enters the Rust app-quit seam directly; it is not dispatched to the focused renderer as Close Window.

`RunEvent::ExitRequested`:

- in `Committing`: allow exit;
- otherwise: `prevent_exit()` and request/coalesce the same app-wide Quit attempt.

The previous C3 last-window/external-work exit guard is subsumed by this C4 coordinator. It must not independently veto the already-approved `Committing` exit.

## 12. WindowEvent::Destroyed

Authoritative cleanup ordering remains:

```text
BootstrapCoordinator cleanup
-> Documents.remove_window
-> ExternalOpenCoordinator destination cleanup
-> AppQuitCoordinator.on_window_destroyed(label)
```

The quit callback only removes that label from the token-local participant barrier and re-evaluates `Preparing` / `Aborting`. It never performs document/session/bootstrap cleanup itself.

A participant destroyed by a close operation admitted before quit preparation cannot strand the barrier.

## 13. Renderer readiness

Every editor window must install both C4 listeners before it reports ready:

- `app-quit-prepare-requested`;
- `app-quit-abort-requested`.

Their listener-ready flags join the existing `App.tsx` readiness barrier. This extends the C3 pattern; it does not introduce a second readiness system.

Therefore a route lease may regard a newly created window as participant-ready only after the existing `reportWindowReady()` readiness contract includes these listeners.

## 14. Zero-static-window remains authoritative

`tauri.conf.json` with `windows: []` is the current startup architecture.

Legacy static-main helpers such as:

- `INITIAL_MAIN_GENERATION`;
- `drive_initial_main_bootstrap`;
- `spawn_initial_main_bootstrap`;

are non-authoritative compatibility residue. C4 must not call, extend, or revive the static-main path. Removal may be deferred to R8E1 compatibility cleanup.

## 15. C4 acceptance matrix

C4 is blocked unless targeted production-bound tests cover at least:

- route admission close vs lease acquisition is linearizable;
- a top-level route owns one lease only; nested ensure/router helpers do not reacquire;
- a lease acquired before Quit delays participant snapshot;
- created-window lease does not release before renderer quit listeners + normal readiness are installed;
- created-window failure does not release until authoritative destination cleanup is complete;
- no window can register after participant freeze;
- the `main` Bootstrapping-before-Documents registration gap cannot escape the barrier;
- external `Routing` before seal either completes under its prior lease or returns typed `quitting` and is restored to FIFO head;
- `quitting` is not collapsed into ordinary `Busy`;
- pending OS-open resumes in FIFO order after abort;
- pending OS-open cannot create a late participant during Quit;
- Sealing snapshot failure restores both route and external admission and never exits;
- re-entrant Quit uses one token and one participant snapshot;
- stale/wrong-token/wrong-window/wrong-phase/duplicate ACKs are side-effect-free;
- full prepare dispatch completes before abort/commit evaluation;
- prepare emit failure to a surviving window cannot count as Prepared;
- renderer prepare/abort listeners are installed before `reportWindowReady()`;
- prepare installs the quit latch before async identity work;
- new ordinary document/window-affecting commands are blocked after latch installation;
- an already-admitted Close may finish and `Destroyed` removes the participant;
- prepare queues on the existing identity lane and reuses the existing write lane/quiet-protection gate;
- exact latest revision is protected before healthy Prepared;
- healthy Prepared remains readonly until commit/abort;
- recovery-error at start or arising during prepare approves without destroy and remains readonly;
- one rejection aborts the whole token;
- no rejector/prepared participant restores before the global abort event;
- abort queues behind an in-progress prepare on the same identity lane;
- abort waits for every surviving ACK or `Destroyed`;
- healthy abort restores editable/focus/autosave only where safe;
- recovery-error abort remains readonly;
- abort-delivery failure to a live participant does not reopen app admission;
- participant `Destroyed` cannot strand either Preparing or Aborting;
- all surviving Prepared causes exactly one `app.exit`;
- `ExitRequested` is allowed only in `Committing`;
- App Quit introduces no second document lifecycle, router, window registry, or ownership registry.

## 16. R8 after C4

C4 is the last R8 slice allowed to add a core concurrency coordinator.

R8D Export/Print must use ephemeral output and must not mutate `Documents`, `FileSession`, active identity, dirty state or recovery lineage.

R8E geometry may persist supported `main` geometry only. It must not restore window count, secondary sessions, document identity, visibility, or historical `editor-*` labels.
