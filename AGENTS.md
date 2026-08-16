# Alizarin — Agent Contract

This file is the repository entrypoint for execution agents. It does not replace the binding architecture/design documents.

## Read before implementation

Read in this order:

1. `docs/PRD.md`
2. `docs/REVIEW_PROCESS.md`
3. `docs/ARCHITECTURE.md`
4. `docs/DOCUMENT_LIFECYCLE.md`
5. `docs/FILE_SAFETY.md`
6. `docs/DESIGN_HANDOFF.md`
7. `docs/UI_COMPONENT_POLICY.md`
8. `docs/IMPLEMENTATION_PLAN.md`
9. `docs/E2E_TESTING.md` for desktop E2E viewport/focus and verification mechanics
10. the current phase/checkpoint specification, when one exists

If binding documents conflict, stop implementation and surface the conflict. Do not invent policy. `docs/REVIEW_PROCESS.md` is authoritative for review/acceptance sequencing; `docs/E2E_TESTING.md` is authoritative for desktop E2E viewport/focus and test-harness semantics over older checkpoint-specific instructions; `docs/UI_COMPONENT_POLICY.md` is authoritative for shadcn/Base UI/Tailwind reuse policy over older checkpoint-specific component lists.

## Architecture invariants

- Tauri 2 + Rust is the desktop/runtime direction for v1.
- ProseMirror/Milkdown is the WYSIWYG document/selection/history/composition authority.
- `DocumentLifecycleController` owns renderer document lifecycle orchestration, not full Markdown.
- Rust owns canonical file identity, FileSession/baseline/envelope, path ownership and file-safety decisions.
- Do not create a second Markdown store, FileSession registry, path-owner registry, lifecycle controller, command bus, service layer or generic renderer filesystem bridge.
- Do not modify lifecycle/file-safety algorithms as a side effect of UI work.
- No platform/WebView workaround without a reproduced real supported-platform defect and review.

## UI implementation rules

- Tailwind CSS v4 is the primary styling mechanism for ordinary React-owned application UI.
- Tailwind v4 is CSS-first; do not add a legacy JS config unless a reviewed requirement needs it.
- `src/styles/theme.css` is the Alizarin semantic-token authority.
- Prefer official shadcn/ui project-owned components on Base UI for conventional controls when an appropriate primitive exists.
- Reuse order is: existing shadcn component → add official shadcn component → compose shadcn primitives → custom implementation only for genuinely product/editor-specific behavior or when no suitable primitive exists.
- Do not mix Radix and Base UI implementations.
- Direct Base UI imports belong in `src/components/ui/` unless a reviewed exception is documented.
- Do not hand-roll generic Button/Dialog/Menu/Tabs/Tooltip/Collapsible/Sidebar/focus/keyboard mechanics when the approved primitive already provides them.
- Business components stay Alizarin-owned and compose generic primitives; shadcn demos/default visual language are not product authority.
- Do not delete mature upstream component capability merely because it is outside current scope if it can remain dormant without affecting supported behavior. Adapt only conflicting defaults such as persistence, shortcuts, breakpoints or product semantics.
- Milkdown/ProseMirror generated DOM and editor-internal UI may keep dedicated CSS/editor-native extension points where necessary; do not force generic component migration when it would weaken editor focus/selection semantics.
- Do not add speculative components or dependencies for future phases.

## Complex/high-risk work

Before implementing architecture-sensitive, stateful, concurrent, file-safety, focus/IME, cross-platform, or framework-foundation changes, require a binding written specification that fixes:

- technology/API choice;
- authority and required data structures;
- state/call sequence;
- error and edge-case behavior;
- prohibited approaches;
- acceptance criteria.

Execution agents implement that specification; they do not redesign it.

## Scope

- Work only on the requested phase/checkpoint.
- Prefer minimal sufficient changes.
- No unrelated refactors, dependency upgrades, formatting sweeps or future-feature scaffolding.
- Use stable public framework/library APIs rather than DOM probing, timers or test-driver workarounds.

## Verification

Verification is **risk-based and staged**. More tests are not automatically better. Use the smallest set that gives credible evidence for the changed risk surface.

### Development loop

Run only the tests that directly cover the behavior being changed or diagnosed.

Examples:

- component behavior → affected component/unit tests;
- one desktop interaction → affected E2E spec/test;
- Rust/file path → affected Rust tests;
- styling-only change → relevant static/visual/interaction check.

Do not rerun the entire suite after every small edit.

### PR ready gate

Before requesting review, provide affected **automated** regression evidence. Choose the gate by risk:

- **Low risk** — docs, copy, isolated styles, or isolated test-only changes that do not alter shared harness/driver behavior: only applicable static/targeted checks.
- **Normal risk** — localized product behavior: typecheck when applicable, affected unit/regression tests, affected E2E, and build only when production compilation/bundling is plausibly affected.
- **High risk/shared boundary** — architecture, lifecycle/file safety, editor authority/history/composition, shared UI/focus primitives, shared E2E driver infrastructure, Rust/Tauri boundaries, Native/WebView or cross-platform behavior: targeted automated evidence before review, then one final full automated regression at the merge gate.

Risk is determined by impact, not file type. A test-only change to shared E2E infrastructure is high risk.

Do not run a full suite merely because a PR exists. Do not perform full real-product acceptance while the implementation is still changing. An early real-app check is allowed only as a small feasibility smoke check when a platform/API behavior must be proven before continuing.

### Review-fix loop

After review feedback, default to **targeted regression only** for the exact fix.

Escalate to broader verification only when the fix changes a shared/high-risk boundary or reveals a new regression risk.

### Final merge gate

After all review blockers are cleared and the implementation is code-frozen:

1. run one final risk-appropriate automated verification gate;
2. perform the required real Tauri/native/real-input/platform Acceptance Gate once;
3. obtain explicit final `PASS` before merge.

Gate by risk:

- low risk → no project-wide full regression unless a concrete risk requires it;
- normal risk → affected automated regression, then required final real-product acceptance;
- high risk/shared boundary → one full desktop automated regression, then required final real-app/platform acceptance.

For a high-risk desktop PR, the automated full gate normally means:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

Add relevant Rust/Tauri checks when Rust/platform code changed.

Do not run both a full PR-ready gate and another identical full merge gate by default. Repeat a full gate only after a failure, a subsequent high-risk/shared change, or a newly discovered concrete risk.

If final real-product acceptance finds a defect, fix it, run targeted automated regression plus targeted real-product re-check, and repeat the full gate only when that fix invalidates shared/high-risk evidence.

Desktop E2E rules:

- canonical ordinary E2E viewport is `1000 × 700` logical/CSS px;
- ordinary E2E must not depend on the current product first-launch window size;
- responsive acceptance uses `1260 × 824`, `1000 × 700`, and `720 × 480`;
- startup-window geometry is tested separately;
- DPR/physical-pixel conversion, if a driver requires it, stays inside the shared E2E driver adapter and is not product semantics;
- autofocus acceptance must not click or call `focus()` before asserting the writing surface owns focus.

See `docs/E2E_TESTING.md` for the binding desktop E2E details and flaky-test handling.

Visible UI work requires real Tauri visual/interaction verification at the final Acceptance Gate when that behavior is part of the changed risk surface. Accessibility AI/WebDriver may assist acceptance but must not define production behavior.

Before marking an acceptance item "manual", probe host capabilities first: real-input verification is possible on a desktop host with system-level input and accessibility tooling. A tool limitation (e.g. WKWebView ignores WebDriver keys) is not an acceptance boundary. Host-specific commands and local acceptance techniques live in test documentation, not here.

## PR handoff

- Do not merge your own implementation PR unless explicitly instructed.
- State scope, risk level, dependencies, automated tests, final real-app acceptance and remaining known gaps.
- Do not claim a phase complete if required platform/manual acceptance remains outstanding.
- Review comments must be answered, not just fixed: reply to each comment with how it was addressed (or a concrete disagreement), keep the PR description in sync, then push. Do not push code changes without responding to the review thread.
