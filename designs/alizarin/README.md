# Alizarin design assets

Status: **R3.5 editor UX redesign in progress**

## Current authority

Read `docs/DESIGN_HANDOFF.md` first.

During R3.5A, design authority is split deliberately:

- `docs/DESIGN_HANDOFF.md` — binding editor UX direction and R3.5A acceptance contract;
- `tokens.md` — approved visual tokens / brand / shell geometry;
- `brand/Alizarin Brand v1.html` — approved brand system;
- `Alizarin Prototype v6.html` — **current R3.5A review prototype, pending acceptance**; it demonstrates the proposed quiet-writing editor interactions but is not implementation authority until Design Freeze;
- `Alizarin Prototype v5.html` — **shell/layout/theme reference only**. Its editor controls and interactions are not binding;
- `functional-scope.md` — current design-facing functional scope, subordinate to `docs/PRD.md` when scope questions arise;
- `archive/` — superseded historical prototypes.

Do not treat v5 editor controls, block interactions, toolbar behavior, or component styling as the target implementation.

## R3.5 direction

**Open → caret ready → write.**

Alizarin is a quiet Typora-like writing tool, not a Notion-style block workspace, IDE, CMS, or editor demo.

The retained visual direction is:

- Product name remains **Alizarin**.
- **Pure remains the default** and stays truly `#FFFFFF`.
- The simplified pompon chrysanthemum remains the product mark.
- Every theme uses the same floral geometry/composition; only color/opacity changes.
- Sidebar floral decoration remains low-contrast and never enters the writing column.
- Paper, Dark and Pompon remain optional first-party themes.
- The document remains visually dominant; editor chrome appears only in relevant context.

The editor product layer is being recomposed with `@milkdown/react` + `@milkdown/kit` and Alizarin-owned UI. Crepe is not the final editor UI.

## R3.5A deliverable

`Alizarin Prototype v6.html` is now available for R3.5A review. Its prototype-only review dock lets design review switch between:

- normal writing;
- meaningful text selection + contextual toolbar;
- link editing;
- active table controls;
- empty/new document;
- Pure / Paper / Dark / Pompon themes;
- normal / narrow window widths.

The dock is review tooling only and is never product UI.

Until v6 is accepted:

- v6 remains `pending-review` rather than approved;
- v5 remains a shell/brand/theme reference only;
- no production editor rewrite is considered design-final;
- R4 remains paused.

After v6 acceptance, perform one Design Freeze update:

1. mark v6 approved/current;
2. move or mark v5 as superseded historical reference;
3. update `_d_meta.json`;
4. update `docs/DESIGN_HANDOFF.md` from provisional R3.5A direction to approved v6 implementation reference;
5. reconcile any token/functional-scope changes discovered during prototype review.

Only then begin R3.5B production editor replacement.
