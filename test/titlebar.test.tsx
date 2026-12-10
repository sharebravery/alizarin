// @vitest-environment jsdom
//
// R4E4D + R4F titlebar coverage (DESIGN_HANDOFF §20, §23.7):
//
// - no file → `Untitled`;
// - file → basename only, never the full path;
// - dirty → one quiet dot;
// - conflict/error → subdued warning indicator with an accessible label;
// - saving → transient Saving… which takes priority over warning/dirty;
// - clean/idle → no extra status;
// - the overflow menu renders all six document commands (including the
//   R6.5A Open Folder… entry), routes each to its
//   handler and closes itself on action/Escape (outside dismissal is owned by
//   the Base UI modal menu primitive);
// - status is derived only from the DocumentLifecycleState prop.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { Titlebar, type TitlebarProps } from '../src/components/Titlebar'
import type { DocumentLifecycleState } from '../src/lifecycle/document-lifecycle-controller'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

const mockedInvoke = vi.mocked(invoke)

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

function state(overrides: Partial<DocumentLifecycleState> = {}): DocumentLifecycleState {
  return {
    sessionId: 'session-1',
    displayPath: null,
    dirty: false,
    editRevision: 0,
    saveState: 'idle',
    transitionState: 'idle',
    ...overrides,
  }
}

function renderTitlebar(
  lifecycleState: DocumentLifecycleState | null,
  handlers: Partial<
    Pick<
      TitlebarProps,
      | 'onNewDocument'
      | 'onOpenFile'
      | 'onSave'
      | 'onSaveAs'
      | 'hasRecoveryCandidates'
      | 'onRecoverChanges'
      | 'onGoToWorkspace'
      | 'onOpenSettings'
      | 'showWordCount'
      | 'wordCount'
      | 'isMain'
      | 'onOpenError'
    >
  > = {},
): TitlebarProps {
  const props: TitlebarProps = {
    state: lifecycleState,
    isMain: true,
    onNewDocument: vi.fn(),
    onOpenFile: vi.fn(),
    onSave: vi.fn(),
    onSaveAs: vi.fn(),
    hasRecoveryCandidates: false,
    onRecoverChanges: vi.fn(),
    onGoToWorkspace: vi.fn(),
    onOpenSettings: undefined,
    showWordCount: false,
    wordCount: null,
    onOpenError: vi.fn(),
    ...handlers,
  }
  act(() => {
    root.render(<Titlebar {...props} />)
  })
  return props
}

function docName(): HTMLElement | null {
  return container.querySelector('[data-testid="titlebar-doc-name"]')
}

function dirtyDot(): HTMLElement | null {
  return container.querySelector('[data-testid="titlebar-dirty-dot"]')
}

function savingLabel(): HTMLElement | null {
  return container.querySelector('[data-testid="titlebar-saving"]')
}

function warningIndicator(): HTMLElement | null {
  return container.querySelector('[data-testid="titlebar-warning"]')
}

function menuButton(): HTMLButtonElement {
  return container.querySelector(
    '[data-testid="document-menu-button"]',
  ) as HTMLButtonElement
}

function menuItem(testid: string): HTMLElement | null {
  return document.querySelector(`[data-testid="${testid}"]`)
}

function openMenu() {
  act(() => {
    menuButton().click()
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  mockedInvoke.mockClear()
  vi.useRealTimers()
})

describe('Titlebar document identity and status', () => {
  it('renders Untitled for a window with no file identity', () => {
    renderTitlebar(state({ displayPath: null }))

    expect(docName()?.textContent).toBe('Untitled')
    expect(container.textContent).not.toContain('Alizarin')
  })

  it('renders Untitled when no lifecycle state has been received yet', () => {
    renderTitlebar(null)

    expect(docName()?.textContent).toBe('Untitled')
  })

  it('renders only the filename basename, never the full path', () => {
    renderTitlebar(
      state({ displayPath: '/Users/alizarin/Notes/Draft Note.md' }),
    )

    expect(docName()?.textContent).toBe('Draft Note.md')
    expect(container.textContent).not.toContain('/Users')
  })

  it('shows a quiet dirty dot beside the name when dirty', () => {
    renderTitlebar(state({ dirty: true, saveState: 'idle' }))

    expect(dirtyDot()).not.toBeNull()
    expect(dirtyDot()?.getAttribute('aria-label')).toBe('Unsaved changes')
    expect(savingLabel()).toBeNull()
    expect(warningIndicator()).toBeNull()
  })

  it('shows Saving… only if the write lasts long enough to need feedback', () => {
    vi.useFakeTimers()
    renderTitlebar(state({ saveState: 'saving' }))
    expect(savingLabel()).toBeNull()
    renderTitlebar(state())
    act(() => vi.advanceTimersByTime(250))
    expect(savingLabel()).toBeNull()

    renderTitlebar(state({ saveState: 'saving' }))
    act(() => vi.advanceTimersByTime(250))
    expect(savingLabel()?.textContent).toBe('Saving…')
    expect(warningIndicator()).toBeNull()
  })

  it('Saving… takes priority over the dirty dot and the warning indicator', () => {
    vi.useFakeTimers()
    renderTitlebar(state({ dirty: true, saveState: 'saving' }))

    act(() => vi.advanceTimersByTime(250))
    expect(savingLabel()).not.toBeNull()
    expect(dirtyDot()).toBeNull()
    expect(warningIndicator()).toBeNull()
  })

  it('shows a subdued warning indicator for conflict with an accessible label', () => {
    renderTitlebar(state({ saveState: 'conflict' }))

    const warning = warningIndicator()
    expect(warning).not.toBeNull()
    expect(warning?.getAttribute('aria-label')).toBe('Save conflict')
    // R6B UI migration: icon-only controls use the shadcn Tooltip, not the
    // browser `title` attribute as the primary tooltip interaction.
    expect(warning?.hasAttribute('title')).toBe(false)
    expect(dirtyDot()).toBeNull()
    expect(savingLabel()).toBeNull()
  })

  it('shows the warning indicator for a save error', () => {
    renderTitlebar(state({ saveState: 'error' }))

    expect(warningIndicator()?.getAttribute('aria-label')).toBe('Save error')
  })

  it('warning outranks the dirty dot; dirty returns once the warning clears', () => {
    renderTitlebar(state({ dirty: true, saveState: 'error' }))
    expect(warningIndicator()).not.toBeNull()
    expect(dirtyDot()).toBeNull()

    renderTitlebar(state({ dirty: true, saveState: 'idle' }))
    expect(warningIndicator()).toBeNull()
    expect(dirtyDot()).not.toBeNull()
  })

  it('hides the warning indicator during recovery-error (the banner is the surface)', () => {
    renderTitlebar(state({ saveState: 'error', transitionState: 'recovery-error' }))

    expect(warningIndicator()).toBeNull()
    expect(dirtyDot()).toBeNull()
  })

  it('warning indicator click reopens the existing error surface through onOpenError', () => {
    const handlers = renderTitlebar(state({ saveState: 'conflict' }))

    act(() => {
      ;(warningIndicator() as HTMLButtonElement).click()
    })

    expect(handlers.onOpenError).toHaveBeenCalledTimes(1)
  })

  it('clean idle shows no extra status', () => {
    renderTitlebar(state({ dirty: false, saveState: 'idle' }))

    expect(dirtyDot()).toBeNull()
    expect(savingLabel()).toBeNull()
    expect(warningIndicator()).toBeNull()
    expect(docName()?.textContent).toBe('Untitled')
  })

  it('never calls any platform API just to render status', () => {
    renderTitlebar(state({ displayPath: '/tmp/quiet.md', dirty: true }))

    expect(mockedInvoke).not.toHaveBeenCalled()
  })
})

describe('Titlebar overflow menu (R4F)', () => {
  it('is closed by default and opens on the overflow button', () => {
    renderTitlebar(state())

    expect(menuItem('document-menu')).toBeNull()
    expect(menuButton().getAttribute('aria-expanded')).toBe('false')

    openMenu()

    expect(menuItem('document-menu')).not.toBeNull()
    expect(menuButton().getAttribute('aria-expanded')).toBe('true')
  })

  it('renders all four core document commands in the main window compact overflow menu', () => {
    renderTitlebar(state(), { isMain: true })
    openMenu()

    const menu = menuItem('document-menu')
    expect(menu?.getAttribute('role')).toBe('menu')
    for (const testid of [
      'document-menu-new',
      'document-menu-open',
      'document-menu-save',
      'document-menu-save-as',
    ]) {
      expect(menuItem(testid)).not.toBeNull()
    }
    expect(menuItem('document-menu-go-to-workspace')).toBeNull()
    expect(menuItem('document-menu-new-window')).toBeNull()
    expect(menuItem('document-menu-open-folder')).toBeNull()
    expect(menu?.querySelectorAll('[role="menuitem"]')).toHaveLength(4)
  })

  it('renders Go to Workspace in secondary window and routes to onGoToWorkspace', () => {
    const handlers = renderTitlebar(state(), { isMain: false })
    openMenu()

    const menu = menuItem('document-menu')
    expect(menu?.querySelectorAll('[role="menuitem"]')).toHaveLength(5)
    const goToWsItem = menuItem('document-menu-go-to-workspace')
    expect(goToWsItem).not.toBeNull()
    expect(goToWsItem?.textContent).toContain('Go to Workspace')

    act(() => {
      ;(goToWsItem as HTMLButtonElement).click()
    })

    expect(handlers.onGoToWorkspace).toHaveBeenCalledTimes(1)
    expect(menuItem('document-menu')).toBeNull()
  })

  it('routes each command to its handler and closes the menu', () => {
    const handlers = renderTitlebar(state())
    const cases: Array<[string, () => void]> = [
      ['document-menu-new', handlers.onNewDocument],
      ['document-menu-open', handlers.onOpenFile],
      ['document-menu-save', handlers.onSave],
      ['document-menu-save-as', handlers.onSaveAs],
    ]

    for (const [testid, handler] of cases) {
      openMenu()
      act(() => {
        ;(menuItem(testid) as HTMLButtonElement).click()
      })

      expect(handler).toHaveBeenCalledTimes(1)
      expect(menuItem('document-menu')).toBeNull()
    }
  })

  it('closes on Escape without running a command', () => {
    const handlers = renderTitlebar(state())
    openMenu()

    const menu = menuItem('document-menu') as HTMLElement
    act(() => {
      menu.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })

    expect(menuItem('document-menu')).toBeNull()
    expect(handlers.onNewDocument).not.toHaveBeenCalled()
  })

  it('renders Recover Changes… when hasRecoveryCandidates is true and routes to onRecoverChanges', () => {
    const handlers = renderTitlebar(state(), { hasRecoveryCandidates: true })
    openMenu()

    const menu = menuItem('document-menu')
    expect(menu?.querySelectorAll('[role="menuitem"]')).toHaveLength(5)
    const recoverItem = menuItem('document-menu-recover-changes')
    expect(recoverItem).not.toBeNull()
    expect(recoverItem?.textContent).toContain('Recover Changes…')

    act(() => {
      ;(recoverItem as HTMLButtonElement).click()
    })

    expect(handlers.onRecoverChanges).toHaveBeenCalledTimes(1)
    expect(menuItem('document-menu')).toBeNull()
  })

  it('does not render Recover Changes… when hasRecoveryCandidates is false', () => {
    renderTitlebar(state(), { hasRecoveryCandidates: false })
    openMenu()

    expect(menuItem('document-menu-recover-changes')).toBeNull()
    expect(menuItem('document-menu')?.querySelectorAll('[role="menuitem"]')).toHaveLength(4)
  })

  it('renders Settings… menu item and routes to onOpenSettings', () => {
    const onOpenSettings = vi.fn()
    renderTitlebar(state(), { onOpenSettings })
    openMenu()

    const settingsItem = menuItem('document-menu-settings')
    expect(settingsItem).not.toBeNull()
    expect(settingsItem?.textContent).toContain('Settings…')

    act(() => {
      ;(settingsItem as HTMLButtonElement).click()
    })

    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    expect(menuItem('document-menu')).toBeNull()
  })

  it('renders Go to Workspace with shortcut and routes to onGoToWorkspace for secondary window', () => {
    document.documentElement.dataset.platform = 'darwin'
    const onGoToWorkspace = vi.fn()
    renderTitlebar(state(), { isMain: false, onGoToWorkspace })
    openMenu()

    const goToWorkspaceItem = menuItem('document-menu-go-to-workspace')
    expect(goToWorkspaceItem).not.toBeNull()
    expect(goToWorkspaceItem?.textContent).toContain('Go to Workspace')
    expect(goToWorkspaceItem?.textContent).toContain('⇧⌘H')

    act(() => {
      ;(goToWorkspaceItem as HTMLButtonElement).click()
    })

    expect(onGoToWorkspace).toHaveBeenCalledTimes(1)
    expect(menuItem('document-menu')).toBeNull()
  })

  it('renders Show in Workspace for secondary window when canShowInWorkspace is true', () => {
    const onShowInWorkspace = vi.fn()
    act(() => {
      root.render(
        <Titlebar
          state={state()}
          isMain={false}
          canShowInWorkspace={true}
          onShowInWorkspace={onShowInWorkspace}
          onNewDocument={vi.fn()}
          onOpenFile={vi.fn()}
          onSave={vi.fn()}
          onSaveAs={vi.fn()}
          onOpenError={vi.fn()}
        />,
      )
    })
    openMenu()

    const showItem = menuItem('document-menu-show-in-workspace')
    expect(showItem).not.toBeNull()
    expect(showItem?.textContent).toContain('Show in Workspace')

    act(() => {
      ;(showItem as HTMLButtonElement).click()
    })

    expect(onShowInWorkspace).toHaveBeenCalledTimes(1)
    expect(menuItem('document-menu')).toBeNull()
  })

  it('does not render Show in Workspace for main window or when canShowInWorkspace is false', () => {
    const onShowInWorkspace = vi.fn()
    // Main window
    act(() => {
      root.render(
        <Titlebar
          state={state()}
          isMain={true}
          canShowInWorkspace={true}
          onShowInWorkspace={onShowInWorkspace}
          onNewDocument={vi.fn()}
          onOpenFile={vi.fn()}
          onSave={vi.fn()}
          onSaveAs={vi.fn()}
          onOpenError={vi.fn()}
        />,
      )
    })
    openMenu()
    expect(menuItem('document-menu-show-in-workspace')).toBeNull()

    // Secondary window with canShowInWorkspace = false
    act(() => {
      root.render(
        <Titlebar
          state={state()}
          isMain={false}
          canShowInWorkspace={false}
          onShowInWorkspace={onShowInWorkspace}
          onNewDocument={vi.fn()}
          onOpenFile={vi.fn()}
          onSave={vi.fn()}
          onSaveAs={vi.fn()}
          onOpenError={vi.fn()}
        />,
      )
    })
    openMenu()
    expect(menuItem('document-menu-show-in-workspace')).toBeNull()
  })

  it('renders word count when showWordCount is true and wordCount is provided', () => {
    renderTitlebar(state(), { showWordCount: true, wordCount: 1 })
    const countEl = container.querySelector('[data-testid="titlebar-word-count"]')
    expect(countEl).not.toBeNull()
    expect(countEl?.textContent).toBe('1 word')

    renderTitlebar(state(), { showWordCount: true, wordCount: 42 })
    const countEl2 = container.querySelector('[data-testid="titlebar-word-count"]')
    expect(countEl2?.textContent).toBe('42 words')
  })

  it('hides word count when showWordCount is false or wordCount is null', () => {
    renderTitlebar(state(), { showWordCount: false, wordCount: 42 })
    expect(container.querySelector('[data-testid="titlebar-word-count"]')).toBeNull()

    renderTitlebar(state(), { showWordCount: true, wordCount: null })
    expect(container.querySelector('[data-testid="titlebar-word-count"]')).toBeNull()
  })
})


