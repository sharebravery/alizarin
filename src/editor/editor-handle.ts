/**
 * Imperative handle to the Milkdown editor instance, set by <Editor> on mount.
 *
 * This is a lifecycle handle only - it does NOT hold document state. The
 * document, selection, history, and composition state remain inside
 * ProseMirror/Milkdown (ARCHITECTURE §7.4). File actions use this handle to
 * get/set the Markdown document and are the only callers.
 */
export interface EditorHandle {
  getMarkdown: () => string
  setMarkdown: (content: string) => void
}

let handle: EditorHandle | null = null

export function setEditorHandle(next: EditorHandle | null): void {
  handle = next
}

export function getEditorHandle(): EditorHandle | null {
  return handle
}
