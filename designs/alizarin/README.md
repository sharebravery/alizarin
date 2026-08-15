# Alizarin design assets

Status: **R3.5B editor + R4 Lifecycle UX approved**

## Current authority

Read `docs/DESIGN_HANDOFF.md` first.

Current design authority:

- `docs/DESIGN_HANDOFF.md` — binding UX/review contract, including approved R4 lifecycle UX;
- `Alizarin Prototype v6.html` — approved current editor interaction reference;
- `tokens.md` — approved visual tokens / brand / shell geometry;
- `brand/Alizarin Brand v1.html` — approved brand system;
- `functional-scope.md` — current design-facing scope, subordinate to `docs/PRD.md`;
- `Alizarin Prototype v5.html` and `archive/` — superseded historical references.

Prototype v6 is an interaction/design reference, not production DOM architecture. Its review controls are prototype-only.

## Approved direction

**Open → caret ready → write.**

- product name: Alizarin;
- Pure is the default production theme;
- simplified pompon chrysanthemum is the product mark;
- document remains visually dominant;
- at rest the editor is page + text + caret;
- no permanent formatting toolbar, block handle, persistent `+`, current-block marker or baseline slash palette;
- production editor uses `@milkdown/react` + `@milkdown/kit` and Alizarin-owned UI;
- Crepe is not the production editor UI.

## Theme scope

R3.5B implemented/accepted:

- Pure production presentation;
- shared semantic theme-token architecture.

R8 implements runtime Paper / Dark / Pompon themes. Their absence from R3.5B production code is intentional.

## Platform design scope

v1 targets:

- Windows 11;
- macOS 14+;
- Linux deferred.

Native OS chrome may differ. Editor behavior and lifecycle interaction must remain product-equivalent.

## R4 lifecycle design

The Lifecycle UX Gate is approved in `docs/DESIGN_HANDOFF.md §23–24`.

Frozen behavior includes:

- Dirty Save / Discard / Cancel dialog;
- Save conflict → Save As… / Keep Editing, no force overwrite;
- concise read/write error presentation;
- fail-closed readonly recovery state;
- minimal titlebar dirty/saving/conflict signals;
- guarded Close reusing the same dirty guard;
- explicit lifecycle/native-dialog focus restoration;
- localization-ready semantic outcome → renderer copy boundary, without adding an i18n dependency in R4.

R4 implementation may now proceed without redesigning the approved v6 editor surface.
