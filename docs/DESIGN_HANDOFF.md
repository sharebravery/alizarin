# Alizarin — Design Handoff

Status: **Prototype v6 / R3.5B editor design approved; R4 lifecycle UX gate pending**

## 1. Product feeling

Alizarin is a quiet Markdown writing tool.

> open → caret ready → write.

The user should not need to understand blocks, workspaces, editor modes, tool palettes, databases or configuration before writing.

Alizarin is closer to Typora than to Notion, an IDE, a CMS, or a block workspace.

## 2. Binding design sources

Use these sources in this order:

1. `designs/alizarin/Alizarin Prototype v6.html` — approved/current editor interaction reference;
2. `designs/alizarin/tokens.md` — visual tokens, themes, shell geometry;
3. `designs/alizarin/functional-scope.md` — design-facing scope, subordinate to `PRD.md`;
4. `designs/alizarin/brand/Alizarin Brand v1.html` — brand system;
5. `designs/alizarin/_d_meta.json` — design status.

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

## 6. Default window state

First launch/new window:

- Pure theme;
- one writable Untitled document;
- editor focused and ready for typing as soon as practical;
- sidebar collapsed;
- no startup dialog/workspace chooser/editor-mode chooser;
- no bottom status bar;
- no permanent formatting toolbar or Source Mode control;
- no block handle;
- no persistent `+`;
- no baseline slash menu.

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
- compact application/overflow menu.

Do not create an Office/IDE toolbar.

Windows and macOS may use different native chrome geometry. Product behavior should be equivalent; OS chrome need not be pixel-identical.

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

Folder behavior itself lands in R6.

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

- successful idle state usually shows nothing;
- `Saving…` may appear transiently;
- failure/conflict must be unmistakable and actionable;
- word count is optional/preference-controlled in R8.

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

## 23. R4 Lifecycle UX Gate — pending

R4 introduces lifecycle UI that Prototype v6 did not fully define. Before R4 business implementation starts, ChatGPT/product review must freeze a minimal design for:

1. **Dirty guard** — Save / Discard / Cancel hierarchy, keyboard behavior and destructive-action treatment;
2. **Save conflict** — unmistakable explanation and safe next actions; no hidden force-overwrite shortcut;
3. **Read/write errors** — concise actionable presentation without permanent status chrome;
4. **Recovery error** — fail-closed/read-only state with close/restart recovery path;
5. **Document identity** — title + dirty/saving indication without a permanent status bar;
6. **Guarded close** — same dirty guard semantics, no second unrelated close UI;
7. **Focus** — blocking lifecycle UI owns focus while open; native dialogs temporarily own OS focus; editor focus is restored only when the document is again the intended active target.

This gate is intentionally small. It must not redesign the approved v6 writing surface or add new product scope.

Until this gate is frozen, the execution agent must not invent modal/toast/conflict/recovery interaction policy.
