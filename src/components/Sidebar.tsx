import { useUiStore, type SidebarView } from '@/stores/ui-store'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'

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
    <span
      className="brand-mark grid size-[18px] shrink-0 place-items-center text-signal"
      aria-hidden="true"
    >
      <svg className="size-[18px] overflow-visible" viewBox="0 0 24 24">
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
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const sidebarView = useUiStore((s) => s.sidebarView)
  const setSidebarView = useUiStore((s) => s.setSidebarView)

  return (
    <aside
      className={`shrink-0 overflow-hidden border-r bg-paper-raised transition-[width] duration-150 ${
        sidebarOpen
          ? 'w-[var(--sidebar-width)] border-hairline max-lg:w-[var(--sidebar-width-compact)]'
          : 'w-0 border-r-0 border-transparent'
      }`}
      aria-label="Sidebar"
    >
      <div className="relative flex h-full w-[var(--sidebar-width)] max-lg:w-[var(--sidebar-width-compact)] flex-col overflow-hidden px-2.5 pb-2.5">
        {/* Native/titlebar chrome spacer: keeps brand/tabs clear of the macOS
            traffic lights and stays draggable when the Sidebar is open. Only
            this strip is a drag region - the rest of the Sidebar is not. */}
        <div className="h-[var(--titlebar-height)] shrink-0" data-tauri-drag-region />
        <div className="relative z-[1] mb-[9px] flex h-[29px] items-center gap-2 px-[7px] text-foreground">
          <BrandMark />
          <span className="text-[10px] font-[640] tracking-[0.015em]">Alizarin</span>
        </div>

        <Tabs
          value={sidebarView}
          onValueChange={(value) => setSidebarView(value as SidebarView)}
          className="relative z-[1] mb-[15px] px-2"
        >
          <TabsList aria-label="Sidebar views">
            {TABS.map((t) => (
              <TabsTrigger key={t.id} value={t.id}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="relative z-[1] px-2 py-1.5">
          {sidebarView === 'files' ? (
            <p className="m-0 text-[10.5px] leading-[1.5] text-faint">No folder open.</p>
          ) : (
            <p className="m-0 text-[10.5px] leading-[1.5] text-faint">No document open.</p>
          )}
        </div>

        <FloralWatermark />
      </div>
    </aside>
  )
}
