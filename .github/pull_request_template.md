<!-- Review/merge semantics are defined by docs/REVIEW_PROCESS.md. -->

## Scope

What this PR changes:

-

Explicit non-goals / out of scope:

-

## Binding references

-

## Risk level

- [ ] Low — docs/copy/isolated styles/isolated test-only changes with no shared-harness impact
- [ ] Normal — localized product behavior
- [ ] High — shared/core boundary, shared E2E infrastructure, Native/WebView, lifecycle/file/editor authority, cross-platform

Risk is determined by impact, not file type.

Why:

-

## Risk areas

What can realistically break? Include relevant callers, state/lifecycle boundaries, old paths, or native/WebView behavior outside the diff.

-

## Acceptance evidence

Map each core acceptance criterion to concrete evidence. A general "tests pass" statement is not enough.

| Acceptance criterion | Verification method | Result / evidence |
| --- | --- | --- |
|  |  |  |

For UI/editor/window/WebView/native-dialog/file-system/shortcut/focus/drag behavior, include E2E or real-app/real-input evidence appropriate to the risk.

## Verification run

List only checks required by this PR's risk surface. Do not run every check by default.

- [ ] Typecheck, if applicable
- [ ] Affected unit/regression tests
- [ ] Affected E2E / real-app acceptance, if applicable
- [ ] Build, if production compilation/bundling risk changed
- [ ] Rust/Tauri checks, if Rust/file/platform code changed
- [ ] Final full regression, only when high-risk/shared-boundary or explicitly required

Commands/results:

-

## Regression / adversarial checks

Required for high-risk work; optional otherwise.

-

## Known gaps / flakes

- None.

If there is an unverified core acceptance item, relevant unexplained flake, or deferred required platform/native acceptance, this PR is **not ready for PASS**.

## Merge readiness

- [ ] Core acceptance criteria have evidence.
- [ ] Required verification for this risk level is complete.
- [ ] No required acceptance is deferred to later.
- [ ] Relevant flaky results are resolved or their non-blocking cause is understood.
- [ ] Scope has not expanded beyond the approved phase/checkpoint.
- [ ] Ready for independent `PASS` / `BLOCK` review.
