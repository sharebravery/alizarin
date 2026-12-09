import { renderMarkdownFragment } from './fragment'
import type { ReadLocalImage } from '@/editor/image-preview'

export const PRINT_SURFACE_ID = 'alizarin-print-surface'

/** Keep the output available until the system print flow takes its snapshot. */
export async function triggerSystemPrint(
  markdown: string,
  surface: HTMLElement,
  readLocalImage?: ReadLocalImage,
): Promise<void> {
  const sheet = document.createElement('div')
  sheet.className = 'alizarin-output'
  sheet.append(await renderMarkdownFragment(markdown, readLocalImage))
  surface.replaceChildren(sheet)

  const cleanup = () => {
    sheet.remove()
    window.removeEventListener('afterprint', cleanup)
  }
  window.addEventListener('afterprint', cleanup, { once: true })

  try {
    // Tauri replaces window.print on macOS with an IPC Promise. Its
    // resolution acknowledges dispatch, while afterprint owns cleanup.
    await window.print()
  } catch (error) {
    cleanup()
    throw error
  }
}
