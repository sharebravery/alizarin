import { useRef } from 'react'
import { X } from 'lucide-react'
import type { PreferencesUpdate, PreferencesV1, Theme } from '@/platform'
import { lifecycleCopy } from '@/lifecycle/copy'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog'
import { useUiStore } from '@/stores/ui-store'
import { cn } from '@/lib/utils'

export interface SettingsDialogProps {
  open: boolean
  preferences: PreferencesV1 | null
  effectiveWorkspaceRoot: string | null
  workspaceChangedThisSession?: boolean
  onClose: () => void
  onUpdatePreferences: (update: PreferencesUpdate) => void
  onChooseWorkspaceFolder: () => void
}

const THEMES: Theme[] = ['pure', 'paper', 'dark', 'pompon']

/**
 * Compact, single-page Settings dialog (R8_UIUX_DESIGN.md §8, R8_PRODUCT_AMENDMENT.md §1).
 *
 * Controls:
 * 1. Appearance (Themes: Pure / Paper / Dark / Pompon, Editor text size: 13–24 px).
 * 2. Writing (Show word count toggle).
 * 3. Interface (Remember sidebar state toggle).
 * 4. Workspace (Workspace Folder path + native Change… action).
 *
 * Invariants:
 * - Changes live-apply and persist immediately.
 * - No Apply / Save / Reset buttons.
 * - Selecting a new Workspace Folder persists for next launch only; current effective root is untouched.
 */
const SWATCH_CLASSES: Record<Theme, string> = {
  pure: 'theme-swatch-pure',
  paper: 'theme-swatch-paper',
  dark: 'theme-swatch-dark',
  pompon: 'theme-swatch-pompon',
}

export function SettingsDialog({
  open,
  preferences,
  effectiveWorkspaceRoot,
  workspaceChangedThisSession = false,
  onClose,
  onUpdatePreferences,
  onChooseWorkspaceFolder,
}: SettingsDialogProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const isShiftPressedRef = useRef(false)

  if (!open) {
    return null
  }

  const currentTheme = preferences?.theme ?? 'pure'
  const currentTextSize = preferences?.editorTextSize ?? 16
  const currentWordCount = preferences?.showWordCount ?? false
  const currentRememberSidebar = preferences?.rememberSidebarState ?? true

  const configuredWorkspace = preferences?.workspaceFolder ?? null
  const displayWorkspacePath =
    configuredWorkspace && configuredWorkspace.trim() !== ''
      ? configuredWorkspace
      : effectiveWorkspaceRoot && effectiveWorkspaceRoot.trim() !== ''
        ? effectiveWorkspaceRoot
        : '~/Documents/Alizarin'

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose()
        }
      }}
    >
      <DialogContent
        className="w-[552px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-78px)] overflow-y-auto rounded-[13px] border border-border bg-background p-0 shadow-dialog"
        overlayClassName="fixed inset-0 grid place-items-center bg-scrim"
        initialFocus={closeButtonRef}
        finalFocus={false}
        data-testid="settings-dialog"
        onKeyDown={(e) => {
          if (e.key === 'Shift') {
            isShiftPressedRef.current = true
          }
          if (e.key === 'Tab') {
            const dialog = e.currentTarget
            const focusables = Array.from(
              dialog.querySelectorAll<HTMLElement>(
                'button:not(:disabled):not([disabled]):not([data-floating-ui-focus-guard]), [tabindex]:not([tabindex="-1"]):not(:disabled):not([data-floating-ui-focus-guard]), [role="switch"]:not(:disabled):not([data-floating-ui-focus-guard])',
              ),
            ).filter(
              (node) =>
                !node.hasAttribute('disabled') &&
                !(node as HTMLButtonElement).disabled &&
                !node.hasAttribute('data-floating-ui-focus-guard'),
            )

            if (focusables.length === 0) return

            const currentIndex = focusables.indexOf(document.activeElement as HTMLElement)
            e.preventDefault()

            const isShift = e.shiftKey || e.getModifierState?.('Shift') || isShiftPressedRef.current
            if (isShift) {
              const prevIndex = currentIndex > 0 ? currentIndex - 1 : focusables.length - 1
              focusables[prevIndex]?.focus()
            } else {
              const nextIndex = currentIndex >= 0 && currentIndex < focusables.length - 1 ? currentIndex + 1 : 0
              focusables[nextIndex]?.focus()
            }
          }
        }}
        onKeyUp={(e) => {
          if (e.key === 'Shift') {
            isShiftPressedRef.current = false
          }
        }}
      >
        {/* Head */}
        <div className="flex h-[54px] items-center justify-between border-b border-hairline px-5">
          <DialogTitle className="text-[13px] font-[650] tracking-[0.005em] text-foreground">
            {lifecycleCopy.settings.title}
          </DialogTitle>
          <Button
            ref={closeButtonRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={lifecycleCopy.settings.close}
            data-testid="settings-close-button"
            onClick={onClose}
            className="size-[26px] rounded-[6px] text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X className="size-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex flex-col gap-5 p-5">
          {/* Section 1: Appearance */}
          <div className="flex flex-col gap-3">
            <div className="text-[10px] font-[650] tracking-[0.01em] text-foreground">
              {lifecycleCopy.settings.appearance}
            </div>
            <div className="grid grid-cols-4 gap-2" data-testid="settings-theme-group">
              {THEMES.map((t) => {
                const isActive = currentTheme === t
                return (
                  <button
                    key={t}
                    type="button"
                    data-testid={`settings-theme-${t}`}
                    data-active={isActive}
                    onClick={() => onUpdatePreferences({ theme: t })}
                    className={cn(
                      'flex h-[58px] flex-col justify-between rounded-[8px] border p-2 text-left text-[10px] transition-colors',
                      'border-border bg-card text-card-foreground hover:bg-secondary',
                      isActive && 'border-signal font-semibold ring-1 ring-signal',
                    )}
                  >
                    <span>{lifecycleCopy.settings.themes[t]}</span>
                    <div className="flex items-center gap-1">
                      <span
                        className={cn(
                          'size-2.5 rounded-full border border-black/10',
                          SWATCH_CLASSES[t],
                        )}
                      />
                    </div>
                  </button>
                )
              })}
            </div>

            {/* Editor Text Size */}
            <div className="mt-1 flex min-h-[38px] items-center justify-between gap-4">
              <div className="min-w-0">
                <strong className="block text-[10.5px] font-[580] text-foreground">
                  {lifecycleCopy.settings.editorTextSize.title}
                </strong>
                <span className="mt-0.5 block text-[9px] leading-[1.4] text-faint">
                  {lifecycleCopy.settings.editorTextSize.subtitle}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  disabled={currentTextSize <= 13}
                  aria-label={lifecycleCopy.settings.editorTextSize.decrease}
                  data-testid="settings-text-size-decrease"
                  className="size-[27px] rounded-[6px] text-xs font-medium"
                  onClick={() => {
                    if (currentTextSize > 13) {
                      onUpdatePreferences({ editorTextSize: currentTextSize - 1 })
                    }
                  }}
                >
                  −
                </Button>
                <span
                  data-testid="settings-text-size-value"
                  className="w-12 select-none text-center text-[10.5px] font-medium text-foreground"
                >
                  {currentTextSize} px
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  disabled={currentTextSize >= 24}
                  aria-label={lifecycleCopy.settings.editorTextSize.increase}
                  data-testid="settings-text-size-increase"
                  className="size-[27px] rounded-[6px] text-xs font-medium"
                  onClick={() => {
                    if (currentTextSize < 24) {
                      onUpdatePreferences({ editorTextSize: currentTextSize + 1 })
                    }
                  }}
                >
                  +
                </Button>
              </div>
            </div>
          </div>

          <div className="h-px bg-hairline" />

          {/* Section 2: Writing */}
          <div className="flex flex-col gap-3">
            <div className="text-[10px] font-[650] tracking-[0.01em] text-foreground">
              Writing
            </div>
            <div className="flex min-h-[38px] items-center justify-between gap-4">
              <div className="min-w-0">
                <strong className="block text-[10.5px] font-[580] text-foreground">
                  {lifecycleCopy.settings.wordCount.title}
                </strong>
                <span className="mt-0.5 block text-[9px] leading-[1.4] text-faint">
                  {lifecycleCopy.settings.wordCount.subtitle}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={currentWordCount}
                aria-label={lifecycleCopy.settings.wordCount.title}
                data-testid="settings-word-count-switch"
                onClick={() => {
                  onUpdatePreferences({ showWordCount: !currentWordCount })
                }}
                className={cn(
                  'relative inline-flex h-[18px] w-[30px] shrink-0 cursor-pointer rounded-full p-[2px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-signal',
                  currentWordCount ? 'bg-signal' : 'bg-hairline-strong',
                )}
              >
                <span
                  className={cn(
                    'pointer-events-none block size-[14px] rounded-full bg-paper shadow-[0_1px_3px_rgba(0,0,0,0.16)] transition-transform',
                    currentWordCount ? 'translate-x-[12px]' : 'translate-x-0',
                  )}
                />
              </button>
            </div>
          </div>

          <div className="h-px bg-hairline" />

          {/* Section 3: Interface */}
          <div className="flex flex-col gap-3">
            <div className="text-[10px] font-[650] tracking-[0.01em] text-foreground">
              Interface
            </div>
            <div className="flex min-h-[38px] items-center justify-between gap-4">
              <div className="min-w-0">
                <strong className="block text-[10.5px] font-[580] text-foreground">
                  {lifecycleCopy.settings.rememberSidebar.title}
                </strong>
                <span className="mt-0.5 block text-[9px] leading-[1.4] text-faint">
                  {lifecycleCopy.settings.rememberSidebar.subtitle}
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={currentRememberSidebar}
                aria-label={lifecycleCopy.settings.rememberSidebar.title}
                data-testid="settings-remember-sidebar-switch"
                onClick={() => {
                  const nextRemember = !currentRememberSidebar
                  if (nextRemember) {
                    const current = useUiStore.getState()
                    onUpdatePreferences({
                      rememberSidebarState: true,
                      sidebarSeed: {
                        open: current.sidebarOpen,
                        preferredWidth: current.sidebarPreferredWidth,
                        view: current.sidebarView,
                      },
                    })
                  } else {
                    onUpdatePreferences({
                      rememberSidebarState: false,
                    })
                  }
                }}
                className={cn(
                  'relative inline-flex h-[18px] w-[30px] shrink-0 cursor-pointer rounded-full p-[2px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-signal',
                  currentRememberSidebar ? 'bg-signal' : 'bg-hairline-strong',
                )}
              >
                <span
                  className={cn(
                    'pointer-events-none block size-[14px] rounded-full bg-paper shadow-[0_1px_3px_rgba(0,0,0,0.16)] transition-transform',
                    currentRememberSidebar ? 'translate-x-[12px]' : 'translate-x-0',
                  )}
                />
              </button>
            </div>
          </div>

          <div className="h-px bg-hairline" />

          {/* Section 4: Workspace */}
          <div className="flex flex-col gap-1">
            <div className="text-[10px] font-[650] tracking-[0.01em] text-foreground">
              {lifecycleCopy.settings.workspace.title}
            </div>
            <div className="flex min-h-[38px] items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <strong className="block text-[10.5px] font-[580] text-foreground">
                  {lifecycleCopy.settings.workspace.folderTitle}
                </strong>
                <span
                  data-testid="settings-workspace-path"
                  className="mt-0.5 block truncate text-[9px] leading-[1.4] text-muted-foreground"
                  title={displayWorkspacePath}
                >
                  {displayWorkspacePath}
                </span>
              </div>
              <div className="shrink-0">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="settings-change-workspace-button"
                  className="h-[27px] px-2.5 text-[9.5px]"
                  onClick={onChooseWorkspaceFolder}
                >
                  {lifecycleCopy.settings.workspace.changeButton}
                </Button>
              </div>
            </div>
            <div
              data-testid="settings-workspace-restart-note"
              className={cn(
                'mt-1.5 text-[8.8px]',
                workspaceChangedThisSession
                  ? 'font-medium text-muted-foreground'
                  : 'text-faint',
              )}
            >
              {workspaceChangedThisSession
                ? lifecycleCopy.settings.workspace.restartNoteChanged
                : lifecycleCopy.settings.workspace.restartNote}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
