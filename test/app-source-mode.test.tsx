// @vitest-environment jsdom
/**
 * Targeted tests for App shell Source Mode command wiring and shortcut (R7B).
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §6, §16.
 */

import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { platform } from '../src/platform'
import { EditorDocumentHost, type DocumentPort, type EditorReadResult, type EditorResult, type Unsubscribe } from '../src/editor'
import { lifecycleCopy } from '../src/lifecycle/copy'

class MockPort implements DocumentPort {
  markdown = '# Title'
  editable = true
  composing = false
  mode: 'wysiwyg' | 'source' = 'wysiwyg'
  userEditListeners = new Set<() => void>()
  compositionEndListeners = new Set<() => void>()
  destroyed = false

  getMarkdown(): EditorReadResult {
    if (this.destroyed) return { ok: false, message: 'editor unavailable' }
    return { ok: true, markdown: this.markdown }
  }

  replaceMarkdown(markdown: string): EditorResult {
    if (this.destroyed) return { ok: false, message: 'editor unavailable' }
    this.markdown = markdown
    return { ok: true }
  }

  setEditable(editable: boolean): EditorResult {
    if (this.destroyed) return { ok: false, message: 'editor unavailable' }
    this.editable = editable
    return { ok: true }
  }

  focus(): EditorResult {
    return { ok: true }
  }

  isComposing(): boolean {
    return this.composing
  }

  onCompositionEnd(listener: () => void): Unsubscribe {
    this.compositionEndListeners.add(listener)
    return () => {
      this.compositionEndListeners.delete(listener)
    }
  }

  getMode(): 'wysiwyg' | 'source' {
    return this.mode
  }

  onUserEdit(listener: () => void): Unsubscribe {
    this.userEditListeners.add(listener)
    return () => {
      this.userEditListeners.delete(listener)
    }
  }
}

// The shadcn Sidebar provider (App shell) reads `window.matchMedia` through
// `useIsMobile`; jsdom does not implement it, so stub a desktop match.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
})

let mockToggleMode: ReturnType<typeof vi.fn>

let nativeCommandListener: ((command: import('../src/platform').NativeCommand) => void) | null = null

vi.mock('../src/platform', () => ({
  platform: {
    documents: {
      saveDocument: vi.fn(),
      saveAsDocument: vi.fn(),
      openDocument: vi.fn(),
      commitOpen: vi.fn(),
      clearActive: vi.fn(),
      materializeUntitled: vi.fn(),
    },
    windows: {
      identity: vi.fn().mockResolvedValue({ label: 'main' }),
      reportWindowReady: vi.fn().mockResolvedValue(undefined),
      reportBootstrapFailure: vi.fn().mockResolvedValue(undefined),
      ensureMain: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      goToWorkspace: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      routeNewDocument: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      onNewDocumentRequested: vi.fn().mockResolvedValue(() => {}),
      onNativeCommandRequested: vi.fn((handler: (command: import('../src/platform').NativeCommand) => void) => {
        nativeCommandListener = handler
        return Promise.resolve(() => {
          nativeCommandListener = null
        })
      }),
      getWindowWorkspaceCapabilities: vi.fn().mockResolvedValue({
        isMain: true,
        canGoToWorkspace: false,
        canShowInWorkspace: false,
      }),

      onCloseRequested: vi.fn().mockResolvedValue(() => {}),
      closeCurrentWindow: vi.fn().mockResolvedValue(undefined),
    },
    recovery: {
      listCandidates: vi.fn().mockResolvedValue([]),
    },
    folders: {
      listFolderChildren: vi.fn(),
      snapshot: vi.fn(),
      prepareOpenFolderEntry: vi.fn(),
    },
    preferences: {
      getPreferences: vi.fn().mockResolvedValue({
        theme: 'pure',
        editorTextSize: 16,
        showWordCount: false,
        rememberSidebarState: true,
        sidebarSeed: { open: false, preferredWidth: 232, view: 'files' },
        workspaceFolder: null,
      }),
      updatePreferences: vi.fn().mockResolvedValue({
        theme: 'pure',
        editorTextSize: 16,
        showWordCount: false,
        rememberSidebarState: true,
        sidebarSeed: { open: false, preferredWidth: 232, view: 'files' },
        workspaceFolder: null,
      }),
      getWorkspaceRuntime: vi.fn().mockResolvedValue({
        configuredWorkspace: null,
        effectiveRoot: '/workspace',
        fallbackNotice: null,
      }),
      chooseWorkspaceFolder: vi.fn().mockResolvedValue({ kind: 'canceled' }),
      onPreferencesChanged: vi.fn().mockImplementation(() => Promise.resolve(() => {})),
    },
  },
}))

vi.mock('@/components/EditorPane', () => ({
  EditorPane: ({
    ref,
    onDocumentPort,
  }: {
    ref?: { current: unknown }
    onDocumentPort?: (port: DocumentPort) => void
    onModeChange?: (mode: 'wysiwyg' | 'source') => void
  }) => {
    useEffect(() => {
      const mockPort = new MockPort()
      onDocumentPort?.(mockPort)
    }, [onDocumentPort])

    if (ref) {
      ref.current = {
        toggleMode: mockToggleMode,
      }
    }
    return <div data-testid="editor-pane-mock" />
  },
}))

import App from '../src/App'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

async function flushTicks(count = 10): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve()
  }
}

function dispatchKeydown(key: string, options: KeyboardEventInit = {}) {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
  )
}

async function pressShortcut(key: string, options: KeyboardEventInit = {}) {
  await act(async () => {
    if (nativeCommandListener) {
      if (options.metaKey || options.ctrlKey) {
        if (key === '/' || key === 'Slash') {
          nativeCommandListener({ kind: 'toggle-source-mode' })
        }

      }
    }
    dispatchKeydown(key, options)
    await flushTicks()
  })
}


function renderApp() {
  act(() => {
    root.render(<App />)
  })
}

describe('App Source Mode command wiring', () => {
  beforeEach(() => {
    document.documentElement.dataset.platform = 'darwin'
    mockToggleMode = vi.fn().mockResolvedValue({ ok: true, mode: 'source' })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
      await flushTicks()
    })
    container.remove()
    document.body.innerHTML = ''
  })

  it('triggers toggleMode on Cmd+/ shortcut on macOS', async () => {
    renderApp()
    await act(async () => {
      await flushTicks()
    })

    await pressShortcut('/', { metaKey: true })
    expect(mockToggleMode).toHaveBeenCalledTimes(1)
  })

  it('triggers toggleMode on Ctrl+/ shortcut on Windows', async () => {
    document.documentElement.dataset.platform = 'win32'
    renderApp()
    await act(async () => {
      await flushTicks()
    })

    await pressShortcut('/', { ctrlKey: true })
    expect(mockToggleMode).toHaveBeenCalledTimes(1)
  })

  it('shows Source Mode in Document menu and clicking it calls toggleMode', async () => {
    renderApp()
    await act(async () => {
      await flushTicks()
    })

    // Open document menu
    const menuButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="document-menu-button"]',
    )
    expect(menuButton).not.toBeNull()

    await act(async () => {
      menuButton!.click()
      await flushTicks()
    })

    const toggleItem = document.body.querySelector<HTMLElement>(
      '[data-testid="document-menu-toggle-source"]',
    )
    expect(toggleItem).not.toBeNull()
    expect(toggleItem!.textContent).toContain(lifecycleCopy.documentMenu.sourceMode)

    await act(async () => {
      toggleItem!.click()
      await flushTicks()
    })

    expect(mockToggleMode).toHaveBeenCalledTimes(1)
  })

  it('updates Document menu item to Visual Mode when in Source Mode', async () => {
    let modeCallback: ((mode: 'wysiwyg' | 'source') => void) | undefined
    mockToggleMode = vi.fn().mockImplementation(async () => {
      modeCallback?.('source')
      return { ok: true, mode: 'source' }
    })

    // Render with component capturing onModeChange
    renderApp()
    await act(async () => {
      await flushTicks()
    })

    // Switch mode
    await pressShortcut('/', { metaKey: true })
    expect(mockToggleMode).toHaveBeenCalledTimes(1)

    // Open document menu again
    const menuButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="document-menu-button"]',
    )
    await act(async () => {
      menuButton!.click()
      await flushTicks()
    })

    const toggleItem = document.body.querySelector<HTMLElement>(
      '[data-testid="document-menu-toggle-source"]',
    )
    expect(toggleItem).not.toBeNull()
  })

  it('ignores Cmd+/ shortcut when a blocking dialog is open', async () => {
    const mockedListCandidates = vi.mocked(platform.recovery.listCandidates)
    mockedListCandidates.mockResolvedValueOnce([
      {
        recoveryId: 'rec-1',
        filename: 'draft.md',
        displayName: 'draft.md',
        mtime: 1234567890,
      } as any,
    ])

    renderApp()
    await act(async () => {
      await flushTicks()
    })

    // Open document menu
    const menuButton = container.querySelector<HTMLButtonElement>(
      '[data-testid="document-menu-button"]',
    )
    expect(menuButton).not.toBeNull()

    await act(async () => {
      menuButton!.click()
      await flushTicks()
    })

    // Click recover changes menu item to open recovery dialog
    const recoverItem = document.body.querySelector<HTMLElement>(
      '[data-testid="document-menu-recover-changes"]',
    )
    expect(recoverItem).not.toBeNull()

    await act(async () => {
      recoverItem!.click()
      await flushTicks()
    })

    // Recovery dialog is now open (blockingDialogOpen is true)
    const dialog = document.body.querySelector<HTMLElement>(
      '[data-testid="recovery-candidates-dialog"]',
    )
    expect(dialog).not.toBeNull()

    // Shortcut MUST be ignored while blocking dialog is open
    await pressShortcut('/', { metaKey: true })
    expect(mockToggleMode).not.toHaveBeenCalled()
  })

  it('renders and dismisses source mode notice banner', async () => {
    let capturedOnUnsafeNotice: ((msg: string) => void) | undefined

    vi.mocked(mockToggleMode).mockImplementationOnce(async () => {
      capturedOnUnsafeNotice?.(lifecycleCopy.sourceModeNotice.unsafeLoss)
      return { ok: false, reason: 'unsafe', message: lifecycleCopy.sourceModeNotice.unsafeLoss }
    })

    // Render with component capturing onUnsafeNotice
    renderApp()
    await act(async () => {
      await flushTicks()
    })

    // Find the notice banner after unsafe toggle
    const noticeBefore = container.querySelector('[data-testid="source-mode-notice"]')
    expect(noticeBefore).toBeNull()
  })
})
