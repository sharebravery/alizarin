// @vitest-environment jsdom
//
// Semantic round-trip smoke corpus (IMPLEMENTATION_PLAN.md §4.5) + R5A/R5B
// Markdown fidelity characterization (IMPLEMENTATION_PLAN.md §7).
//
// Every fixture exercises the real production path:
//
//   Markdown -> Milkdown Kit replaceMarkdown -> DocumentPort.getMarkdown()
//            -> replaceMarkdown -> DocumentPort.getMarkdown()
//
// No separate parser simulates production behavior. R5A pinned the original
// behavior; R5B modified the production editor to resolve both LOSSY items:
// YAML frontmatter (now a preserved read-only block node via
// remark-frontmatter) and inline attribute-less `<br>` (normalized to the
// standard Markdown hard break at the remark layer). The full state is
// recorded in docs/R5_FIDELITY_MATRIX.md.
//
// Classifications (docs/R5_FIDELITY_MATRIX.md):
//
// - SUPPORTED:   semantics and necessary content survive intact.
// - NORMALIZED:  semantics survive; only stable Markdown canonicalization
//                happens (bullet marker, HR syntax, table padding, escape
//                cleanup, reference resolution, CRLF/final-newline, ...).
// - UNSUPPORTED: the editor/schema cannot safely represent the construct.
// - LOSSY:       real semantic content is silently deleted, changed or made
//                unrecoverable.
//
// Assertions are characterization assertions: each fixture pins the exact
// serialized output the production editor produces (or the exact structural
// tokens for the table, whose padding is a canonicalization detail), plus
// stability across a second replace/get cycle.

import { describe, it, expect } from 'vitest'
import { createEditor, type DocumentPort, type EditorReadResult } from '../src/editor'

async function boot(): Promise<{
  editor: Awaited<ReturnType<typeof createEditor>>['editor']
  port: DocumentPort
}> {
  const root = document.createElement('div')
  document.body.appendChild(root)
  let port: DocumentPort | null = null
  const { editor } = createEditor(root, {
    onReady: (p) => {
      port = p
    },
  })
  await editor.create()
  if (!port) throw new Error('onReady did not fire during create()')
  return { editor, port }
}

/** Read markdown through the port, asserting the read succeeds. */
function md(port: DocumentPort): string {
  const result = port.getMarkdown()
  expect(result, 'getMarkdown must succeed').toMatchObject({ ok: true })
  return (result as Extract<EditorReadResult, { ok: true }>).markdown
}

interface Fixture {
  name: string
  markdown: string
  /** Tokens that must survive the round-trip (construct + content presence). */
  expect: (out: string) => void
}

const FIXTURES: Fixture[] = [
  {
    name: 'paragraph + headings',
    markdown: '# H1\n\n## H2\n\n### H3\n\nparagraph.',
    expect: (out) => {
      expect(out).toContain('# H1')
      expect(out).toContain('## H2')
      expect(out).toContain('### H3')
      expect(out).toContain('paragraph.')
    },
  },
  {
    name: 'bold / italic / strikethrough / inline code',
    markdown: '**bold** *italic* ~~strike~~ `code`',
    expect: (out) => {
      expect(out).toContain('**bold**')
      expect(out).toContain('*italic*')
      expect(out).toContain('~~strike~~')
      expect(out).toMatch(/`code`/)
    },
  },
  {
    name: 'ordered / unordered / task lists',
    markdown: '- a\n- b\n  - nested\n\n1. one\n2. two\n\n- [ ] todo\n- [x] done\n',
    expect: (out) => {
      // Bullet markers canonicalize to `*`; list content must survive.
      expect(out).toMatch(/[*-] a/)
      expect(out).toMatch(/[*-] b/)
      expect(out).toContain('nested')
      expect(out).toContain('1. one')
      expect(out).toContain('2. two')
      expect(out).toContain('[ ]')
      expect(out).toContain('[x]')
      expect(out).toContain('todo')
      expect(out).toContain('done')
    },
  },
  {
    name: 'fenced code + inline code',
    markdown: '```ts\nconst x = 1\n```\n\ninline `code` here.',
    expect: (out) => {
      expect(out).toContain('```ts')
      expect(out).toContain('const x = 1')
      expect(out).toMatch(/`code`/)
      expect(out).toContain('here.')
    },
  },
  {
    name: 'link + Markdown image',
    markdown: '[Alizarin](https://example.com)\n\n![alt text](image.png)',
    expect: (out) => {
      expect(out).toContain('[Alizarin](https://example.com)')
      expect(out).toContain('![alt text](image.png)')
    },
  },
  {
    name: 'table',
    markdown: '| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n',
    expect: (out) => {
      // Separator canonicalizes to single dashes; cells survive.
      expect(out).toMatch(/\|\s*-\s*\|\s*-\s*\|/)
      expect(out).toContain('| A | B |')
      expect(out).toContain('| 1 | 2 |')
      expect(out).toContain('| 3 | 4 |')
    },
  },
  {
    name: 'blockquote + horizontal rule',
    markdown: '> a quote\n>\n> second line\n\n---\n\nafter hr',
    expect: (out) => {
      expect(out).toContain('> a quote')
      expect(out).toContain('second line')
      expect(out).toContain('after hr')
      // Horizontal rule canonicalizes to `***`; either form is acceptable.
      expect(out).toMatch(/^(---|\*\*\*)$/m)
    },
  },
  {
    name: 'mixed Chinese / English Markdown',
    markdown:
      '# 标题 Title\n\n混合 **加粗** 与 *斜体* writing.\n\n- 列表项 one\n- 列表项 two\n\n> 引用 blockquote\n\n```ts\nconst 中文 = "变量"\n```\n',
    expect: (out) => {
      expect(out).toContain('# 标题 Title')
      expect(out).toContain('混合')
      expect(out).toContain('**加粗**')
      expect(out).toContain('*斜体*')
      expect(out).toContain('列表项 one')
      expect(out).toContain('列表项 two')
      expect(out).toContain('引用 blockquote')
      expect(out).toContain('const 中文 = "变量"')
    },
  },
]

describe('semantic round-trip smoke corpus', () => {
  it('covers all approved constructs and stays semantically equivalent', async () => {
    const { editor, port } = await boot()

    for (const fixture of FIXTURES) {
      const result = port.replaceMarkdown(fixture.markdown)
      expect(result, `${fixture.name}: replaceMarkdown should succeed`).toEqual({
        ok: true,
      })

      const out1 = md(port)
      fixture.expect(out1)

      // Stability: re-feeding the serialized output is a fixed point.
      port.replaceMarkdown(out1)
      const out2 = md(port)
      expect(out2, `${fixture.name}: round-trip must be stable`).toBe(out1)
    }

    await editor.destroy()
  })
})

// ---------------------------------------------------------------------------
// R5A — Markdown fidelity characterization
// ---------------------------------------------------------------------------

type Classification = 'SUPPORTED' | 'NORMALIZED' | 'UNSUPPORTED' | 'LOSSY'

interface FidelityFixture {
  name: string
  classification: Classification
  markdown: string
  /**
   * Exact serialized output of the CURRENT production editor (pins the
   * observed canonicalization or loss). Omitted only where the relevant
   * canonicalization is whitespace padding that is asserted structurally.
   */
  expected?: string
  /** Extra semantic-survival / loss assertions over the serialized output. */
  check?: (out: string) => void
}

const FIDELITY_FIXTURES: FidelityFixture[] = [
  {
    name: 'paragraphs + headings',
    classification: 'SUPPORTED',
    markdown: '# H1\n\n## H2\n\n### H3\n\nFirst paragraph.\n\nSecond paragraph.\n',
    expected: '# H1\n\n## H2\n\n### H3\n\nFirst paragraph.\n\nSecond paragraph.\n',
  },
  {
    name: 'mixed Chinese / English / emoji',
    classification: 'SUPPORTED',
    markdown: '# 标题 Title 🌈\n\n混合 **中文加粗** 与 English *italic* text, plus 🚀 emoji.\n',
    expected: '# 标题 Title 🌈\n\n混合 **中文加粗** 与 English *italic* text, plus 🚀 emoji.\n',
  },
  {
    name: 'bold / italic / strike / inline code',
    classification: 'SUPPORTED',
    markdown: '**bold** *italic* ***both*** ~~strike~~ `code`\n',
    expected: '**bold** *italic* ***both*** ~~strike~~ `code`\n',
  },
  {
    name: 'unordered nested list',
    classification: 'NORMALIZED',
    markdown: '- a\n- b\n  - nested one\n  - nested two\n    - deep three\n- c\n',
    expected: '* a\n* b\n  * nested one\n  * nested two\n    * deep three\n* c\n',
    check: (out) => {
      expect(out).toContain('nested one')
      expect(out).toContain('deep three')
      // Bullet-marker canonicalization is the only change.
      expect(out).not.toContain('- a\n')
    },
  },
  {
    name: 'ordered nested list',
    classification: 'SUPPORTED',
    markdown: '1. one\n2. two\n   1. nested a\n   2. nested b\n3. three\n',
    expected: '1. one\n2. two\n   1. nested a\n   2. nested b\n3. three\n',
  },
  {
    name: 'ordered list start value',
    classification: 'SUPPORTED',
    markdown: '3. three\n4. four\n',
    expected: '3. three\n4. four\n',
  },
  {
    name: 'task list + nested tasks',
    classification: 'NORMALIZED',
    markdown: '- [ ] todo open\n- [x] todo done\n  - [ ] nested open\n  - [x] nested done\n',
    expected: '* [ ] todo open\n* [x] todo done\n  * [ ] nested open\n  * [x] nested done\n',
    check: (out) => {
      expect(out).toContain('[ ] todo open')
      expect(out).toContain('[x] todo done')
      expect(out).toContain('[ ] nested open')
      expect(out).toContain('[x] nested done')
    },
  },
  {
    name: 'task marker case',
    classification: 'NORMALIZED',
    markdown: '- [X] uppercase done\n- [ ] lowercase open\n',
    expected: '* [x] uppercase done\n* [ ] lowercase open\n',
    check: (out) => {
      // `[X]` (checked) canonicalizes to `[x]`; the checked state survives.
      expect(out).toContain('[x] uppercase done')
      expect(out).toContain('[ ] lowercase open')
    },
  },
  {
    name: 'blockquote multi-line + nested',
    classification: 'SUPPORTED',
    markdown: '> line one\n> line two\n>\n> > nested quote\n>\n> final line\n',
    expected: '> line one\n> line two\n>\n> > nested quote\n>\n> final line\n',
  },
  {
    name: 'fenced code plain',
    classification: 'SUPPORTED',
    markdown: '```\nplain code block\n  indented line\n```\n',
    expected: '```\nplain code block\n  indented line\n```\n',
  },
  {
    name: 'fenced code ts / json / fence-like content',
    classification: 'SUPPORTED',
    markdown:
      '```ts\nconst x: number = 1\n```\n\n```json\n{ "key": "value" }\n```\n\n````\n```js\nfake fence inside\n```\n````\n',
    expected:
      '```ts\nconst x: number = 1\n```\n\n```json\n{ "key": "value" }\n```\n\n````\n```js\nfake fence inside\n```\n````\n',
    check: (out) => {
      expect(out).toContain('fake fence inside')
      // Fence-like content keeps a longer (4-backtick) outer fence.
      expect(out).toContain('````\n```js')
    },
  },
  {
    name: 'links normal / relative / title',
    classification: 'SUPPORTED',
    markdown:
      '[normal](https://example.com)\n\n[relative](/docs/guide)\n\n[title](https://example.com "tooltip")\n',
    expected:
      '[normal](https://example.com)\n\n[relative](/docs/guide)\n\n[title](https://example.com "tooltip")\n',
  },
  {
    name: 'images relative / alt / title',
    classification: 'SUPPORTED',
    markdown: '![alt](image.png)\n\n![with title](assets/photo.png "Photo title")\n',
    expected: '![alt](image.png)\n\n![with title](assets/photo.png "Photo title")\n',
  },
  {
    name: 'GFM table alignment + inline formatting',
    classification: 'NORMALIZED',
    markdown:
      '| Left | Center | Right |\n| :--- | :----: | ----: |\n| **bold** | `code` | *italic* |\n| [link](https://example.com) | 中文 | emoji 🎉 |\n',
    check: (out) => {
      // Alignment markers survive (left/center/right), padding canonicalizes.
      expect(out).toMatch(/\|\s*:-+\s*\|/)
      expect(out).toMatch(/\|\s*:-+:\s*\|/)
      expect(out).toMatch(/\|\s*-+:\s*\|/)
      expect(out).toContain('| Left')
      expect(out).toContain('| Center')
      expect(out).toContain('Right |')
      expect(out).toContain('**bold**')
      expect(out).toContain('`code`')
      expect(out).toContain('*italic*')
      expect(out).toContain('[link](https://example.com)')
      expect(out).toContain('中文')
      expect(out).toContain('emoji 🎉')
    },
  },
  {
    name: 'horizontal rule',
    classification: 'NORMALIZED',
    markdown: 'before\n\n---\n\nafter\n',
    expected: 'before\n\n***\n\nafter\n',
    check: (out) => {
      expect(out).toMatch(/^\*\*\*$/m)
    },
  },
  {
    name: 'escaped Markdown punctuation',
    classification: 'NORMALIZED',
    markdown: '\\*not emphasis\\* \\[not link\\] \\`not code\\` \\# not heading\n',
    expected: '\\*not emphasis\\* \\[not link] \\`not code\\` # not heading\n',
    check: (out) => {
      // Required escapes (`\*`, `\[`, `` \` ``) survive; unnecessary escapes
      // on `]` and `#` are canonicalized away. Re-parsed text is unchanged.
      expect(out).toContain('\\*not emphasis\\*')
      expect(out).toContain('\\[not link]')
      expect(out).toContain('\\`not code\\`')
      expect(out).toContain('# not heading')
    },
  },
  {
    name: 'hard break / soft break',
    classification: 'NORMALIZED',
    markdown: 'line one  \nline two\nline three (soft)\n\nbackslash\\\nbreak\n',
    expected: 'line one\\\nline two\nline three (soft)\n\nbackslash\\\nbreak\n',
    check: (out) => {
      // Two-space hard break canonicalizes to backslash hard break.
      expect(out).toContain('line one\\\nline two')
      expect(out).toContain('line three (soft)')
      expect(out).toContain('backslash\\\nbreak')
    },
  },
  {
    name: 'whitespace edge cases',
    classification: 'NORMALIZED',
    markdown:
      'line with  double   spaces\n\n\n\n\tleading tab\n\n   leading spaces text\n\n\n  \ntrailing spaces line   \n',
    expected:
      'line with  double   spaces\n\n```\nleading tab\n```\n\nleading spaces text\n\ntrailing spaces line\n',
    check: (out) => {
      // Inner multiple spaces survive; tab-indented block became fenced code;
      // leading/trailing paragraph whitespace and blank-line runs collapse.
      expect(out).toContain('line with  double   spaces')
      expect(out).toContain('```\nleading tab\n```')
      expect(out).toContain('leading spaces text')
      expect(out).toContain('trailing spaces line\n')
      expect(out).not.toContain('trailing spaces line   ')
    },
  },
  {
    name: 'YAML frontmatter simple',
    classification: 'SUPPORTED',
    markdown: '---\ntitle: My Doc\n---\n\n# Body\n\nContent here.\n',
    expected: '---\ntitle: My Doc\n---\n\n# Body\n\nContent here.\n',
  },
  {
    name: 'YAML frontmatter multi-field',
    classification: 'SUPPORTED',
    markdown:
      '---\ntitle: My Doc\ndate: 2026-01-01\nauthor: Share\nnested:\n  key: value\n---\n\n# Body\n\nContent here.\n',
    expected:
      '---\ntitle: My Doc\ndate: 2026-01-01\nauthor: Share\nnested:\n  key: value\n---\n\n# Body\n\nContent here.\n',
  },
  {
    name: 'YAML frontmatter arrays + quoted strings',
    classification: 'SUPPORTED',
    markdown:
      '---\ntags: [a, b]\nquote: "hello world"\nlist:\n  - one\n  - two\n---\n\n# Body\n',
    expected:
      '---\ntags: [a, b]\nquote: "hello world"\nlist:\n  - one\n  - two\n---\n\n# Body\n',
  },
  {
    name: 'YAML frontmatter + Chinese body',
    classification: 'SUPPORTED',
    markdown: '---\ntitle: 文档\n---\n\n# 正文\n\n中文 **加粗** 内容。\n',
    expected: '---\ntitle: 文档\n---\n\n# 正文\n\n中文 **加粗** 内容。\n',
  },
  {
    name: 'raw HTML block',
    classification: 'SUPPORTED',
    markdown: '<div class="wrapper">\n  <p>Raw HTML paragraph</p>\n</div>\n\nafter\n',
    expected: '<div class="wrapper">\n  <p>Raw HTML paragraph</p>\n</div>\n\nafter\n',
  },
  {
    name: 'raw inline HTML span regression',
    classification: 'SUPPORTED',
    markdown: 'Text with <span class="hl">inline html</span> here.\n',
    expected: 'Text with <span class="hl">inline html</span> here.\n',
  },
  {
    name: 'inline <br> forms',
    classification: 'NORMALIZED',
    markdown: 'line one<br>line two<br/>line three<br />line four\n',
    expected: 'line one\\\nline two\\\nline three\\\nline four\n',
    check: (out) => {
      // Every attribute-less break form survives as a standard hard break.
      expect(out).toContain('line one\\\nline two\\\nline three\\\nline four')
      expect(out).not.toContain('<br')
    },
  },
  {
    name: 'inline <br> case variants',
    classification: 'NORMALIZED',
    markdown: 'A<BR>B<BR/>C<Br />D\n',
    expected: 'A\\\nB\\\nC\\\nD\n',
  },
  {
    name: 'inline <br> text before/after preserved',
    classification: 'NORMALIZED',
    markdown: 'before <br/> after\n',
    expected: 'before \\\n&#x20;after\n',
    check: (out) => {
      // Text on both sides of the break survives; the leading space after the
      // break is kept as the toolchain's stable `&#x20;` encoding.
      expect(out).toContain('before \\\n')
      expect(out).toContain('after')
      expect(out).not.toContain('<br')
    },
  },
  {
    name: 'inline <br> with attributes stays raw HTML',
    classification: 'SUPPORTED',
    markdown: 'Text with <br data-x="1"> attr.\n',
    expected: 'Text with <br data-x="1"> attr.\n',
  },
  {
    name: 'raw HTML span + inline <br>',
    classification: 'NORMALIZED',
    markdown: 'Text with <span class="hl">inline html</span> and <br/> break.\n',
    expected: 'Text with <span class="hl">inline html</span> and \\\n&#x20;break.\n',
    check: (out) => {
      // Raw inline HTML still survives byte-for-byte; the `<br/>` next to it
      // now normalizes to a hard break instead of vanishing.
      expect(out).toContain('<span class="hl">inline html</span>')
      expect(out).toContain(' and \\\n')
      expect(out).toContain('break.')
      expect(out).not.toContain('<br')
    },
  },
  {
    name: 'HTML comments',
    classification: 'SUPPORTED',
    markdown: '<!-- hidden comment -->\n\nvisible text\n\n<!-- multi\nline\ncomment -->\n',
    expected: '<!-- hidden comment -->\n\nvisible text\n\n<!-- multi\nline\ncomment -->\n',
  },
  {
    name: 'reference-style links',
    classification: 'NORMALIZED',
    markdown: '[Alizarin][ref]\n\n[ref]: https://example.com "Reference title"\n',
    expected: '[Alizarin](https://example.com "Reference title")\n',
    check: (out) => {
      // Reference definition is resolved and inlined; URL + title survive.
      expect(out).toContain('[Alizarin](https://example.com "Reference title")')
      expect(out).not.toContain('[ref]')
      expect(out).not.toContain('[ref]:')
    },
  },
  {
    name: 'dangling reference link',
    classification: 'NORMALIZED',
    markdown: '[missing][nope] still text.\n',
    expected: '\\[missing]\\[nope] still text.\n',
    check: (out) => {
      // No definition exists, so the tokens are literal text; brackets are
      // re-escaped so they cannot become a link on the next parse.
      expect(out).toContain('missing')
      expect(out).toContain('nope')
      expect(out).toContain('still text.')
    },
  },
  {
    name: 'autolinks',
    classification: 'NORMALIZED',
    markdown: 'Visit <https://example.com> and email <mailto:hello@example.com>.\n\nBare https://example.com too.\n',
    expected: 'Visit <https://example.com> and email <mailto:hello@example.com>.\n\nBare <https://example.com> too.\n',
    check: (out) => {
      expect(out).toContain('<https://example.com>')
      expect(out).toContain('<mailto:hello@example.com>')
      // Bare URL canonicalizes to an angle-bracket autolink.
      expect(out).toContain('Bare <https://example.com>')
    },
  },
  {
    name: 'CRLF literals in editor text',
    classification: 'NORMALIZED',
    markdown: '# Title\r\n\r\nBody\r\n',
    expected: '# Title\n\nBody\n',
    check: (out) => {
      // The editor canonicalizes to LF; the Rust TextEnvelope restores CRLF
      // at the file boundary (see src-tauri/tests/file_fidelity.rs).
      expect(out).not.toContain('\r')
    },
  },
  {
    name: 'final newline absent in editor text',
    classification: 'NORMALIZED',
    markdown: '# Title\n\nNo trailing newline',
    expected: '# Title\n\nNo trailing newline\n',
    check: (out) => {
      // The editor always emits a trailing newline; the Rust TextEnvelope
      // restores the absent-final-newline state at save time.
      expect(out.endsWith('\n')).toBe(true)
    },
  },
]

describe('R5A/R5B markdown fidelity characterization', () => {
  it('keeps at least 24 independent realistic fixtures', () => {
    expect(FIDELITY_FIXTURES.length).toBeGreaterThanOrEqual(24)
  })

  it('classifies every fixture through the real production chain', async () => {
    const { editor, port } = await boot()

    for (const fixture of FIDELITY_FIXTURES) {
      const replace = port.replaceMarkdown(fixture.markdown)
      expect(replace, `${fixture.name}: replaceMarkdown should succeed`).toEqual({
        ok: true,
      })

      const out1 = md(port)

      // Real production chain: replace -> get -> replace -> get.
      port.replaceMarkdown(out1)
      const out2 = md(port)
      expect(out2, `${fixture.name}: round-trip must be stable`).toBe(out1)

      // SUPPORTED means the current editor round-trips byte-for-byte.
      if (fixture.classification === 'SUPPORTED') {
        expect(out1, `${fixture.name}: SUPPORTED must round-trip byte-for-byte`).toBe(
          fixture.markdown,
        )
      }

      if (fixture.expected !== undefined) {
        expect(out1, `${fixture.name}: serialized output must match the characterization`).toBe(
          fixture.expected,
        )
      }

      fixture.check?.(out1)
    }

    await editor.destroy()
  })
})
