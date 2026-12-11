import { invoke } from '@tauri-apps/api/core'
import type { ImageLinkEdit } from '@/editor/types'

/**
 * Typed wrappers for the R4D2 Save As commands (`src-tauri/src/commands.rs`,
 * core in `src-tauri/src/save_as.rs`).
 *
 * The native Save dialog runs entirely on the Rust side and is parented to
 * the invoking `WebviewWindow`; these wrappers cannot and do not pass a path
 * (DOCUMENT_LIFECYCLE.md §9). `saveAsDocument(markdown)` resolves to
 * `written` (with the Rust-issued `opId` the renderer commits), a Normal
 * Save-style `saved-current` / `conflict` when the selected target is the
 * active path, `already-open` / `busy`, or `canceled` - which changes
 * nothing. `commitSaveAs(opId)` finishes the identity transition and returns
 * the new Rust-issued `sessionId`; `abortSaveAs(opId)` drops the caller's
 * own reservation and is idempotent.
 *
 * The renderer sends ONLY logical Markdown; no writable path or baseline is
 * ever exposed to it (ARCHITECTURE.md §4, FILE_SAFETY.md §9).
 */

/** Typed outcome of `saveAsDocument()`. */
export type SaveAsDocumentResult =
  | { kind: 'canceled' }
  | { kind: 'saved-current' }
  | { kind: 'conflict' }
  | {
      kind: 'written'
      opId: string
      displayPath: string
      imageBaseChanged?: true
      rewrittenMarkdown?: string
      imageEdits?: ImageLinkEdit[]
    }
  | {
      kind: 'already-open'
      window: string
      displayPath: string
    }
  | {
      kind: 'busy'
      displayPath: string
    }

/**
 * Stable semantic Save As errors, mirroring the Rust `SaveAsDocumentError`
 * enum (`kind` values only). `superseded` surfaces when the op no longer
 * matches the caller's current epoch/phase/existence (DOCUMENT_LIFECYCLE.md
 * §7); unlike Open, the R4D1 core does not fabricate an op id, so no `opId`
 * field exists here.
 */
export type SaveAsDocumentError =
  | { kind: 'superseded' }
  | { kind: 'read-failed'; message: string }
  | { kind: 'write-failed'; message: string }
  | { kind: 'recovery-error'; message: string }

/** Typed outcome of `commitSaveAs()`. */
export type SaveAsCommitResult =
  | {
      kind: 'committed'
      sessionId: string
      displayPath: string
    }
  | {
      kind: 'already-open'
      window: string
      displayPath: string
    }

/** Stable semantic commit errors. */
export type SaveAsCommitError =
  | { kind: 'superseded' }
  | { kind: 'recovery-error'; message: string }

/** Typed outcome of `abortSaveAs()`; always `aborted`, even when idempotent. */
export type AbortSaveAsResult = { kind: 'aborted' }

/** Stable semantic abort errors. */
export type AbortSaveAsError =
  | { kind: 'superseded' }
  | { kind: 'recovery-error'; message: string }

/**
 * Save As through the native Save dialog. Takes ONLY the logical Markdown:
 * the writable target is resolved by the privileged Rust side, so a canceled
 * dialog changes nothing and `canceled` normally produces no feedback.
 */
export function saveAsDocument(
  markdown: string,
): Promise<SaveAsDocumentResult> {
  return invoke<SaveAsDocumentResult>('save_as_document', { markdown })
}

/**
 * Commit a Written Save As for `opId`, attaching the new session and
 * advancing the window epoch. `sessionId` in the result is the Rust-issued
 * id future Normal Saves must use.
 */
export function commitSaveAs(opId: string): Promise<SaveAsCommitResult> {
  return invoke<SaveAsCommitResult>('commit_save_as', { opId })
}

/**
 * Abort the caller's own pending Save As op. Idempotent; a foreign op is
 * never removed - an internal caller mismatch surfaces as `superseded`.
 */
export function abortSaveAs(opId: string): Promise<AbortSaveAsResult> {
  return invoke<AbortSaveAsResult>('abort_save_as', { opId })
}
