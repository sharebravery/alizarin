# Alizarin — Desktop E2E Testing Contract

Status: **Binding cross-phase testing specification**

This document defines stable desktop E2E viewport and focus semantics. It is intentionally independent from the product's current first-launch window size so ordinary E2E tests do not churn when product window defaults or later window-state persistence change.

For E2E viewport semantics, this document supersedes older checkpoint-specific viewport lists in `docs/UI_FOUNDATION.md`.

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

## 9. Review checklist

For any PR changing desktop E2E, window geometry, responsive layout, or focus behavior, review that:

- ordinary E2E still uses the canonical viewport;
- startup/default geometry remains separate;
- responsive matrix is not expanded without reason;
- logical/CSS px are the public test units;
- any DPR conversion is isolated to the driver adapter;
- no absolute-coordinate brittleness was introduced without necessity;
- autofocus tests do not click/focus before asserting focus;
- WebDriver limitations have not leaked into production behavior.
