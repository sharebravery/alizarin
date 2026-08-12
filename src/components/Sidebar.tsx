import { useUiStore, type SidebarView } from '@/stores/ui-store'

const TABS: { id: SidebarView; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'outline', label: 'Outline' },
]

export function Sidebar() {
  const sidebarView = useUiStore((s) => s.sidebarView)
  const setSidebarView = useUiStore((s) => s.setSidebarView)

  return (
    <aside className="sidebar" aria-label="Sidebar">
      <div className="sidebar-inner">
        <div className="brand-mini">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-word">Alizarin</span>
        </div>

        <div className="sidebar-tabs" role="tablist" aria-label="Sidebar views">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={sidebarView === t.id}
              className={`tab${sidebarView === t.id ? ' active' : ''}`}
              onClick={() => setSidebarView(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="sidebar-empty">
          {sidebarView === 'files' ? (
            <p className="sidebar-empty-text">No folder open.</p>
          ) : (
            <p className="sidebar-empty-text">No document open.</p>
          )}
        </div>
      </div>
    </aside>
  )
}
