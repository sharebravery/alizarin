# Alizarin — Design Handoff

Status: **Approved v5 implementation reference**

## 1. Binding design sources

Implementation must read these files before changing core layout/theme behavior:

1. `designs/alizarin/Alizarin Prototype v5.html`
2. `designs/alizarin/tokens.md`
3. `designs/alizarin/functional-scope.md`
4. `designs/alizarin/_d_meta.json`
5. `designs/alizarin/brand/Alizarin Brand v1.html`

`Alizarin Prototype v5.html` is the current approved visual reference. Files under `designs/alizarin/archive/` are historical and must not be used to override v5.

## 2. Visual idea

Alizarin's default visual language is:

> Pure white. Dark ink. One precise Alizarin signal.

This is not a warm-paper theme by default and not a generic red-accent SaaS UI.

The product should feel like a clean document surface with application chrome receding around it.

## 3. Default theme — Pure

Binding initial tokens:

| Token | Value | Purpose |
|---|---:|---|
| `paper` | `#FFFFFF` | main editor canvas |
| `paper-raised` | `#FBFBFC` | restrained secondary surface |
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

If visual tuning during implementation is needed, preserve the role hierarchy and obtain design review before materially changing the default accent or canvas.

## 4. Geometry

Reference values:

- reference window: `1260 × 824`;
- titlebar: `42px`;
- sidebar: `232px`;
- editor text max-width: `760px`;
- editor focus gutter: `42px`;
- body: `16px / 1.78`;
- H1: `35px / 1.15`;
- H2: `23px / 1.3`;
- H3: `18px / 1.35`.

These are implementation references, not reasons to hard-code a non-responsive window. Preserve the visual proportion as the window changes.

## 5. Default window state

First-run default:

- Pure theme;
- sidebar collapsed;
- document centered and visually dominant;
- no bottom status bar;
- no persistent formatting toolbar;
- no persistent theme control;
- no persistent Source Mode control.

The application may restore an intentional user preference after first run.

## 6. Titlebar / app chrome

Default titlebar should expose only what has a continuous navigation need:

- native/macOS window controls as appropriate;
- sidebar toggle;
- restrained current document identity;
- compact overflow/menu entry.

Do not create a traditional IDE or Office toolbar.

Source Mode and Settings belong in commands/menu/shortcuts rather than permanent titlebar buttons.

## 7. Sidebar

### Behavior

- collapsed by default on first run;
- toggle via titlebar command and `Cmd/Ctrl + Shift + L`;
- Files and Outline share the same sidebar region;
- do not create multiple simultaneous permanent side panels for v0.1.

### Visual states

- active file: text emphasis + short `2px` Alizarin left rule;
- hover: no fill or only an extremely restrained neutral fill;
- avoid full red/gray active pills;
- separators remain faint.

## 8. Alizarin red rule

The red line is a **state signal**, not decoration.

Allowed first-class uses:

1. text caret;
2. short current-writing-region marker;
3. current file left rule;
4. current outline marker;
5. restrained link underline;
6. small focus/active marks;
7. very light selection tint.

Do not use:

- large red buttons by default;
- large red backgrounds;
- a continuous decorative red line through the entire editor;
- many simultaneous red accents competing for attention.

At rest, Pure theme should remain overwhelmingly white/ink/neutral.

## 9. Editor content styling

The editor must be designed against actual supported Markdown states, not only a marketing sample article.

Implementation review should inspect:

- H1–H6;
- paragraphs;
- Chinese/English mixed text;
- bold/italic/strikethrough;
- inline code;
- blockquotes;
- lists and nested lists;
- task lists;
- fenced code;
- links;
- images;
- tables;
- horizontal rules.

Document semantics and keyboard behavior take priority over decorative styling.

Crepe is the baseline editor interaction layer, but its stock theme is not the Alizarin design system. Crepe components must inherit or be overridden by Alizarin semantic tokens and spacing/typography rules.

## 10. Selection toolbar

- hidden when no relevant selection exists;
- appears near the selected content without covering it unnecessarily;
- small high-frequency action set only;
- visually neutral; Alizarin red only for an active/focus signal;
- must not become a permanent rich-text toolbar.

Use and theme Crepe's Toolbar feature where it satisfies these rules instead of creating a second independent selection-toolbar implementation. Disable or narrow individual actions when the Crepe default exceeds the approved baseline.

## 11. Source Mode

Source Mode is a real product state but not part of permanent chrome.

Entry:

- `Cmd/Ctrl + /`;
- overflow/application menu command.

The source editor should use the same Pure/Paper/Dark semantic theme family and should not suddenly look like a separate IDE product.

Crepe's optional CodeMirror feature for fenced code blocks is not Source Mode. Source Mode is implemented later as a separate CodeMirror 6 editor behind `DocumentPort`.

## 12. Settings

Open via `Cmd/Ctrl + ,` or menu.

Initial settings represented by v4:

- Pure / Paper / Dark;
- editor font size;
- optional word count, off by default;
- remember sidebar state.

Do not implement empty future settings sections solely because a mockup could contain them.

## 13. Save and status feedback

There is no permanent bottom status bar.

- successful idle state should usually display nothing;
- `Saving…` may appear transiently;
- save failure must be unmistakable and actionable;
- optional word count belongs to a preference-controlled presentation, not mandatory permanent chrome.

## 14. Theme policy

### Pure

Default. Completely neutral white canvas.

### Paper

Optional first-party theme. Preserves the earlier warm paper design direction. It must not leak warm tint into Pure.

### Dark

Dark writing theme. Preserve hierarchy and restrained Alizarin signal; do not simply invert every color.

## 15. Prototype-only elements

Never ship these merely because they exist in the HTML prototype:

- bottom `PROTOTYPE ONLY` scene/theme switcher;
- browser-style mock traffic lights where the actual native/Tauri frame supplies window controls;
- DOM-class scene-switching implementation;
- sample article content;
- sample filenames;
- placeholder image.

## 16. Implementation review rule

For every major UI phase, compare the running Tauri implementation side-by-side with the approved v5 prototype. When Crepe supplies a baseline component, review the resulting Alizarin-styled component rather than accepting its stock appearance by default.
