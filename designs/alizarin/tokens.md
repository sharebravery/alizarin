# Alizarin Design Tokens — v5

Status: **approved**. Default theme remains **Pure**.

## Brand signature — pompon chrysanthemum

Alizarin uses one fixed abstract pompon-chrysanthemum geometry as the product mark and floral signature.

- Same flower construction and same cluster composition across all themes.
- Theme changes only color / opacity / tone; never swap to a different flower.
- Sidebar watermark: one cluster in a bottom corner, never tiled.
- Empty / welcome states may use the same motif at a larger scale.
- Never place floral decoration behind the writing column.
- External app identity uses the Alizarin-red master mark; in-app brand marks may inherit the active theme accent.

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
| `accent` | `#E32636` | Caret, active rule, current file, links, small focus marks. |
| `accent-strong` | `#C9182A` | Hover / stronger state. |
| `accent-soft` | `rgba(227,38,54,.075)` | Very light active tint. |
| `floral` | `rgba(29,29,31,.055)` | Shared floral watermark. |

## Pompon — optional first-party theme

Pompon is bright but not yellow-washed. Paper stays white; only state accents and the shared floral signature become yellow.

- `paper`: `#FFFFFF`
- `paper-raised`: `#FBFBFC`
- `ink`: `#1D1D1F`
- `ink-2`: `#323235`
- `accent`: `#F4C400`
- `accent-strong`: `#D8A900`
- `accent-soft`: `rgba(244,196,0,.105)`
- `selection`: `rgba(244,196,0,.16)`
- `code`: `#FFFBEA`
- `floral`: `rgba(244,196,0,.15)`

Yellow is limited to caret, small active rules, links, task accents, selection/action states, brand marks, theme preview and the floral signature. Do not use it as a large surface fill.

## Paper — optional first-party theme

- `paper`: `#FAF8F3`
- `paper-raised`: `#F5F1EA`
- `ink`: `#26221F`
- `ink-2`: `#4B4540`
- `accent`: `#B83243`
- `floral`: `rgba(75,69,64,.065)`

## Dark

- `paper`: `#151618`
- `paper-raised`: `#1B1C1F`
- `ink`: `#F5F5F6`
- `ink-2`: `#D5D5D8`
- `accent`: `#F24B59`
- `floral`: `rgba(245,245,246,.055)`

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

## Accent rule

The active theme accent is a state signal, not persistent decoration.

1. No continuous accent rule in the default writing surface.
2. Current writing region may show a short `2px × ~46px` vertical segment.
3. Current file uses a short `2px` left rule.
4. Current outline item uses a tiny horizontal rule.
5. Caret uses the theme accent.
6. Links may use a 1px accent underline.
7. Never use large accent fills in the core editor.

## Chrome

- Default titlebar exposes sidebar toggle and a compact overflow menu only.
- Source Mode and Settings live in the overflow menu / keyboard shortcuts.
- Save success is not permanently displayed; `Saving…` or failure may appear transiently.
- Word count is off by default and belongs to Settings/preferences rather than permanent chrome.
