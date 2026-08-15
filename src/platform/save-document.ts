import { invoke } from '@tauri-apps/api/core'

/**
 * Typed wrapper for the R4B Normal Save command (`src-tauri/src/commands.rs`,
 * core in `src-tauri/src/save.rs`).
 *
 * The renderer sends ONLY the Rust-issued `sessionId` and logical Markdown.
 * The writable path and conflict baseline are resolved entirely in Rust from
 * the caller's active `FileSession`; this wrapper structurally cannot pass a
 * path or baseline (FILE_SAFETY.md §9).
 *
 * Resolves with `{ kind: 'saved' }` or `{ kind: 'conflict' }`, or rejects
 * with a stable semantic {@link SaveDocumentError}. `message` fields are
 * Rust/OS diagnostics and must never be rendered as user-facing copy.
 */

/** Typed Normal Save result. */
export type SaveDocumentResult = { kind: 'saved' } | { kind: 'conflict' }

/**
 * Stable semantic Normal Save errors, mirroring the Rust
 * `SaveDocumentError` enum (`kind` values only).
 */
export type SaveDocumentError =
  | { kind: 'invalid-session'; sessionId: string }
  | { kind: 'read-failed'; message: string }
  | { kind: 'write-failed'; message: string }
  | { kind: 'recovery-error'; message: string }

/**
 * Save the active document's `markdown` under `sessionId`.
 *
 * `sessionId` must be the id Rust issued for this window's active session;
 * the caller identity comes from the invoking `WebviewWindow`, so another
 * window's session id resolves to `invalid-session`.
 */
export function saveDocument(
  sessionId: string,
  markdown: string,
): Promise<SaveDocumentResult> {
  return invoke<SaveDocumentResult>('save_document', { sessionId, markdown })
}
