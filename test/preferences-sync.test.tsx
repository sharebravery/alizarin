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

const fakePort: DocumentPort = {
  getMarkdown: vi.fn((): EditorResult<string> => ({ ok: true, markdown: '# Hello World\nThis is Alizarin.' })),
  replaceMarkdown: vi.fn((): EditorResult => ({ ok: true })),
  setMarkdown: vi.fn((): EditorResult<void> => ({ ok: true, markdown: '' })),
  focus: vi.fn((): EditorResult => ({ ok: true })),
  setEditable: vi.fn((): EditorResult => ({ ok: true })),
  isComposing: vi.fn(() => false),
  onCompositionEnd: vi.fn(() => () => {}),
  getMode: vi.fn(() => 'wysiwyg'),
  isDestroyed: vi.fn(() => false),
  onUserEdit: vi.fn((_cb: () => void) => () => {}),
}

vi.mock('@/platform', () => ({
  platform: {
    windows: {
      identity: vi.fn().mockResolvedValue({ label: 'main', isMain: true }),
      ensureMain: vi.fn().mockResolvedValue(true),
      goToWorkspace: vi.fn().mockResolvedValue(true),
      routeNewDocument: vi.fn().mockResolvedValue(undefined),
      reportWindowReady: vi.fn().mockResolvedValue(undefined),
      reportBootstrapFailure: vi.fn().mockResolvedValue(undefined),
      onCloseRequested: vi.fn().mockResolvedValue(() => {}),
      onNewDocumentRequested: vi.fn().mockResolvedValue(() => {}),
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

async function flush(count = 6): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('Preferences live appearance and cross-window sync (R8A3)', () => {
  beforeEach(() => {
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

  it('loads preferences on mount and sets data-theme and --editor-size', async () => {
    document.documentElement.dataset.platform = 'darwin'
    act(() => {
      root.render(<App />)
    })
    await flush()

    expect(document.documentElement.dataset.theme).toBe('pure')
    expect(document.documentElement.style.getPropertyValue('--editor-size')).toBe('16px')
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

  it('opens Settings dialog via Cmd+, shortcut', async () => {
    act(() => {
      root.render(<App />)
    })
    await flush()

    expect(document.querySelector('[data-testid="settings-dialog"]')).toBeNull()

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true, bubbles: true }))
    })
    await flush()

    expect(document.querySelector('[data-testid="settings-dialog"]')).not.toBeNull()
  })
})
