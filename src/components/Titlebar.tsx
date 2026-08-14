import { useUiStore } from '@/stores/ui-store'
import { platform } from '@/platform'

/**
 * R1 titlebar: the Alizarin visual frame plus the minimal New Window entry.
 *
 * The sidebar toggle is wired to the runtime-independent UI store. The New
 * Window entry is the only window action exposed in R1 - it routes through the
 * `platform.windows` boundary, so Rust allocates the editor label and builds the
 * window. File commands (New/Open/Save/Save As), the live document identity and
 * the overflow menu remain absent - they are reintroduced in later phases on the
 * Tauri platform boundary (R4), not adapted from the archived Electron shell.
 *
 * `data-tauri-drag-region` makes the strip draggable in Tauri's webview,
 * replacing the Electron-only `-webkit-app-region` hint (which WKWebView
 * ignores). Interactive children such as the buttons stay clickable.
 */
export function Titlebar() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)

  async function handleNewWindow() {
    // Rust creates the window and assigns its label. R1 has no toast/error UI
    // wired for window creation; surface failures in the console until the
    // lifecycle presentation layer lands in R4.
    try {
      await platform.windows.newWindow()
    } catch (err) {
      console.error('[alizarin] failed to create a new window', err)
    }
  }

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="title-left">
        <button
          type="button"
          className={`icon-btn${sidebarOpen ? ' active' : ''}`}
          aria-label="Toggle sidebar"
          aria-pressed={sidebarOpen}
          title="Toggle sidebar · Cmd/Ctrl Shift L"
          onClick={toggleSidebar}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.2" />
            <path d="M6 3v10" stroke="currentColor" strokeWidth="1.2" />
          </svg>
        </button>
      </div>

      <div className="doc-title">
        <span className="doc-name">Alizarin</span>
      </div>

      <div className="title-right">
        <button
          type="button"
          className="icon-btn"
          aria-label="New window"
          title="New window"
          onClick={handleNewWindow}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="2" y="2.5" width="8.5" height="8.5" rx="1.4" stroke="currentColor" strokeWidth="1.2" />
            <path
              d="M6 13.5h6.1a1.4 1.4 0 0 0 1.4-1.4V6"
              stroke="currentColor"
              strokeWidth="1.2"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
    </header>
  )
}
