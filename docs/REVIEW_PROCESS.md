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

If these decisions are not frozen, implementation should not invent them locally.

## 3. Code review gate

Review is not limited to the diff.

The reviewer must independently reconcile:

1. the binding requirement/specification;
2. the changed implementation;
3. relevant callers, state owners, old paths, and integration boundaries outside the diff;
4. regression and failure paths;
5. whether tests exercise the actual risk;
6. required real-product acceptance evidence.

The PR description, implementation-agent explanation, test count, and green CI are evidence inputs, not proof by themselves.

The reviewer should actively ask what can fail, rather than only proving why the implementation appears correct.

## 4. Acceptance gate

Every core acceptance criterion must map to concrete evidence at the layer where the behavior exists.

UI, editor, window, WebView, native-dialog, file-system, shortcut, focus, drag/hit-testing, IME, and supported-platform behavior cannot be accepted solely from jsdom or isolated unit tests when the risk is desktop integration.

Use targeted tests, E2E, real Tauri application checks, real input, platform automation, or manual/native acceptance as appropriate to the actual risk and the binding testing documents.

A core criterion is blocking when it is:

- unverified;
- deferred to later without completing required acceptance;
- contradicted by real-product behavior;
- affected by a relevant unexplained flake;
- known to fail or not yet have its root cause isolated.

Do not replace missing acceptance evidence with confidence in the code structure.

## 5. Verification cost rule

Testing is risk-based. More tests are not automatically better.

Use the smallest verification set that gives credible evidence for the changed risk surface:

- **Low risk** — docs, copy, isolated styles, or isolated test-only changes that do not alter shared harness/driver behavior: only applicable static/targeted checks.
- **Normal risk** — localized product behavior: typecheck when applicable, affected unit/regression tests, affected E2E/real-app checks, and build only when production compilation/bundling is plausibly affected.
- **High risk/shared boundary** — architecture, lifecycle/file safety, editor authority/history/composition, shared UI/focus primitives, shared E2E driver infrastructure, Rust/Tauri boundaries, Native/WebView or cross-platform behavior: final full regression plus required real-app/platform acceptance.

Risk is determined by impact, not file type. A test-only or documentation-looking change that alters shared verification semantics or infrastructure may be normal or high risk.

Do not run the full suite merely because a PR exists. Do not run the same full gate both before review and again before merge without a concrete reason.

The normal pattern is:

```text
development → targeted tests
PR ready → affected regression + acceptance evidence
review fixes → targeted regression
all blockers cleared → one final risk-appropriate merge gate
```

A Phase/checkpoint gate may require broader end-to-end acceptance even when its individual PRs did not.

## 6. Adversarial review for high-risk changes

After normal code review, high-risk work gets an adversarial pass.

Assume the implementation can fail and actively probe risk-appropriate paths such as:

- cancellation and retry;
- partial failure between state transitions;
- stale document identity or stale state;
- async races and repeated actions;
- legacy/alternate entry points;
- focus ownership and real pointer hit-testing;
- native dialog/window interactions;
- supported-platform differences;
- recovery after an interrupted operation.

The purpose is to find missing failure modes, not to repeat the happy-path review.

## 7. Review outcome

The final review result is binary:

- `PASS` — no blocking issue remains and all core acceptance criteria have sufficient evidence;
- `BLOCK` — a blocking defect, unverified core acceptance item, requirement mismatch, relevant unexplained flake, or unresolved regression risk remains.

When returning `BLOCK`, the reviewer must provide:

1. the blocking issue and why it matters;
2. the recommended solution;
3. a small, linear, directly executable instruction for the implementation agent.

After a blocking fix is pushed, review again. Do not skip re-review because the fix looks small.

## 8. Phase / checkpoint completion gate

Individual PRs may each pass without proving that a multi-PR phase works as a product.

Before a phase/checkpoint is marked complete or a dependent phase begins, perform an integration/acceptance gate over the complete user journey and the cross-PR behavior introduced by that phase.

A phase is not complete while a required end-to-end path, supported-platform gate, integration check, or core native/manual acceptance item remains outstanding.

## 9. Merge rule

Do not merge until:

- the risk-appropriate verification gate passes;
- required acceptance evidence is complete;
- all blocking review findings are resolved and re-reviewed;
- the review result is explicitly `PASS`.

A general statement such as "tests pass" or "looks correct" is not a merge gate.
