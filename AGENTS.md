# Alizarin — Agent Contract

This file is the repository entrypoint for execution agents. It does not replace the binding architecture/design documents.

## Read before implementation

Read in this order:

1. `docs/PRD.md`
2. `docs/ARCHITECTURE.md`
3. `docs/DOCUMENT_LIFECYCLE.md`
4. `docs/FILE_SAFETY.md`
5. `docs/DESIGN_HANDOFF.md`
6. `docs/IMPLEMENTATION_PLAN.md`
7. `docs/E2E_TESTING.md` for desktop E2E viewport/focus and verification-gate rules
8. the current phase/checkpoint specification, when one exists (currently `docs/UI_FOUNDATION.md`)

If binding documents conflict, stop implementation and surface the conflict. Do not invent policy. For E2E viewport/focus and verification-gate semantics, `docs/E2E_TESTING.md` is authoritative over older checkpoint-specific instructions.

## Architecture invariants

- Tauri 2 + Rust is the desktop/runtime direction for v1.
- ProseMirror/Milkdown is the WYSIWYG document/selection/history/composition authority.
- `DocumentLifecycleController` owns renderer document lifecycle orchestration, not full Markdown.
- Rust owns canonical file identity, FileSession/baseline/envelope, path ownership and file-safety decisions.
- Do not create a second Markdown store, FileSession registry, path-owner registry, lifecycle controller, command bus, service layer or generic renderer filesystem bridge.
- Do not modify lifecycle/file-safety algorithms as a side effect of UI work.
- No platform/WebView workaround without a reproduced real supported-platform defect and review.

## UI implementation rules

- Tailwind CSS v4 is the primary styling mechanism for ordinary application UI.
- Tailwind v4 is CSS-first; do not add a legacy JS config unless a reviewed requirement needs it.
- `src/styles/theme.css` is the Alizarin semantic-token authority.
- Prefer shadcn/ui project-owned components on Base UI for conventional controls when an appropriate primitive exists.
- Do not mix Radix and Base UI implementations.
- Do not hand-roll generic Button/Dialog/Menu/Tabs/focus/keyboard mechanics when the approved primitive already provides them.
- Business components stay Alizarin-owned and compose generic primitives.
- Milkdown/ProseMirror generated DOM and editor-internal UI may keep dedicated CSS/editor-native extension points where necessary.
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

Verification is **risk-based and staged**. Do not rerun the entire suite after every small edit.

### Development loop

Run only the tests that directly cover the changed behavior. Prefer the smallest relevant unit/spec/E2E target while iterating.

Examples:

- component behavior → affected component/unit tests;
- one desktop interaction → affected E2E spec;
- Rust/file path → affected Rust tests;
- styling-only change → typecheck plus the relevant visual/interaction check.

### Commit / push checkpoint

Before submitting a coherent fix, run:

- `pnpm typecheck` when TypeScript changed;
- affected unit/regression tests;
- affected E2E spec(s) when desktop interaction changed;
- relevant Rust checks/tests when Rust/file/platform code changed.

Run `pnpm build` when build configuration, dependencies, bundling, application entrypoints, or changes likely to affect production compilation are involved. Do not require a full build for every isolated test-only or local behavior fix.

### PR ready gate

When a PR is first declared ready for review, run one full automated regression appropriate to the PR plus all required real-app acceptance for the changed risk surface.

For the current desktop app this normally means:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

Add relevant Rust/Tauri checks when Rust/platform code changed.

### Review-fix loop

After review feedback, default to **targeted regression only** for the exact fix. Do not rerun the entire full suite after each review edit.

Escalate back to broader/full verification only when the fix touches a shared or high-risk boundary such as:

- `DocumentLifecycleController` or file-safety state;
- shared editor authority/history/composition code;
- shared UI primitives/focus infrastructure;
- shared E2E driver infrastructure;
- Rust command/state/filesystem boundaries;
- Tauri/Vite/build configuration or dependencies;
- cross-platform behavior.

### Final merge gate

After all review blockers are cleared, run **one final full regression** plus the required final real-app acceptance. This is the merge gate. Do not repeat the full gate multiple times without a specific new risk or failure to investigate.

Desktop E2E rules:

- canonical ordinary E2E viewport is `1000 × 700` logical/CSS px;
- ordinary E2E must not depend on the current product first-launch window size;
- responsive acceptance uses `1260 × 824`, `1000 × 700`, and `720 × 480`;
- startup-window geometry is tested separately;
- DPR/physical-pixel conversion, if a driver requires it, stays inside the shared E2E driver adapter and is not product semantics;
- autofocus acceptance must not click or call `focus()` before asserting the writing surface owns focus.

See `docs/E2E_TESTING.md` for the binding details, including flaky-test handling and verification gates.

Visible UI work requires real Tauri visual/interaction verification at the appropriate PR-ready/final gate. Accessibility AI/WebDriver may assist acceptance but must not define production behavior.

Before marking an acceptance item "manual", probe host capabilities first: real-input
verification is possible on a desktop host with system-level input and accessibility
tooling. A tool limitation (e.g. WKWebView ignores WebDriver keys) is not an acceptance
boundary. Host-specific commands and local acceptance techniques live in test
documentation, not here.

## PR handoff

- Do not merge your own implementation PR unless explicitly instructed.
- State scope, dependencies, tests, real-app acceptance and remaining known gaps.
- Do not claim a phase complete if required platform/manual acceptance remains outstanding.
- Review comments must be answered, not just fixed: reply to each comment with how it
  was addressed (or a concrete disagreement), keep the PR description in sync, then push.
  Do not push code changes without responding to the review thread.
