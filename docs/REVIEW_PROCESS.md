# Alizarin — Review and Acceptance Process

Status: **Binding development-governance contract**

This document defines how implementation work is planned, reviewed, accepted, and merged. Product, architecture, lifecycle, file-safety, UI, and E2E semantics remain defined by their existing binding documents.

## 1. Roles

- ChatGPT / review agent owns product judgment, architecture review, scope control, acceptance criteria, PR review, and merge recommendation.
- Execution AI / Codex implements an already-approved plan, runs verification, commits, pushes, and opens the PR.
- Execution agents do not reopen settled product, architecture, scope, or technology decisions. New decisions discovered during implementation must be surfaced for review.

## 2. Plan / design gate

Before non-trivial or high-risk implementation begins, the approved specification must make the following explicit:

- goal and non-goals;
- user-visible behavior;
- architecture/state authority and integration boundaries;
- affected paths and callers;
- error/edge-case behavior;
- prohibited approaches;
- acceptance criteria;
- verification method for each core criterion.

High-risk work includes architecture, editor state, document lifecycle, persistence/file safety, multi-window, concurrency, Native/WebView integration, focus/IME, cross-platform behavior, and framework/UI foundations.

For high-risk async/concurrency/lifecycle work, especially reused identity/generation/token flows, cancellation/retry, native callbacks, or partial commits, the approved plan/task must also include a **transition/ownership contract** before coding. It should remain implementation-agnostic and make explicit:

- relevant states and events;
- the unique owner allowed to commit each semantic transition;
- identity/generation/token scope carried by async work;
- stale-event/callback behavior;
- partial-failure and cancellation behavior;
- the invariant that defines completed success.

A stale callback/event must never mutate a newer identity/generation by reading “current state” and retargeting itself. If the transition/ownership contract is missing or ambiguous, implementation must not invent it locally; return the decision to ChatGPT.

If these decisions are not frozen, implementation should not invent them locally.

## 3. Code review gate

Review is not limited to the diff.

The reviewer must independently reconcile:

1. the binding requirement/specification;
2. the changed implementation;
3. relevant callers, state owners, old paths, and integration boundaries outside the diff;
4. regression and failure paths;
5. whether automated tests exercise the actual risk;
6. whether the planned final real-product acceptance covers the remaining integration risk.

The PR description, implementation-agent explanation, test count, and green CI are evidence inputs, not proof by themselves.

The reviewer should actively ask what can fail, rather than only proving why the implementation appears correct.

Code review should normally complete **before** the final real-product acceptance. Do not repeatedly perform full native/manual acceptance while the implementation is still changing.

## 4. Acceptance gate

Every core acceptance criterion must map to concrete evidence at the layer where the behavior exists.

UI, editor, window, WebView, native-dialog, file-system, shortcut, focus, drag/hit-testing, IME, and supported-platform behavior cannot be accepted solely from jsdom or isolated unit tests when the risk is desktop integration.

Use targeted unit/integration tests and automated E2E during implementation and review. After code-review blockers are cleared and the implementation is code-frozen, perform the required real Tauri / native / real-input / supported-platform acceptance **once as the final product-level acceptance gate**.

A small real-app feasibility smoke check is allowed earlier only when a technology/API/platform behavior is genuinely uncertain and must be proven before further implementation. A feasibility smoke check is not the final Acceptance Gate.

A core criterion is blocking at final review when it is:

- unverified;
- deferred to later without completing required acceptance;
- contradicted by real-product behavior;
- affected by a relevant unexplained flake;
- known to fail or not yet have its root cause isolated.

Do not replace missing acceptance evidence with confidence in the code structure.

If final real-product acceptance discovers a defect, fix that defect, run targeted automated regression plus targeted real-product re-check, and return to broader/full verification only when the fix changes a shared/high-risk boundary or creates a new concrete regression risk.

## 5. Verification cost rule

Testing is risk-based. More tests are not automatically better.

Use the smallest verification set that gives credible evidence for the changed risk surface:

- **Low risk** — docs, copy, isolated styles, or isolated test-only changes that do not alter shared harness/driver behavior: only applicable static/targeted checks.
- **Normal risk** — localized product behavior: typecheck when applicable, affected unit/regression tests, affected automated E2E, and build only when production compilation/bundling is plausibly affected.
- **High risk/shared boundary** — architecture, lifecycle/file safety, editor authority/history/composition, shared UI/focus primitives, shared E2E driver infrastructure, Rust/Tauri boundaries, Native/WebView or cross-platform behavior: final full automated regression plus required final real-app/platform acceptance.

Risk is determined by impact, not file type. A test-only or documentation-looking change that alters shared verification semantics or infrastructure may be normal or high risk.

Do not run the full suite merely because a PR exists. Do not run the same full gate both before review and again before merge without a concrete reason.

The normal pattern is:

```text
development
→ targeted automated tests
→ PR ready with affected regression evidence
→ code review
→ review fixes + targeted regression
→ adversarial review when high-risk
→ blockers cleared / code freeze
→ one final risk-appropriate automated gate
→ one final real-product Acceptance Gate
→ PASS
→ merge
```

A Phase/checkpoint gate may require broader end-to-end acceptance even when its individual PRs did not.

## 6. Adversarial review for high-risk changes

After normal code review and before code freeze/final Acceptance, high-risk work gets one adversarial pass.

Assume the implementation can fail and actively probe risk-appropriate paths such as:

- cancellation and retry;
- partial failure between state transitions;
- stale document identity or stale state;
- stale generation/token callbacks arriving after replacement state exists;
- async races and repeated actions;
- legacy/alternate entry points;
- focus ownership and real pointer hit-testing;
- native dialog/window interactions;
- supported-platform differences;
- recovery after an interrupted operation.

The purpose is to find missing failure modes, not to repeat the happy-path review or repeatedly rerun the same acceptance sequence.

## 7. Review outcome

The final review result is binary:

- `PASS` — no blocking issue remains and all core acceptance criteria have sufficient evidence;
- `BLOCK` — a blocking defect, unverified core acceptance item, requirement mismatch, relevant unexplained flake, or unresolved regression risk remains.

When returning `BLOCK`, the reviewer must provide:

1. the blocking issue and why it matters;
2. the recommended solution;
3. a small, linear, directly executable instruction for the implementation agent.

After a blocking fix is pushed, re-review the affected blocker and its regression surface. Do not skip re-review because the fix looks small.

For a normal-risk PR, targeted blocker re-review is normally sufficient unless the fix expands the risk surface or invalidates previous evidence.

For a high-risk PR, closing all known blockers is **not** cumulative PASS. After the final fix round, stop code changes and perform a fresh whole-PR review against the original requirements/binding docs, full diff and related call paths, authority ownership, success/error/concurrency paths, tests, scope, and stale/dead code or APIs. This fresh whole-PR review is a code-review step; it does not imply rerunning the full automated suite or final real-product acceptance unless that evidence was invalidated.

Before the final real-product Acceptance Gate is complete, the reviewer may state **code review clear / acceptance pending**. Reserve the final `PASS` for the completed merge gate.

## 8. Phase / checkpoint completion gate

Individual PRs may each pass without proving that a multi-PR phase works as a product.

Before a phase/checkpoint is marked complete or a dependent phase begins, perform one integration/acceptance gate over the complete user journey and the cross-PR behavior introduced by that phase.

A phase is not complete while a required end-to-end path, supported-platform gate, integration check, or core native/manual acceptance item remains outstanding.

Do not force every intermediate PR to repeat the full phase-level acceptance suite.

## 9. Merge rule

Do not merge until:

- code review and any required adversarial review are clear;
- the implementation is code-frozen for the merge gate;
- the risk-appropriate final automated verification gate passes;
- required final real-product acceptance evidence is complete;
- all blocking review findings are resolved and re-reviewed;
- the review result is explicitly `PASS`.

A general statement such as "tests pass" or "looks correct" is not a merge gate.

If code changes after the final gate, repeat only the verification invalidated by that change. Repeat the full merge gate only when the change affects a shared/high-risk boundary or creates a new concrete risk.
