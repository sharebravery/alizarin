// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEditor } from '@/editor/create-editor'
import { renderMarkdownToHtml } from '@/export'
import type { DocumentPort } from '@/editor/types'

const raster = 'data:image/png;base64,iVBORw0KGgo='
const otherRaster = 'data:image/gif;base64,R0lGODlh'

describe('Document image previews', () => {
  const originalDecode = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode')

  beforeEach(() => {
    Object.defineProperty(HTMLImageElement.prototype, 'decode', {
      configurable: true,
      value: async () => {},
    })
  })

  afterEach(() => {
    if (originalDecode) {
      Object.defineProperty(HTMLImageElement.prototype, 'decode', originalDecode)
    } else {
      Reflect.deleteProperty(HTMLImageElement.prototype, 'decode')
    }
  })

  it('keeps the Markdown reference and drops the old reader result after a document switch', async () => {
    const root = document.createElement('div')
    let port: DocumentPort | undefined
    const markdown = '![Local image](../images/photo.png)\n'
    const handle = createEditor(root, {
      defaultValue: markdown,
      autoFocus: false,
      onReady: (delegate) => { port = delegate },
    })
    let resolveOld!: (value: string) => void
    const previous = vi.fn(() => new Promise<string>((resolve) => { resolveOld = resolve }))
    handle.setImageReader(previous)
    await handle.editor.create()

    try {
      expect(previous).toHaveBeenCalledWith('../images/photo.png')
      handle.setImageReader(vi.fn().mockResolvedValue(otherRaster))
      await vi.waitFor(() => {
        expect(root.querySelector('img')?.getAttribute('src')).toBe(otherRaster)
      })

      resolveOld(raster)
      await Promise.resolve()
      await Promise.resolve()
      expect(root.querySelector('img')?.getAttribute('src')).toBe(otherRaster)
      expect(port?.getMarkdown()).toEqual({ ok: true, markdown })
    } finally {
      await handle.editor.destroy()
    }
  })

  it('embeds resolved and inline rasters with readable fallbacks in standalone HTML', async () => {
    const read = vi.fn(async (path: string) => path === 'missing.png' ? null : raster)
    const html = await renderMarkdownToHtml([
      '![Local image](assets/photo.png "Figure")',
      '![Parent folder](../images/photo.png)',
      '![Absolute path](/Volumes/Pictures/photo.png)',
      '![Windows absolute path](C:/Pictures/photo.png)',
      '![File URL](file:///Volumes/Pictures/photo.png)',
      '![Missing photo](missing.png)',
      '![Remote photo](https://example.com/remote.png)',
      '![Protocol-relative photo](//example.com/remote.png)',
      `![Inline image](${otherRaster})`,
    ].join('\n\n'), 'Export', read)
    const parsed = new DOMParser().parseFromString(html, 'text/html')
    expect(Array.from(parsed.images, (image) => [image.getAttribute('src'), image.alt])).toEqual([
      [raster, 'Local image'],
      [raster, 'Parent folder'],
      [raster, 'Absolute path'],
      [raster, 'Windows absolute path'],
      [raster, 'File URL'],
      [otherRaster, 'Inline image'],
    ])
    expect(parsed.images[0].title).toBe('Figure')
    expect(parsed.body.textContent).toContain('Missing photo (image unavailable)')
    expect(parsed.body.textContent).toContain('Remote photo (image unavailable)')
    expect(parsed.body.textContent).toContain('Protocol-relative photo (image unavailable)')
    expect(read.mock.calls).toEqual([
      ['assets/photo.png'],
      ['../images/photo.png'],
      ['/Volumes/Pictures/photo.png'],
      ['C:/Pictures/photo.png'],
      ['file:///Volumes/Pictures/photo.png'],
      ['missing.png'],
    ])
    expect(html).not.toContain('assets/photo.png')
  })
})
