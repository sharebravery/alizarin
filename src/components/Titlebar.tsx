import { useText, useUiLanguage } from '@/lib/locale'
import { useRef, useState } from 'react'
import type { SearchMode } from '@/platform/directory-search'
import { Ellipsis, PanelLeftClose, PanelLeftOpen, Plus, TriangleAlert } from 'lucide-react'
import { useUiStore } from '@/stores/ui-store'
import { useLifecycleCopy } from '@/lifecycle/copy'
import type { DocumentLifecycleState } from '@/lifecycle/document-lifecycle-controller'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'

/**
 * R1 titlebar: the Alizarin visual frame plus the shell-level chrome.
 *
 * The sidebar toggle is wired to the runtime-independent UI store. The New
 * Window entry routes through the `platform.windows` boundary (the handler
 * comes from the App shell), so Rust allocates the editor label and builds the
 * window.
 *
 * R4E4D replaces the hardcoded product name with the real document identity
 * derived from `DocumentLifecycleState` props: basename (or `Untitled`), a
 * quiet dirty dot and a transient Saving… label. Status comes exclusively
 * from the controller state the App already subscribes to - the titlebar
 * never builds a second lifecycle state (DESIGN_HANDOFF §23.7).
 *
 * R4F adds the compact overflow menu with the document commands
 * (New Document / Open File… / Save / Save As… / New Window). It is a pure
 * presentation surface: every command is a prop wired by the App to the
 * existing DocumentLifecycleController / platform boundary - no command bus,
 * service, store or queue. The menu also owns no lifecycle state.
 * R6.5A moves Open Folder… into this menu (the Files sidebar no longer keeps
 * a persistent Open Folder CTA): the menu command is a prop wired by the App
 * to the narrow typed folder-open seam, which runs the exact production
 * `platform.folders.openFolder()` flow - no second folder lifecycle.
 * UI Foundation: the overflow menu is the shadcn/ui DropdownMenu primitive on
 * Base UI using its default modal interaction (the primitive owns the inert
 * backdrop and outside-press/Escape dismissal); commands, shortcut display
 * and callbacks are unchanged. `finalFocus={false}` preserves the previous
 * no-focus-restore behavior so a following native Open/Save As dialog never
 * receives a competing focus restoration. All ordinary styling lives in
 * Tailwind classes, icon actions use the shadcn Button primitive, generic
 * icons use Lucide, and the titlebar spans only the main column beside the
 * full-height Sidebar. The titlebar keeps no bottom border so it and the
 * editor remain one continuous visual plane (DESIGN_HANDOFF §8).
 *
 * On macOS the sidebar is collapsed by default, so the titlebar must clear
 * the native traffic lights on its left; while the Sidebar is open the lights
 * sit over the Sidebar's full-height background instead, and no clearance is
 * needed.
 *
 * `data-tauri-drag-region` (bare, self-only per Tauri's official semantics:
 * drag regions do not inherit to children) is applied to the titlebar chrome
 * and to every non-interactive pointer target - document identity, status
 * labels and empty chrome containers. Buttons and the DropdownMenu trigger
 * carry no marker, so they stay normal click targets and never drag. This
 * replaces the Electron-only `-webkit-app-region` hint (which WKWebView
 * ignores).
 */
export type TitlebarProps = {
  /** Lifecycle snapshot owned by the App's DocumentLifecycleController. */
  state: DocumentLifecycleState | null
  mode?: 'wysiwyg' | 'source'
  isMain?: boolean
  onNewDocument: () => void
  onOpenFile: () => void
  onOpenSearch?: (mode: SearchMode, returnFocus: HTMLElement | null) => void
  onSave: () => void
  onSaveAs: () => void
  hasRecoveryCandidates?: boolean
  onRecoverChanges?: () => void
  onToggleSourceMode?: () => void
  onGoToWorkspace?: () => void
  canShowInWorkspace?: boolean
  onShowInWorkspace?: () => void
  onOpenSettings?: () => void
  showWordCount?: boolean
  wordCount?: number | null
  /** Reopen the existing recoverable conflict/error dialog, when active. */
  onOpenError: () => void
  onToggleSidebar?: () => void
}

export function Titlebar({
  state,
  mode = 'wysiwyg',
  isMain = true,
  onNewDocument,
  onOpenFile,
  onOpenSearch,
  onSave,
  onSaveAs,
  hasRecoveryCandidates = false,
  onRecoverChanges,
  onToggleSourceMode,
  onGoToWorkspace,
  canShowInWorkspace = false,
  onShowInWorkspace,
  onOpenSettings,
  showWordCount = false,
  wordCount = null,
  onOpenError,
  onToggleSidebar,
}: TitlebarProps) {
  const text = useText()
  const language = useUiLanguage()
  const lifecycleCopy = useLifecycleCopy()
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)
  const SidebarToggleIcon = sidebarOpen ? PanelLeftClose : PanelLeftOpen
  const [menuOpen, setMenuOpen] = useState(false)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  const displayPath = state?.displayPath ?? null
  const fileName = displayPath?.trim()
    ? (displayPath.split(/[\\/]/).pop() ?? lifecycleCopy.untitled)
    : lifecycleCopy.untitled
  const saving = state?.saveState === 'saving'
  const conflictOrError =
    (state?.saveState === 'conflict' || state?.saveState === 'error') &&
    state?.transitionState !== 'recovery-error'
  const dirty = state?.dirty === true
  const isMac = document.documentElement.dataset.platform === 'darwin'
  const shortcut = {
    newDocument: isMac ? '⌘N' : 'Ctrl+N',
    openFile: isMac ? '⌘O' : 'Ctrl+O',
    save: isMac ? '⌘S' : 'Ctrl+S',
    saveAs: isMac ? '⇧⌘S' : 'Ctrl+Shift+S',
    toggleSourceMode: isMac ? '⌘/' : 'Ctrl+/',
    goToWorkspace: isMac ? '⇧⌘H' : 'Ctrl+Shift+H',
    settings: isMac ? '⌘,' : 'Ctrl+,',
  }

  const warningLabel =
    state?.saveState === 'conflict'
      ? lifecycleCopy.titlebarStatus.conflict
      : lifecycleCopy.titlebarStatus.error

  function closeMenu() {
    setMenuOpen(false)
  }

  function run(command: () => void) {
    closeMenu()
    command()
  }

  return (
    <header
      className={`titlebar relative z-[8] grid h-[var(--titlebar-height)] grid-cols-[minmax(36px,1fr)_minmax(0,2fr)_minmax(36px,1fr)] items-center bg-background px-3 ${
        isMac && !sidebarOpen ? 'pl-20' : ''
      }`}
      data-tauri-drag-region
    >
      <div className="flex min-w-0 items-center gap-1" data-tauri-drag-region>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={text('Toggle sidebar')}
                aria-pressed={sidebarOpen}
                data-testid="sidebar-toggle"
                className="size-8 text-muted-foreground aria-pressed:bg-accent aria-pressed:text-foreground"
                onMouseDown={(event) => {
                  // Pointer toggling can leave an active caret or IME in place.
                  // Keyboard focus and activation continue through the button.
                  if (event.button === 0 && document.activeElement instanceof HTMLElement
                    && document.activeElement.isContentEditable) event.preventDefault()
                }}
                onClick={onToggleSidebar ?? toggleSidebar}
              >
                <SidebarToggleIcon aria-hidden="true" className="size-4" />
              </Button>
            }
          />
          <TooltipContent>{text('Toggle sidebar')} · {isMac ? '⇧⌘L' : 'Ctrl+Shift+L'}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={lifecycleCopy.documentMenu.newDocument}
                aria-keyshortcuts={isMac ? 'Meta+N' : 'Control+N'}
                data-testid="titlebar-new-document"
                className="size-8 shrink-0 text-muted-foreground"
                onClick={onNewDocument}
              >
                <Plus aria-hidden="true" className="size-4" />
              </Button>
            }
          />
          <TooltipContent side="bottom">{lifecycleCopy.documentMenu.newDocument} · {shortcut.newDocument}</TooltipContent>
        </Tooltip>
      </div>

      <div
        className="flex min-w-0 max-w-full items-center justify-self-center truncate text-[11px] font-[520] tracking-[0.002em] text-muted-foreground"
        data-tauri-drag-region
      >
        {!saving && !conflictOrError && dirty && (
          <span
            className="mr-1.5 size-1 shrink-0 rounded-full bg-faint"
            data-tauri-drag-region
            data-testid="titlebar-dirty-dot"
            aria-label={lifecycleCopy.titlebarStatus.dirty}
          />
        )}
        <span
          className="min-w-0 truncate"
          data-tauri-drag-region
          data-testid="titlebar-doc-name"
        >
          {fileName}
        </span>
        {saving && (
          <span
            className="ml-[7px] font-[450] text-faint"
            data-tauri-drag-region
            data-testid="titlebar-saving"
          >
            {lifecycleCopy.titlebarStatus.saving}
          </span>
        )}
        {!saving && conflictOrError && (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-testid="titlebar-warning"
                  aria-label={warningLabel}
                  className="ml-1.5 shrink-0 text-accent-strong hover:bg-accent"
                  onClick={onOpenError}
                >
                  <TriangleAlert aria-hidden="true" className="size-3.5" />
                </Button>
              }
            />
            <TooltipContent>{lifecycleCopy.titlebarStatus.showError}</TooltipContent>
          </Tooltip>
        )}
      </div>

      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <div className="flex min-w-0 max-w-full items-center justify-self-end" data-tauri-drag-region>
          {showWordCount && wordCount != null && (
            <span
              className="mr-2 select-none truncate text-[10px] text-faint max-[900px]:hidden"
              data-tauri-drag-region
              data-testid="titlebar-word-count"
            >
              {language === 'zh-CN'
                ? `${wordCount.toLocaleString(language)} 字词`
                : wordCount === 1
                  ? '1 word'
                  : `${wordCount.toLocaleString(language)} words`}
            </span>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <DropdownMenuTrigger
                  render={
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      ref={menuTriggerRef}
                      aria-label={lifecycleCopy.documentMenu.openMenu}
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      data-testid="document-menu-button"
                    />
                  }
                >
                  <Ellipsis aria-hidden="true" className="size-3.5" />
                </DropdownMenuTrigger>
              }
            />
            <TooltipContent side="left">{lifecycleCopy.documentMenu.openMenu}</TooltipContent>
          </Tooltip>
        </div>
        <DropdownMenuContent
          className="w-48 rounded-md border border-border bg-[color-mix(in_srgb,var(--paper)_96%,transparent)] p-1 shadow-menu backdrop-blur-[16px]"
          data-testid="document-menu"
          align="end"
          side="bottom"
          sideOffset={-2}
          finalFocus={false}
        >
          <DropdownMenuItem
            className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
            data-testid="document-menu-new"
            onClick={() => run(onNewDocument)}
          >
            <span>{lifecycleCopy.documentMenu.newDocument}</span>
            <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{shortcut.newDocument}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
            data-testid="document-menu-open"
            onClick={() => run(onOpenFile)}
          >
            <span>{lifecycleCopy.documentMenu.openFile}</span>
            <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{shortcut.openFile}</span>
          </DropdownMenuItem>
          {onOpenSearch && (
            <>
              <DropdownMenuItem
                className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
                onClick={() => run(() => onOpenSearch('files', menuTriggerRef.current))}
              >
                <span>{text('Quick Open')}</span>
                <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{isMac ? '⇧⌘O' : 'Ctrl+Shift+O'}</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
                onClick={() => run(() => onOpenSearch('contents', menuTriggerRef.current))}
              >
                <span>{text('Search in Folder')}</span>
                <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{isMac ? '⇧⌘F' : 'Ctrl+Shift+F'}</span>
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuItem
            className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
            data-testid="document-menu-save"
            onClick={() => run(onSave)}
          >
            <span>{lifecycleCopy.documentMenu.save}</span>
            <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{shortcut.save}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
            data-testid="document-menu-save-as"
            onClick={() => run(onSaveAs)}
          >
            <span>{lifecycleCopy.documentMenu.saveAs}</span>
            <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{shortcut.saveAs}</span>
          </DropdownMenuItem>
          {hasRecoveryCandidates && (
            <DropdownMenuItem
              className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
              data-testid="document-menu-recover-changes"
              onClick={() => run(onRecoverChanges ?? (() => {}))}
            >
              <span>{lifecycleCopy.documentMenu.recoverChanges}</span>
            </DropdownMenuItem>
          )}
          {onToggleSourceMode && (
            <>
              <DropdownMenuSeparator className="mx-0.5 my-1 bg-hairline" />
              <DropdownMenuItem
                className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
                data-testid="document-menu-toggle-source"
                onClick={() => run(onToggleSourceMode)}
              >
                <span>
                  {mode === 'source'
                    ? lifecycleCopy.documentMenu.visualMode
                    : lifecycleCopy.documentMenu.sourceMode}
                </span>
                <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{shortcut.toggleSourceMode}</span>
              </DropdownMenuItem>
            </>
          )}
          {!isMain && onGoToWorkspace && (
            <>
              <DropdownMenuSeparator className="mx-0.5 my-1 bg-hairline" />
              <DropdownMenuItem
                className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
                data-testid="document-menu-go-to-workspace"
                onClick={() => run(onGoToWorkspace)}
              >
                <span>{lifecycleCopy.documentMenu.goToWorkspace}</span>
                <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{shortcut.goToWorkspace}</span>
              </DropdownMenuItem>
            </>
          )}
          {!isMain && canShowInWorkspace && onShowInWorkspace && (
            <DropdownMenuItem
              className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
              data-testid="document-menu-show-in-workspace"
              onClick={() => run(onShowInWorkspace)}
            >
              <span>{lifecycleCopy.documentMenu.showInWorkspace}</span>
            </DropdownMenuItem>
          )}

          {onOpenSettings && (
            <>
              <DropdownMenuSeparator className="mx-0.5 my-1 bg-hairline" />
              <DropdownMenuItem
                className="h-7 w-full justify-between gap-2 rounded-[6px] px-2 text-[11px] text-foreground"
                data-testid="document-menu-settings"
                onClick={() => run(onOpenSettings)}
              >
                <span>{lifecycleCopy.documentMenu.settings}</span>
                <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">{shortcut.settings}</span>
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  )
}
