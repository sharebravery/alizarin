import { useEffect, useState } from 'react'
import { useUiStore } from '@/stores/ui-store'
import { OverflowMenu } from './OverflowMenu'

export function Titlebar() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const cmd = e.metaKey || e.ctrlKey
      if (cmd && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault()
        toggleSidebar()
      }
      if (e.key === 'Escape') {
        setMenuOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleSidebar])

  return (
    <header className="titlebar">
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

      <div className="doc-title" />

      <div className="title-right">
        <button
          type="button"
          className="icon-btn"
          aria-label="More"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="More"
          onClick={() => setMenuOpen((v) => !v)}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <circle cx="3" cy="8" r="1.2" />
            <circle cx="8" cy="8" r="1.2" />
            <circle cx="13" cy="8" r="1.2" />
          </svg>
        </button>
        {menuOpen && (
          <>
            <div className="menu-backdrop" onClick={() => setMenuOpen(false)} />
            <OverflowMenu onClose={() => setMenuOpen(false)} />
          </>
        )}
      </div>
    </header>
  )
}
