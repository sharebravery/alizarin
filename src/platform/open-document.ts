import { invoke } from '@tauri-apps/api/core'

/**
 * Typed wrappers for the R4C Open identity commands
 * (`src-tauri/src/commands.rs`, core in `src-tauri/src/open.rs`).
 *
 * The native Open dialog runs entirely on the Rust side; these wrappers
 * cannot and do not pass a path (DOCUMENT_LIFECYCLE.md §8). `openDocument()`
 * resolves to `prepared` (with the Rust-issued `opId`, prepared Markdown and
 * a display-only file name), `already-open` (with the owner window label the
 * renderer can focus), `busy`, or `canceled`. `commitOpen(opId)` finishes the
 * identity transition and returns the new Rust-issued `sessionId`;
 * `abortOpen(opId)` drops the caller's own reservation and is idempotent.
 *
 * No writable path or baseline is ever exposed to the renderer
 * (ARCHITECTURE.md §4, FILE_SAFETY.md §9).
 */

/** Typed outcome of `openDocument()`. */
export type OpenDocumentResult =
  | {
      kind: 'prepared'
      opId: string
      markdown: string
      displayPath: string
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
  | { kind: 'canceled' }

export type PrepareDocumentReloadResult =
  | Extract<OpenDocumentResult, { kind: 'prepared' }>
  | { kind: 'unchanged' | 'changed' | 'unavailable' | 'superseded' }

/**
 * Stable semantic Open errors, mirroring the Rust `OpenDocumentError`.
 * `superseded` surfaces when the Reserved → Prepared re-validation finds
 * stale same-caller work (DOCUMENT_LIFECYCLE.md §7).
 */
export type OpenDocumentError =
  | { kind: 'read-failed'; message: string }
  | { kind: 'superseded'; opId: string }
  | { kind: 'recovery-error'; message: string }
  | { kind: 'quitting'; message: string }

/** Typed outcome of `commitOpen()`. */
export type CommitOpenResult = {
  kind: 'committed'
  sessionId: string
  displayPath: string
}

/** Stable semantic commit errors. */
export type CommitOpenError =
  | { kind: 'superseded'; opId: string }
  | { kind: 'already-open'; window: string; displayPath: string }
  | { kind: 'recovery-error'; message: string }

/** Typed outcome of `abortOpen()`; always `aborted`, even when idempotent. */
export type AbortOpenResult = { kind: 'aborted' }

/** Stable semantic abort errors. */
export type AbortOpenError =
  | { kind: 'superseded'; opId: string }
  | { kind: 'recovery-error'; message: string }

/**
 * Open a Markdown file through the native dialog and prepare the identity
 * transition. Takes no arguments: the path is resolved on the privileged
 * side, so a canceled dialog changes nothing.
 */
export function openDocument(): Promise<OpenDocumentResult> {
  return invoke<OpenDocumentResult>('open_document')
}

/**
 * Prepare a routed Open transition that was initiated externally (e.g. from
 * Global Open Router) and placed in the Routed phase.
 */
export function prepareRoutedOpen(opId: string): Promise<OpenDocumentResult> {
  return invoke<OpenDocumentResult>('prepare_routed_open', { opId })
}

/**
 * Commit a Prepared Open for `opId`, attaching the new session and advancing
 * the window epoch.
 */
export function commitOpen(opId: string): Promise<CommitOpenResult> {
  return invoke<CommitOpenResult>('commit_open', { opId })
}

/**
 * Abort the caller's own pending Open op. Idempotent; a foreign op is
 * never removed - an internal caller mismatch surfaces as `superseded`.
 */
export function abortOpen(opId: string): Promise<AbortOpenResult> {
  return invoke<AbortOpenResult>('abort_open', { opId })
}

/** Check the caller's active session. A dirty editor only requests a check. */
export function prepareDocumentReload(
  sessionId: string,
  allowReload: boolean,
): Promise<PrepareDocumentReloadResult> {
  return invoke<PrepareDocumentReloadResult>('prepare_document_reload', { sessionId, allowReload })
}

export function commitDocumentReload(opId: string): Promise<CommitOpenResult> {
  return invoke<CommitOpenResult>('commit_document_reload', { opId })
}

export function abortDocumentReload(opId: string): Promise<AbortOpenResult> {
  return invoke<AbortOpenResult>('abort_document_reload', { opId })
}
