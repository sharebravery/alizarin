import { invoke } from '@tauri-apps/api/core'
import type { GlobalOpenResult } from './windows'

/**
 * Renderer-facing Recent file DTO (R8_ARCHITECTURE.md §8).
 * Contains ONLY opaque id + display name. Absolute paths NEVER cross to renderer.
 */
export interface RecentFileDto {
  id: string
  displayName: string
}

/**
 * Retrieve the application-wide list of recent files (newest first, max 10).
 */
export function listRecent(): Promise<RecentFileDto[]> {
  return invoke<RecentFileDto[]>('list_recent')
}

/**
 * Open a recent file by its opaque id through the Rust global file router.
 * If the target is missing/stale, fails with typed unavailable error and cleans metadata.
 */
export function openRecent(id: string): Promise<GlobalOpenResult> {
  return invoke<GlobalOpenResult>('open_recent', { id })
}

/**
 * Clear all recent files history metadata.
 */
export function clearRecent(): Promise<void> {
  return invoke<void>('clear_recent')
}
