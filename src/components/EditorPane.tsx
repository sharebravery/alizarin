/**
 * Editor surface placeholder. The real WYSIWYG editor (Milkdown/Crepe) arrives
 * in Phase 3. This renders the approved centered column (760px + 42px focus
 * gutter) on a pure #FFFFFF canvas with an honest empty state - no sample
 * article, no fake action buttons.
 */
export function EditorPane() {
  return (
    <main className="editor-pane" aria-label="Editor">
      <div className="editor-scroll">
        <div className="page">
          <div className="editor-empty" role="note">
            <div className="empty-mark" aria-hidden="true" />
            <h1 className="empty-title">Alizarin</h1>
            <p className="empty-subtitle">Local-first Markdown editor</p>
          </div>
        </div>
      </div>
    </main>
  )
}
