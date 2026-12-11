import { currentUiLanguage } from '@/lib/locale'
import type { Node } from '@milkdown/kit/prose/model'
import { Plugin } from '@milkdown/kit/prose/state'
import type { NodeView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { captureVisualScrollAnchor } from './sidebar-scroll-anchor'

export type ReadLocalImage = (source: string) => Promise<string | null>

const INLINE_RASTER = /^data:image\/(?:png|apng|jpe?g|gif|webp|bmp|x-icon|vnd\.microsoft\.icon|avif)(?:;base64)?,/i
const MAX_INLINE_LENGTH = 12 * 1024 * 1024
const URL_SCHEME = /^[a-z][a-z\d+.-]*:/i
const LOCAL_FILE_REFERENCE = /^(?:file:\/\/|[a-z]:[\\/])/i

export function unavailableImageLabel(alt: string, language = currentUiLanguage()): string {
  if (language === 'zh-CN') return alt ? `${alt}（图片不可用）` : '图片不可用'
  return alt ? `${alt} (image unavailable)` : 'Image unavailable'
}

/** Build an image exclusively from a raster data URL or a session-scoped read. */
export async function createRasterImage(
  source: string,
  alt: string,
  title: string,
  readLocalImage?: ReadLocalImage,
): Promise<HTMLImageElement | null> {
  let dataUrl: string | null = null
  if (INLINE_RASTER.test(source)) {
    dataUrl = source
  } else if (
    readLocalImage && source && !source.startsWith('//')
    && (!URL_SCHEME.test(source) || LOCAL_FILE_REFERENCE.test(source))
  ) {
    dataUrl = await readLocalImage(source).catch(() => null)
  }
  if (!dataUrl || dataUrl.length > MAX_INLINE_LENGTH || !INLINE_RASTER.test(dataUrl)) return null

  const image = document.createElement('img')
  image.alt = alt
  if (title) image.title = title
  image.src = dataUrl
  try {
    await image.decode()
    return image
  } catch {
    return null
  }
}

export function createImagePreviews(getScrollContainer?: () => HTMLElement | null) {
  let readLocalImage: ReadLocalImage | undefined
  let suspended = false
  const refreshPreviews = new Set<(reset?: boolean) => void>()

  const plugin = $prose(() => new Plugin({
    props: {
      nodeViews: {
        image: (initialNode, view): NodeView => {
          let node = initialNode
          let request = 0
          let displayed: { image: HTMLImageElement; source: string; reader: ReadLocalImage | undefined } | null = null
          const dom = document.createElement('span')
          dom.className = 'alizarin-image-preview'
          dom.contentEditable = 'false'
          dom.textContent = node.attrs.alt

          const refresh = (reset = false) => {
            const attempt = ++request
            const { src, alt, title } = node.attrs
            const inline = INLINE_RASTER.test(src)
            if (reset) {
              displayed = null
              dom.textContent = alt
            }
            if (suspended && !inline) return
            const reader = inline ? undefined : readLocalImage
            if (displayed && displayed.source === src && displayed.reader === reader && displayed.image.parentNode === dom) {
              displayed.image.alt = alt
              displayed.image.title = title ?? ''
              return
            }

            if (displayed?.image.naturalWidth && displayed.image.naturalHeight) {
              const placeholder = document.createElement('span')
              placeholder.className = 'alizarin-image-loading'
              placeholder.style.width = `${displayed.image.naturalWidth}px`
              placeholder.style.aspectRatio = `${displayed.image.naturalWidth} / ${displayed.image.naturalHeight}`
              placeholder.setAttribute('aria-hidden', 'true')
              dom.replaceChildren(placeholder)
            } else {
              dom.textContent = alt
            }
            void createRasterImage(src, alt, title, reader).then((image) => {
              if (request !== attempt) return
              const scroll = getScrollContainer?.()
              const restore = scroll && scroll.scrollTop > 0 && dom.isConnected &&
                dom.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().top
                ? captureVisualScrollAnchor(view, scroll) : undefined
              if (image) {
                if (image.naturalWidth && image.naturalHeight) {
                  image.width = image.naturalWidth
                  image.height = image.naturalHeight
                }
                displayed = { image, source: src, reader }
                dom.replaceChildren(image)
              } else {
                displayed = null
                const fallback = document.createElement('span')
                fallback.className = 'alizarin-image-unavailable'
                for (const language of ['en', 'zh-CN'] as const) {
                  const label = document.createElement('span')
                  label.lang = language
                  label.textContent = unavailableImageLabel(alt, language)
                  fallback.append(label)
                }
                dom.replaceChildren(fallback)
              }
              restore?.()
            })
          }

          refreshPreviews.add(refresh)
          refresh()
          return {
            dom,
            update(next: Node) {
              if (next.type !== node.type) return false
              const changed = !next.sameMarkup(node)
              node = next
              if (changed) refresh()
              return true
            },
            ignoreMutation: () => true,
            destroy() {
              request++
              refreshPreviews.delete(refresh)
            },
          }
        },
      },
    },
  }))

  return {
    plugin,
    reset() {
      for (const refresh of refreshPreviews) refresh(true)
    },
    setReader(reader: ReadLocalImage | undefined, pause = false) {
      if (reader === readLocalImage && pause === suspended) return
      readLocalImage = reader
      suspended = pause
      for (const refresh of refreshPreviews) refresh()
    },
  }
}
