/**
 * Editor-facing document boundary.
 *
 * Binding interface from DOCUMENT_LIFECYCLE.md §2 and ARCHITECTURE.md §6.
 * Lifecycle/file/controller code depends only on this surface; it never imports
 * Milkdown/ProseMirror/CodeMirror internals (DOCUMENT_LIFECYCLE.md §2,
 * ARCHITECTURE.md §7).
 *
 * `getMarkdown()`/`replaceMarkdown()`/`setEditable()`/`getMode()` cover the
 * WYSIWYG adapter. R7 adds a Source-Mode (CodeMirror) adapter behind the same
 * contract. `onUserEdit()` fires only for real content changes and carries no
 * Markdown payload - the full document stays inside the active editor engine.
 */

/** Result of a synchronous editor operation. Failure is explicit, never silent. */
export type EditorResult = { ok: true } | { ok: false; message: string }

/**
 * Explicit read result. An unavailable/destroyed editor is a read failure and
 * must never be represented as an empty document (DOCUMENT_LIFECYCLE.md §2).
 */
export type EditorReadResult =
  | { ok: true; markdown: string }
  | { ok: false; message: string }

/** Removes a previously-registered listener. Idempotent. */
export type Unsubscribe = () => void

export interface DocumentPort {
  /**
   * Read the live editor document as Markdown. Pulls on demand; never mirrored.
   * Explicit failure when the editor is unavailable - never synthetic empty text.
   */
  getMarkdown(): EditorReadResult
  /**
   * Replace the whole document through the underlying editor action, without
   * recreating the editor. Programmatic replacement suppresses `onUserEdit()`
   * with `try/finally` so it never looks like a user edit and never leaves
   * suppression stuck on failure. Identity-safe: it flushes the previous
   * document's history so undo cannot cross document identities.
   */
  replaceMarkdown(markdown: string): EditorResult
  /** Map to real editor readonly behavior. `setEditable(false)` must block input. */
  setEditable(editable: boolean): EditorResult
  /**
   * Restore the editor focus through the underlying editor view API. Failure
   * is explicit when the editor is unavailable/destroyed. Lifecycle code never
   * queries the contenteditable DOM or reaches into ProseMirror internals.
   */
  focus(): EditorResult
  /** `'wysiwyg'` in R3.5B. `'source'` arrives with the R7 CodeMirror adapter. */
  getMode(): 'wysiwyg' | 'source'
  /**
   * Subscribe to real user content changes. Fires for content edits only, not
   * selection/focus-only activity, and not for programmatic `replaceMarkdown()`.
   * Carries no Markdown payload to lifecycle state.
   */
  onUserEdit(listener: () => void): Unsubscribe
}
