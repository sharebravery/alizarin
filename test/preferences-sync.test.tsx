// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DocumentPort, EditorResult } from '@/editor'
import type { PreferencesV1 } from '@/platform'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

// Mock platform
const mockPreferences: PreferencesV1 = {
  theme: 'pure',
  editorTextSize: 16,
  showWordCount: false,
  rememberSidebarState: true,
  sidebarSeed: {
    open: false,
    preferredWidth: 232,
    view: 'files',
  },
  workspaceFolder: null,
}

let preferencesChangeListener: ((prefs: PreferencesV1) => void) | null = null
let userEditListener: (() => void) | null = null
let currentMarkdown = '# Hello World\nThis is Alizarin.'

const fakePort: DocumentPort = {
  getMarkdown: vi.fn((): EditorResult<string> => ({ ok: true, markdown: currentMarkdown })),
  replaceMarkdown: vi.fn((md: string): EditorResult => {
    currentMarkdown = md
    return { ok: true }
  }),
  setMarkdown: vi.fn((): EditorResult<void> => ({ ok: true, markdown: '' })),
  focus: vi.fn((): EditorResult => ({ ok: true })),
  setEditable: vi.fn((): EditorResult => ({ ok: true })),
  isComposing: vi.fn(() => false),
  onCompositionEnd: vi.fn(() => () => {}),
  getMode: vi.fn(() => 'wysiwyg'),
  isDestroyed: vi.fn(() => false),
  onUserEdit: vi.fn((cb: () => void) => {
    userEditListener = cb
    return () => {
      userEditListener = null
    }
  }),
}

const mockedReportWindowReady = vi.fn().mockResolvedValue(undefined)
const mockedReportBootstrapFailure = vi.fn().mockResolvedValue(undefined)
const mockedRouteNewDocument = vi.fn().mockResolvedValue(undefined)
let windowIdentity = { label: 'main', isMain: true }
let nativeCommandListener: ((command: import('@/platform').NativeCommand) => void) | null = null


vi.mock('@/platform', () => ({
  platform: {
    windows: {
      identity: vi.fn().mockImplementation(() => Promise.resolve(windowIdentity)),
      ensureMain: vi.fn().mockResolvedValue(true),
      goToWorkspace: vi.fn().mockResolvedValue(true),
      routeNewDocument: (...args: unknown[]) => mockedRouteNewDocument(...args),
      reportWindowReady: (...args: unknown[]) => mockedReportWindowReady(...args),
      reportBootstrapFailure: (...args: unknown[]) => mockedReportBootstrapFailure(...args),
      onCloseRequested: vi.fn().mockResolvedValue(() => {}),
      onNewDocumentRequested: vi.fn().mockResolvedValue(() => {}),
      onNativeCommandRequested: vi.fn((handler: (command: import('@/platform').NativeCommand) => void) => {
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

    },

    recovery: {
      checkpoint: vi.fn(),
      clear: vi.fn(),
      listCandidates: vi.fn().mockResolvedValue([]),
      read: vi.fn(),
    },
    folders: {
      listFolderChildren: vi.fn().mockResolvedValue([]),
      snapshot: vi.fn().mockResolvedValue([]),
      prepareOpenFolderEntry: vi.fn(),
    },
    preferences: {
      getPreferences: vi.fn().mockImplementation(() => Promise.resolve({ ...mockPreferences })),
      updatePreferences: vi.fn().mockImplementation((update) => {
        Object.assign(mockPreferences, update)
        return Promise.resolve({ ...mockPreferences })
      }),
      getWorkspaceRuntime: vi.fn().mockResolvedValue({
        configuredWorkspace: null,
        effectiveRoot: '/default/workspace',
        fallbackNotice: null,
      }),
      chooseWorkspaceFolder: vi.fn().mockResolvedValue({ kind: 'canceled' }),
      onPreferencesChanged: vi.fn().mockImplementation((cb) => {
        preferencesChangeListener = cb
        return Promise.resolve(() => {
          preferencesChangeListener = null
        })
      }),
    },
  },
}))

vi.mock('@/components/EditorPane', () => ({
  EditorPane: ({ onDocumentPort }: { onDocumentPort: (port: unknown) => void }) => {
    useEffect(() => {
      onDocumentPort(fakePort)
    }, [onDocumentPort])
    return <div data-testid="editor-pane" />
  },
}))

import App from '@/App'
import { platform } from '@/platform'

async function flush(count = 8): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('Preferences live appearance and cross-window sync (R8A3)', () => {
  beforeEach(() => {
    windowIdentity = { label: 'main', isMain: true }
    currentMarkdown = '# Hello World\nThis is Alizarin.'
    mockedReportWindowReady.mockClear()
    mockedReportBootstrapFailure.mockClear()
    mockedRouteNewDocument.mockClear()
    vi.mocked(fakePort.getMarkdown).mockClear()
    vi.mocked(platform.preferences.getPreferences).mockReset()
    vi.mocked(platform.preferences.getPreferences).mockImplementation(() =>
      Promise.resolve({ ...mockPreferences }),
    )

    Object.assign(mockPreferences, {
      theme: 'pure',
      editorTextSize: 16,
      showWordCount: false,
      rememberSidebarState: true,
      sidebarSeed: {
        open: false,
        preferredWidth: 232,
        view: 'files',
      },
      workspaceFolder: null,
    })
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
    document.documentElement.dataset.theme = 'pure'
    document.documentElement.dataset.platform = 'darwin'
    document.documentElement.style.setProperty('--editor-size', '16px')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('loads preferences on mount and sets data-theme and --editor-size before reporting window ready', async () => {
    Object.assign(mockPreferences, {
      theme: 'dark',
      editorTextSize: 22,
    })

    act(() => {
      root.render(<App />)
    })
    await flush()

    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.style.getPropertyValue('--editor-size')).toBe('22px')
    expect(mockedReportWindowReady).toHaveBeenCalledTimes(1)
  })

  it('shows the startup Workspace fallback once and lets the user dismiss it', async () => {
    vi.mocked(platform.preferences.getWorkspaceRuntime).mockResolvedValueOnce({
      effectiveRoot: '/default/workspace',
      fallbackNotice: { configuredPath: '/offline/workspace', reason: 'Configured folder unavailable' },
    })

    act(() => { root.render(<App />) })
    await flush()

    const notice = container.querySelector('[data-testid="workspace-fallback-notice"]')
    expect(notice?.querySelector('[role="status"]')?.textContent).toBe(
      'The selected Workspace folder is unavailable. Using the default Workspace.',
    )
    act(() => { notice?.querySelector('button')?.click() })
    expect(container.querySelector('[data-testid="workspace-fallback-notice"]')).toBeNull()

    act(() => { preferencesChangeListener?.({ ...mockPreferences, theme: 'dark' }) })
    expect(container.querySelector('[data-testid="workspace-fallback-notice"]')).toBeNull()
  })

  it('handles getPreferences vs onPreferencesChanged race by buffering event and applying over stale snapshot', async () => {
    let resolveGetPreferences: ((p: PreferencesV1) => void) | null = null
    vi.mocked(platform.preferences.getPreferences).mockImplementation(
      () =>
        new Promise<PreferencesV1>((resolve) => {
          resolveGetPreferences = resolve
        }),
    )

    act(() => {
      root.render(<App />)
    })
    await flush(2)

    // Listener is installed first; an event arrives while getPreferences is in-flight
    expect(preferencesChangeListener).not.toBeNull()
    act(() => {
      preferencesChangeListener?.({
        ...mockPreferences,
        theme: 'pompon',
        editorTextSize: 18,
      })
    })

    // Now stale getPreferences snapshot resolves with older data
    act(() => {
      resolveGetPreferences?.({
        ...mockPreferences,
        theme: 'paper',
        editorTextSize: 14,
      })
    })
    await flush()

    // The newer buffered event wins over the stale getPreferences snapshot
    expect(document.documentElement.dataset.theme).toBe('pompon')
    expect(document.documentElement.style.getPropertyValue('--editor-size')).toBe('18px')
    expect(mockedReportWindowReady).toHaveBeenCalledTimes(1)
  })

  it('fails bootstrap closed when preferences retrieval fails', async () => {
    vi.mocked(platform.preferences.getPreferences).mockRejectedValue(
      new Error('Disk read failure'),
    )

    act(() => {
      root.render(<App />)
    })
    await flush()

    expect(mockedReportBootstrapFailure).toHaveBeenCalledWith(
      expect.stringContaining('preferences initialization failed: Disk read failure'),
    )
    expect(mockedReportWindowReady).not.toHaveBeenCalled()
  })

  it('updates live DOM appearance when preferences-changed event is emitted', async () => {
    act(() => {
      root.render(<App />)
    })
    await flush()

    expect(preferencesChangeListener).not.toBeNull()

    // Simulate cross-window preferences update (e.g. from another window)
    act(() => {
      preferencesChangeListener?.({
        ...mockPreferences,
        theme: 'pompon',
        editorTextSize: 20,
      })
    })
    await flush()

    expect(document.documentElement.dataset.theme).toBe('pompon')
    expect(document.documentElement.style.getPropertyValue('--editor-size')).toBe('20px')
  })

  it('displays word count in Titlebar when showWordCount is true', async () => {
    act(() => {
      root.render(<App />)
    })
    await flush()

    // Initially showWordCount is false
    expect(document.querySelector('[data-testid="titlebar-word-count"]')).toBeNull()

    // Change preferences to show word count
    act(() => {
      preferencesChangeListener?.({
        ...mockPreferences,
        showWordCount: true,
      })
    })
    await flush()

    const wordCountEl = document.querySelector('[data-testid="titlebar-word-count"]')
    expect(wordCountEl).not.toBeNull()
    // "# Hello World\nThis is Alizarin." -> Hello (1) + World (1) + This (1) + is (1) + Alizarin (1) = 5 words
    expect(wordCountEl?.textContent).toBe('5 words')
  })

  it('recalculates word count across edits without double-reading markdown', async () => {
    Object.assign(mockPreferences, { showWordCount: true })
    currentMarkdown = 'Document Alpha with four words'

    act(() => {
      root.render(<App />)
    })
    await flush()

    const wordCountEl = document.querySelector('[data-testid="titlebar-word-count"]')
    expect(wordCountEl?.textContent).toBe('5 words')

    const readCallsBefore = vi.mocked(fakePort.getMarkdown).mock.calls.length

    // Simulate single user edit
    currentMarkdown = 'SingleWord'
    act(() => {
      userEditListener?.()
    })
    await flush()

    expect(document.querySelector('[data-testid="titlebar-word-count"]')?.textContent).toBe('1 word')
    // Proves exact single recount for word count (+ 1 from autosave checkpoint)
    expect(vi.mocked(fakePort.getMarkdown).mock.calls.length).toBe(readCallsBefore + 2)
  })

  it('blocks background document/editor shortcuts while Settings dialog is open', async () => {
    windowIdentity = { label: 'secondary', isMain: false }

    act(() => {
      root.render(<App />)
    })
    await flush()

    // Open Settings dialog
    act(() => {
      nativeCommandListener?.({ kind: 'settings' })
    })
    await flush()

    expect(document.querySelector('[data-testid="settings-dialog"]')).not.toBeNull()

    // Try sending new-document while Settings dialog is open
    act(() => {
      nativeCommandListener?.({ kind: 'new-document' })
    })
    await flush()

    // Cmd+N was blocked by Settings dialog modal guard
    expect(mockedRouteNewDocument).not.toHaveBeenCalled()

    // Close Settings dialog
    const closeBtn = document.querySelector<HTMLButtonElement>('[data-testid="settings-close-button"]')
    act(() => {
      closeBtn?.click()
    })
    await flush()

    expect(document.querySelector('[data-testid="settings-dialog"]')).toBeNull()

    // Now Cmd+N should execute normally
    act(() => {
      nativeCommandListener?.({ kind: 'new-document' })
    })
    await flush()


    expect(mockedRouteNewDocument).toHaveBeenCalledTimes(1)
  })


  it('opens Settings dialog via sidebar settings button', async () => {
    act(() => {
      root.render(<App />)
    })
    await flush()

    expect(document.querySelector('[data-testid="settings-dialog"]')).toBeNull()

    const sidebarSettingsBtn = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-settings-button"]')
    expect(sidebarSettingsBtn).not.toBeNull()

    act(() => {
      sidebarSettingsBtn?.click()
    })
    await flush()

    expect(document.querySelector('[data-testid="settings-dialog"]')).not.toBeNull()
  })
})
