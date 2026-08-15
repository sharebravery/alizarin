import { useState } from 'react'
import { useUiStore } from '@/stores/ui-store'
import { lifecycleCopy } from '@/lifecycle/copy'
import type { DocumentLifecycleState } from '@/lifecycle/document-lifecycle-controller'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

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
 * R6 replaces the hand-rolled menu with the shadcn/ui DropdownMenu primitive
 * on Base UI, restyled with the existing Alizarin `.menu` classes; commands,
 * shortcut display and callbacks are unchanged. The menu is non-modal (the
 * `.menu-backdrop` keeps consuming outside clicks exactly like before),
 * outside press/Escape close through the primitive's own dismissal flow, and
 * `finalFocus={false}` preserves the previous no-focus-restore behavior. The
 * titlebar itself keeps no bottom border so it and the editor form one
 * continuous visual plane (DESIGN_HANDOFF §8).
 *
 * `data-tauri-drag-region` makes the strip draggable in Tauri's webview,
 * replacing the Electron-only `-webkit-app-region` hint (which WKWebView
 * ignores). Interactive children such as the buttons stay clickable.
 */
export type TitlebarProps = {
  /** Lifecycle snapshot owned by the App's DocumentLifecycleController. */
  state: DocumentLifecycleState | null
  onNewDocument: () => void
  onOpenFile: () => void
  onSave: () => void
  onSaveAs: () => void
  onNewWindow: () => void
  /** Reopen the existing recoverable conflict/error dialog, when active. */
  onOpenError: () => void
}

export function Titlebar({
  state,
  onNewDocument,
  onOpenFile,
  onSave,
  onSaveAs,
  onNewWindow,
  onOpenError,
}: TitlebarProps) {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen)
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)
  const [menuOpen, setMenuOpen] = useState(false)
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
    newWindow: isMac ? '⇧⌘N' : 'Ctrl+Shift+N',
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
        {!saving && !conflictOrError && dirty && (
          <span
            className="dirty-dot"
            data-testid="titlebar-dirty-dot"
            aria-label={lifecycleCopy.titlebarStatus.dirty}
          />
        )}
        <span className="doc-name" data-testid="titlebar-doc-name">
          {fileName}
        </span>
        {saving && (
          <span className="saving-label" data-testid="titlebar-saving">
            {lifecycleCopy.titlebarStatus.saving}
          </span>
        )}
        {!saving && conflictOrError && (
          <button
            type="button"
            className="titlebar-warning"
            data-testid="titlebar-warning"
            aria-label={warningLabel}
            title={lifecycleCopy.titlebarStatus.showError}
            onClick={onOpenError}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M8 2.2 14.4 13H1.6L8 2.2Z"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
              <path
                d="M8 6.4v3"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
              <circle cx="8" cy="11.2" r="0.9" fill="currentColor" />
            </svg>
          </button>
        )}
      </div>

      <DropdownMenu open={menuOpen} modal={false} onOpenChange={setMenuOpen}>
        <div className="title-right">
          <DropdownMenuTrigger
            type="button"
            className="icon-btn"
            aria-label={lifecycleCopy.documentMenu.openMenu}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title={lifecycleCopy.documentMenu.openMenu}
            data-testid="document-menu-button"
          >
            <span className="more-dot" aria-hidden="true">
              •••
            </span>
          </DropdownMenuTrigger>
        </div>
        {menuOpen && <div className="menu-backdrop" onClick={closeMenu} />}
        <DropdownMenuContent
          className="menu"
          data-testid="document-menu"
          align="end"
          side="bottom"
          sideOffset={-2}
          finalFocus={false}
        >
          <DropdownMenuItem
            render={<button type="button" />}
            nativeButton
            data-testid="document-menu-new"
            onClick={() => run(onNewDocument)}
          >
            <span>{lifecycleCopy.documentMenu.newDocument}</span>
            <span className="shortcut">{shortcut.newDocument}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            render={<button type="button" />}
            nativeButton
            data-testid="document-menu-open"
            onClick={() => run(onOpenFile)}
          >
            <span>{lifecycleCopy.documentMenu.openFile}</span>
            <span className="shortcut">{shortcut.openFile}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            render={<button type="button" />}
            nativeButton
            data-testid="document-menu-save"
            onClick={() => run(onSave)}
          >
            <span>{lifecycleCopy.documentMenu.save}</span>
            <span className="shortcut">{shortcut.save}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            render={<button type="button" />}
            nativeButton
            data-testid="document-menu-save-as"
            onClick={() => run(onSaveAs)}
          >
            <span>{lifecycleCopy.documentMenu.saveAs}</span>
            <span className="shortcut">{shortcut.saveAs}</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator className="menu-separator" />
          <DropdownMenuItem
            render={<button type="button" />}
            nativeButton
            data-testid="document-menu-new-window"
            onClick={() => run(onNewWindow)}
          >
            <span>{lifecycleCopy.documentMenu.newWindow}</span>
            <span className="shortcut">{shortcut.newWindow}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  )
}
