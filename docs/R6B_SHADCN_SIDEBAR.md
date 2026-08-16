# Alizarin — R6B shadcn Sidebar Integration

Status: **Binding refinement for R6B implementation**

This document refines `R6_FOLDER_SIDEBAR.md` §7 / §11 for the Files Sidebar implementation and is governed by `UI_COMPONENT_POLICY.md`. It does not change R6 product scope, FolderContext authority, document lifecycle, file safety, or the approved visual design.

## 1. Decision

R6B must use the official **shadcn/ui Sidebar implementation on Base UI** as the structural and interaction foundation instead of continuing to maintain a hand-built sidebar shell.

The goal is to reuse mature open-source sidebar composition/state/accessibility patterns while keeping Alizarin product semantics and visual authority.

Use project-owned shadcn source under `src/components/ui/`. Do not introduce Radix UI, React Aria, another sidebar library, or a third-party TreeView library.

The application/domain component remains `Sidebar`. shadcn components are implementation primitives, not product authority.

## 2. Required shadcn primitives

R6B may add only the primitives required by the production sidebar:

- `SidebarProvider`
- `Sidebar`
- `SidebarHeader`
- `SidebarContent`
- `SidebarGroup` / `SidebarGroupContent` / optional `SidebarGroupAction`
- `SidebarMenu`
- `SidebarMenuItem`
- `SidebarMenuButton`
- `SidebarMenuSub`
- `SidebarMenuSubItem`
- `SidebarMenuSubButton`
- `Collapsible` for folder disclosure
- existing `Tabs` and `Button`
- `Tooltip` where ordinary icon-only application controls need a conventional tooltip.

Use `SidebarMenuButton` / `SidebarMenuSubButton` active state for the active Markdown file.

Do not add a separate Tree component/library. The Files tree is an Alizarin domain composition of shadcn Sidebar menu/submenu + Collapsible primitives with lazy FolderContext data.

## 3. Base UI only

The repository's UI base remains **Base UI**.

Before installing, run `shadcn info` and inspect the generated/dry-run output. The resulting sidebar/collapsible/tooltip implementation must use the project's Base UI stack and must not add Radix packages or Radix component implementations.

If the CLI cannot resolve the existing project as Base UI, stop and report instead of mixing UI bases.

Follow Base UI APIs used by the generated project-owned source (`render`, Base UI state attributes, etc.); do not copy Radix-only `asChild` patterns into Base UI components.

## 4. Alizarin adaptations to the official Sidebar source

shadcn source is the baseline, but its generic web-app defaults are not Alizarin product requirements. Adapt only the defaults that conflict with the product contract.

### 4.1 Controlled open state

`SidebarProvider` must be controlled by the existing `useUiStore().sidebarOpen` authority.

There must not be a second independent sidebar-open state in application code.

Preserve the existing default-collapsed product behavior.

### 4.2 No persistence in R6

Disable shadcn Sidebar's default cookie persistence for open/collapsed state.

Sidebar persistence belongs to R8. R6 must not introduce persistence through cookies, localStorage, or another store.

### 4.3 Preserve upstream mobile capability, but desktop is the only R6 target

Do **not** delete shadcn's mature mobile Sidebar/Sheet branch merely because mobile is outside current Alizarin scope.

The branch may remain in the project-owned official Sidebar source for future use, but it must remain dormant for every supported Tauri window size.

Binding behavior:

- accepted R6 desktop sizes are `1260×824`, `1000×700`, and `720×480`;
- all supported Tauri widths `>=720px` use the desktop Sidebar model;
- adapt the shadcn mobile breakpoint to `720px` with normal `< breakpoint` semantics, so exactly 720px remains desktop;
- do not design, optimize, test or make product claims for widths below 720px in R6;
- do not add mobile-specific navigation/product work;
- do not add a second custom responsive system merely to preserve the branch.

If the generated shadcn source already isolates the mobile branch behind its standard mobile hook, retain that structure and make the smallest project-owned breakpoint adaptation necessary.

### 4.4 No component-owned global shortcut

Disable shadcn Sidebar's built-in global `Cmd/Ctrl+B` listener.

Keyboard command authority stays in Alizarin's application command layer. The Sidebar primitive must not register a second global shortcut handler.

### 4.5 Width / collapse / layout

Use the normal sidebar variant and off-canvas collapse semantics so collapsed means the navigation surface occupies no document width.

Map sidebar width to the approved Alizarin geometry:

- reference desktop: about `232px`;
- compact desktop: about `205px`;
- minimum `720×480` window still uses the desktop sidebar model.

Use Tailwind / CSS custom properties and Alizarin semantic values rather than stock shadcn dimensions.

Do not use the `floating` or `inset` product style.

`SidebarRail` is not required and should not be added unless separately approved.

### 4.6 Native/Tauri chrome

Preserve:

- full-height left sidebar background/divider;
- macOS traffic-light clearance;
- the existing Tauri drag-region behavior;
- titlebar/editor as one continuous main plane;
- existing titlebar command semantics.

The native chrome spacer/brand area may remain Alizarin-specific content inside `SidebarHeader`.

Do not let shadcn defaults move the entire Sidebar below the titlebar or introduce a top horizontal divider.

## 5. Styling authority

shadcn owns reusable component structure and conventional interaction mechanics.

Alizarin still owns visual design:

```text
Alizarin semantic tokens
→ Tailwind CSS v4
→ project-owned shadcn Sidebar/Base UI primitives
→ Alizarin Sidebar/FileTree composition
```

Restyle stock shadcn defaults through Tailwind classes and semantic tokens to match the approved v6 design. Do not accept dashboard/CMS visual defaults merely because they came from shadcn.

Active file emphasis must remain restrained. Hover must remain neutral. No IDE connector lines, Git badges, file-operation toolbar, context-menu feature set, drag handles, status decorations or workspace switcher.

Do not add ordinary Sidebar styling to `app.css`; application layout/states belong in Tailwind. Dedicated CSS remains only where allowed by `UI_COMPONENT_POLICY.md` / `UI_FOUNDATION.md`.

## 6. Files tree composition

Recommended composition:

```text
SidebarProvider (controlled)
└─ Sidebar
   ├─ SidebarHeader
   │  ├─ native chrome spacer + Alizarin brand
   │  └─ existing Files / Outline Tabs
   └─ SidebarContent
      └─ SidebarGroup
         └─ SidebarGroupContent
            └─ SidebarMenu
               ├─ folder: Collapsible + SidebarMenuButton
               │  └─ CollapsibleContent
               │     └─ SidebarMenuSub
               └─ file: SidebarMenuButton / SidebarMenuSubButton
```

Tree expansion, loaded children, loading/error presentation, and stale-request generation remain renderer UI state only as already specified by `R6_FOLDER_SIDEBAR.md`.

FolderContext remains Rust authority. Do not place canonical paths or Markdown in the Sidebar state.

## 7. Current UI audit / migration boundary

The current application shell already follows the approved shadcn/Base UI + Tailwind direction in most places.

Do **not** rewrite these areas merely for migration consistency:

- Titlebar actions already use shadcn `Button`;
- document menu already uses shadcn `DropdownMenu`;
- lifecycle dialogs already use shadcn `Dialog` + `Button`;
- Recovery Error action already uses shadcn `Button`;
- Files / Outline already uses shadcn `Tabs`;
- App/Titlebar/Dialog/Banner/EditorPane shell layout already uses Tailwind CSS v4.

R6B migration scope is therefore:

1. replace the hand-built Sidebar shell with official shadcn Sidebar primitives;
2. use official shadcn Collapsible for folder expansion;
3. add shadcn Tooltip for ordinary icon-only application controls where needed, replacing reliance on browser `title` as the primary tooltip interaction;
4. keep all new ordinary Sidebar styling in Tailwind + Alizarin semantic tokens;
5. do not migrate product/editor-specific surfaces just to increase shadcn component count.

Explicit non-migrations:

- do not replace Milkdown's selection-toolbar positioning with shadcn Tooltip/Popover;
- do not wrap the editor in shadcn ScrollArea;
- do not replace the Recovery Error domain surface with shadcn Alert merely for consistency;
- do not redesign Titlebar/editor/lifecycle surfaces.

## 8. Lifecycle / file tree requirements

Keep all previously frozen R6B requirements:

- add Rust-derived folder snapshot / `activeEntryId`; never highlight by filename or `displayPath` guess;
- `openFolderEntry(entryId)` must reuse the existing DocumentLifecycleController identity lane, readonly admission, write-lane drain, Dirty Guard, prepared Open, commit, rollback, recovery behavior and focus restoration;
- native Open and folder-entry Open may differ only in prepare source; after prepare they share the existing Open implementation;
- `no-folder-context` / `entry-unavailable` keep the current document untouched and remain compact folder errors;
- `busy` does not switch the current document;
- `already-open` focuses the owner window through the typed platform window boundary and never creates a second writer;
- changing FolderContext does not automatically change the active document;
- folder tree requests must ignore stale async responses after FolderContext changes.

## 9. Verification focus

In addition to the R6B tests in `R6_FOLDER_SIDEBAR.md`, verify specifically:

- Sidebar open state has exactly one authority;
- no cookie/localStorage persistence was introduced;
- no duplicate component-owned global shortcut exists;
- `1260×824`, `1000×700`, and `720×480` all use the desktop Sidebar model;
- mobile branch remains dormant at supported Tauri sizes; no sub-720/mobile acceptance is required;
- open/collapse preserves full-height layout and Tauri drag/traffic-light clearance;
- file/folder rows are keyboard reachable and Collapsible exposes normal disclosure semantics;
- active file uses Rust-derived `activeEntryId`, never filename/displayPath guessing;
- changing folder clears stale tree UI state and delayed responses cannot repopulate the new folder;
- document switching still goes exclusively through the existing DocumentLifecycleController Open path;
- newly added shadcn components are Base UI variants and no Radix packages appear;
- ordinary new Sidebar/component styling is Tailwind-owned.

This is targeted R6B verification. Full R6 real-product acceptance remains R6D after code freeze.
