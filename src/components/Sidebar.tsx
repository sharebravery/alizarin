import { useText } from '@/lib/locale'
import { Folder, ListTree, Settings } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { useUiStore, type SidebarView } from '@/stores/ui-store'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { FilesSidebar, type FilesSidebarProps } from '@/components/FilesSidebar'
import { OutlineSidebar } from '@/components/OutlineSidebar'
import { useLifecycleCopy } from '@/lifecycle/copy'
import type { OutlinePort } from '@/editor'
import {
  Sidebar as SidebarPrimitive,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarResizeHandle,
  useSidebar,
} from '@/components/ui/sidebar'

const TABS = [
  { id: 'files', label: 'Files', Icon: Folder },
  { id: 'outline', label: 'Outline', Icon: ListTree },
] as const

/**
 * The pompon chrysanthemum - Alizarin's fixed floral brand signature (v5).
 * One flower geometry, one cluster composition across all themes; only color
 * and opacity change with the active theme accent.
 */
function BrandMark() {
  return (
    <span
      className="brand-mark grid size-3.5 shrink-0 place-items-center text-signal"
      aria-hidden="true"
    >
      <svg className="size-full overflow-visible" viewBox="0 0 24 24">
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

export interface SidebarProps extends FilesSidebarProps {
  outlinePort?: OutlinePort | null
  onOpenSettings?: () => void
  onViewChange?: (view: SidebarView) => void
  onResizeEnd?: (width: number) => void
}

export function Sidebar({
  sessionId,
  subscribeToWorkspaceDrafts,
  revealPlan,
  onRevealHandled,
  onOpenFolderEntry,
  onRenameEntry,
  onMoveEntry,
  onTrashActiveDocument,
  onOpenInNewWindow,
  onRecoveryError,
  outlinePort,
  isWorkspace,
  onNewDocument,
  onOpenSettings,
  onViewChange,
  onResizeEnd,
}: SidebarProps) {
  const text = useText()
  const lifecycleCopy = useLifecycleCopy()
  const isMac = document.documentElement.dataset.platform === 'darwin'
  const sidebarView = useUiStore((s) => s.sidebarView)
  const setSidebarView = useUiStore((s) => s.setSidebarView)
  const { isMobile, open, openMobile } = useSidebar()
  const sidebarVisible = isMobile ? openMobile : open
  const filesTabRef = useRef<HTMLButtonElement>(null)
  const filesPanelRef = useRef<HTMLDivElement>(null)
  const outlinePanelRef = useRef<HTMLDivElement>(null)
  const scrollPositions = useRef<Record<SidebarView, number>>({ files: 0, outline: 0 })

  useLayoutEffect(() => {
    if (!sidebarVisible) return
    const panel = sidebarView === 'files' ? filesPanelRef.current : outlinePanelRef.current
    if (panel) panel.scrollTop = scrollPositions.current[sidebarView]
  }, [sidebarView, sidebarVisible])

  const handleTabChange = (value: string) => {
    const nextView = value as SidebarView
    setSidebarView(nextView)
    onViewChange?.(nextView)
  }

  return (
    <SidebarPrimitive
      id="alizarin-sidebar"
      aria-label={text('Sidebar')}
      data-testid="sidebar"
    >
      <SidebarResizeHandle onResizeEnd={onResizeEnd} />
      <div
        className={`flex h-[var(--titlebar-height)] shrink-0 items-center px-3 text-foreground ${isMac ? 'pl-20' : ''}`}
        data-tauri-drag-region
      >
        <span className="pointer-events-none flex items-center gap-1.5">
          <BrandMark />
          <span className="text-[11px] font-semibold">Alizarin</span>
        </span>
      </div>
      <Tabs
        value={sidebarView}
        onValueChange={handleTabChange}
        className="flex min-h-0 flex-1 flex-col"
      >
        <SidebarHeader className="shrink-0 p-0 pt-1 pb-2">
          <TabsList className="mx-2" aria-label={text('Sidebar views')}>
            {TABS.map(({ id, label, Icon }) => (
              <TabsTrigger
                key={id}
                ref={id === 'files' ? filesTabRef : undefined}
                value={id}
                data-testid={`sidebar-tab-${id}`}
              >
                <Icon aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.75} />
                <span className="truncate">{text(label)}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </SidebarHeader>

        <SidebarContent className="mr-2 overflow-hidden">
          <TabsContent
            ref={filesPanelRef}
            value="files"
            keepMounted
            tabIndex={-1}
            className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto [&[hidden]]:hidden"
            data-testid="sidebar-files-panel"
            onScroll={(event) => {
              if (sidebarVisible && sidebarView === 'files') scrollPositions.current.files = event.currentTarget.scrollTop
            }}
          >
            <FilesSidebar
              isWorkspace={isWorkspace}
              onNewDocument={onNewDocument}
              rootMenuFocusRef={filesTabRef}
              refreshOnFocus={sidebarVisible && sidebarView === 'files'}
              sessionId={sessionId}
              subscribeToWorkspaceDrafts={subscribeToWorkspaceDrafts}
              revealPlan={revealPlan}
              onRevealHandled={onRevealHandled}
              onOpenFolderEntry={onOpenFolderEntry}
              onRenameEntry={onRenameEntry}
              onMoveEntry={onMoveEntry}
              onTrashActiveDocument={onTrashActiveDocument}
              onOpenInNewWindow={onOpenInNewWindow}
              onRecoveryError={onRecoveryError}
            />
          </TabsContent>
          <TabsContent
            ref={outlinePanelRef}
            value="outline"
            keepMounted
            tabIndex={-1}
            className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-2"
            data-testid="sidebar-outline-panel"
            onScroll={(event) => {
              if (sidebarVisible && sidebarView === 'outline') scrollPositions.current.outline = event.currentTarget.scrollTop
            }}
          >
            <OutlineSidebar outlinePort={outlinePort ?? null} />
          </TabsContent>
        </SidebarContent>
      </Tabs>

      <SidebarFooter className="p-0">
        <div className="border-t border-sidebar-border px-2 py-1.5">
          <Button
            type="button"
            variant="ghost"
            className="h-8 w-full justify-start gap-2 px-2 text-[11px] text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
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
              {isMac ? '⌘,' : 'Ctrl+,'}
            </span>
          </Button>
        </div>
      </SidebarFooter>
    </SidebarPrimitive>
  )
}
