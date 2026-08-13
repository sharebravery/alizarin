import { useEffect, useRef } from 'react'
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react'
import { getMarkdown, replaceAll } from '@milkdown/kit/utils'
import { createEditor } from './create-editor'
import { setEditorHandle } from './editor-handle'
import { useFileStore } from '@/stores/file-store'

/**
 * Milkdown editor mounted into the Alizarin editor pane via @milkdown/react.
 *
 * The React layer owns only the lifecycle; the document, selection, history,
 * and composition state all live inside ProseMirror/Milkdown and are never
 * copied into React/Zustand (ARCHITECTURE §7.4). File actions reach the editor
 * through the imperative `editor-handle` (get/set Markdown).
 *
 * `silentRef` suppresses the change listener during programmatic loads
 * (replaceAll) so opening/creating a file does not mark it dirty.
 */
function MilkdownEditor() {
  const silentRef = useRef(false)
  const { get } = useEditor(
    (root) =>
      createEditor({
        root,
        onChange: () => {
          if (!silentRef.current) useFileStore.getState().setDirty(true)
        },
      }),
    [],
  )

  useEffect(() => {
    setEditorHandle({
      getMarkdown: () => {
        const editor = get()
        return editor ? String(editor.action(getMarkdown())) : ''
      },
      setMarkdown: (content) => {
        const editor = get()
        if (!editor) return
        silentRef.current = true
        editor.action(replaceAll(content))
        silentRef.current = false
      },
    })
    return () => setEditorHandle(null)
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
