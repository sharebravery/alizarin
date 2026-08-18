# Alizarin — Execution Agent Contract

Read this file first. Keep execution linear.

## 1. Role split

**ChatGPT decides:** product, UI/UX, architecture, technical route, scope, acceptance criteria, phase boundaries, and final PASS/BLOCK.

**Execution agent does:** inspect the repo, implement the frozen task, run the required targeted verification, commit, push, and open/update the PR.

Rules:

- Do not invent product, architecture, scope, API authority, shortcuts, persistence semantics, or platform strategy.
- Do not reopen decisions already frozen in binding docs.
- If implementation requires a new decision or binding docs conflict, stop that part and report it to ChatGPT.
- Do not expand the task to “finish nearby work”.
- Do not merge your own implementation PR unless explicitly instructed.

## 2. Before coding

Do this in order:

1. Read the current task/prompt.
2. Read the current phase implementation plan and identify the exact slice/checkpoint.
3. Read the binding documents referenced by that slice.
4. Inspect the existing code on the affected call path before editing.
5. Confirm the change can be implemented without a new product/architecture/scope decision.
6. Only then modify code.

For current R8 work, start with:

1. `docs/R8_IMPLEMENTATION_PLAN.md`
2. the R8 binding-document precedence defined there
3. relevant base docs such as `docs/ARCHITECTURE.md`, `docs/DOCUMENT_LIFECYCLE.md`, `docs/FILE_SAFETY.md`, `docs/DESIGN_HANDOFF.md`, and `docs/UI_COMPONENT_POLICY.md`

`docs/REVIEW_PROCESS.md` owns review/acceptance sequencing. `docs/E2E_TESTING.md` owns desktop E2E mechanics. `docs/UI_COMPONENT_POLICY.md` owns shadcn/Base UI/Tailwind reuse policy.

If binding documents conflict, do not guess. Report the conflict.

For high-risk async/concurrency/lifecycle work, including reused identities/generations, cancellation/retry, or native callbacks, a frozen transition/ownership contract must exist in the binding plan or task before coding. It must identify the relevant states/events, the unique transition owner, identity/generation scope, stale-event behavior, partial-failure/cancellation behavior, and what counts as completed success. If that contract is missing or incomplete, do not invent the transition semantics; report the gap to ChatGPT.

## 3. Implementation rules

- Work only on the requested slice/checkpoint.
- Prefer the smallest sufficient change.
- Preserve existing authorities and lifecycle boundaries.
- Use stable, public, orthodox framework/library APIs.
- Fix root causes; do not hide them with timers, DOM probing, shell workarounds, or test-only hacks.
- No unrelated refactors, dependency upgrades, formatting sweeps, or future-feature scaffolding.
- Add a dependency only when the frozen design requires it.

Core authority rules:

- ProseMirror/Milkdown owns active editor content, selection, history, and composition.
- `DocumentLifecycleController` owns renderer lifecycle orchestration, not a second Markdown copy.
- Rust owns canonical file identity, `FileSession`, baselines/envelopes, path ownership, and file-safety decisions.
- Do not create a second Markdown store, FileSession registry, path-owner registry, lifecycle controller, command bus, service layer, or generic renderer filesystem bridge.
- Do not change lifecycle/file-safety algorithms as a side effect of UI work.
- No platform/WebView workaround without a reproduced supported-platform defect and review.

High-risk async/concurrency invariants:

- An async callback may mutate only the identity/generation/token it belongs to.
- A stale callback/event must not retarget or mutate newer state.
- One semantic state transition has one owner.
- Authoritative cleanup already completed by another owner must not be replayed by a stale owner.
- Success may be returned only after the complete semantic transition has finished, not after an intermediate readiness step.

## 4. UI rules

- Tailwind CSS v4 is the normal styling mechanism.
- `src/styles/theme.css` is the Alizarin semantic-token authority.
- Prefer existing shadcn component → add official shadcn component → compose shadcn primitives → custom implementation only when genuinely product/editor-specific.
- shadcn/Base UI are primitives, not Alizarin's visual language.
- Do not mix Radix and Base UI implementations.
- Direct Base UI imports belong in `src/components/ui/` unless a reviewed exception exists.
- Do not hand-roll generic Button/Dialog/Menu/Tabs/Tooltip/Collapsible/focus/keyboard behavior when the approved primitive already covers it.
- Milkdown/ProseMirror internals may keep editor-native CSS/extensions where required for correct selection/focus behavior.

## 5. Use subagents deliberately

For simple local changes, one implementation agent is enough.

For complex/high-risk work, split responsibilities when useful:

1. **Read-only impact agent** — inspect affected code/call paths and report risks; no edits.
2. **Implementation agent** — implement only the frozen solution.
3. **Targeted verification agent** — independently check tests and changed risk surface; do not redesign.
4. **Adversarial agent** — for high-risk architecture/lifecycle/filesystem/concurrency/platform work, actively look for failure paths; read-only unless explicitly assigned a fix.

Do not create subagents just for ceremony. Do not let subagents make product, architecture, scope, or technical-route decisions.

Avoid parallel edits to the same authority-heavy files unless interfaces are already frozen and ownership is clearly separated.

## 6. Verification

Follow the verification cadence in the current phase implementation plan. Do not invent a broader test gate.

During implementation:

- run only tests directly related to the changed behavior;
- run affected Rust tests for Rust/file/path/state changes;
- run affected Vitest/component/platform tests for renderer changes;
- run typecheck / cargo check when applicable;
- run a focused build smoke only when compilation/bundling risk requires it;
- after review fixes, rerun targeted regression for the fix.

Do not repeatedly run the full suite while code is still changing.

### Current R8 rule

For R8 implementation PRs, use **targeted verification only** unless a narrow platform feasibility check is required.

Do **not** routinely run full WDIO/E2E, packaged-app acceptance, or full macOS/Windows real-app acceptance on each R8 implementation PR.

The full automated regression, macOS real-app acceptance, Windows real-app acceptance, and adversarial integration review run once at the final R8 Integration / Acceptance Gate after the implementation slices are merged and code-frozen.

A local PR PASS does not mean R8 is complete.

## 7. PR handoff

Before requesting review:

1. Inspect your own diff and remove unrelated changes.
2. Run the required targeted verification.
3. Commit one logical change as one logical commit where practical.
4. Push the branch and open/update the PR.
5. In the PR, state:
   - exact scope implemented;
   - important implementation choices already dictated by binding docs;
   - targeted tests actually run;
   - known unverified items deferred to the approved final gate;
   - any new decision/blocker that must return to ChatGPT.
6. Do not claim PASS, phase completion, or architecture approval yourself.

When ChatGPT posts review blockers:

1. fix only the requested issue;
2. reply explaining how it was addressed;
3. run targeted regression;
4. push;
5. request re-review.

For high-risk PRs, closing all known blockers is **not** cumulative PASS. After the final fix round:

1. stop changing code;
2. request a fresh whole-PR review from ChatGPT;
3. expect that review to recheck the original requirements/binding docs, full diff and related call paths, authority ownership, success/error/concurrency paths, tests, scope, and stale/dead code or APIs;
4. if repeated fixes created overlapping responsibilities or workarounds, simplify within the frozen design before requesting PASS instead of stacking more patches.

CI green and “tests passed” are evidence, not approval. Only explicit ChatGPT `PASS` allows merge.
