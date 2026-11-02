/**
 * Alizarin - Ephemeral HTML Export Generator (R8D1)
 *
 * Implements logical Markdown -> existing parser/schema -> neutral ephemeral output -> controlled HTML.
 *
 * Invariants (R8_ARCHITECTURE_RECONCILIATION §R8D, R8_IMPLEMENTATION_PLAN §R8D1):
 * - Ephemeral rendering: does not mutate source Markdown, FileSession, active identity,
 *   or dirty state.
 * - Neutral typography: self-contained readable CSS without app theme inheritance.
 * - No custom CSS presets or DOCX.
 */

import { schemaCtx, editorViewCtx } from '@milkdown/kit/core'
import { DOMSerializer } from '@milkdown/kit/prose/model'
import { createEditor } from '@/editor'

function escapeHtml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

/**
 * Wraps body HTML in a self-contained, valid HTML5 document with neutral, readable typography.
 */
export function buildNeutralHtmlDocument(bodyHtml: string, title = 'Document'): string {
  const safeTitle = escapeHtml(title)

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle}</title>
  <style>
    /* Neutral typography for standalone viewing and printing */
    :root {
      color-scheme: light;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 16px;
      line-height: 1.6;
      color: #111827;
      background-color: #ffffff;
      max-width: 48rem;
      margin: 2rem auto;
      padding: 0 1.5rem;
      word-wrap: break-word;
    }
    h1, h2, h3, h4, h5, h6 {
      margin-top: 1.5em;
      margin-bottom: 0.5em;
      font-weight: 600;
      line-height: 1.25;
      color: #111827;
    }
    h1 { font-size: 2em; border-bottom: 1px solid #e5e7eb; padding-bottom: 0.3em; }
    h2 { font-size: 1.5em; border-bottom: 1px solid #e5e7eb; padding-bottom: 0.3em; }
    h3 { font-size: 1.25em; }
    h4 { font-size: 1em; }
    p { margin-top: 0; margin-bottom: 1em; }
    a { color: #2563eb; text-decoration: underline; text-underline-offset: 2px; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.875em;
      background-color: #f3f4f6;
      padding: 0.2em 0.4em;
      border-radius: 4px;
    }
    pre {
      background-color: #f3f4f6;
      padding: 1rem;
      border-radius: 6px;
      overflow-x: auto;
      margin-bottom: 1em;
    }
    pre code {
      background: none;
      padding: 0;
      border-radius: 0;
    }
    blockquote {
      margin: 1em 0;
      padding: 0 1em;
      color: #4b5563;
      border-left: 0.25em solid #d1d5db;
    }
    table {
      border-collapse: collapse;
      width: 100%;
      margin: 1em 0;
    }
    th, td {
      border: 1px solid #e5e7eb;
      padding: 0.5rem 0.75rem;
      text-align: left;
    }
    th {
      background-color: #f9fafb;
      font-weight: 600;
    }
    ul, ol {
      padding-left: 2em;
      margin-top: 0;
      margin-bottom: 1em;
    }
    li { margin-bottom: 0.25em; }
    img {
      max-width: 100%;
      height: auto;
      border-radius: 4px;
    }
    hr {
      border: 0;
      border-top: 1px solid #e5e7eb;
      margin: 2em 0;
    }
    @media print {
      body {
        max-width: 100%;
        margin: 0;
        padding: 0;
      }
      h1, h2, h3, h4, pre, table, blockquote {
        page-break-inside: avoid;
      }
    }
  </style>
</head>
<body>
${bodyHtml}
</body>
</html>`
}

/**
 * Render Markdown content to a standalone HTML document using the existing Milkdown/ProseMirror schema.
 */
export async function renderMarkdownToHtml(markdown: string, title?: string): Promise<string> {
  const root = document.createElement('div')
  const handle = createEditor(root, {
    defaultValue: markdown,
    editable: false,
    autoFocus: false,
  })

  await handle.editor.create()

  try {
    const bodyHtml = handle.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const schema = ctx.get(schemaCtx)
      const serializer = DOMSerializer.fromSchema(schema)
      const fragment = serializer.serializeFragment(view.state.doc.content)
      const container = document.createElement('div')
      container.appendChild(fragment)
      return container.innerHTML
    })

    return buildNeutralHtmlDocument(bodyHtml, title)
  } finally {
    try {
      await handle.editor.destroy()
    } catch {
      /* ignore cleanup race */
    }
  }
}
