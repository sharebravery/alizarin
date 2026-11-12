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
- window-route admission state, monotonic opaque route-admission ids, active route-lease count, and lease-handoff records scoped to the exact destination window instance;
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

That rollback uses the single token-checked admission-reopen publication in §5. It does not create an `Aborting` participant phase because no participant snapshot was successfully frozen.

`Committing` is terminal for the process lifetime.

The token is process-local, monotonic and opaque. Re-entrant native/menu/OS Quit requests while a token is active coalesce onto the same attempt. They never create a second token or participant snapshot.

## 4. WindowRouteAdmission and the route lease

R8C4 must close the race between a Quit participant snapshot and a route that has already started but has not yet registered/bootstrapped its destination window.

`AppQuitCoordinator` therefore owns a linearizable `WindowRouteAdmission` gate plus an active `WindowRouteLease` count.

Every lease and handoff that names a destination uses an exact, immutable `WindowInstanceId`, not a reusable label alone:

- `main` is `{ label: "main", generation }`, where `generation` is the existing bootstrap ticket embedded at native-window birth and returned by `identity()`;
- an `editor-*` instance is its existing process-monotonic, never-reused label.

This is ephemeral synchronization provenance, not a second window registry. `BootstrapCoordinator` remains the authority for the current `main` generation, `Documents.windows` remains the participant/membership authority, and Rust still derives command callers from `WebviewWindow`.

### 4.1 Acquisition rule

A top-level semantic route must acquire exactly one route lease before it can enter any path that may:

- transition `main` from `Absent` to `Bootstrapping`;
- register a new `main` or `editor-*` in `Documents.windows`;
- build a new native editor window.

Covered roots include:

- the one-shot zero-static normal-startup path from `RunEvent::MainEventsCleared` / `LaunchNormalWorkspaceMain`;
- public `ensure_main` / Go to Workspace, including the native-menu entry;
- New Document routing;
- global Open File;
- Open Recent;
- Open in New Window;
- external OS-open routing;
- Show in Workspace when it may recreate `main`.

Do not independently reacquire nested leases. Internal `ensure_main` / router helpers reached from a leased top-level route must consume the existing lease/proof. There must be no nested lease deadlock or double counting.

Acquire at the last safe top-level boundary before window selection/bootstrap can begin. In particular, Open File does not hold a route lease while the native picker is open, and Files/Recent/Show-in-Workspace may finish non-mutating target resolution first. If admission closes before the resolved target enters the router, that route returns typed `quitting` and creates/emits nothing.

The zero-focused-window native menu path has these unique semantic roots:

- New Document calls the same leased `route_new_document` root and its `new-document-requested` admission handoff; it must not `ensure_main` and then fire-and-forget generic New;
- Open Recent calls the same leased known-target global router directly;
- Go to Workspace calls the leased public ensure root exactly once and emits no second Go command;
- Open File may first use one bounded ensure/focus route to obtain a ready exact `main` instance, then dispatch only the picker command through the captured window handle with that expected instance in its event envelope. The receiver validates the instance before entering `openDocument()`. The picker holds no route lease. If the renderer later resolves a target, that resolved-target Open is a new top-level semantic route with its own one lease. A Quit latch installed before the picker command is admitted rejects that command as `quitting`.

This normalization removes the current `ensure_main -> fire-and-forget native-command-requested` identity gap for New/Recent/Go. It does not add a command bus or move native-picker/document lifecycle authority.

A focus-only / already-owned route may release once it has conclusively established that no new window can be created by that route.

### 4.2 Lease lifetime

A route lease protects **window membership/readiness plus admission of any renderer identity work emitted by that route**, not the entire document-open lifecycle.

For a route that creates a window, the lease remains active until one of these membership-stable outcomes is reached:

1. the newly registered destination has installed all required renderer readiness listeners (including C4 prepare/abort listeners), has reported window ready, and any renderer identity work emitted by the route has completed the admission handoff in §4.3; or
2. the route failed before renderer admission, any exact pending identity reservation has completed authoritative abort/cleanup, and every newly created destination has reached its already-bound failure outcome: a cold Workspace `main` is listener-ready, presented and stably retained when the existing recovery/fallback contract requires it, while an unused `editor-*` has completed authoritative destroy/remove cleanup.

An existing ready destination does not by itself end the lease. If the route emits `open-routed-requested`, `new-document-requested`, or `recovery-error-requested`, the lease remains active through the applicable §4.3 admission handoff even when no window was created.

After a generic Open/New ACK, the lease must not be held through the later renderer document commit, quiet-protection UI, or the full lifetime of an admitted external `Dispatched` request. Those operations are already queued on the existing renderer identity lane before Quit preparation can be dispatched. The non-queued recovery notification instead retains its lease through the specialized completion rule in §4.3.

No synchronous mutex guard may be held across an await. Lease waiting/release is event-driven; no timeout, sleep or polling is allowed.

### 4.3 Route -> renderer identity admission handoff

Successful Rust event emission is not renderer admission. Tauri event delivery is asynchronous and has no handler return value, so `mark_dispatched` plus `emit_to(...)` cannot release a route lease.

Every route that emits renderer identity work carries one Rust-issued opaque `route_admission_id` owned only by its `WindowRouteLease` handoff:

- `open-routed-requested` carries `route_admission_id`, `expected_window_instance`, and the existing Rust-issued Open `op_id`;
- `new-document-requested` carries `route_admission_id` and `expected_window_instance`;
- `recovery-error-requested` carries `route_admission_id`, `expected_window_instance`, and the existing main-recovery `request_id`, and uses the specialized completion path below;
- focus/show/reveal-only routes that enqueue no document identity work do not manufacture an ACK.

Each route-admission id is process-local, never reused, and carries no document/path meaning.

The lease's only phases are:

```text
ActiveRoute
  -> AwaitingRendererAdmission
  -> Released

ActiveRoute
  -> Released

ActiveRoute / AwaitingRendererAdmission
  -> ReleasingAfterFailure
  -> Released
```

Direct `ActiveRoute -> Released` is legal only when the route emitted no renderer identity/recovery work and has conclusively reached one of these success outcomes: a focus/show/reveal-only route touched no membership, or its newly created destination is registered, all required listeners are ready, and membership is stable. Any route that has installed an admission handoff must use the ACK/specialized-completion/failure transitions instead.

`AppQuitCoordinator` is the unique phase/count owner. The top-level route binds an allocated destination's exact instance to its existing lease before native build/registration can expose that instance to `Destroyed`. Before emitting renderer identity work, it atomically moves that lease from `ActiveRoute` to `AwaitingRendererAdmission` and records the admission id plus expected destination instance. This transfer neither creates a second lease nor changes the active count. Existing destinations are captured from the exact `WebviewWindow` handle and current bootstrap proof, never by a late label-only lookup. If the handoff cannot be recorded or the instance has already terminalized, the event is not emitted.

Rust emits through that captured exact `WebviewWindow` handle; it must not re-resolve a possibly reused `main` label after the handoff. The renderer retains the complete immutable result of its initial `identity()` call before it installs route listeners or reports ready. On receipt it compares the payload's `expected_window_instance` with that identity **before** calling any controller method, enqueueing work, changing a recovery latch, or touching UI state.

An instance mismatch performs no renderer mutation and reports typed `report_window_route_rejected(route_admission_id)`. The report derives the actual caller instance from `WebviewWindow` and records a rejection signal without decrementing the lease. For Open/New, the waiting top-level route remains the unique failure owner; for a recovery notification, whose dispatch path may already have returned `RecoveryPending`, the rejection handler atomically claims the same specialized recovery-failure continuation that `complete_main_recovery` would otherwise own. The mismatched renderer never releases the lease or destroys another instance itself. Exactly one claimed Rust continuation may move `AwaitingRendererAdmission -> ReleasingAfterFailure -> Released` after the exact operation abort and already-bound retain/destroy cleanup; the competing/stale continuation is side-effect-free.

Each window also keeps an ephemeral listener-local set of route-admission ids already received for that same immutable instance. It records the id before the first enqueue/latch mutation. A duplicate event performs no second mutation or enqueue and may only repeat the corresponding idempotent report. This delivery-dedup guard owns no document state and is cleared with the window instance.

The destination listener performs this exact ordering without an intervening await:

```text
receive routed event
-> synchronously call the current DocumentLifecycleController admission entry
-> that entry appends the exact operation to the existing identityTail
-> only then report_window_route_admitted(route_admission_id)
-> await the ACK result
-> later await/run the already-enqueued operation
```

The Open controller admission entry must enqueue even its existing already-in-`recovery-error` abort/outcome path, so the ACK always means that the exact routed operation has a position on the identity lane. It must not create a second queue or run routed work outside `identityTail`.

The listener must not await the enqueued Open/New operation before reporting admission. In the same-window Open case, the initiating Open already owns the identity lane while awaiting the Rust router; waiting for routed completion before ACK would deadlock that lane. ACK-first-after-enqueue is therefore both the ordering proof and the non-deadlocking handoff.

`report_window_route_admitted` derives the caller from `WebviewWindow`. Rust validates:

- the opaque admission id names a currently active lease handoff;
- the expected destination label matches the caller;
- the expected destination instance matches — `main` includes its bootstrap generation, while monotonic non-reused `editor-*` labels remain instance identities;
- this lease has not already been admitted, failed, or released.

An accepted ACK is the linearization point: it atomically transitions `AwaitingRendererAdmission -> Released`, consumes that handoff, and decrements the active count exactly once. Stale, duplicate, wrong-window, wrong-generation, unknown, or wrong-phase ACKs are side-effect-free and cannot decrement the lease count.

The top-level route may return `Dispatched` only after the ACK is accepted. The ACK proves identity-lane admission only; it does not claim Open/New completion and does not keep the lease through dirty protection, document replacement, commit, or external-request completion.

The Rust authority-failure path that emits `recovery-error-requested` has no Open/New operation to enqueue. Its exact listener order is instead:

```text
receive recovery request
-> validate expected_window_instance before mutation
-> synchronously install the existing controller recovery-error latch
-> complete_main_recovery(request_id, route_admission_id)
```

`complete_main_recovery` remains the unique C3 recovery synchronization seam and, after atomically claiming the handoff, the unique continuation owner for that recovery transition. It derives the caller instance, validates both the existing recovery tuple and the matching active handoff, performs the already-bound presentation/recovery commit, and only then atomically accepts the recovery admission and releases the lease. On failure before that full semantic completion, the same claimed continuation performs the existing recovery cancel/operation cleanup and retained-main outcome before `ReleasingAfterFailure -> Released`; it returns only after that cleanup is terminal. If cleanup itself cannot establish a known authority-stable outcome, the coordinator remains fail-closed in `ReleasingAfterFailure` and does not release. The originating dispatch path may return its existing `RecoveryPending` result after transferring the handoff, but it must neither release nor independently replay recovery cleanup. The recovery path does not also send the generic admission ACK and does not create a second lifecycle queue.

ACK/completion outcome handling is binding:

- if Rust accepts the generic admission ACK or specialized recovery completion, the lease is released even if the command response is lost; the renderer must not cancel, retarget, suppress, or compensate the already-enqueued/admitted transition merely because its response Promise rejects;
- if the report never reaches Rust, the known handoff stays `AwaitingRendererAdmission`; the queued operation remains bound to its exact identity lane, and only later accepted admission or authoritative destruction/route cleanup may terminalize the lease;
- a typed renderer instance rejection wakes only the owning route; it does not directly decrement the lease;
- validation rejection is otherwise side-effect-free. It cannot be reinterpreted as admission, and any known exact route failure must pass through `ReleasingAfterFailure` plus its authoritative operation/destination cleanup.

Only an emission result that conclusively proves non-delivery may enter the pre-admission failure cleanup. An ambiguous delivery result remains `AwaitingRendererAdmission`, because aborting and releasing while a delayed event may still enqueue would recreate the race this handoff closes. Authoritative `WindowEvent::Destroyed` for the exact destination instance is the other terminal path, after the route's required abort and retained-main/destroyed-secondary cleanup. Missing response or missing delivery is fail-closed: it never releases the lease or permits a participant snapshot merely because the event was attempted. No timer or optimistic fallback may convert missing admission evidence into success.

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
while current token is still Sealing and route gate is Closed
-> ExternalOpenCoordinator.set_quit_preparing(false)
-> AppQuitCoordinator atomically verifies the same token/Sealing phase
   and publishes { phase: Idle, WindowRouteAdmission: Open }
-> unlock
-> notify route/startup waiters and external drain
```

If the external projection cannot be cleared or the token/phase no longer matches, remain fail-closed; do not publish `Idle` or an open route gate. No new quit token can begin while the old phase is still `Sealing`. After the atomic publication, an awakened route must reacquire through the gate normally; a newer Quit may already have closed it again.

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

### Already admitted `Dispatched` / recovery handoff

C3 `Dispatched` requests whose generic §4.3 ACK was accepted are fixed to a ready destination, no longer hold a route lease, and are not canceled merely because Quit starts. Their renderer work was enqueued before lease release, so Quit preparation queues behind it on the same identity lane. Commit does not wait for the external request object itself to disappear; user-approved App Quit may terminate remaining external-open bookkeeping.

Rust `Dispatched` without the matching renderer-admission ACK is not membership-stable and still owns its route lease. Sealing must wait for the ACK or an authoritative terminal cleanup; it must never infer admission from `Dispatched`, successful `emit_to`, listener readiness, or elapsed time.

A C3 request in `Recovering` retains its transferred lease until the specialized `complete_main_recovery` handoff or authoritative recovery cleanup in §4.3 terminalizes it. `Recovering` alone is never admission evidence.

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

An operation covered by an accepted §4.3 route-admission ACK is already admitted even if its identity-lane closure has not begun executing when the prepare listener installs `quitAttempt`. The latch must not retroactively reject or retarget that queued operation; FIFO order on the existing `identityTail` places it before `prepareAppQuit(token)`.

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
Rust -> window: open-routed-requested / new-document-requested { route_admission_id, expected_window_instance, ... }
window -> Rust: report_window_route_admitted(route_admission_id)
window -> Rust: report_window_route_rejected(route_admission_id)

Rust -> main: recovery-error-requested { request_id, route_admission_id, expected_window_instance }
main -> Rust: complete_main_recovery(request_id, route_admission_id)

Rust -> window: app-quit-prepare-requested { token }
window -> Rust: report_app_quit_prepared(token)
window -> Rust: report_app_quit_rejected(token)

Rust -> window: app-quit-abort-requested { token }
window -> Rust: report_app_quit_aborted(token)
```

All report commands derive the caller window from the invoking `WebviewWindow`; the renderer never supplies a window label.

The route-admission ACK uses the lease validation in §4.3 and is independent from the quit token participant ACKs below. It may release only its exact pre-Sealing lease; it cannot alter an App Quit participant state.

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
while current token is still Aborting and every survivor is terminal
-> ExternalOpenCoordinator.set_quit_preparing(false)
-> AppQuitCoordinator atomically verifies the same token/Aborting phase
   and publishes { phase: Idle, WindowRouteAdmission: Open }
-> unlock
-> notify route/startup waiters and external drain
```

The pre-snapshot rollback and full-abort completion use this one publication algorithm. No old-token continuation may clear the external projection or reopen the route gate after a newer token exists. Notifications occur only after publication and carry no authority; every awakened route rechecks the current gate, so a concurrent newer Quit remains closed.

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

`WindowEvent::Destroyed` first captures the destroyed window's immutable `WindowInstanceId` from that exact `WebviewWindow` handle, including the old `main` bootstrap generation. It must not ask `BootstrapCoordinator` for whichever generation is current after cleanup has begun.

Authoritative cleanup and publication ordering is:

```text
capture destroyed WindowInstanceId
-> BootstrapCoordinator begin-destruction cleanup(expected instance)
-> Documents.remove_window(label)
-> ExternalOpenCoordinator destination cleanup(expected instance)
-> AppQuitCoordinator.on_window_destroyed(expected instance)
-> BootstrapCoordinator.finish_main_destruction(expected generation), for main only
```

For `main`, `finish_main_destruction(expected_generation)` is generation-checked and is the final step that publishes `Absent` and wakes recreation waiters. No newer `main` may be created between cleanup of the old generation in the preceding coordinators. A stale old-generation callback is side-effect-free against a newer generation.

The quit callback only removes that exact instance's label from the token-local participant barrier and re-evaluates `Preparing` / `Aborting`. It never performs document/session/bootstrap cleanup itself.

The same callback also terminalizes any still-pending route-admission handoff for that exact destroyed window instance and releases its lease only after the preceding authoritative cleanup has completed. A stale Destroyed event for an older `main` generation must not release a newer generation's handoff.

A participant destroyed by a close operation admitted before quit preparation cannot strand the barrier.

## 13. Renderer readiness

Every editor window must install both C4 listeners before it reports ready:

- `app-quit-prepare-requested`;
- `app-quit-abort-requested`.

Their listener-ready flags join the existing `App.tsx` readiness barrier. This extends the C3 pattern; it does not introduce a second readiness system.

Therefore a route lease may regard a newly created window as participant-ready only after the existing `reportWindowReady()` readiness contract includes these listeners.

## 14. Zero-static-window remains authoritative

`tauri.conf.json` with `windows: []` is the current startup architecture.

The production normal-startup creation root is exactly:

```text
first MainEventsCleared
-> ExternalOpenCoordinator startup barrier returns LaunchNormalWorkspaceMain
-> one-shot normal Workspace startup intent
-> acquire one top-level WindowRouteLease
-> leased ensure_main helper
```

The lease must be acquired before `ensure_main_flow`, `BootstrapCoordinator::Absent -> Bootstrapping`, `Documents.windows` registration, or native window build. The leased helper must consume the caller's proof and must not reacquire.

Race outcomes are binding:

- **lease-first** — normal startup proceeds under that lease; Sealing waits until `main` has installed every readiness listener, reported ready, and reached membership stability, or until authoritative failed-bootstrap cleanup completes;
- **seal-first** — the one-shot startup intent cannot call `ensure_main_flow`, register `main`, or build a native window while admission is closed. Exactly one waiter for that same intent waits only on the coordinator's event-driven admission reopen. It may retry after either a pre-snapshot `Sealing -> Idle` rollback or a completed `Aborting -> Idle`, reusing the same one-shot intent and acquiring at most one lease at a time; it is discarded naturally if Quit commits and the process exits.

The internal startup intent is not an external-open FIFO item, participant, window registry, or second bootstrap authority. Repeated `MainEventsCleared` events must not create duplicate intents or leases.

Legacy static-main helpers such as:

- `INITIAL_MAIN_GENERATION`;
- `drive_initial_main_bootstrap`;
- `spawn_initial_main_bootstrap`;

are non-authoritative compatibility residue. C4 must not call, extend, or revive the static-main path. Removal may be deferred to R8E1 compatibility cleanup.

## 15. C4 acceptance matrix

C4 is blocked unless targeted production-bound tests cover at least:

- route admission close vs lease acquisition is linearizable;
- a top-level route owns one lease only; nested ensure/router helpers do not reacquire;
- an identity-free focus route and a newly created listener-ready membership-stable route can complete through the explicit `ActiveRoute -> Released` transition, but no route with an installed handoff can bypass admission;
- a lease acquired before Quit delays participant snapshot;
- created-window lease does not release before renderer quit listeners + normal readiness are installed;
- successful `emit_to` / Rust `Dispatched` without renderer admission ACK does not release a lease;
- routed payload instance mismatch is rejected before any controller enqueue, recovery latch, UI mutation, or document mutation;
- duplicate routed events for the same admission id enqueue/mutate at most once on that exact renderer instance;
- routed Open and New listeners append to the existing identity lane before reporting admission;
- an accepted caller/instance-bound admission ACK releases exactly one lease, while stale/duplicate/wrong-window/wrong-generation ACKs are side-effect-free;
- a lost response after Rust accepted admission does not cancel/retarget the queued operation or double-release, while a report that never reaches Rust remains fail-closed;
- `recovery-error-requested` validates the exact main instance, installs the existing recovery latch synchronously, and releases only through successful caller-bound `complete_main_recovery` or authoritative route cleanup;
- Quit sealing between routed emit and renderer admission waits; after admission, prepare queues behind the previously admitted operation;
- an aborted Quit cannot leave an ACKed `Dispatched` request stranded outside the identity lane;
- admission ACK transport/validation failure remains fail-closed with no timer/optimistic release;
- created-window failure does not release until its already-bound retained-main or destroyed-secondary outcome is authoritative;
- no window can register after participant freeze;
- the `main` Bootstrapping-before-Documents registration gap cannot escape the barrier;
- normal `MainEventsCleared` startup racing Quit is deterministic: lease-first reaches listener-ready membership stability before snapshot, seal-first creates/registers no `main` after freeze;
- the one-shot normal-startup intent resumes after either `Sealing -> Idle` rollback or completed `Aborting -> Idle`, owns at most one waiter/lease, and never duplicates across `MainEventsCleared`;
- zero-focused menu New/Recent/Go use their unique semantic roots without an ensure-plus-fire-and-forget identity gap; Open File's picker and resolved-target route have the explicitly separate lease scopes from §4.1;
- old-main Destroyed cleanup uses the captured generation throughout and publishes `Absent` only after Documents, External Open and App Quit cleanup, so it cannot mutate/release a newer generation;
- external `Routing` before seal either completes under its prior lease or returns typed `quitting` and is restored to FIFO head;
- `quitting` is not collapsed into ordinary `Busy`;
- pending OS-open resumes in FIFO order after abort;
- pending OS-open cannot create a late participant during Quit;
- Sealing snapshot failure restores both route and external admission and never exits;
- Sealing rollback and full Abort each publish token-checked `{ Idle, route gate Open }` atomically, notify only afterward, and an old continuation cannot reopen a newer Quit;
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
