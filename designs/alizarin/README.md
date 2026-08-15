# Alizarin design assets

Status: **R3.5B complete — Prototype v6 remains the current editor interaction reference**

## Current authority

Read `docs/DESIGN_HANDOFF.md` first.

Current design authority:

- `docs/DESIGN_HANDOFF.md` — binding UX/review contract;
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

## Current gate

R3.5A and R3.5B are complete.

Next design work is the small **R4 Lifecycle UX Gate** covering dirty guard, conflict/error/recovery presentation, document dirty/saving identity, guarded close and focus restoration. It must not reopen the approved v6 editor surface.
