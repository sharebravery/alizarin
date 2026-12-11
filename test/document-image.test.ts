// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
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

  it('keeps selection for an image-only clipboard blob and preserves the rest of mixed HTML', async () => {
    let port: DocumentPort | undefined
    const onDiscardTransientImage = vi.fn()
    const { editor } = createEditor(document.createElement('div'), {
      defaultValue: 'Keep this text',
      autoFocus: false,
      onReady: (delegate) => { port = delegate },
      onDiscardTransientImage,
    })
    await editor.create()

    try {
      const view = editor.action((ctx) => ctx.get(editorViewCtx))
      const event = new Event('paste') as ClipboardEvent
      const transientImage = '<img src="blob:tauri://localhost/clipboard" alt="Transient">'
      const selection = TextSelection.create(view.state.doc, 1, 5)
      for (const clipboardContent of [transientImage, `<br>${transientImage}`, `\u200b ${transientImage}`]) {
        view.dispatch(view.state.tr.setSelection(selection))
        expect(view.pasteHTML(`<p>${clipboardContent}</p>`, event)).toBe(true)
        expect(view.state.selection.eq(selection)).toBe(true)
        expect(port?.getMarkdown()).toEqual({ ok: true, markdown: 'Keep this text\n' })
      }

      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)))
      expect(view.pasteHTML(
        `<p>. <strong>Mixed text</strong>${transientImage}<img src="assets/keep.png" alt="Keep" title="Figure"></p>`, event,
      )).toBe(true)
      expect(port?.getMarkdown()).toEqual({
        ok: true,
        markdown: 'Keep this text. **Mixed text**![Keep](assets/keep.png "Figure")\n',
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.atEnd(view.state.doc)))
      expect(view.pasteHTML(
        `<p><br>${transientImage}<img src="assets/other.png" alt="Other"></p>`, event,
      )).toBe(true)
      expect(view.state.doc.lastChild?.lastChild?.attrs.src).toBe('assets/other.png')
      expect(view.state.doc.lastChild?.childBefore(view.state.doc.lastChild.content.size - 1).node?.type.name).toBe('hardbreak')
      expect(port?.getMarkdown()).toMatchObject({ ok: true, markdown: expect.not.stringContaining('blob:') })
      expect(onDiscardTransientImage).toHaveBeenCalledTimes(5)
    } finally {
      await editor.destroy()
    }
  })

  it('holds rendered images still while Save As pauses and resumes local reads', async () => {
    const root = document.createElement('div')
    const handle = createEditor(root, {
      defaultValue: '![Photo](photo.png)\n',
      autoFocus: false,
    })
    const read = vi.fn().mockResolvedValue(raster)
    handle.setImageReader(read)
    await handle.editor.create()

    try {
      const image = await vi.waitFor(() => {
        const rendered = root.querySelector('img')
        expect(rendered).not.toBeNull()
        return rendered
      })

      handle.setImageReader(read, true)
      expect(root.querySelector('img')).toBe(image)
      handle.setImageReader(read, false)
      expect(root.querySelector('img')).toBe(image)
      expect(read).toHaveBeenCalledTimes(1)
    } finally {
      await handle.editor.destroy()
    }
  })

  it('clears pixels from the old document before a replacement can reuse its relative image node', async () => {
    const root = document.createElement('div')
    let port: DocumentPort | undefined
    const handle = createEditor(root, {
      defaultValue: '# Draft\n\n![Photo](photo.png)\n',
      autoFocus: false,
      onReady: (ready) => { port = ready },
    })
    const firstReader = vi.fn().mockResolvedValue(raster)
    handle.setImageReader(firstReader)
    await handle.editor.create()

    try {
      await vi.waitFor(() => expect(root.querySelector('.alizarin-image-preview img')).not.toBeNull())
      handle.setImageReader(firstReader, true)
      expect(port?.replaceMarkdown('# Another draft\n\n![Photo](photo.png)\n')).toEqual({ ok: true })
      expect(root.querySelector('.alizarin-image-preview img')).toBeNull()

      const nextReader = vi.fn().mockResolvedValue(otherRaster)
      handle.setImageReader(nextReader, true)
      expect(root.querySelector('.alizarin-image-preview img')).toBeNull()
      handle.setImageReader(nextReader, false)
      await vi.waitFor(() => expect(root.querySelector('.alizarin-image-preview img')?.getAttribute('src')).toBe(otherRaster))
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
