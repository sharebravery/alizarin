/**
 * The small document boundary that file/lifecycle code uses without branching on
 * Milkdown/CodeMirror specifics (STATE_AND_LIFECYCLE §5). It replaces the
 * Phase 4 `EditorHandle`; Phase 7 extends the same port for Source Mode.
 *
 * This is a lifecycle handle only - it does NOT hold document state. The
 * document, selection, history, and composition state remain inside
 * ProseMirror/Milkdown (ARCHITECTURE §7.4). The lifecycle controller is the
 * only caller.
 */

export type EditorResult = { ok: true } | { ok: false; message: string }

export interface DocumentPort {
  /** Authoritative Markdown of the active editor mode. */
  getMarkdown(): string
  /** Replace the document; must report failure instead of silently voiding. */
  replaceMarkdown(markdown: string): EditorResult
  /** Active editor mode ('wysiwyg' in v0.1; 'source' arrives in Phase 7). */
  getMode(): 'wysiwyg'
  /**
   * Lock/unlock user editing. The WYSIWYG implementation must genuinely disable
   * ProseMirror input (EditorView.setProps editable), not a CSS/pointer-events
   * mask. Used to freeze the old document while an identity transition reads and
   * swaps it, so no keystroke is silently dropped.
   */
  setEditable(editable: boolean): EditorResult
}

let port: DocumentPort | null = null

export function setDocumentPort(next: DocumentPort | null): void {
  port = next
}

export function getDocumentPort(): DocumentPort | null {
  return port
}

/**
 * Run `fn` with a mutable suppression flag raised, restoring it in a `finally`
 * block. Programmatic document loads use this so an exception during the
 * replacement cannot leave dirty tracking permanently disabled.
 */
export function runSuppressed<T>(flag: { current: boolean }, fn: () => T): T {
  flag.current = true
  try {
    return fn()
  } finally {
    flag.current = false
  }
}
