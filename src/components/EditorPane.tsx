import { Editor } from '@/editor/Editor'

export function EditorPane() {
  return (
    <main className="editor-pane" aria-label="Editor">
      <div className="editor-scroll">
        <div className="page">
          <Editor />
        </div>
      </div>
    </main>
  )
}
