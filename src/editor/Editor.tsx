import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react'
import { createEditor } from './create-editor'

/**
 * Milkdown editor mounted into the Alizarin editor pane via @milkdown/react.
 *
 * The React layer owns only the lifecycle; the document, selection, history,
 * and composition state all live inside ProseMirror/Milkdown and are never
 * copied into React/Zustand (ARCHITECTURE §7.4). @milkdown/react handles
 * StrictMode remounting.
 */
function MilkdownEditor() {
  useEditor((root) => createEditor({ root }), [])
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
