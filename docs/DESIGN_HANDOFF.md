# Alizarin — Design Handoff

Status: **R3.5A binding editor UX direction; detailed running UI requires acceptance before R3.5B is merged**

## 1. Product feeling

Alizarin should feel like a quiet sheet of paper that happens to understand Markdown.

The desired first impression is:

> open → caret is ready → write.

The editor must not ask the user to understand blocks, workspaces, modes, tool palettes, databases, or configuration before writing.

Alizarin is closer to Typora than to Notion, an IDE, a CMS, or a block workspace.

## 2. Binding design sources

The existing shell/brand references remain useful for overall visual language:

1. `designs/alizarin/Alizarin Prototype v5.html`
2. `designs/alizarin/tokens.md`
3. `designs/alizarin/functional-scope.md`
4. `designs/alizarin/_d_meta.json`
5. `designs/alizarin/brand/Alizarin Brand v1.html`

However, **the old prototype does not bind Crepe-specific editor controls or interactions**. Any Crepe-looking toolbar, block control, link control, table control, default theme, or component styling is superseded by this R3.5 direction.

The v5 prototype remains a shell/layout/theme reference until an updated editor interaction prototype is accepted.

## 3. Visual idea

Default language:

> Pure white. Dark ink. One precise Alizarin signal. Almost no visible editor chrome at rest.

The document should feel stable and calm. UI should appear because the user asked for an action or entered a context, then disappear when that context ends.

## 4. Default theme — Pure

Binding initial tokens:

| Token | Value | Purpose |
|---|---:|---|
| `paper` | `#FFFFFF` | main editor canvas |
| `paper-raised` | `#FBFBFC` | restrained contextual surface |
| `paper-soft` | `#F6F6F7` | hover/code/subtle controls |
| `ink` | `#1D1D1F` | headings / strongest text |
| `ink-2` | `#323235` | body text |
| `muted` | `#727277` | secondary UI |
| `faint` | `#A6A6AC` | tertiary UI |
| `accent` | `#E32636` | caret / active rule / precise state signal |
| `accent-strong` | `#C9182A` | stronger active state |
| `accent-soft` | `rgba(227,38,54,.075)` | very light active tint |
| `floral` | `rgba(29,29,31,.055)` | shared floral watermark |
| `floral-strong` | `rgba(29,29,31,.085)` | stronger floral (empty-state mark) |

Pure must remain overwhelmingly white/ink/neutral.

## 5. Geometry and typography

Reference values:

- reference window: `1260 × 824`;
- titlebar: `42px`;
- sidebar: `232px`;
- editor text max-width: about `760px`;
- editor focus gutter: about `42px`;
- body: `16px / 1.78`;
- H1: `35px / 1.15`;
- H2: `23px / 1.3`;
- H3: `18px / 1.35`.

These remain references, not fixed responsive constraints.

The page should be comfortable for long Chinese/English writing. Typography wins over decorative container treatment.

## 6. Default window state

First-run/new-window state:

- Pure theme;
- one writable Untitled document;
- caret/focus in editor as soon as practical;
- sidebar collapsed;
- no startup dialog;
- no workspace chooser;
- no editor-mode chooser;
- no bottom status bar;
- no permanent formatting toolbar;
- no permanent Source Mode control;
- no block handle;
- no persistent `+` insertion button;
- no slash palette shown or taught by default.

The user can type immediately.

## 7. Titlebar / app chrome

Default titlebar exposes only continuous navigation/application needs:

- native window controls as appropriate;
- sidebar toggle;
- restrained current document identity;
- compact overflow/application menu entry.

Do not create Office/IDE-style toolbars.

Save, Source Mode, Settings and less frequent actions belong in platform menus, shortcuts, or the compact application menu rather than permanent titlebar buttons.

## 8. Editor-at-rest contract

With a caret in a normal paragraph and no special context, the editor should show essentially:

```text
page
+ text
+ caret
```

No floating toolbar.
No paragraph/block handle.
No `+` button.
No current-block box.
No persistent Markdown syntax palette.
No table controls outside a table.
No link controls outside a link.

Hovering ordinary paragraphs should not make controls flicker into view.

## 9. Editor content styling

The running editor must be designed against real supported states:

- H1–H6;
- paragraphs;
- Chinese/English mixed text;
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

Semantics, selection, keyboard behavior and Markdown fidelity take priority over decoration.

Milkdown/ProseMirror supplies editor mechanics. Alizarin owns product interaction and presentation.

## 10. Contextual formatting toolbar

A selection toolbar may appear only when the user has a meaningful text selection.

Baseline actions:

- Bold
- Italic
- Link
- Inline code

Behavior:

- no toolbar for a collapsed caret;
- do not cover the selected text unnecessarily;
- one compact horizontal surface;
- keyboard selection must work as well as pointer selection;
- active format state should be subtle;
- Alizarin red is only a precise active/focus signal;
- Escape or loss of relevant selection hides it;
- no heading/list/table/AI overflow in the baseline toolbar.

Implementation direction: use Milkdown's official tooltip positioning/provider primitive with Alizarin React UI. Do not use or imitate Crepe's toolbar UI.

## 11. Links

Links should feel like text, not embedded widgets.

- normal links receive restrained link styling;
- selecting/clicking a link may reveal one compact contextual popover;
- popover may provide open/edit/remove as needed;
- URL editing should not permanently occupy the document surface;
- ordinary cursor movement near links must not cause noisy UI flicker.

Use Milkdown link/tooltip primitives where useful, but Alizarin owns presentation and final interaction.

## 12. Lists and tasks

Lists should behave like ordinary writing structures.

- bullets/numbers remain visually restrained;
- nested indentation is clear without IDE-like guides by default;
- task-list checkboxes are directly clickable and keyboard editing remains natural;
- no drag handle or block menu appears beside every list item.

The official headless Milkdown list-item component may be used for reliable task-list interaction, with Alizarin CSS.

## 13. Tables

Tables are the main structured interaction that may require visible controls.

Default:

- table looks like document content, not a spreadsheet application;
- inactive table shows no row/column action chrome;
- when caret/selection is inside a table, necessary row/column controls may appear contextually;
- controls must disappear when leaving the table;
- no large always-visible handles;
- keep insert/delete/alignment actions discoverable but secondary to cell editing.

The official headless Milkdown table component may provide mechanics, but Alizarin owns CSS and decides which controls are exposed.

## 14. Fenced code

Baseline fenced code should be calm and lightweight:

- visually separated neutral code surface;
- readable monospace font;
- Markdown editing remains direct;
- no line-number gutter by default;
- no permanent language picker/copy toolbar by default;
- do not embed Milkdown's CodeMirror-powered code-block component in R3.5 merely for richer chrome.

Alizarin Source Mode later uses a separate CodeMirror 6 editor and is unrelated to fenced-code presentation.

## 15. Images

Baseline supports normal Markdown image syntax/rendering.

Do not add upload, asset management, resizing handles, captions, or drag/drop media workflows until local asset/path behavior is deliberately designed.

## 16. Slash menus and block handles

These are **not** baseline interactions.

Milkdown provides official slash/block provider APIs, so they remain available later without an architecture rewrite. Their availability is not a reason to surface them now.

Add a slash palette or block handle only after real usability evidence shows it reduces effort for Alizarin's writing workflow.

## 17. Sidebar

Behavior:

- collapsed by default on first run;
- Files and Outline share one sidebar region;
- do not create multiple permanent side panels;
- sidebar navigation must never make the document feel like an IDE project tree.

Visual states:

- active file: text emphasis + short `2px` Alizarin left rule;
- hover: none or extremely restrained neutral fill;
- avoid full red/gray active pills;
- separators remain faint.

## 18. Alizarin red rule

Red is a state signal, not decoration.

Allowed first-class uses:

1. caret;
2. current file/outline short rule;
3. restrained link underline/state;
4. tiny active/focus marks;
5. very light selection tint.

Do not use large red buttons/backgrounds or multiple simultaneous decorative accents.

## 19. Source Mode

Source Mode is a secondary expert capability, not a prerequisite to write.

Entry stays in shortcuts/menu rather than permanent chrome.

Its visual system should match Pure/Paper/Dark and not look like a separate IDE product.

## 20. Save and status feedback

There is no permanent status bar.

- successful idle state usually shows nothing;
- `Saving…` may appear transiently;
- failure/conflict must be unmistakable and actionable;
- optional word count is preference-controlled, not mandatory chrome.

## 21. R3.5A acceptance before implementation freeze

Before R3.5B implementation is considered final, review the running/prototyped states for:

- empty document + immediate focus;
- plain paragraph typing;
- headings;
- text selection + toolbar;
- link create/edit;
- lists/tasks;
- table editing/context controls;
- fenced code;
- blockquote;
- image;
- Chinese IME;
- keyboard-only editing;
- undo/redo;
- paste;
- narrow and normal window sizes.

The acceptance question is not “does Milkdown support it?” It is:

> does this feel quiet enough that a user can forget the editor and keep writing?

## 22. Implementation review rule

Do not accept a stock component because it is provided by Milkdown. Official Milkdown headless components/providers may supply reliable mechanics, but every visible editor control must pass Alizarin UX review.

Do not reintroduce Crepe themes, Crepe feature controls, or Crepe DOM-specific styling during implementation.
