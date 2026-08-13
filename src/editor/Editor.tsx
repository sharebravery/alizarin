import { useEffect, useRef } from 'react'
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react'
import { getMarkdown, replaceAll } from '@milkdown/kit/utils'
import { editorViewCtx } from '@milkdown/kit/core'
import { createEditor } from './create-editor'
import { setDocumentPort, runSuppressed } from './document-port'
import { useFileStore } from '@/stores/file-store'

/**
 * Milkdown editor mounted into the Alizarin editor pane via @milkdown/react.
 *
 * The React layer owns only the lifecycle; the document, selection, history,
 * and composition state all live inside ProseMirror/Milkdown and are never
 * copied into React/Zustand (ARCHITECTURE §7.4). File actions reach the editor
 * through the `DocumentPort` (getMarkdown / replaceMarkdown).
 *
 * `silentRef` suppresses the change listener during programmatic loads
 * (replaceAll) so opening/creating a file does not mark it dirty. `replaceMarkdown`
 * reports failure and uses try/finally so a thrown replacement cannot leave
 * dirty tracking disabled (STATE_AND_LIFECYCLE §5).
 */
function MilkdownEditor() {
  const silentRef = useRef(false)
  const { get } = useEditor(
    (root) =>
      createEditor({
        root,
        onChange: () => {
          if (!silentRef.current) useFileStore.getState().markEdited()
        },
      }),
    [],
  )

  useEffect(() => {
    setDocumentPort({
      getMarkdown: () => {
        const editor = get()
        if (!editor) throw new Error('Editor not ready')
        return String(editor.action(getMarkdown()))
      },
      replaceMarkdown: (content) => {
        const editor = get()
        if (!editor) return { ok: false, message: 'Editor not ready' }
        try {
          runSuppressed(silentRef, () => {
            editor.action(replaceAll(content))
          })
          return { ok: true }
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : String(err) }
        }
      },
      getMode: () => 'wysiwyg',
      setEditable: (editable) => {
        const editor = get()
        if (!editor) return { ok: false, message: 'Editor not ready' }
        try {
          // Genuinely lock ProseMirror input via the EditorView editable prop
          // (not a CSS/pointer-events mask, which IME/keyboard would bypass).
          editor.action((ctx) => {
            ctx.get(editorViewCtx).setProps({ editable: () => editable })
          })
          return { ok: true }
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : String(err) }
        }
      },
    })
    return () => setDocumentPort(null)
  }, [get])

  return <Milkdown />
}

export function Editor() {
  return (
    <div className="editor-root">
      <MilkdownProvider>
        <MilkdownEditor />
      </MilkdownProvider>
    </div>
  )
}
