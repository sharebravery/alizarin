# Alizarin design assets

Status: **R3.5A approved — Prototype v6 is the current editor interaction reference**

## Current authority

Read `docs/DESIGN_HANDOFF.md` first.

Current design authority:

- `docs/DESIGN_HANDOFF.md` — binding editor UX and implementation review contract;
- `Alizarin Prototype v6.html` — **approved/current high-fidelity editor interaction reference**;
- `tokens.md` — approved visual tokens / brand / shell geometry;
- `brand/Alizarin Brand v1.html` — approved brand system;
- `functional-scope.md` — current design-facing functional scope, subordinate to `docs/PRD.md` when scope questions arise;
- `Alizarin Prototype v5.html` — superseded historical shell/theme reference; its editor controls and interactions are not binding;
- `archive/` — older superseded historical prototypes.

Prototype v6 supersedes v5 for editor interaction, contextual controls, writing-surface behavior, and review geometry.

## Approved direction

**Open → caret ready → write.**

Alizarin is a quiet Typora-like writing tool, not a Notion-style block workspace, IDE, CMS, or editor demo.

The approved visual/product direction is:

- Product name remains **Alizarin**.
- **Pure remains the default** and stays truly `#FFFFFF`.
- The simplified pompon chrysanthemum remains the product mark.
- Every theme uses the same floral geometry/composition; only color/opacity changes.
- Sidebar floral decoration remains low-contrast and never enters the writing column.
- Paper, Dark and Pompon remain optional first-party themes.
- The document remains visually dominant; editor chrome appears only in relevant context.
- At rest the editor is effectively page + text + caret.
- No permanent formatting toolbar, block handle, persistent `+`, current-block marker, or baseline slash palette.

The production editor is implemented with `@milkdown/react` + `@milkdown/kit` and Alizarin-owned UI. Crepe is not the final editor UI.

## Prototype v6 review states

`Alizarin Prototype v6.html` is the approved R3.5A reference for:

- normal writing;
- meaningful text selection + contextual toolbar;
- link editing;
- active table controls;
- empty/new document;
- Pure / Paper / Dark / Pompon themes;
- normal / narrow window widths.

The bottom review dock and review legend are **prototype-only tooling** and must never ship as product UI.

## Design Freeze result

R3.5A is complete.

The v6 review confirmed the existing visual tokens and design-facing functional scope; no further token or functional-scope revision is required solely for this freeze.

R3.5B may now replace the Crepe runtime with the approved Milkdown Kit composition. Production implementation must match v6 interaction intent rather than reproducing prototype DOM or JavaScript literally.
