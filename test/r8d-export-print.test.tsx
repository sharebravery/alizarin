// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  buildNeutralHtmlDocument,
  renderMarkdownToHtml,
  triggerSystemPrint,
  PRINT_SURFACE_ID,
} from '@/export'

describe('R8D1 — HTML export', () => {
  it('buildNeutralHtmlDocument creates valid standalone HTML5 with neutral styling', () => {
    const doc = buildNeutralHtmlDocument('<h1>Hello</h1><p>World</p>', 'My Document <>&"')
    expect(doc).toContain('<!DOCTYPE html>')
    expect(doc).toContain('<html lang="en">')
    expect(doc).toContain('<title>My Document &lt;&gt;&amp;&quot;</title>')
    expect(doc).toContain('<h1>Hello</h1><p>World</p>')
    expect(doc).toContain('font-family: -apple-system')
    expect(doc).toContain('@media print')
    // Must NOT contain app-specific theme references
    expect(doc).not.toContain('data-theme')
    expect(doc).not.toContain('alizarin-shell')
  })

  it('renderMarkdownToHtml converts representative Markdown constructs using Milkdown schema', async () => {
    const markdown = `# Title

A paragraph with **bold** and *italic* text.

- Item 1
- Item 2

\`\`\`typescript
const x: number = 42
\`\`\`

> A blockquote

| Head A | Head B |
| --- | --- |
| Val 1 | Val 2 |
`

    const html = await renderMarkdownToHtml(markdown, 'Sample Title')

    expect(html).toContain('<!DOCTYPE html>')
    expect(html).toContain('<title>Sample Title</title>')
    expect(html).toContain('Title')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('Item 1')
    expect(html).toContain('Item 2')
    expect(html).toContain('const x: number = 42')
    expect(html).toContain('A blockquote')
    expect(html).toContain('Val 1')
    expect(html).toContain('Val 2')
  })
})

describe('R8D2 — Print + PDF', () => {
  let surface: HTMLDivElement

  beforeEach(() => {
    surface = document.createElement('div')
    surface.id = PRINT_SURFACE_ID
    document.body.append(surface)
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('triggerSystemPrint populates surface, invokes window.print, and cleans up ephemerally', async () => {
    let surfaceHtmlDuringPrint = ''
    const printSpy = vi.fn(() => {
      const surface = document.getElementById(PRINT_SURFACE_ID)
      surfaceHtmlDuringPrint = surface?.innerHTML ?? ''
    })
    vi.spyOn(window, 'print').mockImplementation(printSpy)

    await triggerSystemPrint('# Printed Title\n\nPrinted Body', surface)

    expect(printSpy).toHaveBeenCalledTimes(1)
    expect(surfaceHtmlDuringPrint).toContain('Printed Title')
    expect(surfaceHtmlDuringPrint).toContain('Printed Body')

    // macOS dispatch can return while the native dialog still needs the page.
    expect(surface.textContent).toContain('Printed Title')
    window.dispatchEvent(new Event('afterprint'))
    expect(surface.innerHTML).toBe('')
  })

  it('propagates a rejected native print request and clears the failed output', async () => {
    vi.spyOn(window, 'print').mockRejectedValue(new Error('native print rejected'))

    await expect(triggerSystemPrint('# Printed Title', surface)).rejects.toThrow('native print rejected')
    expect(surface.innerHTML).toBe('')
  })
})
