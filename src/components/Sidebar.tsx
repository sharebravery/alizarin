import { useText } from '@/lib/locale'
import { Settings } from 'lucide-react'
import { useUiStore, type SidebarView } from '@/stores/ui-store'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { FilesSidebar, type FilesSidebarProps } from '@/components/FilesSidebar'
import { OutlineSidebar } from '@/components/OutlineSidebar'
import { useLifecycleCopy } from '@/lifecycle/copy'
import type { OutlinePort } from '@/editor'
import {
  Sidebar as SidebarPrimitive,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarResizeHandle,
} from '@/components/ui/sidebar'
import { cn } from '@/lib/utils'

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

export interface SidebarProps extends FilesSidebarProps {
  outlinePort?: OutlinePort | null
  onOpenSettings?: () => void
  onViewChange?: (view: SidebarView) => void
  onResizeEnd?: (width: number) => void
}

export function Sidebar({
  sessionId,
  revealPlan,
  onRevealHandled,
  onOpenFolderEntry,
  onRenameEntry,
  onMoveEntry,
  onTrashActiveDocument,
  onOpenInNewWindow,
  onRecoveryError,
  outlinePort,
  onOpenSettings,
  onViewChange,
  onResizeEnd,
}: SidebarProps) {
  const text = useText()
  const lifecycleCopy = useLifecycleCopy()
  const sidebarView = useUiStore((s) => s.sidebarView)
  const setSidebarView = useUiStore((s) => s.setSidebarView)

  const handleTabChange = (value: string) => {
    const nextView = value as SidebarView
    setSidebarView(nextView)
    onViewChange?.(nextView)
  }

  return (
    <SidebarPrimitive
      aria-label={text('Sidebar')}
      data-testid="sidebar"
    >
      <SidebarResizeHandle onResizeEnd={onResizeEnd} />
      <SidebarHeader className="gap-0 p-0">
        {/* Native/titlebar chrome spacer: keeps brand/tabs clear of the macOS
            traffic lights and stays draggable when the Sidebar is open. Only
            this strip is a drag region - the rest of the Sidebar is not. */}
        <div className="h-[var(--titlebar-height)] shrink-0" data-tauri-drag-region />
        <div className="relative z-[1] mb-[9px] mt-[7px] flex h-[29px] items-center gap-2 px-[13px] text-foreground">
          <BrandMark />
          <span className="text-[10px] font-[640] tracking-[0.015em]">Alizarin</span>
        </div>

        <Tabs
          value={sidebarView}
          onValueChange={handleTabChange}
          className="relative z-[1] mb-[15px] px-2"
        >
          <TabsList aria-label={text('Sidebar views')}>
            {TABS.map((t) => (
              <TabsTrigger
                key={t.id}
                value={t.id}
                data-testid={`sidebar-tab-${t.id}`}
              >
                {text(t.label)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </SidebarHeader>

      <SidebarContent className="overflow-y-auto pb-2">
        <SidebarGroup className="p-0">
          <SidebarGroupContent>
            {/* Both panels stay mounted so FilesSidebar keeps its folder/tree
                state while the Outline tab is active; only the inactive panel
                is hidden (R6B review blocker: Open Folder → expand → Outline
                → Files must preserve the tree). */}
            <div
              data-testid="sidebar-files-panel"
              className={cn(sidebarView !== 'files' && 'hidden')}
            >
              <FilesSidebar
                sessionId={sessionId}
                revealPlan={revealPlan}
                onRevealHandled={onRevealHandled}
                onOpenFolderEntry={onOpenFolderEntry}
                onRenameEntry={onRenameEntry}
                onMoveEntry={onMoveEntry}
                onTrashActiveDocument={onTrashActiveDocument}
                onOpenInNewWindow={onOpenInNewWindow}
                onRecoveryError={onRecoveryError}
              />
            </div>
            <div
              data-testid="sidebar-outline-panel"
              className={cn(
                'px-2 py-1.5',
                sidebarView !== 'outline' && 'hidden',
              )}
            >
              <OutlineSidebar outlinePort={outlinePort ?? null} />
            </div>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="relative z-[1] p-0">
        <div className="border-t border-sidebar-border px-2 py-1.5">
          <button
            type="button"
            className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-left text-[10.5px] text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
            data-testid="sidebar-settings-button"
            onClick={(event) => {
              // The Settings root is outside the sidebar. Give the primitive
              // a return target even for a macOS pointer activation.
              event.currentTarget.focus()
              onOpenSettings?.()
            }}
          >
            <Settings className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{lifecycleCopy.settings.sidebarFooter}</span>
            <span className="ml-auto text-[8.5px] text-faint">
              {document.documentElement.dataset.platform === 'darwin' ? '⌘,' : 'Ctrl+,'}
            </span>
          </button>
        </div>
      </SidebarFooter>

      <FloralWatermark />
    </SidebarPrimitive>
  )
}
