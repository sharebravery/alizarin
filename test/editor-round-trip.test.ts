// @vitest-environment jsdom
//
// Semantic round-trip smoke corpus (IMPLEMENTATION_PLAN.md §4.5).
//
// Each fixture exercises the real production path:
//
//   Markdown -> Milkdown Kit replaceMarkdown -> DocumentPort.getMarkdown()
//            -> semantic-equivalence assertion
//
// R3.5B does NOT require byte-for-byte preservation (that is R5). Milkdown
// performs only meaning-preserving canonicalizations here (bullet marker `-` ->
// `*`, table separator `---` -> `-`, horizontal rule `---` -> `***`, trailing
// newline). So equivalence is asserted two ways:
//
// 1. Stability: feeding the serialized output back through the editor yields the
//    same output (the canonical form is a fixed point) -> no information drifts
//    across repeated round-trips.
// 2. Content survival: the human-meaningful tokens of each construct are present
//    in the serialized output (so stability can't mask a lost token).
//
// Frontmatter / raw HTML / BOM / CRLF fidelity classification is explicitly R5.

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
