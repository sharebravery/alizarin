import { invoke } from '@tauri-apps/api/core'

/** Ask Rust for a bounded raster preview from the active document's directory. */
export function readDocumentImage(sessionId: string, source: string): Promise<string | null> {
  return invoke<string | null>('read_document_image', { sessionId, source })
}
