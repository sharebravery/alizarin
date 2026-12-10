import type { ImageInput } from '@/platform/image-import'

export interface InsertionPoint {
  x: number
  y: number
}

export interface ImageAnchor {
  current(): boolean
  insert(sources: readonly string[]): boolean
  release?(): void
}

export interface ImageInsertionRange {
  from: number
  to: number
}

/**
 * A change outside the selected contents can be mapped. A change through the
 * caret, or inside a selection the paste would replace, invalidates the target.
 */
export function imageRangeTouched(range: ImageInsertionRange, from: number, to: number): boolean {
  return from < range.to && to > range.from
}

const MAX_IMAGES = 4
const MAX_BYTES = 8 * 1024 * 1024

export async function readClipboardImages(files: readonly File[]): Promise<ImageInput> {
  if (!files.length || files.length > MAX_IMAGES || files.reduce((total, file) => total + file.size, 0) > MAX_BYTES) {
    throw 'invalid-image'
  }

  const encoded = await Promise.all(files.map(async (file) => {
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64()
    // WKWebView releases preceding Uint8Array.toBase64 support use the web's
    // base64 primitive in chunks to avoid passing an image's bytes as arguments.
    let binary = ''
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
    }
    return btoa(binary)
  }))

  return { kind: 'clipboard', encoded }
}
