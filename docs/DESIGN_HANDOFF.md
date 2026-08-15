# Alizarin — Design Handoff

Status: **Approved Prototype v6 implementation reference**

## 1. Product feeling

Alizarin is a quiet Markdown writing tool.

The intended first impression is:

> open → caret ready → write.

The user should not need to understand blocks, workspaces, editor modes, tool palettes, databases, or configuration before writing.

Alizarin is closer to Typora than to Notion, an IDE, a CMS, or a block workspace.

## 2. Binding design sources

Use these sources in this order:

1. `designs/alizarin/Alizarin Prototype v6.html` — approved/current editor interaction reference;
2. `designs/alizarin/tokens.md` — visual tokens, themes, shell geometry;
3. `designs/alizarin/functional-scope.md` — design-facing scope, subordinate to `PRD.md`;
4. `designs/alizarin/brand/Alizarin Brand v1.html` — brand system;
5. `designs/alizarin/_d_meta.json` — asset status.

Prototype v5 is superseded. It must not override v6 editor interaction or component behavior.

Prototype v6 is an interaction/design reference, not production DOM architecture. Its bottom review dock, scene switches, mock traffic lights, sample content, and review labels are prototype-only and must not ship.

## 3. Visual idea

Default language:

> Pure white. Dark ink. One precise Alizarin signal. Almost no visible editor chrome at rest.

The document is visually dominant. UI appears because the user entered a relevant context, then disappears when that context ends.

## 4. Default theme — Pure

Binding baseline tokens:

| Token | Value | Purpose |
|---|---:|---|
| `paper` | `#FFFFFF` | main editor canvas |
| `paper-raised` | `#FBFBFC` | restrained contextual surface |
| `paper-soft` | `#F6F6F7` | hover/code/subtle controls |
| `ink` | `#1D1D1F` | headings / strongest text |
| `ink-2` | `#323235` | body text |
| `muted` | `#727277` | secondary UI |
| `faint` | `#A6A6AC` | tertiary UI |
| `accent` | `#E32636` | caret / precise active state |
| `accent-strong` | `#C9182A` | stronger active state |
| `accent-soft` | `rgba(227,38,54,.075)` | restrained active tint |

Pure remains overwhelmingly white/ink/neutral. Paper, Dark and Pompon remain optional first-party themes under `tokens.md`.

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

Typography and comfortable long-form Chinese/English writing take priority over decorative treatment.

## 6. Default window state

First launch/new window:

- Pure theme;
- one writable Untitled document;
- editor focused and ready for typing as soon as practical;
- sidebar collapsed;
- no startup dialog;
- no workspace chooser;
- no editor-mode chooser;
- no bottom status bar;
- no permanent formatting toolbar;
- no permanent Source Mode control;
- no block handle;
- no persistent `+` insertion button;
- no baseline slash-command palette.

## 7. Editor-at-rest contract

With a normal caret and no special context, the writing surface is effectively:

```text
page
+ text
+ caret
```

Do not show:

- floating toolbar;
- paragraph/block handle;
- `+` button;
- current-block box/marker;
- persistent Markdown palette;
- table controls outside a table;
- link controls outside a link.

Hovering ordinary paragraphs must not make controls flicker into view.

## 8. Titlebar and app chrome

Default titlebar contains only continuous application/navigation needs:

- native platform window controls as appropriate;
- sidebar toggle;
- restrained current document identity;
- compact application/overflow menu.

Do not create an Office/IDE toolbar.

Save, Source Mode, Settings and lower-frequency actions belong in platform menus, shortcuts, or the compact application menu.

## 9. Markdown content styling

Production review must cover:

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

Milkdown/ProseMirror supplies editor mechanics. Alizarin owns product interaction and visible presentation.

## 10. Selection toolbar

Show a selection toolbar only for a meaningful text selection.

Baseline actions:

- Bold;
- Italic;
- Link;
- Inline code.

Rules:

- no toolbar for a collapsed caret;
- do not cover the selection unnecessarily;
- keep one compact horizontal surface;
- keyboard selection works equally well;
- active state remains subtle;
- Escape or loss of relevant selection hides it;
- no heading/list/table/AI overflow in baseline.

Implementation direction: Milkdown official tooltip positioning/provider + Alizarin React UI. Do not use or imitate Crepe toolbar UI.

## 11. Links

Links remain ordinary text.

- restrained inline link styling;
- selecting/clicking a link may reveal one compact contextual popover;
- popover may provide URL edit/open/remove as needed;
- URL editing never permanently occupies the document surface;
- ordinary cursor movement near links must not trigger noisy UI.

Use official Milkdown link/tooltip primitives where useful; Alizarin owns final presentation and behavior.

## 12. Lists and tasks

- restrained bullet/number styling;
- nested indentation without IDE-like guides by default;
- task checkboxes directly interactive;
- no drag handle or block menu beside every item.

The official headless Milkdown list-item component may be used where needed for reliable checkbox interaction.

## 13. Tables

Tables are document content first, structured controls second.

- inactive table: no row/column action chrome;
- active table: only necessary contextual row/column controls;
- leaving table hides those controls;
- no large permanent handles;
- cell editing remains primary.

Use the official headless Milkdown table mechanics if needed. Alizarin decides which actions are exposed and owns all visible styling.

## 14. Fenced code

Baseline code blocks are calm and lightweight:

- neutral code surface;
- readable monospace;
- direct Markdown editing;
- no line-number gutter by default;
- no permanent language picker/copy toolbar;
- no CodeMirror-powered mini editor in R3.5 merely for richer chrome.

Source Mode is a separate R7 CodeMirror editor and is unrelated to code-block presentation.

## 15. Images

Baseline supports standard Markdown image syntax/rendering.

Do not add upload, asset management, resize handles, captions, or drag/drop media workflows until local asset/path behavior is explicitly designed.

## 16. Slash menu and block controls

Not part of baseline:

- slash palette;
- block drag handle;
- persistent block `+`.

Milkdown exposes primitives for these later, but availability is not a product requirement. Add them only if real usability evidence justifies the added cognitive load.

## 17. Sidebar

- collapsed by default on first run;
- Files and Outline share one sidebar region;
- no multiple permanent side panels;
- navigation should feel like document navigation, not an IDE project tree;
- active file uses text emphasis + a short accent rule;
- hover remains neutral and restrained.

## 18. Accent rule

Accent color is a state signal, not decoration.

Approved first-class uses:

1. caret;
2. current file/outline small rule;
3. restrained link state;
4. tiny contextual active/focus marks;
5. very light selection tint.

No persistent current-block marker, large accent button/background, or decorative accent line through the writing surface.

## 19. Source Mode

Source Mode is a secondary expert capability, not a prerequisite for writing.

Entry stays in menu/shortcuts rather than permanent chrome. Its visual language should match the same Pure/Paper/Dark family rather than become an IDE-like separate product.

## 20. Save and status feedback

There is no permanent status bar.

- successful idle state usually shows nothing;
- `Saving…` may appear transiently;
- failure/conflict must be unmistakable and actionable;
- word count is optional/preference-controlled.

## 21. Prototype v6 acceptance

Prototype v6 was explicitly accepted as the R3.5A quiet-writing direction.

The accepted core feeling is:

> 安安静静，打开即用。

This acceptance freezes the editor interaction direction for R3.5B. Implementation may refine pixel details necessary for real Milkdown behavior, but must not reintroduce persistent editor chrome or block-workspace interaction without design review.

## 22. R3.5B implementation review

R3.5B must be reviewed against the running implementation, not against stock Milkdown component appearance.

Acceptance must cover at least:

- empty/new document + immediate focus;
- plain paragraph typing;
- headings;
- meaningful text selection + toolbar;
- link create/edit;
- lists/tasks;
- table contextual controls;
- fenced code;
- blockquote;
- image;
- Chinese IME;
- keyboard-only editing;
- undo/redo;
- paste;
- narrow and normal window sizes;
- Pure/Paper/Dark/Pompon presentation.

The implementation question is:

> can the user forget the editor and keep writing?

Do not accept a stock component simply because Milkdown provides it. Do not reintroduce Crepe themes, feature controls, or DOM-specific styling.
