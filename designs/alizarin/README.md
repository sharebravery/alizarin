# Alizarin design assets

Status: **R3.5 editor UX redesign in progress**

## Current authority

Read `docs/DESIGN_HANDOFF.md` first.

During R3.5A, design authority is split deliberately:

- `docs/DESIGN_HANDOFF.md` — binding editor UX direction and R3.5A acceptance contract;
- `tokens.md` — approved visual tokens / brand / shell geometry;
- `brand/Alizarin Brand v1.html` — approved brand system;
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

R3.5A must produce and review a new high-fidelity **Alizarin Prototype v6** covering the actual editor interaction states required by `docs/DESIGN_HANDOFF.md`.

Until v6 is accepted:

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
