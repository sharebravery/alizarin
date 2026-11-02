// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  buildNeutralHtmlDocument,
  renderMarkdownToHtml,
  generatePrintSurfaceHtml,
  triggerSystemPrint,
  PRINT_SURFACE_ID,
} from '@/export'
import { platform } from '@/platform'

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
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('generatePrintSurfaceHtml generates neutral fragment', async () => {
    const fragment = await generatePrintSurfaceHtml('# Printable Section\n\nContent to print.')
    expect(fragment).toContain('Printable Section')
    expect(fragment).toContain('Content to print.')
    expect(fragment).not.toContain('<!DOCTYPE html>')
  })

  it('triggerSystemPrint populates surface, invokes window.print, and cleans up ephemerally', async () => {
    let surfaceHtmlDuringPrint = ''
    const printSpy = vi.fn(() => {
      const surface = document.getElementById(PRINT_SURFACE_ID)
      surfaceHtmlDuringPrint = surface?.innerHTML ?? ''
    })
    window.print = printSpy

    await triggerSystemPrint('# Printed Title\n\nPrinted Body')

    expect(printSpy).toHaveBeenCalledTimes(1)
    expect(surfaceHtmlDuringPrint).toContain('Printed Title')
    expect(surfaceHtmlDuringPrint).toContain('Printed Body')

    // Ephemeral cleanup: after print, surface should be empty
    const surfaceAfter = document.getElementById(PRINT_SURFACE_ID)
    expect(surfaceAfter?.innerHTML).toBe('')
  })
})
