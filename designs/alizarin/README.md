# Alizarin design assets

Status: **R8 Product / UI/UX Design Gate approved; architecture / technical design pending**

## Current authority

Read `docs/DESIGN_HANDOFF.md` for the existing binding editor/lifecycle UX baseline, then read `R8_UIUX_DESIGN.md` for the approved R8 product and interaction direction.

Current design references:

- `docs/DESIGN_HANDOFF.md` — existing binding editor/lifecycle UX and app-chrome rules;
- `Alizarin Prototype v6.html` — approved quiet-writing/editor interaction reference;
- `R8_UIUX_DESIGN.md` — approved R8 product / UI/UX design gate;
- `Alizarin R8 Prototype v6.html` — approved R8 Workspace / Pinned / desktop interaction prototype;
- `tokens.md` — approved visual tokens / brand / shell geometry;
- `brand/Alizarin Brand v1.html` — approved brand system;
- `functional-scope.md` — current design-facing scope, subordinate to `docs/PRD.md` until the later binding R8 RFC updates product docs;
- earlier prototypes and `archive/` — historical references only.

Prototype review docks and scene/theme/platform controls are prototype-only and must not appear in production UI.

## Approved R8 direction

**Open → write → Alizarin quietly keeps your document home available.**

The R8 product direction combines low-friction document-home behavior with an open filesystem:

- Workspace is the default home for Alizarin-created documents;
- Workspace files stay ordinary Markdown files;
- Sidebar remains optional/collapsible so the editor is still visually dominant;
- external Markdown remains editable at its original path;
- explicit `Pinned` references remember important external Markdown without copying, moving or symlinking it;
- automatic Recent external files live under `File → Open Recent`, not the Sidebar;
- Workspace navigation is single-window-first; multi-window remains a secondary external/side-by-side capability;
- Settings is a compact dialog with native-menu, overflow and quiet Sidebar-footer entry points;
- right-click menus provide desktop navigation plus safe Workspace Move to Trash / Recycle Bin behavior;
- Pure remains the default theme; Paper / Dark / Pompon activate in R8 through the existing token system.

## Quiet-writing contract

At rest:

```text
page + text + caret
```

R8 does not add a startup library dashboard, permanent toolbar, permanent status bar, mode chooser, or workspace chooser.

## Platform design scope

v1 targets:

- Windows 11;
- macOS 14+;
- Linux deferred.

Native OS chrome may differ. R8 Prototype v6 includes platform-specific titlebar/sidebar review states; these are interaction references, not production DOM architecture.

## Next design / engineering gate

Next step is **R8 Architecture / Technical Design**.

Do not hand the prototype directly to an execution agent. The technical design must first freeze preferences authority, pinned-file identity, Workspace/FolderContext boundaries, OS-open/single-instance behavior, Trash/Recycle Bin safety, command routing, export, platform integration and acceptance testing. After that, write the binding R8 RFC / implementation plan.
