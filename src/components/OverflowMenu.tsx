import { useUiStore } from '@/stores/ui-store'
import { useFileActions } from '@/features/files/use-file-actions'

/**
 * Overflow menu. File commands (New/Open/Save/Save As) are wired in Phase 4.
 * Source Mode (Phase 7) and Settings (Phase 8) remain absent until implemented.
 */
export function OverflowMenu({ onClose }: { onClose: () => void }) {
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)
  const { newDocument, openFile, save, saveAs } = useFileActions()

  const run = (fn: () => Promise<void>) => {
    void fn()
    onClose()
  }

  return (
    <div className="menu" role="menu" aria-label="Application menu">
      <button type="button" role="menuitem" onClick={() => run(newDocument)}>
        <span>New Document</span>
        <span className="shortcut">⌘N</span>
      </button>
      <button type="button" role="menuitem" onClick={() => run(openFile)}>
        <span>Open File…</span>
        <span className="shortcut">⌘O</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          void window.desktop.app.newWindow()
          onClose()
        }}
      >
        <span>New Window</span>
        <span className="shortcut">⇧⌘N</span>
      </button>
      <hr />
      <button type="button" role="menuitem" onClick={() => run(save)}>
        <span>Save</span>
        <span className="shortcut">⌘S</span>
      </button>
      <button type="button" role="menuitem" onClick={() => run(saveAs)}>
        <span>Save As…</span>
        <span className="shortcut">⇧⌘S</span>
      </button>
      <hr />
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          toggleSidebar()
          onClose()
        }}
      >
        <span>Toggle Sidebar</span>
        <span className="shortcut">⇧⌘L</span>
      </button>
    </div>
  )
}
