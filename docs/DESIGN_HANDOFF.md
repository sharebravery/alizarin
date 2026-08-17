# Alizarin — Design Handoff

Status: **Prototype v6 / R3.5B editor design approved; R4 lifecycle UX gate approved. R8 Product / UIUX baseline PROPOSED — awaiting review.**

## 1. Product feeling

Alizarin is a quiet Markdown writing tool.

> open → caret ready → write.

The user should not need to understand blocks, workspaces, editor modes, tool palettes, databases or configuration before writing.

Alizarin is closer to Typora than to Notion, an IDE, a CMS, or a block workspace.

R8 proposes `Default Workspace` as a real internal product concept without requiring a user-facing Workspace mode; this is additive to the approved product feeling above.

## 2. Binding design sources

Use these sources in this order:

1. `designs/alizarin/Alizarin Prototype v6.html` — approved/current editor interaction reference;
2. `designs/alizarin/tokens.md` — visual tokens, themes, shell geometry;
3. `designs/alizarin/functional-scope.md` — design-facing scope, subordinate to `PRD.md`;
4. `designs/alizarin/brand/Alizarin Brand v1.html` — brand system;
5. `designs/alizarin/_d_meta.json` — design status.

R8 review sources are currently **PROPOSED, not approved**:

- `designs/alizarin/R8_UIUX_DESIGN.md`;
- `designs/alizarin/Alizarin R8 Prototype v6.html`.

Prototype v5 and older prototypes are historical only. Prototype review docks, scene switches, mock traffic lights, sample content and review labels must not ship.

## 3. Visual idea

Default language:

> Pure white. Dark ink. One precise Alizarin signal. Almost no visible editor chrome at rest.

The document is visually dominant. UI appears because the user entered a relevant context, then disappears when that context ends.

## 4. Pure theme baseline

Binding baseline:

- paper `#FFFFFF`;
- strongest ink `#1D1D1F`;
- body ink `#323235`;
- accent `#E32636`;
- accent is a state signal, not a large decorative fill.

R3.5B production acceptance covers **Pure + the shared theme-token architecture**.

Paper / Dark / Pompon remain approved first-party theme directions, but their **runtime implementation belongs to R8**. R3.5B is not blocked by those three themes being absent from production code.

## 5. Geometry and typography

Reference values:

- reference window: `1260 × 824`;
- titlebar: `42px`;
- sidebar: `232px`;
- editor text max-width: about `760px`;
- body: `16px / 1.78`;
- H1: `35px / 1.15`;
- H2: `23px / 1.3`;
- H3: `18px / 1.35`.

These are responsive references, not fixed layout requirements.

R8 proposes an Editor text-size preference with default `16px`, range `13–24px`, step `1px`; it changes WYSIWYG/Source content and derived heading scale only, not application chrome.

## 6. Default window state

First launch/new window:

- Pure theme;
- one writable Untitled document;
- Default Workspace context;
- editor focused and ready for typing as soon as practical;
- sidebar collapsed;
- no startup dialog/workspace chooser/editor-mode chooser;
- no bottom status bar;
- no permanent formatting toolbar or Source Mode control;
- no block handle;
- no persistent `+`;
- no baseline slash menu.

`New Window` uses the same Untitled + Default Workspace baseline.

## 7. Editor-at-rest contract

At rest:

```text
page + text + caret
```

Do not show floating toolbar, paragraph/block handle, `+`, current-block marker, persistent Markdown palette, table controls outside a table, or link controls outside a link.

Hovering ordinary paragraphs must not make controls flicker into view.

## 8. Titlebar and app chrome

Default titlebar contains only continuous application/navigation needs:

- native platform window controls as appropriate;
- sidebar toggle;
- restrained current document identity;
- compact application/overflow menu;
- optional low-priority word count in the right-side metadata area when enabled in R8.

The titlebar and editor belong to **one continuous visual plane**. In the default writing state:

- use the same application/editor background through the titlebar and document area;
- do not separate the titlebar from the editor with a full-width bottom border, horizontal divider, shadow, or contrasting titlebar fill;
- rely on spacing, restrained document identity and native window geometry rather than a visible strip boundary;
- the sidebar may retain a restrained vertical boundary because it is a real navigation/content region split.

Do not create an Office/IDE toolbar.

Windows and macOS may use different native chrome geometry. Product behavior should be equivalent; OS chrome need not be pixel-identical.

R8 word-count priority is below lifecycle state: conflict/error and saving information outrank word count, and narrow windows hide word count first.

## 9. Markdown content styling

Production review covers:

- H1–H6;
- paragraphs;
- mixed Chinese/English;
- bold/italic/strikethrough;
- inline code;
- blockquotes;
- ordered/unordered/nested lists;
- task lists;
- fenced code;
- links;
- images;
- tables;
- horizontal rules.

Semantics, selection, keyboard behavior and Markdown fidelity outrank decoration.

## 10. Selection toolbar

Only for meaningful text selection:

- Bold;
- Italic;
- Link;
- Inline code.

Rules:

- hidden for collapsed caret;
- do not cover selection unnecessarily;
- one compact horizontal surface;
- keyboard selection works equally well;
- Escape or loss of relevant selection hides it;
- no heading/list/table/AI overflow.

Use official Milkdown tooltip positioning/provider + Alizarin React UI.

## 11. Links

Links remain ordinary text. Selecting/clicking a link may reveal one compact contextual popover for URL edit/open/remove. Ordinary cursor movement near links must not produce noisy UI.

## 12. Lists and tasks

- restrained bullets/numbers;
- nested indentation without IDE guides by default;
- task checkboxes directly interactive;
- no drag handle/block menu per item.

## 13. Tables

- inactive table: no row/column action chrome;
- active table: only necessary contextual controls;
- leaving table hides controls;
- cell editing remains primary.

## 14. Fenced code

Baseline code blocks are calm and lightweight:

- neutral code surface;
- readable monospace;
- direct Markdown editing;
- no line-number gutter by default;
- no permanent language picker/copy toolbar;
- no CodeMirror mini editor merely for richer chrome.

## 15. Images

Support standard Markdown image syntax/rendering. Upload, asset management, resize handles, captions and drag/drop media workflows require separate design.

## 16. Slash menu and block controls

Not baseline:

- slash palette;
- block drag handle;
- persistent block `+`.

Add only with later usability evidence and design approval.

## 17. Sidebar

- collapsed by default on first run;
- Files and Outline share one sidebar region;
- no multiple permanent side panels;
- document navigation, not an IDE project tree;
- active file uses restrained emphasis/accent;
- hover remains neutral.

R8 proposed Default Workspace presentation:

- `Files` browses the real Default Workspace file tree in the default context;
- do not add a permanent `Workspace` heading above the tree;
- do not add Pinned/Favorites or Recent sections;
- middle navigation scrolls independently;
- Settings remains a low-contrast persistent Sidebar footer entry;
- expanded Sidebar divider is draggable; default / preferred width `232px`, normal min `200px`, max `360px`;
- responsive shell may temporarily clamp rendered width without overwriting remembered preferred width;
- clean first launch remains collapsed;
- macOS traffic lights share compact top chrome with the Sidebar brand;
- Windows must not reserve a macOS-style blank traffic-light spacer.

Folder behavior itself was established in R6. R8 does not rewrite the historical R6 binding plan.

## 18. Accent rule

Approved uses:

- caret;
- current file/outline small rule;
- restrained link state;
- tiny contextual active/focus marks;
- light selection tint.

No persistent current-block marker, large accent fill or decorative line through the writing surface.

## 19. Source Mode

Source Mode is a secondary expert capability. Entry stays in menu/shortcuts rather than permanent chrome. R7 implements it with the same product language.

## 20. Save and status feedback

There is no permanent status bar.

At rest the titlebar shows only the restrained document identity. Lifecycle state may temporarily add a small adjacent signal:

- clean/idle → no extra status;
- dirty → one unobtrusive dot after/beside the document title;
- saving → localized transient `Saving…` text; do not animate the document surface;
- conflict/error → one compact warning indicator beside the title while the actionable condition remains relevant;
- recovery-error → persistent explicit recovery surface defined below.

R8 optional word count is not lifecycle status. It is off by default and, when enabled, belongs in the titlebar right-side metadata area before overflow. Conflict/error and saving presentation outrank it; narrow windows hide it first.

Success should normally disappear back into the quiet-writing state. Do not add success toasts for routine saves.

## 21. R3.5 acceptance result

Prototype v6 was explicitly accepted and R3.5B production implementation was accepted in the real Tauri application.

Accepted feeling:

> 安安静静，打开即用。

R3.5B manual acceptance included real pointer/caret behavior and Chinese IME. The production editor contains no blank-area click workaround added merely to satisfy synthetic WebDriver behavior.

Do not reopen this editor interaction direction while implementing lifecycle/platform work.

## 22. Cross-platform editor design acceptance

v1 officially supports Windows 11 and macOS 14+.

Editor-sensitive design/behavior changes must be checked on both supported engines. Visual layout may adapt to native window chrome, but these must remain product-equivalent:

- caret/selection behavior;
- contextual toolbar visibility;
- link/table interactions;
- readonly state;
- native IME/composition behavior;
- document focus restoration.

## 23. R4 Lifecycle UX Gate — approved

R4 lifecycle UI is intentionally small and application-owned. Native Open/Save file pickers remain OS-native; dirty/conflict/error surfaces use Alizarin UI so semantics, focus and future localization remain consistent.

### 23.1 One lifecycle dialog language

Use one compact centered application dialog surface for dirty guard, save conflict and recoverable read/write errors.

Rules:

- no permanent modal framework chrome or full-screen dashboard;
- background document remains visually recognizable;
- dialog title is short, body explains only what the user must know, actions are at the bottom;
- destructive actions are visually secondary/destructive, never the default action;
- `Escape` always takes the safest non-destructive cancel/keep-editing path when one exists;
- `Enter` activates only the currently focused/default safe action and must never implicitly trigger Discard;
- Tab/Shift+Tab remains contained within the active dialog;
- closing the dialog restores editor focus only if no native dialog or other blocking lifecycle surface immediately follows.

### 23.2 Dirty guard

Trigger before New/Open/document switch/guarded Close when the active document is dirty.

Conceptual copy:

- title: `Save changes to “{document}”?`
- body varies only enough to name the pending action; do not expose session/path/internal-state terminology.
- actions: **Save**, **Discard**, **Cancel**.

Hierarchy:

- Save = primary/default safe action;
- Cancel = safe secondary action;
- Discard = destructive action, visually separated enough to avoid accidental activation but not dramatized.

Keyboard/focus:

- initial focus → Save;
- Escape → Cancel;
- Enter on initial state → Save;
- Discard requires explicit focus/click; no global shortcut.

Semantics:

- Discard authorizes only the currently pending transition; it does not immediately clear dirty state;
- if a following native Open/Save dialog is canceled, the original document returns unchanged and still dirty;
- Save failure/conflict cancels the pending transition and leaves the document/window active.

### 23.3 Save conflict

When pre-write validation detects an external change, never offer a hidden or default force-overwrite path in R4.

Conceptual copy:

- title: `This file changed outside Alizarin`
- body: explain that saving over it could destroy newer disk changes and that the current Alizarin edits are still preserved in the editor.
- actions: **Save As…** and **Keep Editing**.

Hierarchy/focus:

- Save As… = primary preservation action;
- Keep Editing = secondary/safe dismiss action;
- initial focus → Save As…;
- Escape → Keep Editing.

Behavior:

- Save As… enters the normal Save As identity flow; it is not a force overwrite;
- Keep Editing closes the dialog, keeps the document dirty and leaves the conflict indicator available beside the title until a later successful identity/save action makes it irrelevant;
- no Reload/Discard-disk-version action in R4; conflict-resolution expansion belongs to later review/R5 if needed.

### 23.4 Read/write errors

Recoverable failures use the same compact dialog language.

Open/read failure:

- old document/identity remains untouched;
- title: `Couldn’t open the file`;
- one **OK** action is sufficient unless a real recovery action exists;
- dismiss → restore focus to the unchanged document.

Save/write failure:

- document remains dirty;
- title: `Couldn’t save “{document}”`;
- body explicitly states that the current edits remain in Alizarin;
- actions: **Save As…** and **OK** when Save As is a valid recovery path;
- Save As… is primary; Escape/OK keeps editing.

Do not display raw Rust/OS error strings as the primary user message. Technical detail may be retained for logs/debugging and may later be exposed behind a details affordance, but R4 does not require a details UI.

### 23.5 Recovery error

`recovery-error` means editor content and Rust identity could not be safely reconciled after a failed transition. It is intentionally fail-closed.

Presentation:

- editor becomes readonly;
- normal New/Open/Save/Save As controls are disabled/rejected;
- show a persistent compact recovery panel near the top of the document area/titlebar, not a full-screen opaque modal;
- title: `This window can’t continue safely`;
- body explains that document operations are disabled and the window should be closed/reopened;
- primary action: **Close Window**.

Important safety behavior:

- readonly content remains visible and selectable/copyable so the user can manually preserve visible text if needed;
- the recovery panel cannot be dismissed back into normal editing;
- no automatic rollback retry loop, force save or identity guessing;
- closing/reopening is the R4 recovery path; application-wide restart handling remains R8.

### 23.6 Guarded close

Guarded Close reuses the same dirty guard; there is no second close-specific confirmation system.

- clean document → close directly;
- dirty → Save / Discard / Cancel;
- Save succeeds → close;
- Untitled Save opens native Save dialog; cancel returns to the same dirty window;
- Save conflict/error → close is aborted and the relevant conflict/error UX is shown;
- Discard → close;
- Cancel/Escape → keep window open and restore editor focus.

### 23.7 Document title and status

Document identity remains compact:

- Untitled document → localized `Untitled` label;
- saved document → filename as the primary visible identity; full path may appear only where context requires it, not permanently;
- dirty → unobtrusive dot;
- saving → transient localized text;
- conflict/error → compact warning indicator with accessible label/tooltip and a way to reopen the relevant actionable surface if the condition is still active.

Do not use `*`, translated words, title text parsing, DOM text or CSS state as business-state authority. Renderer lifecycle state remains the authority.

### 23.8 Focus restoration

Focus sequence is explicit:

```text
editor
→ lifecycle dialog (if needed)
→ native Open/Save dialog (if needed)
→ editor after cancel/success when document is active again
```

Rules:

- lifecycle dialog initial focus follows the rules above;
- native dialogs own OS focus while visible;
- opening a native dialog immediately after a dirty guard must not briefly force-focus the editor in between;
- after cancel/success, restore editor focus only when no blocking surface remains;
- conflict/error dialog retains focus until dismissed/actioned;
- recovery-error does not continuously steal focus from readonly document selection/copy;
- never restore focus through editor remounts, timers, wrapper click interception or DOM probing.

### 23.9 Lifecycle UX acceptance

R4 UI acceptance must cover at least:

- Dirty Save / Discard / Cancel hierarchy and keyboard behavior;
- Discard followed by native-dialog cancel leaves the original document dirty;
- close guard reuses the same dirty dialog;
- conflict has no force-overwrite action and Save As preserves edits safely;
- read/write error leaves the correct old/current document state intact;
- recovery-error is readonly, persistent, non-dismissable into editing, and content remains selectable/copyable;
- dirty/saving/conflict indicators do not create a permanent status bar;
- lifecycle/native-dialog focus transitions do not steal focus from the active blocking UI.

## 24. Localization readiness

Alizarin is expected to add first-party internationalization later. R4 must be localization-ready without introducing an i18n library yet.

Rules:

- Rust/Tauri returns stable semantic `kind` / `reason` outcomes plus structured context; Rust display/debug messages are not final UI copy;
- React lifecycle UI maps semantic outcomes to user-facing copy;
- components must not branch on rendered/localized strings;
- filenames/paths are data, not translation keys;
- native Open/Save picker chrome is provided by the OS;
- all new app-owned lifecycle copy should live behind one renderer-owned message/copy boundary rather than being scattered through state machines;
- English literals are acceptable in that single boundary until internationalization lands;
- exact supported language list is not an R4 decision.

Actual locale resources/language settings belong to R8 or a later explicitly scoped localization phase. Do not add an i18n dependency in R4 merely for future-proofing.

The current R8 v1 Product/UIUX proposal does not include a language selector or full localization UI.

## 25. R8 Product / UIUX proposal — awaiting review

This section aligns the existing design handoff with Draft PR #54. It is **PROPOSED**, not approved, and does not choose Architecture.

### 25.1 Default Workspace and context language

`Default Workspace` is Alizarin's internal default Markdown document home.

- normal app launch → Workspace Window, Untitled, Default Workspace context;
- New Window → Workspace Window, Untitled, Default Workspace context;
- ordinary quiet-persistence-created documents default to Workspace;
- Sidebar `Files` browses the Workspace tree in default context;
- UI does not show a required `Workspace` heading or Workspace chooser/switcher/settings/mode.

`Workspace Window`, `External File Window`, and external FolderContext are product-scenario names for the same Editor Window surface in different contexts. Product/UIUX does not require separate technical window types or duplicate lifecycle/document/command systems.

### 25.2 Routing UX

- Workspace Sidebar file click → current window switches document;
- File → Open File… → current window opens target through the existing Open lifecycle; current FolderContext stays unchanged;
- File → Open Folder… → current window changes FolderContext; current document stays unchanged;
- Open in New Window → explicit new Editor Window for target;
- already-owned canonical target → focus owner;
- Finder / Explorer / OS-originated Markdown open → preserve existing work and open independently by default;
- already-owned OS-open target → focus owner;
- OS-open cold start → target-file window only, no extra empty Workspace Window;
- external-file window may use target parent as implicit FolderContext.

> **App-internal navigation is single-window-first; OS-originated document opens preserve existing work and open independently.**

### 25.3 Open Recent

`File → Open Recent` contains recently successfully opened/saved named Markdown files:

- Workspace and external files;
- canonical dedupe;
- most recent first;
- maximum 10;
- retained across restart;
- no Untitled entries;
- no folders;
- `Clear Recent` at submenu bottom;
- selecting a Recent file uses the same current-window Open lifecycle as `Open File…` and keeps FolderContext unchanged;
- already-owned target → focus owner;
- Open failure leaves current document / FolderContext unchanged and uses the existing Open-failure UX;
- no separate Recent lifecycle;
- no Sidebar Recent or recent folders.

### 25.4 Settings

Compact single-page dialog. Entry from:

- native menu;
- titlebar overflow;
- Sidebar footer;
- `Cmd+,` / `Ctrl+,`.

Contents:

- Theme — Pure / Paper / Dark / Pompon;
- Editor text size — `16px` default, `13–24px`, `1px` step, editor content only;
- Show word count — off by default;
- Remember sidebar state — on by default.

Theme, Editor text size, Show word count, and Remember sidebar state are application-wide preferences and persist across application restart. Theme, Editor text size, and Show word count live-sync to all currently open windows.

Sidebar current state remains per-window: visible/collapsed, preferred width, and Files/Outline active tab. With Remember sidebar state ON, the latest recorded values seed future New Window windows and the next launch without forcing already-open windows to change. With it OFF, the current window is not reset; future windows / launches use `collapsed / 232px / Files`. Tree expansion, scroll position, selected row, external FolderContext, and external-folder history are not remembered.

Settings live-apply. No Apply / Save / Reset. These are user-behavior rules only; technical preference authority/storage/synchronization remains Architecture scope.

### 25.5 Export / Print

File menu uses separate commands:

- Export as HTML…;
- Export as PDF…;
- Print….

No unified Export configuration dialog. Output uses neutral presentation, does not inherit the active writing theme, and does not mutate Markdown source.

### 25.6 Native menu IA

macOS:

- Alizarin
- File
- Edit
- View
- Window
- Help

Windows:

- File
- Edit
- View
- Window
- Help

File:

- New Document
- New Window
- Open File…
- Open Folder…
- Open Recent
- Save
- Save As…
- Export as HTML…
- Export as PDF…
- Print…
- Close Window

Edit retains normal editing plus R7 Find / Replace. View contains Toggle Sidebar / Files / Outline / Source Mode. macOS Settings belongs in the app menu; Windows Settings belongs in File; Windows About belongs in Help.

### 25.7 Context menus

Markdown file:

- Open
- Open in New Window
- Show in Finder / Show in File Explorer

Folder:

- Show in Finder / Show in File Explorer

Editor body uses normal Cut / Copy / Paste / Select All semantics.

R8 v1 does not add Pin/Favorites, in-app Trash/Delete, rename, move, duplicate, drag/drop or bulk file actions.

### 25.8 R8 v1 non-goals

- Pinned / Favorites;
- in-app Trash / Recycle Bin / Delete;
- multiple workspaces;
- Workspace chooser / switcher;
- separate user-facing Workspace / External modes or product systems;
- Sidebar Recent;
- recent folders;
- external FolderContext persistence / external folder history;
- tree expansion / Sidebar scroll-position persistence;
- rename / move / duplicate / drag-drop / bulk file operations;
- Sidebar search;
- tags / collections / backlinks / database library;
- tabs;
- import / copy-to-workspace;
- symlink management UI;
- custom theme editor;
- UI/chrome font-size settings;
- Export customization / custom CSS / DOCX;
- account/cloud;
- auto-updater UI;
- Linux v1;
- language selector / full localization UI.

The R8 prototype must retain review scenes for Quiet Workspace, Workspace Sidebar, External File opened independently, Settings, macOS/Windows chrome, and right-click menus. It must not contain Pinned or Trash confirmation scenes.

### 25.9 Gate status

R8 Product / UIUX remains **PROPOSED — awaiting review**. Architecture / Technical Design starts only after explicit Product/UIUX approval.
