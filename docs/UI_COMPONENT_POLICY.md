# Alizarin — UI Component Policy

Status: **Binding UI implementation policy**

This document refines `UI_FOUNDATION.md` for current and future application UI work. It does not change the approved visual design, editor authority, document lifecycle, file safety, or product scope.

## 1. Default stack

Ordinary React-owned application UI follows this order:

```text
Alizarin semantic tokens
→ Tailwind CSS v4
→ project-owned shadcn/ui components
→ Base UI primitives
```

Rules:

- prefer an official shadcn/ui component when it already solves the conventional interaction;
- keep the repository on Base UI; do not mix Radix UI / React Aria implementations;
- use Tailwind CSS v4 utilities for ordinary layout, spacing, typography and component states;
- `src/styles/theme.css` remains the semantic-token authority;
- do not create a second visual token system from stock shadcn defaults;
- shadcn component source is project-owned and may be minimally adapted to Alizarin product semantics;
- do not introduce another general-purpose UI/component library when shadcn/Base UI can cover the need.

The goal is mature reusable interaction behavior, not visual conformity to shadcn demos.

## 2. Reuse before custom implementation

For conventional UI behavior, use this decision order:

1. existing project-owned shadcn component;
2. add the official shadcn component for the current production need;
3. compose existing shadcn primitives into an Alizarin business component;
4. custom implementation only when the interaction is genuinely product/editor-specific or no suitable stable primitive exists.

Do not hand-roll generic button, dialog, menu, tabs, tooltip, disclosure/collapsible, sidebar, focus trap or conventional keyboard-navigation mechanics when an appropriate approved shadcn/Base UI primitive exists.

Business components such as `Titlebar`, `Sidebar`, lifecycle surfaces and editor integration remain Alizarin-owned. They compose generic primitives and own product semantics.

## 3. Current repository audit — 2026-08-16

Already correctly using shadcn/Base UI + Tailwind and should not be rewritten:

- Titlebar generic actions → shadcn `Button`;
- document overflow → shadcn `DropdownMenu`;
- Dirty Guard → shadcn `Dialog` + `Button`;
- lifecycle error surfaces → shadcn `Dialog` + `Button`;
- Recovery Error action → shadcn `Button`;
- Files / Outline switch → shadcn `Tabs`;
- ordinary App/Titlebar/Dialog/Banner/EditorPane shell styling → Tailwind CSS v4.

Current `src/styles/app.css` is intentionally limited to:

- Alizarin decorative SVG descendant selectors;
- Milkdown/ProseMirror generated DOM layout selectors.

Do not move those rules into Tailwind merely to reduce CSS line count.

### Current migration targets

R6B must add/use:

- official shadcn `Sidebar` primitives;
- official shadcn `Collapsible` for folder disclosure;
- official shadcn `Tooltip` for ordinary icon-only application controls when a tooltip is needed instead of maintaining browser `title` as the primary interaction surface.

Do not add speculative primitives that current production UI does not need.

## 4. Explicit exceptions

### 4.1 Milkdown / ProseMirror generated DOM

Editor-generated DOM is outside normal React ownership. Keep editor-specific CSS and supported Milkdown/ProseMirror extension points where needed.

Do not wrap the document scroll/editing surface in shadcn `ScrollArea` merely for consistency; native/editor scrolling is part of the editor behavior and should not gain another interaction layer without a concrete requirement.

### 4.2 Selection toolbar

The contextual selection toolbar remains positioned and shown through Milkdown's official tooltip provider because selection/focus/editor transaction behavior is editor authority.

Do not replace Milkdown tooltip positioning with shadcn Tooltip/Popover.

Its tiny formatting controls may remain editor-specific native controls when required to preserve selection on mouse down. Do not force a shadcn control migration unless real testing proves the same focus/selection semantics with no workaround.

### 4.3 Recovery banner

`RecoveryErrorBanner` remains an Alizarin domain component. Do not migrate it to shadcn `Alert` merely for component-count consistency; it already uses shadcn Button for its generic action and its persistent fail-closed semantics are product-specific.

## 5. Sidebar upstream capability policy

Do not delete mature upstream shadcn functionality merely because it is outside current product scope if it can remain dormant without affecting supported behavior.

For R6:

- desktop Tauri behavior is the only acceptance target;
- accepted window sizes `1260×824`, `1000×700`, `720×480` must use the desktop Sidebar model;
- the upstream shadcn mobile sidebar/Sheet branch may remain in the project-owned component for future use;
- set/adapt the mobile breakpoint so widths supported by the Tauri application (`>=720px`) do not enter mobile mode;
- no mobile UX, touch behavior or sub-720 layout is designed, tested or claimed in R6;
- do not add mobile-specific product work.

Preserving dormant upstream capability is preferred to deleting it, unless it creates a dependency, state, shortcut, persistence or runtime conflict with Alizarin.

## 6. Upstream defaults that must not become product authority

Official component source is a stable foundation, but generic web-app defaults must be adapted when they conflict with Alizarin:

- Sidebar open state stays controlled by the existing UI store;
- do not introduce cookie/localStorage persistence in R6; persistence remains R8 scope;
- do not register shadcn Sidebar's default global `Cmd/Ctrl+B` shortcut; command authority stays in Alizarin's app command layer;
- use Alizarin sidebar geometry/tokens, not stock dashboard dimensions/colors;
- preserve Tauri drag regions and macOS traffic-light clearance;
- do not add workspace switchers, account menus, Git/status UI, mobile navigation product behavior or other demo features.

## 7. Tailwind CSS policy

Tailwind CSS v4 is mandatory for ordinary React-owned application styling.

- keep CSS-first Tailwind v4 setup;
- use semantic Tailwind aliases backed by `src/styles/theme.css`;
- use Tailwind responsive variants for ordinary application layout;
- do not add a legacy `tailwind.config.js/ts` without a reviewed requirement;
- do not duplicate the same property in Tailwind and dedicated CSS;
- dedicated CSS is allowed for semantic token declarations, generated editor DOM, third-party internal selectors and narrowly justified decorative/pseudo-element rules.

## 8. Review requirement

When adding or significantly changing conventional application UI, PR review must check:

- whether an official shadcn/Base UI primitive existed and was reused;
- whether direct Base UI imports are confined to `src/components/ui/` unless explicitly reviewed;
- whether ordinary styling is Tailwind-owned;
- whether upstream component defaults accidentally introduced extra persistence, shortcuts, mobile/product behavior or visual language;
- whether a custom implementation is justified by product/editor-specific behavior rather than preference.
