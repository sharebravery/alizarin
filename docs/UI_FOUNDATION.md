# Alizarin — UI Foundation Checkpoint

Status: **Binding execution specification for the current UI Foundation checkpoint**

This checkpoint is an implementation-convergence task. It does not reopen document lifecycle, file safety, editor authority, or feature scope. The implementation agent must follow this document rather than choosing UI-library, styling, focus, layout, or responsive policy independently.

## 1. Goal

Converge ordinary application UI onto one predictable stack before remaining R5 work and before R6 expands navigation:

```text
Alizarin semantic tokens
        ↓
Tailwind CSS v4 application styling
        ↓
shadcn/ui project-owned components
        ↓
Base UI interaction primitives
```

Milkdown/ProseMirror editor-internal UI remains outside this stack when editor-native APIs or generated DOM require dedicated CSS.

## 2. Frozen technology decisions

### 2.1 Tailwind CSS v4

This project uses Tailwind CSS v4 with the official Vite plugin.

Binding rules:

- keep `@tailwindcss/vite` in `vite.config.ts`;
- keep `@import "tailwindcss"` in the renderer CSS entry;
- **do not add `tailwind.config.js/ts` merely because older Tailwind projects used one**;
- Tailwind v4 configuration is CSS-first through `@theme`, CSS variables, variants and normal CSS imports;
- `components.json.tailwind.config` may remain empty for this v4 setup;
- ordinary React-owned application UI must use Tailwind utilities by default rather than adding new semantic selectors to `app.css`.

### 2.2 shadcn/ui base

Use **shadcn/ui on Base UI**, not Radix UI.

Rules:

- do not mix Base UI and Radix implementations;
- application/business components import project-owned shadcn components under `src/components/ui/`;
- direct `@base-ui/react` imports belong in the project-owned shadcn layer unless a reviewed exception requires otherwise;
- do not introduce another general-purpose component library;
- add shadcn components only when the current production UI needs them.

Current approved primitives for this checkpoint:

- Button
- Dialog
- DropdownMenu
- Tabs, because Files / Outline is already an existing conventional tab interaction

Do not preinstall unrelated future components.

### 2.3 Component reuse rule

For a conventional UI interaction, prefer an existing shadcn primitive rather than hand-rolling accessibility/focus/keyboard mechanics.

Required examples in the current UI:

- Titlebar icon actions → `Button` with appropriate variant/size;
- lifecycle actions → `Button`;
- recovery banner action → `Button`;
- lifecycle modals → `Dialog`;
- titlebar command menu → `DropdownMenu`;
- Files / Outline switcher → `Tabs`.

Business/domain components remain Alizarin components. `Titlebar`, `Sidebar`, `DirtyGuardDialog`, `LifecycleErrorDialog`, `RecoveryErrorBanner`, and `EditorPane` are valid domain components; they compose generic primitives rather than reinvent them.

Custom product-specific visuals such as the Alizarin brand mark/floral artwork are allowed. Generic buttons, menus, dialogs, tabs, focus traps, and roving keyboard navigation should not be reimplemented without a documented reason.

## 3. Styling and theme authority

### 3.1 Semantic tokens

`src/styles/theme.css` remains the single Alizarin semantic-token authority.

Themes change semantic token values; components do not fork their markup or CSS per theme.

```text
[data-theme]
  → Alizarin semantic variables
  → Tailwind theme aliases/utilities
  → shadcn + application components
```

Do not copy theme colors directly into many Tailwind class strings when a semantic token already exists.

### 3.2 Tailwind theme bridge

Keep one small Tailwind v4 `@theme inline` bridge from Tailwind utility names to Alizarin semantic variables.

Prefer direct mappings such as:

```css
@theme inline {
  --color-background: var(--paper);
  --color-foreground: var(--ink-2);
  --color-border: var(--hairline-strong);
  --color-primary: var(--ink);
  --color-primary-foreground: var(--paper);
  --color-muted: var(--paper-soft);
  --color-muted-foreground: var(--muted);
  --color-accent: var(--accent-soft);
  --color-accent-foreground: var(--accent-strong);
}
```

A second parallel `--sh-*` theme system is not needed unless a real naming collision requires it. Avoid maintaining duplicate theme-value layers.

Radius/geometry values that are shared by components should be semantic/shared values rather than repeated stock shadcn defaults.

### 3.3 Dedicated CSS that may remain

Dedicated CSS is valid when Tailwind on the owning JSX element would be awkward or incorrect, especially:

- Milkdown/ProseMirror generated DOM;
- editor node views and contextual editor providers;
- third-party internal selectors;
- semantic token declarations;
- narrowly justified pseudo-elements/decorative SVG selectors;
- browser-specific editor selectors that are already reviewed.

`app.css` must no longer be the default home for ordinary shell layout, buttons, dialogs, menus, tabs, spacing, typography, component states, or responsive application layout.

Do not chase a zero-CSS metric. Remove CSS because ownership becomes clearer, not to hit a line-count target.

## 4. Required application styling migration

This checkpoint must make Tailwind real production infrastructure rather than an installed-but-mostly-unused dependency.

Migrate ordinary application UI from `src/styles/app.css` into Tailwind classes where the React element owns the style.

Required scope:

- `App.tsx` application shell layout;
- `Titlebar` layout, buttons, document-state indicators, menu presentation;
- `Sidebar` shell, spacing, tabs, empty-state text, ordinary layout;
- `DirtyGuardDialog` presentation;
- `LifecycleErrorDialog` presentation;
- `RecoveryErrorBanner` presentation;
- `EditorPane` outer pane / scroll / page layout only;
- responsive application layout currently implemented through ordinary `@media` rules.

Retain dedicated editor CSS for Milkdown/ProseMirror content and generated DOM.

After migration:

- remove obsolete ordinary-UI selectors from `app.css`;
- do not leave CSS and Tailwind simultaneously controlling the same property;
- every retained `app.css` selector must have a concrete reason that is not simply “it already existed”.

## 5. Full-height sidebar layout

The previous structure placed the full-width Titlebar above `.shell`, which forced the Sidebar to begin below the titlebar. That layout is superseded.

When the Sidebar is open:

- Sidebar background occupies the full left side from window top to window bottom;
- the restrained Sidebar/Editor vertical divider also runs from top to bottom;
- macOS traffic lights may sit over the Sidebar’s top background;
- Sidebar **content** must be inset below the native/titlebar chrome so brand/tabs never collide with traffic lights;
- do not solve this by moving the entire Sidebar down;
- main Titlebar and Editor remain one continuous right-hand plane.

Preferred structural model:

```text
App root: 2 columns
┌──────────── Sidebar ────────────┬──────── Main ────────┐
│ full-height background          │ Titlebar             │
│ top content inset for chrome    ├──────────────────────┤
│ Files / Outline                 │ Editor / Recovery UI │
│                                 │                      │
└─────────────────────────────────┴──────────────────────┘
```

The Sidebar may be width `0` when collapsed; the Main column expands to fill the window. Do not create an overlay/sidebar drawer in this checkpoint.

Titlebar command semantics, macOS drag-region behavior, and native window controls must remain intact.

## 6. Responsive layout contract

`DESIGN_HANDOFF.md` geometry values are responsive references, not fixed requirements.

Reference desktop values remain:

- reference window `1260 × 824`;
- titlebar `42px`;
- sidebar `232px`;
- editor text max-width about `760px`.

Use Tailwind responsive variants for ordinary layout. Do not add a new custom CSS media-query system.

Required acceptance sizes:

```text
1260 × 824  — reference desktop
960 × 700   — compact desktop
720 × 480   — current minimum window
```

Behavior requirements:

- no horizontal document chrome overflow at any accepted size;
- document title truncates rather than pushing controls off-screen;
- menu/dialog remain inside the viewport;
- Sidebar remains usable when open;
- editor remains writable with usable horizontal padding;
- Sidebar width and editor horizontal padding may reduce at compact widths;
- use existing compact intent (roughly 205px Sidebar and ~24px editor horizontal padding) rather than inventing a new navigation model;
- no mobile layout, drawer navigation, hamburger redesign, or touch-first product scope is added.

Prefer Tailwind breakpoints/variants (`max-lg`, `max-md`, or an explicitly named CSS-first breakpoint) over a scattered hard-coded `@media (max-width: 930px)` rule.

## 7. Window size decision

Do **not** change the Tauri initial/minimum window dimensions in this checkpoint merely by intuition.

Current configuration:

```text
initial: 1260 × 824
minimum: 720 × 480
```

`1260 × 824` is also the approved design reference. Keep these values unless real-app acceptance at the three sizes in §6 demonstrates a concrete usability problem.

If a size change is proposed after acceptance, document the observed problem and the replacement value before changing `tauri.conf.json`.

## 8. Business component contracts

Preserve existing public props/callbacks.

```ts
export type DirtyGuardDialogProps = {
  open: boolean
  displayPath: string | null
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
}
```

```ts
export type LifecycleErrorDialogProps = {
  open: boolean
  surface: LifecycleErrorSurface | null
  onSaveAs: () => void
  onKeepEditing: () => void
  onOk: () => void
}
```

`TitlebarProps` command callbacks and lifecycle snapshot semantics remain unchanged. `Sidebar` continues using the existing UI store and existing Files/Outline state. No second command/state layer is introduced.

Preserve existing `data-testid` values unless tests are deliberately moved to a stronger user-facing query and no external test contract depends on the id.

## 9. Dialog contract

Base UI/shadcn owns modal semantics, focus trapping and standard keyboard mechanics. Lifecycle callbacks own product actions.

### 9.1 Dirty Guard

Required:

- initial focus = Save;
- Enter activates only the focused action;
- Escape = Cancel;
- Discard is never implicit;
- outside/backdrop pointer interaction authorizes nothing;
- final focus restoration does not interfere with a following native Open/Save dialog;
- no Tauri/Rust calls from the component.

Use official Base UI/shadcn focus/dismissal APIs. Do not maintain a second handwritten focus trap if the primitive already supplies it.

### 9.2 Lifecycle Error

```text
conflict
  initial focus: Save As…
  Escape: Keep Editing
  actions: Save As… / Keep Editing

read-error
  initial focus: OK
  Escape: OK
  actions: OK

write-error
  initial focus: Save As…
  Escape: OK
  actions: Save As… / OK
```

No force overwrite. Save As continues through the existing lifecycle path. Repeated recoverable failure returns to the same error flow.

## 10. DropdownMenu contract

Commands remain exactly:

```text
New Document
Open File…
Save
Save As…
New Window
```

Requirements:

- keyboard navigation from the primitive;
- Escape closes;
- one activation → one callback;
- no command bus/store;
- native Open/Save dialog transitions must not receive a competing focus restoration from the menu.

Do not add generic `preventDefault()` pointer/focus workarounds merely because they appear to make automation pass. If Base UI’s supported `finalFocus`, close, or event API can express the required behavior, use that first. Any extra pointer/focus interception requires a reproduced real-app defect and a documented reason.

## 11. Generic icons

Generic interface icons should use the already-selected icon library when practical instead of maintaining one-off SVG copies.

For this checkpoint, generic Titlebar actions/warnings/overflow may use Lucide icons if `lucide-react` remains a dependency. Product-specific Alizarin floral/brand artwork stays custom.

If no production component uses Lucide after cleanup, remove `lucide-react` rather than retaining a speculative dependency.

## 12. AGENTS.md

The repository root must contain a concise `AGENTS.md` for execution agents.

It should:

- point to the binding read order;
- state current authorities and non-negotiable architecture rules;
- state Tailwind/shadcn/Base UI policy;
- state that complex/high-risk changes require a written binding spec before implementation;
- list required verification commands;
- prohibit unrelated refactors and phase expansion.

`AGENTS.md` is an entrypoint, not a duplicate of every architecture document. Detailed algorithms stay in the existing docs.

## 13. Explicit non-goals

Do not modify:

- `DocumentLifecycleController` algorithms;
- `DocumentPort` contract;
- Rust document/file/session state;
- Save/Open/Save As algorithms;
- Milkdown/ProseMirror document authority;
- Markdown fidelity behavior;
- folder-context functionality;
- Source Mode;
- future R6/R7/R8 features.

Do not use styling cleanup as justification for unrelated architecture refactors.

## 14. Linear execution order

1. Re-read this document and current PR #35 before changing code.
2. Keep Base UI; remove any Radix leftovers.
3. Keep Tailwind v4 CSS-first setup; do not add a legacy JS Tailwind config.
4. Simplify the Tailwind theme bridge so Alizarin semantic tokens remain the only theme-value authority.
5. Add shadcn Tabs because Files/Outline is already present.
6. Reuse Button in ordinary Titlebar/lifecycle/recovery actions.
7. Convert ordinary app UI in §4 to Tailwind.
8. Restructure App/Sidebar/Main so Sidebar background/divider is full-height as §5 specifies.
9. Move current responsive app layout to Tailwind variants and validate §6 sizes.
10. Remove obsolete ordinary-UI `app.css` rules; retain only justified special selectors.
11. Remove unneeded dependencies or justify them through actual production use.
12. Add root `AGENTS.md` per §12.
13. Run automated verification.
14. Run real Tauri visual/keyboard/native-dialog checks at all §6 sizes.
15. Run one Accessibility AI Acceptance pass per §16.
16. Update PR #35 description and title so this remains the unnumbered UI Foundation checkpoint, not formal R6.
17. Submit the updated PR for re-review. Do not merge and do not enter remaining R5/R6 work.

## 15. Automated verification

Run:

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

If Rust/Tauri configuration is changed, also run the relevant Rust/Tauri checks; otherwise do not create unrelated Rust churn.

Tests must preserve behavior rather than only DOM implementation details.

## 16. Accessibility AI Acceptance

After all UI/style/layout changes are complete and automated tests pass, perform **one targeted real-app Accessibility AI Acceptance pass before merge**.

It must exercise the real Tauri app and verify at least:

- initial window at `1260 × 824`;
- resize to `960 × 700` and `720 × 480`;
- Sidebar closed/open, full-height left surface, Files/Outline tabs, focus visibility;
- Titlebar sidebar toggle, document name truncation/status, overflow menu;
- DropdownMenu role/name, keyboard Arrow navigation, Enter activation, Escape;
- Dirty Guard role/name, Save initial focus, Tab/Shift+Tab containment, Enter, Escape, inert outside pointer interaction;
- conflict/read/write dialogs with correct initial focus and Escape semantics;
- native Open/Save As transition without focus race;
- recovery banner role/name/action;
- editor remains focused/writable after normal lifecycle completion;
- no obvious clipping/overlap at the three accepted sizes;
- accessible names for icon-only controls.

Accessibility-tree/AI-assisted testing is supporting evidence, not product authority. Real keyboard, pointer, IME and native-dialog behavior wins when synthetic automation differs.

No production workaround may be added solely to satisfy Accessibility AI or WebDriver behavior.

## 17. PR handoff

The PR must state:

- dependencies added/removed and why;
- Base UI confirmation;
- shadcn primitives actually used;
- application areas migrated to Tailwind;
- retained dedicated CSS and why it cannot reasonably be owned by JSX/Tailwind;
- responsive acceptance results at all three sizes;
- automated test results;
- Accessibility AI Acceptance result;
- any remaining real-platform acceptance still outstanding.
