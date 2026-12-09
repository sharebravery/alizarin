import { invoke } from '@tauri-apps/api/core'

/**
 * Typed wrapper for the R6.5B1 materialize_untitled command (`src-tauri/src/commands.rs`,
 * core in `src-tauri/src/materialize.rs`).
 *
 * The renderer sends logical Markdown and, for a validated image import, its one-shot token.
 * Caller identity is derived from the invoking WebviewWindow; the default workspace
 * directory, filename allocation (Untitled.md, Untitled 2.md, ...), TextEnvelope,
 * baseline, and epoch increment are derived entirely in Rust.
 */

/** Typed Materialize Untitled result. */
export type MaterializeUntitledResult =
  | { kind: 'materialized'; sessionId: string; displayPath: string }
  | { kind: 'superseded' }

/**
 * Stable semantic Materialize Untitled errors, mirroring the Rust
 * `MaterializeUntitledError` enum.
 */
export type MaterializeUntitledError =
  | { kind: 'read-failed'; message: string }
  | { kind: 'write-failed'; message: string }
  | { kind: 'recovery-error'; message: string }

/**
 * Materialize the Untitled document's `markdown` into the default workspace.
 */
export function materializeUntitled(
  markdown: string,
  imageImportToken: string | undefined = undefined,
): Promise<MaterializeUntitledResult> {
  const args = imageImportToken ? { markdown, imageImportToken } : { markdown }
  return invoke<MaterializeUntitledResult>('materialize_untitled', args)
}
