import { useUiStore } from '@/stores/ui-store'

/**
 * R0 titlebar: the Alizarin visual frame only.
 *
 * The sidebar toggle is wired to the runtime-independent UI store. File
 * commands (New/Open/Save/Save As), the live document identity and the overflow
 * menu are intentionally absent - they are reintroduced in later phases on the
 * Tauri platform boundary (R4), not adapted from the archived Electron shell.
 *
 * `data-tauri-drag-region` makes the strip draggable in Tauri's webview,
 * replacing the Electron-only `-webkit-app-region` hint (which WKWebView
 * ignores). Interactive children such as the toggle button stay clickable.
 */
export function Titlebar() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)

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

      <div className="title-right" />
    </header>
  )
}
