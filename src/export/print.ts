/**
 * Alizarin - System Print and Print-to-PDF Surface (R8D2)
 *
 * Implements neutral print-only surface, system Print and system print-to-PDF.
 * Uses standard `window.print()` without bundling an extra browser/PDF engine.
 *
 * Invariants (R8_IMPLEMENTATION_PLAN §R8D2, R8_ARCHITECTURE_RECONCILIATION §R8D):
 * - Ephemeral presentation: does not mutate source Markdown, FileSession,
 *   active identity, or dirty state.
 * - Neutral output: standard typography via @media print stylesheet without app theme.
 */

import { schemaCtx, editorViewCtx } from '@milkdown/kit/core'
import { DOMSerializer } from '@milkdown/kit/prose/model'
import { createEditor } from '@/editor'

export const PRINT_SURFACE_ID = 'alizarin-print-surface'

/**
 * Generate neutral HTML fragment from markdown using the production Milkdown schema.
 */
export async function generatePrintSurfaceHtml(markdown: string): Promise<string> {
  const root = document.createElement('div')
  const handle = createEditor(root, {
    defaultValue: markdown,
    editable: false,
    autoFocus: false,
  })

  await handle.editor.create()

  try {
    return handle.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const schema = ctx.get(schemaCtx)
      const serializer = DOMSerializer.fromSchema(schema)
      const fragment = serializer.serializeFragment(view.state.doc.content)
      const container = document.createElement('div')
      container.appendChild(fragment)
      return container.innerHTML
    })
  } finally {
    try {
      await handle.editor.destroy()
    } catch {
      /* ignore cleanup */
    }
  }
}

/**
 * Trigger system print / print-to-PDF flow.
 * Populates the dedicated neutral print surface, invokes `window.print()`,
 * and clears the print surface after the system print dialog completes.
 */
export async function triggerSystemPrint(markdown: string): Promise<void> {
  const html = await generatePrintSurfaceHtml(markdown)

  let surface = document.getElementById(PRINT_SURFACE_ID)
  if (!surface) {
    surface = document.createElement('div')
    surface.id = PRINT_SURFACE_ID
    surface.setAttribute('aria-hidden', 'true')
    document.body.appendChild(surface)
  }

  surface.innerHTML = html

  const cleanup = () => {
    if (surface) {
      surface.innerHTML = ''
    }
    window.removeEventListener('afterprint', cleanup)
  }
  window.addEventListener('afterprint', cleanup, { once: true })

  try {
    if (typeof window.print === 'function') {
      window.print()
    }
  } catch (err) {
    cleanup()
    throw err
  } finally {
    const isTest =
      typeof (globalThis as { process?: { env?: { NODE_ENV?: string } } }).process !== 'undefined' &&
      (globalThis as { process?: { env?: { NODE_ENV?: string } } }).process?.env?.NODE_ENV === 'test'
    if (isTest) {
      cleanup()
    }
  }
}
