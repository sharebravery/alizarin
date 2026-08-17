# Alizarin design assets

Status: **R8 Product / UI/UX baseline PROPOSED — awaiting review; Architecture / Technical Design not started**

## Current authority

Read `docs/DESIGN_HANDOFF.md` for the existing editor/lifecycle UX baseline, then read `R8_UIUX_DESIGN.md` for the proposed R8 Product / UIUX direction under review.

Current design references:

- `docs/DESIGN_HANDOFF.md` — existing binding editor/lifecycle UX plus the proposed R8 design-baseline addendum;
- `Alizarin Prototype v6.html` — approved quiet-writing/editor interaction reference;
- `R8_UIUX_DESIGN.md` — proposed R8 Product / UIUX Design Gate;
- `Alizarin R8 Prototype v6.html` — proposed R8 Workspace / desktop interaction prototype;
- `tokens.md` — approved visual tokens / brand / shell geometry;
- `brand/Alizarin Brand v1.html` — approved brand system;
- `functional-scope.md` — current proposed R8 design-facing scope, subordinate to `docs/PRD.md`;
- earlier prototypes and `archive/` — historical references only.

Prototype review docks and scene/theme/platform controls are prototype-only and must not appear in production UI.

## Proposed R8 direction

**Open → write → Alizarin quietly keeps a Markdown document home available without hiding the filesystem.**

The proposed R8 baseline is:

- `Default Workspace` is Alizarin's internal default Markdown document home;
- normal launch and `New Window` enter Default Workspace context with an Untitled document ready to write;
- the UI does not add a permanent `Workspace` heading, chooser, switcher, settings page, or mode switch;
- Workspace files remain ordinary Markdown files and appear in Sidebar `Files`;
- app-internal navigation is single-window-first;
- Finder / Explorer / OS-originated document opens preserve existing work and open independently by default;
- Workspace Window / External File Window / external FolderContext are product scenarios of the same Editor Window surface, not separate required technical window classes;
- `File → Open Recent` provides automatic recent-file recall without adding Sidebar Recent;
- R8 v1 has no Pinned/Favorites and no in-app Trash/Delete;
- file/folder context menus stay narrow and use Finder / File Explorer as the file-management escape hatch;
- Settings is a compact single-page dialog available from native menu, titlebar overflow, Sidebar footer, and `Cmd/Ctrl+,`;
- Pure remains the default theme; Paper / Dark / Pompon remain planned R8 runtime themes;
- optional word count stays in restrained titlebar metadata and does not create a status bar;
- HTML/PDF/Print use neutral export presentation and do not mutate Markdown.

## Quiet-writing contract

At rest:

```text
page + text + caret
```

R8 does not add a startup library dashboard, permanent toolbar, permanent status bar, mode chooser, workspace chooser, tabs, or database-library chrome.

## Platform design scope

v1 targets:

- Windows 11;
- macOS 14+;
- Linux deferred.

Native OS chrome may differ. The R8 prototype includes macOS/Windows chrome review states as Product/UIUX references only; technical implementation remains a later Architecture decision.

## Review status / next gate

PR #54 remains under Product/UIUX review. Do not treat the proposed R8 prototype/spec as approved or implementation-ready yet.

After explicit Product/UIUX approval, the next step is **R8 Architecture / Technical Design**. Do not hand the prototype directly to an execution agent before that gate.
