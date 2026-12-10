import { currentUiLanguage } from '@/lib/locale'
import type { Node } from '@milkdown/kit/prose/model'
import { Plugin } from '@milkdown/kit/prose/state'
import type { NodeView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'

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

export function createImagePreviews() {
  let readLocalImage: ReadLocalImage | undefined
  const refreshPreviews = new Set<() => void>()

  const plugin = $prose(() => new Plugin({
    props: {
      nodeViews: {
        image: (initialNode): NodeView => {
          let node = initialNode
          let request = 0
          const dom = document.createElement('span')
          dom.className = 'alizarin-image-preview'
          dom.contentEditable = 'false'

          const refresh = () => {
            const attempt = ++request
            const { src, alt, title } = node.attrs
            dom.textContent = alt
            void createRasterImage(src, alt, title, readLocalImage).then((image) => {
              if (request !== attempt) return
              if (image) {
                dom.replaceChildren(image)
              } else {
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
    setReader(reader: ReadLocalImage | undefined) {
      if (reader === readLocalImage) return
      readLocalImage = reader
      for (const refresh of refreshPreviews) refresh()
    },
  }
}
