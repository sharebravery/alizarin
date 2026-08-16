# Alizarin — R6B shadcn Sidebar Integration

Status: **Binding refinement for R6B implementation**

This document refines `R6_FOLDER_SIDEBAR.md` §7 / §11 for the Files Sidebar implementation. It does not change R6 product scope, FolderContext authority, document lifecycle, file safety, or the approved visual design.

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

Use `SidebarMenuButton` / `SidebarMenuSubButton` active state for the active Markdown file.

Do not add a separate Tree component/library. The Files tree is an Alizarin domain composition of shadcn Sidebar menu/submenu + Collapsible primitives with lazy FolderContext data.

## 3. Base UI only

The repository's UI base remains **Base UI**.

Before installing, run `shadcn info` and inspect the generated/dry-run output. The resulting sidebar/collapsible implementation must use the project's Base UI stack and must not add Radix packages or Radix component implementations.

If the CLI cannot resolve the existing project as Base UI, stop and report instead of mixing UI bases.

Follow Base UI APIs used by the generated project-owned source (`render`, Base UI state attributes, etc.); do not copy Radix-only `asChild` patterns into Base UI components.

## 4. Alizarin adaptations to the official Sidebar source

shadcn source is the baseline, but its generic web-app defaults are not Alizarin product requirements. The following adaptations are binding and should be minimal/local inside the project-owned `src/components/ui/sidebar.tsx`.

### 4.1 Controlled open state

`SidebarProvider` must be controlled by the existing `useUiStore().sidebarOpen` authority.

There must not be a second independent sidebar-open state in application code.

Preserve the existing default-collapsed product behavior.

### 4.2 No cookie persistence in R6

Remove/disable shadcn Sidebar's default cookie write for open/collapsed state.

Sidebar persistence belongs to R8. R6 must not introduce persistence through cookies, localStorage, or another store.

### 4.3 Desktop-only sidebar behavior

Alizarin v1 is a desktop Tauri application, not a mobile web application.

Do not switch the Sidebar to shadcn's mobile `Sheet`/drawer branch at narrow application widths.

The accepted minimum window remains `720 × 480`; the Sidebar at that size is still the desktop/sidebar layout with the approved compact width, not an overlay drawer.

Remove the unused mobile Sidebar state/Sheet path from the project-owned component or otherwise make the project-owned implementation desktop-only using a simple supported structure. Do not keep dead mobile complexity merely because it exists in the generic upstream source.

Do not add a new custom mobile breakpoint/navigation model.

### 4.4 No component-owned global shortcut

Remove/disable shadcn Sidebar's built-in global `Cmd/Ctrl+B` listener.

Keyboard command authority stays in Alizarin's application command layer. The Sidebar primitive must not register a second global shortcut handler.

### 4.5 Width / collapse / layout

Use the normal sidebar variant and off-canvas collapse semantics so collapsed means the navigation surface occupies no document width.

Map sidebar width to the approved Alizarin geometry:

- reference desktop: about `232px`;
- compact desktop: about `205px`;
- minimum window still uses the desktop sidebar model.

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

shadcn owns the reusable component structure and conventional interaction mechanics.

Alizarin still owns visual design:

```text
Alizarin semantic tokens
→ Tailwind CSS v4
→ project-owned shadcn Sidebar/Base UI primitives
→ Alizarin Sidebar/FileTree composition
```

Restyle stock shadcn defaults to match the approved v6 design. Do not accept dashboard/CMS visual defaults merely because they came from shadcn.

Active file emphasis must remain restrained. Hover must remain neutral. No IDE connector lines, heavy selected backgrounds, Git badges, status decorations, file-operation toolbar, or workspace switcher.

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

## 7. Migration boundary

R6B may replace the existing hand-built Sidebar shell because this phase is the first production implementation of folder navigation and the shadcn Sidebar decision is now frozen.

The migration must not reopen unrelated UI Foundation work.

Do not redesign:

- Titlebar;
- editor surface;
- lifecycle dialogs;
- brand artwork;
- document state model;
- responsive product behavior outside the Sidebar;
- R7/R8 features.

Preserve existing `Sidebar` business behavior/identity and existing UI-store authority wherever compatible.

## 8. Verification focus

In addition to the R6B tests in `R6_FOLDER_SIDEBAR.md`, verify specifically:

- Sidebar open state has exactly one authority;
- no cookie/localStorage persistence was introduced;
- no duplicate component-owned global shortcut exists;
- 1260×824 / 960×700 / 720×480 all use the desktop Sidebar model;
- no mobile Sheet/backdrop is mounted at 720px;
- open/collapse still preserves full-height layout and Tauri drag/traffic-light clearance;
- file/folder rows are keyboard reachable and Collapsible exposes normal disclosure semantics;
- active file uses Rust-derived `activeEntryId`, never filename/displayPath guessing;
- changing folder clears stale tree UI state and delayed responses cannot repopulate the new folder;
- document switching still goes exclusively through the existing DocumentLifecycleController Open path.

This is targeted R6B verification. Full R6 real-product acceptance remains R6D after code freeze.
