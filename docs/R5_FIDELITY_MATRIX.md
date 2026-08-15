# R5 — Markdown Fidelity Matrix

Status: **R5B complete — both R5A LOSSY items resolved.** This document
records the production editor/file stack behavior on current `main` after
R5B. YAML frontmatter is preserved through a dedicated read-only block node;
inline attribute-less `<br>` normalizes to the standard Markdown hard break.
Mixed EOL normalization is accepted as documented policy (no warning UI).

## Method

Every construct is characterized through the real production chain:

```text
Markdown → Milkdown Kit replaceMarkdown() → DocumentPort.getMarkdown()
         → replaceMarkdown() → DocumentPort.getMarkdown()
```

No separate parser simulates production behavior. Editor characterization
lives in `test/editor-round-trip.test.ts` (R5A fidelity corpus); file-layer
characterization lives in `src-tauri/tests/file_fidelity.rs`.

## Classifications

| Classification | Meaning |
| --- | --- |
| SUPPORTED | Semantics and necessary content survive intact (currently byte-for-byte). |
| NORMALIZED | Semantics survive; only stable Markdown canonicalization happens. |
| UNSUPPORTED | The current editor/schema cannot safely represent the construct. |
| LOSSY | Real semantic content is silently deleted, changed or made unrecoverable. |

## Editor construct matrix

| Construct | Classification | Observed normalization / loss | Current policy / resolution |
| --- | --- | --- | --- |
| Paragraphs + ATX headings (H1–H3) | SUPPORTED | Byte-identical. | None; keep regression coverage. |
| Mixed Chinese + English + emoji | SUPPORTED | Byte-identical, including CJK + emoji inside headings and inline marks. | None. |
| Bold / italic / bold-italic / strikethrough / inline code | SUPPORTED | Byte-identical. | None. |
| Unordered nested lists | NORMALIZED | `-` → `*` bullet markers; nesting depth and content survive. | Accept canonical marker. |
| Ordered nested lists | SUPPORTED | Byte-identical (3-space nested indent). | None. |
| Ordered list start value | SUPPORTED | `3.` start value survives byte-identical. | None. |
| Task lists (nested) | NORMALIZED | `-` → `*` markers; `[ ]`/`[x]` states and nesting survive. | Accept canonical marker. |
| Task marker case | NORMALIZED | `[X]` (checked) canonicalizes to `[x]`; checked state survives. | Accept canonical case. |
| Blockquotes (multi-line, nested) | SUPPORTED | Byte-identical. | None. |
| Fenced code, no info string | SUPPORTED | Byte-identical. | None. |
| Fenced code `ts` / `json` + fence-like content | SUPPORTED | Byte-identical; fence-like content keeps a longer (4-backtick) outer fence. | None. |
| Links: normal / relative / title | SUPPORTED | Byte-identical, including titles. | None. |
| Images: relative / alt / title | SUPPORTED | Byte-identical, including titles. | None. |
| GFM tables: alignment + inline formatting | NORMALIZED | Column widths padded; left/center/right alignment markers, inline marks, links, CJK and emoji survive. | Accept padding canonicalization. |
| Horizontal rule | NORMALIZED | `---` → `***`. | Accept canonical syntax. |
| Escaped Markdown punctuation | NORMALIZED | Required escapes (`\*`, `\[`, `` \` ``) survive; unnecessary escapes (`\]`, `\#`) dropped. Re-parsed text is identical. | Accept escape cleanup. |
| Hard break / soft break | NORMALIZED | Two-space hard break → backslash hard break; soft breaks unchanged. | Accept canonical hard-break syntax. |
| Whitespace edge cases | NORMALIZED | Inner multiple spaces survive; leading/trailing paragraph whitespace trimmed; blank-line runs collapsed; tab-indented block → fenced code. | Accept; code-block canonicalization is stable. |
| YAML frontmatter | SUPPORTED | Document-head `---`/`---` blocks round-trip byte-identical, including keys, arrays, quoted strings, nested maps and the body after them. WYSIWYG renders the raw YAML as a quiet read-only block (atom node, `selectable: false`, `contenteditable="false"`, read-only `aria-label`); no YAML parsing, no metadata store, no React/Rust/Zustand copy. Editing frontmatter is deferred to R7 Source Mode. | R5B: implemented via `remark-frontmatter` registered with Milkdown `$remark`, plus a `$node` frontmatter block mapping mdast `yaml` <-> PM `frontmatter` through parser/serializer; a first-party filter plugin enforces read-only in WYSIWYG. |
| Raw HTML block | SUPPORTED | Byte-identical. | None. |
| Raw inline HTML (`<span>` etc.) | SUPPORTED | Byte-identical. | None; regression coverage. |
| Inline `<br>` (`<br>`, `<br/>`, `<br />`, case variants) | NORMALIZED | Converted at the remark layer to a standard mdast break, then the existing hardbreak schema; serializes as the canonical backslash hard break (`\\\n`). Text before/after the break survives; a leading space after the break is preserved as the toolchain's stable `&#x20;` encoding. Repeated round-trips are stable. | R5B: implemented as a parse-layer remark transform registered before commonmark's `remarkPreserveEmptyLinePlugin` (which otherwise splices bare `<br>` out of the tree). |
| Inline `<br>` with attributes | SUPPORTED | Stays raw HTML byte-for-byte (e.g. `<br data-x="1">`); no new LOSSY surfaced by R5B. | None; regression coverage. |
| HTML comments | SUPPORTED | Byte-identical, including multi-line comments. | None. |
| Reference-style links | NORMALIZED | Definition resolved and inlined (`[Alizarin][ref]` + def → `[Alizarin](url "title")`); URL + title survive. | Accept inlining; reference defs are not preserved. |
| Dangling reference links | NORMALIZED | Literal brackets re-escaped (`\[missing]\[nope]`); literal text survives and cannot become a link on re-parse. | Accept re-escaping. |
| Autolinks | NORMALIZED | Bare URL wrapped in `<...>`; `<url>` and `<mailto:...>` survive. | Accept canonical form. |
| CRLF inside editor text | NORMALIZED | Editor canonicalizes to LF; Rust `TextEnvelope` restores CRLF at the file boundary. | Accept; file layer owns EOL. |
| Final newline absent in editor text | NORMALIZED | Editor always emits a trailing newline; Rust `TextEnvelope` restores the absent-final-newline state at save. | Accept; file layer owns final newline. |

No requested construct is classified UNSUPPORTED, and after R5B no requested
construct is LOSSY: every construct either round-trips byte-for-byte
(SUPPORTED) or has a stable canonical form (NORMALIZED). `UNSUPPORTED`
remains reserved for future constructs the schema cannot safely represent at
all.

## File layer matrix

Characterized through the existing Rust kernel only (`TextEnvelope`
detect/decode/encode, `read_markdown`, `atomic_write`). No new
encoding/EOL logic.

| Characteristic | Classification | Observed normalization / loss | Current policy / resolution |
| --- | --- | --- | --- |
| UTF-8 BOM | SUPPORTED | Preserved byte-for-byte through detect → decode → encode, `read_markdown` (raw bytes keep BOM; logical text strips it) and `atomic_write`. | None. |
| LF line endings | SUPPORTED | Preserved byte-for-byte. | None. |
| CRLF line endings | SUPPORTED | Uniform CRLF preserved byte-for-byte; logical text is LF-normalized and the envelope restores CRLF. | None. |
| Final newline present | SUPPORTED | Preserved byte-for-byte. | None. |
| Final newline absent | SUPPORTED | Preserved byte-for-byte; `final_newline=false` is authoritative over editor output (never writes a trailing newline). | None. |
| Mixed line endings | NORMALIZED | Minority endings normalize to the detected policy (CRLF if any CRLF pair, else LF); byte-identity not claimed for mixed files. | R5B: accepted as documented policy — saves unify to the `TextEnvelope`-detected line-ending policy. No warning UI; this is normalization, not a blocker. |
| Empty file | SUPPORTED | Round-trips as zero bytes; detected as no-BOM / LF / no final newline. | None. |
| Editor output + envelope restore | SUPPORTED | Editor LF/trailing-newline canonical output is restored to the file's BOM/CRLF/final-newline state on encode. | None. |

## R5B resolution

Both R5A LOSSY items are resolved by production behavior changes:

1. YAML frontmatter — now SUPPORTED via `remark-frontmatter` + a dedicated
   read-only PM block node (byte-identical round-trip).
2. Inline `<br/>` — now NORMALIZED at the remark layer to the standard
   Markdown hard break (text preserved, stable round-trip).

The characterization suite (`test/editor-round-trip.test.ts`) pins the new
behavior through the real production chain (replaceMarkdown -> getMarkdown ->
replaceMarkdown -> getMarkdown). No remaining fixture silently loses semantic
content.
