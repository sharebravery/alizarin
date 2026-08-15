import { invoke } from '@tauri-apps/api/core'

/**
 * Typed wrapper for the R4C New identity command (`clear_active`,
 * `src-tauri/src/commands.rs`, core in `src-tauri/src/new.rs`).
 *
 * New is the Rust `clearActive` core from DOCUMENT_LIFECYCLE.md §10: it
 * clears the caller window's active `FileSession` + path owner, makes the
 * window Untitled and advances the identity epoch (including Untitled →
 * Untitled New). The renderer replaces the editor content; Rust never
 * receives or stores Markdown here, so this wrapper structurally cannot
 * persist editor text.
 */

/** Typed outcome of `clearActive()`: the window is now Untitled. */
export type ClearActiveResult = { kind: 'cleared' }

/** Stable semantic errors of the New core. */
export type ClearActiveError = { kind: 'recovery-error'; message: string }

/**
 * Clear the caller's active identity, making the window Untitled and
 * advancing its epoch. Takes no arguments and no Markdown.
 */
export function clearActive(): Promise<ClearActiveResult> {
  return invoke<ClearActiveResult>('clear_active')
}
