# Alizarin — Desktop E2E Testing Contract

Status: **Binding cross-phase testing specification**

This document defines stable desktop E2E viewport/focus semantics and the risk-based verification gates used during implementation and review. It is intentionally independent from the product's current first-launch window size so ordinary E2E tests do not churn when product window defaults or later window-state persistence change.

For E2E viewport/focus and verification-gate semantics, this document supersedes older checkpoint-specific instructions in `docs/UI_FOUNDATION.md`.

## 1. Pixel semantics

All product/test viewport sizes in this document are **logical / CSS pixels**, never physical display pixels.

The canonical acceptance dimensions are expressed in the same user-facing layout space as `window.innerWidth` / `window.innerHeight`.

`devicePixelRatio` is not part of the Alizarin viewport contract.

If a specific WebDriver/WebView implementation requires physical-pixel conversion to obtain a target CSS viewport, that conversion must remain isolated inside one driver adapter/helper and documented as a driver compatibility detail. Do not spread DPR multiplication through specs and do not assume another platform needs the same conversion.

After resizing, the helper must verify the resulting CSS viewport through `window.innerWidth` and `window.innerHeight`.

## 2. Canonical E2E viewport

The stable ordinary desktop E2E viewport is:

```text
1000 × 700 logical/CSS px
```

Define it once in shared E2E support code, for example:

```ts
export const E2E_VIEWPORT = {
  width: 1000,
  height: 700,
} as const
```

Ordinary desktop E2E tests should normalize the active window to this viewport before testing behavior unless the test explicitly concerns startup geometry or responsive behavior.

This applies to ordinary tests for:

- editor behavior;
- document lifecycle;
- dialogs and menus;
- sidebar interaction;
- shortcuts;
- multi-window behavior after the window under test is created;
- other desktop interaction flows that do not specifically test window geometry.

Do not derive the ordinary E2E viewport from `tauri.conf.json` or from whatever size the application happened to launch with.

## 3. Responsive acceptance matrix

Responsive/layout-specific E2E acceptance uses exactly these three reference sizes unless a later reviewed product requirement changes the matrix:

```text
1260 × 824  — large / design reference
1000 × 700  — canonical desktop
720 × 480   — minimum supported window
```

Do not add nearby dimensions such as `960 × 700` without a distinct layout boundary or regression they are intended to cover.

At each responsive acceptance size, prefer semantic/layout assertions:

- no unintended horizontal chrome overflow;
- title/document identity truncates safely;
- Sidebar remains usable;
- Editor retains usable writing space/padding;
- Dialog and DropdownMenu stay within the viewport;
- full-height surfaces remain full-height;
- controls remain visible, focusable and operable.

Avoid brittle exact `x/y` coordinate assertions unless a platform-native geometry contract specifically requires one.

## 4. Product startup size is a separate contract

The product first-launch/default window size is **not** the canonical E2E viewport, even when both currently happen to be `1000 × 700`.

Test startup geometry separately.

A startup-window test may assert the current approved product default from Tauri configuration. If the product default later changes, only the startup geometry expectation should need to change; ordinary E2E tests remain at the canonical `1000 × 700` viewport.

Likewise, later window size/position persistence must not redefine the ordinary E2E viewport. Tests for restored window state belong in dedicated window-state acceptance.

## 5. Shared window-size helper

There must be one shared E2E helper responsible for setting a logical/CSS viewport.

Conceptual contract:

```ts
setLogicalViewport(width, height)
```

The helper owns any platform/driver compatibility adaptation required to make the final CSS viewport equal the requested size.

Requirements:

1. input units are logical/CSS px;
2. specs do not perform their own DPR conversion;
3. verify final `window.innerWidth` / `window.innerHeight`;
4. fail loudly if the requested CSS viewport cannot be reached;
5. keep platform-specific driver workarounds local to the helper;
6. do not turn a WebDriver quirk into production code.

## 6. Startup autofocus acceptance

Alizarin's core product contract is:

```text
open → caret ready → write
```

A dedicated fresh-window autofocus E2E must verify this without first repairing focus from the test.

Required sequence:

```text
fresh window
→ wait for Milkdown/ProseMirror writing surface to mount
→ do not click
→ do not call HTMLElement.focus()
→ do not call EditorView.focus() from the test
→ assert the writing surface is document.activeElement
```

The same contract applies to a newly created editor window.

Helpers used for typing, paste, history, or other WebDriver-limited input paths may focus the editor when required, but such helpers must never be used as evidence that startup autofocus works.

Real supported-platform acceptance must additionally verify that, after launching a fresh window without touching the pointer, the first typed character enters the document.

## 7. Focus authority during modal/native flows

Startup autofocus must not become a global focus-stealing mechanism.

The editor may take focus on a fresh editor mount/window-ready path. It must not steal focus while any of these owns interaction:

- Dirty Guard;
- Lifecycle Error Dialog;
- DropdownMenu;
- native Open/Save As dialog;
- another deliberate modal/native interaction.

Dialog/menu/native flow focus contracts remain defined by lifecycle/design specifications and approved primitive APIs.

Do not use timers, repeated focus retries, DOM polling, synthetic clicks, or production workarounds solely to satisfy WebDriver.

## 8. Test organization

Keep viewport responsibilities separate:

```text
ordinary E2E
  → normalize to 1000×700

responsive E2E
  → 1260×824 / 1000×700 / 720×480

startup geometry E2E
  → assert current product first-launch default only

window-state E2E (when implemented)
  → assert save/restore behavior independently

autofocus E2E
  → fresh window, no test-induced focus before assertion
```

Do not couple one category to another merely because their current dimensions or setup happen to match.

## 9. Verification gates

Testing is **risk-based and staged**. A full regression is a gate, not the default inner-loop action.

### 9.1 Development loop — targeted only

While implementing or diagnosing a change, run the smallest test target that can prove or disprove the changed behavior.

Examples:

```text
component behavior
→ affected unit/component tests

one desktop interaction
→ affected E2E spec/test

Rust file/state change
→ affected Rust tests

viewport helper
→ viewport/responsive E2E only
```

Do not repeatedly run the full E2E suite while still changing one local behavior.

### 9.2 Commit / push checkpoint — affected regression

Before submitting a coherent fix, run the affected regression surface:

- TypeScript changed → `pnpm typecheck`;
- behavior changed → relevant unit/regression tests;
- desktop interaction changed → relevant E2E spec(s);
- Rust/file/platform changed → relevant Cargo checks/tests.

Run `pnpm build` when build configuration, dependencies, bundling, application entrypoints, or production compilation risk changed. An isolated test-only fix does not require a fresh full build by default.

### 9.3 PR ready gate — full once

When a PR is first declared ready for review, run one full regression appropriate to its scope plus required real-app acceptance.

For the desktop app, the normal full gate is:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

If Rust/Tauri code changed, add the relevant Cargo checks/tests.

Do not treat this as permission to rerun the full suite after every subsequent review edit.

### 9.4 Review-fix loop — targeted by default

A review fix should normally rerun only the test(s) that cover the exact blocker.

Examples:

```text
fix one Recovery E2E assertion
→ recovery E2E only

fix one Dialog focus mapping
→ dialog unit tests + dialog E2E

fix one Tailwind class
→ typecheck + affected UI E2E/visual check
```

Escalate to broader/full verification when the review fix changes a shared/high-risk boundary, including:

- `DocumentLifecycleController` or file-safety state;
- shared editor authority/history/composition code;
- shared Base UI/focus primitive infrastructure;
- shared E2E driver/window infrastructure;
- Rust command/state/filesystem boundaries;
- Tauri/Vite/build configuration or dependency graph;
- cross-platform behavior.

### 9.5 Final merge gate — full once

After all review blockers are cleared, run one final full regression and the required final real-app acceptance.

This is the authoritative merge gate:

```text
all blockers cleared
→ one final full automated regression
→ final real-app acceptance for the risk surface
→ review PASS
→ merge
```

Do not repeat the final full gate multiple times unless:

- the gate fails;
- new code is changed afterward;
- a new risk is discovered;
- the reviewer explicitly requests a repeat for a concrete reason.

Passing many repeated full runs is not a substitute for a correct targeted test or root-cause diagnosis.

## 10. Flaky-test handling

When a full suite exposes a flaky failure:

```text
capture failure evidence
→ isolate the failing spec/test
→ reproduce with the smallest target
→ identify product defect vs test-driver/environment issue
→ fix or document the root cause
→ targeted repeat
→ one full regression at the next gate
```

Do not use this pattern:

```text
full suite fails
→ rerun full suite repeatedly until green
→ declare success
```

Rules:

- do not add arbitrary sleeps/retries merely to improve pass rate;
- do not add production workarounds for test-driver quirks;
- temporary diagnostics are allowed while isolating a failure and should be removed afterward;
- one or two deliberate repeated full runs may be used only when the specific purpose is confirming a known suite-level flake or environment precondition;
- an unexplained flaky on a merge-critical behavior remains a blocker.

## 11. Review checklist

For any PR changing desktop E2E, window geometry, responsive layout, focus behavior, or verification policy, review that:

- ordinary E2E still uses the canonical viewport;
- startup/default geometry remains separate;
- responsive matrix is not expanded without reason;
- logical/CSS px are the public test units;
- any DPR conversion is isolated to the driver adapter;
- no absolute-coordinate brittleness was introduced without necessity;
- autofocus tests do not click/focus before asserting focus;
- WebDriver limitations have not leaked into production behavior;
- review fixes used targeted regression unless a shared/high-risk boundary justified broader testing;
- PR-ready and final-merge full gates were not multiplied without a concrete reason;
- flaky failures were diagnosed rather than hidden by repeated full-suite runs.
