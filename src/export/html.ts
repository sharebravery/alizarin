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

import neutralCss from './neutral.css?raw'
import { renderMarkdownFragment } from './fragment'
import type { ReadLocalImage } from '@/editor/image-preview'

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
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'">
  <title>${safeTitle}</title>
  <style>
${neutralCss}  </style>
</head>
<body class="alizarin-output">
${bodyHtml}
</body>
</html>`
}

/**
 * Render Markdown content to a standalone HTML document using the existing Milkdown/ProseMirror schema.
 */
export async function renderMarkdownToHtml(
  markdown: string,
  title?: string,
  readLocalImage?: ReadLocalImage,
): Promise<string> {
  const container = document.createElement('div')
  container.append(await renderMarkdownFragment(markdown, readLocalImage))
  return buildNeutralHtmlDocument(container.innerHTML, title)
}
