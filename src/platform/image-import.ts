import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export type ImageInput =
  | { kind: 'clipboard'; encoded: string[] }
  | { kind: 'native-drop'; token: string }

export type ImageImportOutcome = 'inserted' | 'invalid-image' | 'write-failed' | 'superseded'

interface RasterDrop {
  token: string
  x: number
  y: number
}

export function onRasterDrop(handler: (drop: RasterDrop) => void): Promise<() => void> {
  return listen<RasterDrop>('editor-raster-drop', ({ payload }) => handler(payload))
}

export function validate(input: ImageInput, sessionId: string | null): Promise<{ token: string; previews: string[] }> {
  return invoke('validate_image_import', { input, sessionId })
}

export function discard(token: string): Promise<void> {
  return invoke('discard_image_import', { token })
}

export function publish(token: string, sessionId: string): Promise<string[]> {
  return invoke('publish_image_import', { token, sessionId })
}
