/**
 * Editor-facing document boundary.
 *
 * Binding interface from STATE_AND_LIFECYCLE.md §5 and ARCHITECTURE.md §10.
 * Lifecycle/file/controller code depends only on this surface; it never imports
 * Crepe/Milkdown/ProseMirror/CodeMirror internals (STATE_AND_LIFECYCLE.md §5,
 * ARCHITECTURE.md §9).
 *
 * `getMarkdown()`/`replaceMarkdown()`/`setEditable()`/`getMode()` cover the R2
 * WYSIWYG adapter. R7 adds a Source-Mode (CodeMirror) adapter behind the same
 * contract. `onUserEdit()` fires only for real content changes and carries no
 * Markdown payload - the full document stays inside the active editor engine.
 */

/** Result of a synchronous editor operation. Failure is explicit, never silent. */
export type EditorResult = { ok: true } | { ok: false; message: string }

/** Removes a previously-registered listener. Idempotent. */
export type Unsubscribe = () => void

export interface DocumentPort {
  /** Read the live editor document as Markdown. Pulls on demand; never mirrored. */
  getMarkdown(): string
  /**
   * Replace the whole document through the underlying editor action, without
   * recreating the editor. Programmatic replacement suppresses `onUserEdit()`
   * with `try/finally` so it never looks like a user edit and never leaves
   * suppression stuck on failure.
   */
  replaceMarkdown(markdown: string): EditorResult
  /** Map to real editor readonly behavior. `setEditable(false)` must block input. */
  setEditable(editable: boolean): EditorResult
  /** `'wysiwyg'` in R2. `'source'` arrives with the R7 CodeMirror adapter. */
  getMode(): 'wysiwyg' | 'source'
  /**
   * Subscribe to real user content changes. Fires for content edits only, not
   * selection/focus-only activity, and not for programmatic `replaceMarkdown()`.
   * Carries no Markdown payload to lifecycle state.
   */
  onUserEdit(listener: () => void): Unsubscribe
}
