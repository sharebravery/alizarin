# Alizarin — UI Foundation Checkpoint

Status: **Binding execution specification for the current UI Foundation checkpoint**

This checkpoint is an implementation-convergence task. It does not reopen product design, document lifecycle, file safety, editor architecture, or phase scope.

The implementation agent must follow this document rather than choosing UI-library, focus, styling, or migration policy independently.

## 1. Goal

Converge the ordinary application UI onto the approved stack before remaining R5 work and before R6 expands the navigation surface:

```text
Alizarin semantic tokens
        ↓
Tailwind CSS application styling
        ↓
shadcn/ui project-owned components
        ↓
Base UI interaction primitives
```

Milkdown/ProseMirror editor-internal UI remains outside this stack where editor-native APIs are required.

## 2. Frozen technology decisions

### 2.1 shadcn/ui base

For this first production shadcn/ui adoption, use **Base UI**, not Radix UI.

Rules:

- initialize shadcn with the Base UI base;
- do not mix Base UI and Radix implementations in this checkpoint;
- if Radix packages/components were introduced only by unfinished UI Foundation work, remove them before the PR is submitted;
- application/business components import the project-owned shadcn layer under `src/components/ui/`; they do not directly depend on `@base-ui/react` unless the generated project-owned shadcn source itself requires it;
- do not introduce another general-purpose component library.

### 2.2 Styling authority

- `src/styles/theme.css` remains the semantic-token authority;
- Tailwind CSS is the primary styling mechanism for ordinary application UI;
- shadcn default visuals are only a starting point and must be restyled to Alizarin;
- do not generate a second competing theme/token system;
- do not replace Alizarin token values with stock shadcn colors/radii/shadows.

### 2.3 Dedicated CSS that may remain

Dedicated CSS is valid when the selector cannot be expressed cleanly at the owning JSX element, especially:

- Milkdown/ProseMirror generated DOM;
- editor node views and contextual editor providers;
- third-party internal selectors;
- semantic token declarations;
- narrowly justified pseudo-element/decorative rules where converting to utilities would reduce clarity.

`app.css` must no longer be the default place for ordinary buttons, dialogs, menus, layout, spacing, typography, or component states.

## 3. Initialization and dependency procedure

Use the current shadcn CLI with the Base UI base. The intended sequence is:

```bash
pnpm dlx shadcn@latest init -b base
pnpm dlx shadcn@latest add button dialog dropdown-menu
```

Before accepting generated changes:

1. inspect `components.json`;
2. inspect `package.json` and `pnpm-lock.yaml`;
3. inspect changes to `src/index.css` and global CSS;
4. keep the existing Tailwind 4 integration;
5. preserve `src/styles/theme.css` as Alizarin token authority;
6. reject/undo stock theme variables or global styling that overwrite Alizarin semantics;
7. keep only dependencies required by Button, Dialog, DropdownMenu and their generated utilities;
8. do not keep the shadcn CLI as a runtime dependency merely because it was used to generate source.

Expected project-owned files include, subject to the current CLI output:

```text
components.json
src/lib/utils.ts
src/components/ui/button.tsx
src/components/ui/dialog.tsx
src/components/ui/dropdown-menu.tsx
```

If the generated wrapper does not expose a Base UI capability required by the product contract, minimally adapt the project-owned file under `src/components/ui/`. Do not bypass shadcn by rebuilding focus/menu/dialog behavior in the business component.

## 4. Application styling migration boundary

This checkpoint must make Tailwind real production infrastructure rather than an installed-but-unused dependency.

Migrate ordinary application UI rules from `src/styles/app.css` to Tailwind when they map cleanly to the owning React element.

Required scope:

- application shell layout owned by `App.tsx`;
- `Titlebar` layout, buttons, document state indicators and overflow-menu presentation;
- `DirtyGuardDialog` presentation;
- `LifecycleErrorDialog` presentation;
- `RecoveryErrorBanner` presentation;
- `Sidebar` shell/tabs/ordinary UI presentation without changing sidebar behavior or information architecture;
- `EditorPane` outer shell/scroll/page layout only where it is normal application layout.

Do not change editor-internal styling simply to reduce CSS line count. Milkdown/ProseMirror content styling and generated-DOM rules remain dedicated editor CSS.

After migration:

- remove obsolete ordinary-UI selectors from `app.css`;
- do not leave duplicate CSS and Tailwind definitions controlling the same property;
- do not chase a "zero CSS" metric;
- visual output remains governed by the approved Alizarin design.

## 5. Business component contracts

The migration must preserve the existing public contracts.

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

`TitlebarProps` command callbacks and lifecycle snapshot semantics remain unchanged. The titlebar must not create a second command bus, lifecycle store, or document state.

Preserve existing `data-testid` values unless a test is explicitly updated to an equivalent user-facing query and no external contract depends on the id.

## 6. Dialog implementation contract

Both lifecycle dialogs are controlled business surfaces. Base UI/shadcn supplies accessibility, focus trapping and keyboard mechanics; lifecycle callbacks still decide product actions.

### 6.1 Dirty Guard

Required behavior:

- `open=false` renders no active dialog surface;
- initial focus = Save;
- Enter activates only the currently focused button;
- Escape = `onCancel()`;
- Tab / Shift+Tab remain trapped within the dialog;
- Discard is never an implicit/default action;
- outside/backdrop pointer press does nothing;
- closing the UI primitive must not itself authorize Save, Discard or Cancel;
- the dialog owns no lifecycle state and calls no Tauri/Rust API;
- final focus restoration is not owned by the primitive/business component; the lifecycle flow owns what receives focus next.

Use supported Base UI behavior rather than the current handwritten focus trap:

- controlled Dialog state;
- pointer dismissal disabled at the Dialog root;
- Popup/Content initial focus directed to the Save button ref;
- Popup/Content final focus disabled so lifecycle/native-dialog sequencing is not overwritten by generic focus restoration;
- Escape close requests map explicitly to Cancel;
- do not attach a backdrop click handler that maps outside press to Cancel.

After migration, remove the manual Tab-ring/focus-trap implementation if the primitive supplies the same contract.

### 6.2 Lifecycle Error Dialog

Surface behavior remains:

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

Additional rules:

- no force-overwrite path;
- outside/backdrop press does not choose an action;
- current document content remains intact on recoverable errors;
- Save As callbacks continue through the existing public lifecycle flow;
- repeated recoverable Save As failure can return to the existing error surface;
- final focus remains a lifecycle concern, especially when Save As immediately opens a native dialog.

## 7. DropdownMenu contract

Replace the handwritten titlebar menu/backdrop/menuitem mechanics with the shadcn DropdownMenu primitive.

Preserve exactly these commands and callbacks:

```text
New Document
Open File…
Save
Save As…
New Window
```

Preserve platform-appropriate shortcut labels and existing command test ids.

Requirements:

- keyboard navigation comes from the primitive, not a new handwritten roving-focus implementation;
- Escape closes the menu;
- item activation closes the menu and invokes exactly one existing callback;
- no command bus/service/store is introduced;
- verify Open File… and Save As… do not suffer a focus-restoration race when the command immediately opens a native dialog; if adjustment is required, use the supported Base UI/shadcn focus/close API at the project-owned primitive layer rather than timers or DOM probing.

## 8. Titlebar/editor visual contract

The titlebar and editor are one continuous visual plane:

- same surface/background;
- no titlebar bottom border;
- no full-width divider;
- no substitute shadow;
- no contrasting titlebar strip;
- existing macOS traffic-light clearance and Tauri drag-region behavior must remain valid.

The Sidebar/Editor vertical divider may remain because it represents a real navigation/content boundary.

## 9. Explicit non-goals

Do not modify in this checkpoint:

- `DocumentLifecycleController` algorithms;
- `DocumentPort` contract;
- Rust document/file/session state;
- Save/Open/Save As algorithms;
- Milkdown/ProseMirror document model or editor command architecture;
- Markdown fidelity behavior;
- folder-context behavior;
- Source Mode;
- R6/R7/R8 features.

Do not use a styling migration as justification for unrelated JSX/architecture refactors.

## 10. Linear execution order

1. Start from latest `main` on a dedicated branch.
2. Inspect current dependency and CSS state before generating anything.
3. Remove unfinished Radix-only UI Foundation additions if present.
4. Initialize shadcn with Base UI.
5. Add only Button, Dialog and DropdownMenu.
6. Audit generated dependencies/config/global CSS before proceeding.
7. Adapt generated project-owned shadcn components to Alizarin tokens where necessary.
8. Migrate DirtyGuardDialog and preserve all behavior in §6.1.
9. Migrate LifecycleErrorDialog and preserve all behavior in §6.2.
10. Migrate Titlebar overflow menu and preserve §7.
11. Convert the ordinary application UI styling listed in §4 to Tailwind without changing product behavior.
12. Remove obsolete ordinary-UI CSS; keep justified editor/generated-DOM CSS.
13. Remove the titlebar/editor horizontal separator.
14. Run automated verification.
15. Run real Tauri visual/accessibility/keyboard acceptance.
16. Submit one PR for review. Do not merge and do not enter R5/R6 work.

## 11. Verification and acceptance

Automated:

```bash
pnpm typecheck
pnpm test
pnpm build
```

Run the existing Tauri E2E suite where the local environment supports it.

Real-app acceptance must cover at least:

- fresh app still reaches the editor normally;
- titlebar and editor read as one continuous plane;
- sidebar interactions are unchanged;
- Dirty Guard: Save initial focus, forward/reverse Tab cycle, Enter behavior, Escape, inert backdrop;
- conflict/read/write dialogs: correct initial focus, actions and Escape semantics;
- titlebar menu: pointer open/close, keyboard navigation, Escape, each command exactly once;
- Open File… / Save As… native-dialog transition has no focus race;
- application UI still matches Alizarin rather than stock shadcn styling.

Accessibility-tree/AI-assisted acceptance may be used to verify roles, names, focus and modal/menu semantics. It does not define product behavior. Real keyboard/pointer/native-dialog behavior wins if a synthetic accessibility/WebDriver path differs.

No production workaround may be added solely to satisfy synthetic automation.

## 12. PR handoff

The PR description must state:

- exact dependencies added and removed;
- confirmation that Base UI, not Radix, is the shadcn base;
- generated/project-owned shadcn files added;
- application components migrated;
- ordinary CSS removed or intentionally retained, with reasons for retained dedicated CSS;
- behavior tests preserved/added;
- automated command results;
- real Tauri acceptance performed and any platform acceptance still outstanding.
