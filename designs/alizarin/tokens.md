# Alizarin Design Tokens — v4

Status: review. Default theme is **Pure**.

## Pure — default

| Token | Value | Use |
|---|---|---|
| `paper` | `#FFFFFF` | Main editor surface. Never tint the default canvas. |
| `paper-raised` | `#FBFBFC` | Sidebar and restrained secondary surfaces. |
| `paper-soft` | `#F6F6F7` | Hover, code and subtle controls. |
| `ink` | `#1D1D1F` | Headings / strongest text. |
| `ink-2` | `#323235` | Body text. |
| `muted` | `#727277` | Secondary UI. |
| `faint` | `#A6A6AC` | Tertiary UI. |
| `alizarin` | `#E32636` | Caret, active rule, current file, small focus marks. |
| `alizarin-strong` | `#C9182A` | Hover / stronger state. |
| `alizarin-soft` | `rgba(227,38,54,.075)` | Selection and very light active tint. |

The v4 red is brighter and cleaner than v3 `#D51F3A`. It is based on a crisp alizarin-crimson direction rather than wine/burgundy.

## Paper — optional first-party theme

Preserves the warm v2 direction. It is not the default.

- `paper`: `#FAF8F3`
- `paper-raised`: `#F5F1EA`
- `ink`: `#26221F`
- `ink-2`: `#4B4540`
- `alizarin`: `#B83243`

## Dark

- `paper`: `#151618`
- `paper-raised`: `#1B1C1F`
- `ink`: `#F5F5F6`
- `ink-2`: `#D5D5D8`
- `alizarin`: `#F24B59`

## Geometry

- Reference window: `1260 × 824`
- Titlebar: `42px`
- Sidebar: `232px`
- Sidebar default: **collapsed**
- Editor text max width: `760px`
- Editor focus gutter: `42px`
- Permanent bottom status bar: **none**
- Body: `16px / 1.78`
- H1: `35px / 1.15`
- H2: `23px / 1.3`
- H3: `18px / 1.35`

## Alizarin Rule — v4

The red line is a state signal, not a persistent decoration.

1. No continuous red rule in the default writing surface.
2. Current writing region may show a short `2px × ~46px` vertical segment.
3. Current file uses a short `2px` left rule.
4. Current outline item uses a tiny horizontal rule.
5. Caret is Alizarin.
6. Links may use a 1px Alizarin underline.
7. Never use large red fills in the core editor.

## Chrome

- Default titlebar exposes sidebar toggle and a compact overflow menu only.
- Source Mode and Settings live in the overflow menu / keyboard shortcuts.
- Save success is not permanently displayed; `Saving…` or failure may appear transiently.
- Word count is off by default and belongs to Settings/preferences rather than permanent chrome.
