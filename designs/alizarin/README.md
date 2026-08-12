# Alizarin design assets

Status: **v4 approved**

## Current implementation reference

- `Alizarin Prototype v4.html` — current high-fidelity interactive product prototype.
- `tokens.md` — binding visual tokens and chrome rules for implementation.
- `functional-scope.md` — which prototype elements are real product behavior vs review-only.
- `archive/` — v1–v3 retained; do not overwrite historical versions.

## v4 direction

**Pure white. Dark ink. One precise Alizarin signal.**

Changes from v3:

- Pure `#FFFFFF` remains the default editor surface.
- Brand red changed to a cleaner `#E32636` direction.
- Sidebar is collapsed by default.
- Continuous editor red rule removed; only a short active-writing marker remains.
- Permanent bottom status bar removed.
- Source Mode and Settings moved out of the permanent titlebar into the overflow menu / shortcuts.
- Real Settings screen added; Paper remains an optional theme.
- Markdown sample expanded to validate H1–H6, mixed Chinese/English, lists, task list, code, table, image flow, link, quote and divider.

## Product chrome

Default writing state should feel like the document itself is the application. Do not add permanent controls without a clear state or navigation need.

Keyboard represented:

- `Cmd/Ctrl + /` — Source Mode
- `Cmd/Ctrl + Shift + L` — Sidebar
- `Cmd/Ctrl + ,` — Settings
- `Esc` — return from temporary modes

## Review controls

The bottom dashed `PROTOTYPE ONLY` switcher exists only for design review and must never be implemented in the product.

Before implementing core layout/theme, read this file, `tokens.md`, `functional-scope.md`, and open the approved v4 prototype.
