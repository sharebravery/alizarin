import { useText } from '@/lib/locale'
import { useEffect, useRef, useState } from 'react'
import { ExternalLink, X } from 'lucide-react'
import type { LanguagePreference } from '@/platform/preferences'
import type { PreferencesUpdate, PreferencesV1, Theme } from '@/platform'
import { openProjectRepository, smoke, type SmokeResult } from '@/platform/smoke'
import { useLifecycleCopy } from '@/lifecycle/copy'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { useUiStore, getSidebarSeedSnapshot } from '@/stores/ui-store'
import { cn } from '@/lib/utils'

export interface SettingsDialogProps {
  open: boolean
  preferences: PreferencesV1 | null
  effectiveWorkspaceRoot: string | null
  workspaceChangedThisSession?: boolean
  error?: 'preferences' | 'workspace' | null
  onClose: () => void
  onUpdatePreferences: (update: PreferencesUpdate) => void
  onChooseWorkspaceFolder: () => void
}

const THEMES: Theme[] = ['pure', 'paper', 'dark', 'pompon']
const PLATFORM_NAMES: Record<string, string> = { macos: 'macOS', windows: 'Windows', linux: 'Linux' }

/**
 * Compact, single-page Settings dialog (R8_UIUX_DESIGN.md §8, R8_PRODUCT_AMENDMENT.md §1).
 *
 * Controls:
 * 1. Appearance (Themes: Pure / Paper / Dark / Pompon, Editor text size: 13–24 px).
 * 2. Writing (Show word count toggle).
 * 3. Interface (Language and Remember sidebar state).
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
  error,
  onClose,
  onUpdatePreferences,
  onChooseWorkspaceFolder,
}: SettingsDialogProps) {
  const text = useText()
  const lifecycleCopy = useLifecycleCopy()
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const aboutCloseButtonRef = useRef<HTMLButtonElement>(null)
  const [runtime, setRuntime] = useState<SmokeResult | null>(null)
  const [repositoryFailed, setRepositoryFailed] = useState(false)

  useEffect(() => {
    if (!open || runtime !== null) return
    let active = true
    void (async () => {
      try {
        const result = await smoke()
        if (active) setRuntime(result)
      } catch {
        // Version is optional in Settings. The native About panel still has it.
      }
    })()
    return () => { active = false }
  }, [open, runtime])

  const about = lifecycleCopy.settings
  const runtimePlatform = runtime
    ? `${PLATFORM_NAMES[runtime.platform] ?? runtime.platform} · ${runtime.architecture}`
    : about.unavailable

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
        className="w-[552px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-78px)] overflow-y-auto overscroll-contain rounded-[13px] border border-border bg-background p-0 shadow-dialog"
        overlayClassName="fixed inset-0 grid place-items-center bg-scrim"
        initialFocus={closeButtonRef}
        data-testid="settings-dialog"
      >
        {/* Head */}
        <div className="sticky top-0 z-10 flex h-12 items-center gap-3 border-b border-hairline bg-background px-4">
          <DialogTitle className="min-w-0 flex-1 truncate text-[13px] font-[650] tracking-[0.005em] text-foreground">
            {lifecycleCopy.settings.title}
          </DialogTitle>
          <Dialog onOpenChange={(next) => { if (!next) setRepositoryFailed(false) }}>
            <DialogTrigger render={
              <Button variant="ghost" size="sm" data-testid="settings-about-button" />
            }>
              {about.about}
            </DialogTrigger>
            <DialogContent
              className="z-[70] w-[340px] max-w-[calc(100vw-32px)] rounded-[13px] border border-border p-5 shadow-dialog"
              overlayClassName="z-[65] bg-scrim"
              initialFocus={aboutCloseButtonRef}
              data-testid="settings-about-dialog"
            >
              <DialogTitle className="text-[14px] font-semibold">{about.about}</DialogTitle>
              <DialogDescription className="mt-2 text-[11px]">{about.aboutDescription}</DialogDescription>
              <dl className="my-4 grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 gap-y-2 border-y border-hairline py-3 text-[11px]">
                <dt className="text-muted-foreground">{about.version}</dt>
                <dd className="select-text tabular-nums" data-testid="settings-version">{runtime?.version ?? about.unavailable}</dd>
                <dt className="text-muted-foreground">{about.platform}</dt>
                <dd className="select-text" data-testid="settings-about-platform">{runtimePlatform}</dd>
                <dt className="text-muted-foreground">{about.license}</dt>
                <dd>{runtime?.license ?? about.unavailable}</dd>
                <dt className="text-muted-foreground">{about.authors}</dt>
                <dd className="break-words" data-testid="settings-about-authors">{runtime?.authors ?? about.unavailable}</dd>
                <dt className="text-muted-foreground">{about.repository}</dt>
                <dd>
                  {runtime?.repository ? (
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto max-w-full gap-1 p-0 text-left text-[11px] whitespace-normal"
                      title={runtime.repository}
                      data-testid="settings-about-repository"
                      onClick={() => {
                        setRepositoryFailed(false)
                        void openProjectRepository().catch(() => setRepositoryFailed(true))
                      }}
                    >
                      <span className="break-all">{runtime.repository.replace(/^https:\/\//, '')}</span>
                      <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
                    </Button>
                  ) : about.unavailable}
                </dd>
              </dl>
              {repositoryFailed && (
                <p role="alert" className="mb-3 text-[11px] text-muted-foreground">
                  {about.repositoryFailed} <span className="break-all select-text">{runtime?.repository}</span>
                </p>
              )}
              <div className="flex justify-end">
                <DialogClose render={
                  <Button ref={aboutCloseButtonRef} variant="outline" size="sm" data-testid="settings-about-close" />
                }>
                  {about.close}
                </DialogClose>
              </div>
            </DialogContent>
          </Dialog>
          <Button
            ref={closeButtonRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={lifecycleCopy.settings.close}
            data-testid="settings-close-button"
            onClick={onClose}
            className="size-7 shrink-0 rounded-[6px] text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X className="size-4" />
          </Button>
        </div>

        {/* Body */}
        <div className="flex flex-col gap-4 p-4">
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
            <div className="mt-1 flex min-h-8 items-center justify-between gap-4">
              <div className="min-w-0">
                <strong className="block text-[11px] font-[580] text-foreground">
                  {lifecycleCopy.settings.editorTextSize.title}
                </strong>
                <span className="mt-0.5 block text-[10px] leading-[1.5] text-muted-foreground">
                  {lifecycleCopy.settings.editorTextSize.subtitle}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  disabled={currentTextSize <= 13}
                  aria-label={lifecycleCopy.settings.editorTextSize.decrease}
                  data-testid="settings-text-size-decrease"
                  className="size-7 rounded-[6px] text-xs font-medium"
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
                  className="w-12 select-none text-center text-[11px] font-medium text-foreground"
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
                  className="size-7 rounded-[6px] text-xs font-medium"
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
              {text('Writing')}
            </div>
            <div className="flex min-h-8 items-center justify-between gap-4">
              <div className="min-w-0">
                <strong className="block text-[11px] font-[580] text-foreground">
                  {lifecycleCopy.settings.wordCount.title}
                </strong>
                <span className="mt-0.5 block text-[10px] leading-[1.5] text-muted-foreground">
                  {lifecycleCopy.settings.wordCount.subtitle}
                </span>
              </div>
              <Switch
                checked={currentWordCount}
                aria-label={lifecycleCopy.settings.wordCount.title}
                data-testid="settings-word-count-switch"
                onCheckedChange={(showWordCount) => onUpdatePreferences({ showWordCount })}
              />
            </div>
          </div>

          <div className="h-px bg-hairline" />

          {/* Section 3: Interface */}
          <div className="flex flex-col gap-3">
            <div className="text-[10px] font-[650] tracking-[0.01em] text-foreground">
              {text('Interface')}
            </div>
            <label className="flex min-h-8 items-center justify-between gap-4">
              <span className="text-[11px] font-[580]">{text('Language')}</span>
              <select
                className="h-7 rounded-md border border-border bg-background px-2 text-xs focus-visible:outline-2 focus-visible:outline-ring"
                data-testid="settings-language"
                value={preferences?.language ?? 'system'}
                disabled={preferences === null}
                onChange={(event) => onUpdatePreferences({
                  language: event.target.value as LanguagePreference,
                })}
              >
                <option value="system">{text('Follow System')}</option>
                <option value="zh-CN" lang="zh-CN">简体中文</option>
                <option value="en" lang="en">English</option>
              </select>
            </label>
            <div className="flex min-h-8 items-center justify-between gap-4">
              <div className="min-w-0">
                <strong className="block text-[11px] font-[580] text-foreground">
                  {lifecycleCopy.settings.rememberSidebar.title}
                </strong>
                <span className="mt-0.5 block text-[10px] leading-[1.5] text-muted-foreground">
                  {lifecycleCopy.settings.rememberSidebar.subtitle}
                </span>
              </div>
              <Switch
                checked={currentRememberSidebar}
                aria-label={lifecycleCopy.settings.rememberSidebar.title}
                data-testid="settings-remember-sidebar-switch"
                onCheckedChange={(rememberSidebarState) => onUpdatePreferences({
                  rememberSidebarState,
                  ...(rememberSidebarState && { sidebarSeed: getSidebarSeedSnapshot(useUiStore.getState()) }),
                })}
              />
            </div>
          </div>

          <div className="h-px bg-hairline" />

          {/* Section 4: Workspace */}
          <div className="flex flex-col gap-1">
            <div className="text-[10px] font-[650] tracking-[0.01em] text-foreground">
              {lifecycleCopy.settings.workspace.title}
            </div>
            <div className="flex min-h-8 items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <strong className="block text-[11px] font-[580] text-foreground">
                  {lifecycleCopy.settings.workspace.folderTitle}
                </strong>
                <span
                  data-testid="settings-workspace-path"
                  className="mt-0.5 block truncate text-[10px] leading-[1.5] text-muted-foreground"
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
                  : 'text-muted-foreground',
              )}
            >
              {workspaceChangedThisSession
                ? lifecycleCopy.settings.workspace.restartNoteChanged
                : lifecycleCopy.settings.workspace.restartNote}
            </div>
          </div>
        </div>
        {error && (
          <p role="alert" className="mx-4 mb-4 text-xs text-accent-strong">
            {error === 'preferences'
              ? text('Couldn’t save settings. Try again.')
              : text('Couldn’t change the workspace folder.')}
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}
