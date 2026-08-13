import { useUiStore, type SidebarView } from '@/stores/ui-store'

const TABS: { id: SidebarView; label: string }[] = [
  { id: 'files', label: 'Files' },
  { id: 'outline', label: 'Outline' },
]

/**
 * The pompon chrysanthemum - Alizarin's fixed floral brand signature (v5).
 * One flower geometry, one cluster composition across all themes; only color
 * and opacity change with the active theme accent.
 */
function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <ellipse className="petal" cx="12" cy="5.9" rx="2.1" ry="4.2" />
        <ellipse className="petal" cx="12" cy="18.1" rx="2.1" ry="4.2" />
        <ellipse className="petal" cx="5.9" cy="12" rx="4.2" ry="2.1" />
        <ellipse className="petal" cx="18.1" cy="12" rx="4.2" ry="2.1" />
        <ellipse className="petal" cx="7.7" cy="7.7" rx="2" ry="4" transform="rotate(-45 7.7 7.7)" />
        <ellipse className="petal" cx="16.3" cy="16.3" rx="2" ry="4" transform="rotate(-45 16.3 16.3)" />
        <ellipse className="petal" cx="16.3" cy="7.7" rx="2" ry="4" transform="rotate(45 16.3 7.7)" />
        <ellipse className="petal" cx="7.7" cy="16.3" rx="2" ry="4" transform="rotate(45 7.7 16.3)" />
        <circle className="core" cx="12" cy="12" r="2.15" />
      </svg>
    </span>
  )
}

/** Decorative low-contrast floral cluster, bottom corner of the sidebar only. */
function FloralWatermark() {
  return (
    <div className="floral-watermark" aria-hidden="true">
      <svg viewBox="0 0 170 200">
        <path d="M100 194 C99 155 94 124 78 91" />
        <path d="M104 194 C112 158 120 129 133 105" />
        <path d="M99 194 C81 166 63 144 43 125" />
        <path d="M91 154 C75 146 64 145 53 149" />
        <path d="M109 153 C122 145 132 142 143 144" />
        <path d="M72 136 C58 130 46 131 37 137" />
        <g transform="translate(74 64)">
          <ellipse cx="0" cy="-18" rx="8" ry="17" />
          <ellipse cx="0" cy="18" rx="8" ry="17" />
          <ellipse cx="-18" cy="0" rx="17" ry="8" />
          <ellipse cx="18" cy="0" rx="17" ry="8" />
          <ellipse cx="-13" cy="-13" rx="8" ry="16" transform="rotate(-45 -13 -13)" />
          <ellipse cx="13" cy="13" rx="8" ry="16" transform="rotate(-45 13 13)" />
          <ellipse cx="13" cy="-13" rx="8" ry="16" transform="rotate(45 13 -13)" />
          <ellipse cx="-13" cy="13" rx="8" ry="16" transform="rotate(45 -13 13)" />
          <circle className="ghost-fill" cx="0" cy="0" r="7" />
        </g>
        <g transform="translate(134 90) scale(.78)">
          <ellipse cx="0" cy="-18" rx="8" ry="17" />
          <ellipse cx="0" cy="18" rx="8" ry="17" />
          <ellipse cx="-18" cy="0" rx="17" ry="8" />
          <ellipse cx="18" cy="0" rx="17" ry="8" />
          <ellipse cx="-13" cy="-13" rx="8" ry="16" transform="rotate(-45 -13 -13)" />
          <ellipse cx="13" cy="13" rx="8" ry="16" transform="rotate(-45 13 13)" />
          <ellipse cx="13" cy="-13" rx="8" ry="16" transform="rotate(45 13 -13)" />
          <ellipse cx="-13" cy="13" rx="8" ry="16" transform="rotate(45 -13 13)" />
          <circle className="ghost-fill" cx="0" cy="0" r="7" />
        </g>
        <g transform="translate(41 111) scale(.62)">
          <ellipse cx="0" cy="-18" rx="8" ry="17" />
          <ellipse cx="0" cy="18" rx="8" ry="17" />
          <ellipse cx="-18" cy="0" rx="17" ry="8" />
          <ellipse cx="18" cy="0" rx="17" ry="8" />
          <ellipse cx="-13" cy="-13" rx="8" ry="16" transform="rotate(-45 -13 -13)" />
          <ellipse cx="13" cy="13" rx="8" ry="16" transform="rotate(-45 13 13)" />
          <ellipse cx="13" cy="-13" rx="8" ry="16" transform="rotate(45 13 -13)" />
          <ellipse cx="-13" cy="13" rx="8" ry="16" transform="rotate(45 -13 13)" />
          <circle className="ghost-fill" cx="0" cy="0" r="7" />
        </g>
      </svg>
    </div>
  )
}

export function Sidebar() {
  const sidebarView = useUiStore((s) => s.sidebarView)
  const setSidebarView = useUiStore((s) => s.setSidebarView)

  return (
    <aside className="sidebar" aria-label="Sidebar">
      <div className="sidebar-inner">
        <div className="brand-mini">
          <BrandMark />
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

        <FloralWatermark />
      </div>
    </aside>
  )
}
