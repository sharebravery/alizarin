# Alizarin design assets

Status: **R3.5B editor + R4 Lifecycle UX approved; R4 implementation complete. R8 Product / UI/UX baseline PROPOSED — awaiting review; Architecture / Technical Design not started.**

## Current authority

Read `docs/DESIGN_HANDOFF.md` first.

Current design authority / references:

- `docs/DESIGN_HANDOFF.md` — binding UX/review contract, including approved R4 lifecycle UX and current app-chrome visual rules; its R8 addendum is PROPOSED while PR #54 is under review;
- `Alizarin Prototype v6.html` — approved current editor interaction reference;
- `tokens.md` — approved visual tokens / brand / shell geometry;
- `brand/Alizarin Brand v1.html` — approved brand system;
- `functional-scope.md` — current design-facing scope, subordinate to `docs/PRD.md`;
- `R8_UIUX_DESIGN.md` — proposed R8 Product / UIUX review contract;
- `Alizarin R8 Prototype v6.html` — proposed R8 Workspace / desktop interaction prototype;
- `Alizarin Prototype v5.html` and `archive/` — superseded historical references.

Prototype v6 and the R8 prototype are interaction/design references, not production DOM architecture. Their review controls are prototype-only.

## Approved editor direction

**Open → caret ready → write.**

- product name: Alizarin;
- Pure is the default production theme;
- simplified pompon chrysanthemum is the product mark;
- document remains visually dominant;
- at rest the editor is page + text + caret;
- titlebar and editor are one continuous visual plane, with no full-width divider/shadow between them;
- no permanent formatting toolbar, block handle, persistent `+`, current-block marker or baseline slash palette;
- production editor uses `@milkdown/react` + `@milkdown/kit` and Alizarin-owned UI;
- Crepe is not the production editor UI.

## Approved theme baseline

R3.5B implemented/accepted:

- Pure production presentation;
- shared semantic theme-token architecture.

R8 proposes runtime Paper / Dark / Pompon themes. Their absence from R3.5B production code is intentional.

## Platform design scope

v1 targets:

- Windows 11;
- macOS 14+;
- Linux deferred.

Native OS chrome may differ. Editor behavior and lifecycle interaction must remain product-equivalent.

## Approved R4 lifecycle design

The Lifecycle UX Gate is approved in `docs/DESIGN_HANDOFF.md §23–24`, and its R4 implementation is complete.

Frozen behavior includes:

- Dirty Save / Discard / Cancel dialog;
- Save conflict → Save As… / Keep Editing, no force overwrite;
- concise read/write error presentation;
- fail-closed readonly recovery state;
- minimal titlebar dirty/saving/conflict signals;
- guarded Close reusing the same dirty guard;
- explicit lifecycle/native-dialog focus restoration;
- localization-ready semantic outcome → renderer copy boundary, without adding an i18n dependency in R4.

Future work must preserve this approved lifecycle behavior; R8 is an additive Product/UIUX layer and must not redesign the v6 editor or R4 lifecycle UX incidentally.

## Proposed R8 direction

**Open → write → Alizarin quietly keeps a Markdown document home available without hiding the filesystem.**

The proposed R8 baseline is additive to the approved editor/theme/lifecycle contracts:

- `Default Workspace` is Alizarin's internal default Markdown document home;
- normal launch and `New Window` enter Default Workspace context with an Untitled document ready to write;
- the UI does not add a permanent `Workspace` heading, chooser, switcher, settings page, or mode switch;
- Workspace files remain ordinary Markdown files and appear in Sidebar `Files`;
- expanded Sidebar divider is draggable; preferred width `232px`, normal range `200–360px`, with responsive temporary clamp that does not overwrite preferred width;
- app-internal navigation is single-window-first;
- Finder / Explorer / OS-originated document opens preserve existing work and open independently by default;
- Workspace Window / External File Window / external FolderContext are product scenarios of the same Editor Window surface, not separate required technical window classes;
- `File → Open Recent` provides automatic recent-file recall using the same current-window Open lifecycle as `Open File…`;
- R8 v1 has no Pinned/Favorites and no in-app Trash/Delete;
- file/folder context menus stay narrow and use Finder / File Explorer as the file-management escape hatch;
- Settings is a compact single-page dialog available from native menu, titlebar overflow, Sidebar footer, and `Cmd/Ctrl+,`;
- Theme, Editor text size, Show word count, and Remember sidebar state are application-wide preferences with restart persistence; Theme/text size/word count live-sync across open windows;
- Pure remains the default theme; Paper / Dark / Pompon remain planned R8 runtime themes;
- optional word count stays in restrained titlebar metadata and does not create a status bar;
- HTML/PDF/Print use neutral export presentation and do not mutate Markdown.

## Quiet-writing contract

At rest:

```text
page + text + caret
```

R8 does not add a startup library dashboard, permanent toolbar, permanent status bar, mode chooser, workspace chooser, tabs, or database-library chrome.

## Review status / next gate

PR #54 remains under Product/UIUX review. Do not treat the proposed R8 prototype/spec as approved or implementation-ready yet.

After explicit Product/UIUX approval, the next step is **R8 Architecture / Technical Design**. Do not hand the prototype directly to an execution agent before that gate.
