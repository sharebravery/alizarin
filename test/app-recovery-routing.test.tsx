// @vitest-environment jsdom
//
// R6B review blocker 4 - App-level regression: a typed folder
// `recovery-error` (folder_snapshot) must route into the existing lifecycle
// recovery path:
//
// - existing lifecycle state becomes recovery-error (RecoveryErrorBanner);
// - the editor is readonly (port.setEditable(false));
// - document operations are blocked (Save never reaches Rust);
// - the existing RecoveryErrorBanner Close Window action is present.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { platform } from '@/platform'

const fakePortHarness = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  let markdown = '# hello\n'
  const port = {
    getMarkdown: vi.fn(() => ({ ok: true as const, markdown })),
    replaceMarkdown: vi.fn((next: string) => {
      markdown = next
      return { ok: true as const }
    }),
    setEditable: vi.fn(() => ({ ok: true as const })),
    focus: vi.fn(() => ({ ok: true as const })),
    isComposing: vi.fn(() => false),
    onCompositionEnd: vi.fn(() => () => {}),
    getMode: vi.fn(() => 'wysiwyg' as const),
    onUserEdit: vi.fn((listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }),
  }
  return {
    port,
    setMarkdown: (next: string) => {
      markdown = next
    },
    emitUserEdit: () => {
      for (const listener of listeners) listener()
    },
  }
})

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

let nativeCommandListener: ((command: import('@/platform').NativeCommand) => void) | null = null

vi.mock('@/platform', () => ({
  platform: {
    windows: {
      identity: vi.fn().mockResolvedValue({ label: 'main' }),
      reportWindowReady: vi.fn().mockResolvedValue(undefined),
      reportBootstrapFailure: vi.fn().mockResolvedValue(undefined),
      ensureMain: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      goToWorkspace: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      routeNewDocument: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      onNewDocumentRequested: vi.fn().mockResolvedValue(() => {}),
      onOpenRoutedRequested: vi.fn().mockResolvedValue(() => {}),
      onWorkspaceRevealRequested: vi.fn().mockResolvedValue(() => {}),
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

      onCloseRequested: vi.fn(),
      destroyCurrent: vi.fn(),
      focusByLabel: vi.fn(),
    },


    documents: {
      saveDocument: vi.fn(),
      clearActive: vi.fn(),
      openDocument: vi.fn(),
      commitOpen: vi.fn(),
      abortOpen: vi.fn(),
      saveAsDocument: vi.fn(),
      commitSaveAs: vi.fn(),
      abortSaveAs: vi.fn(),
      materializeUntitled: vi.fn(),
    },
    folders: {
      listFolderChildren: vi.fn(),
      snapshot: vi.fn(),
      prepareOpenFolderEntry: vi.fn(),
    },
    recovery: {
      checkpoint: vi.fn(),
      clear: vi.fn(),
      listCandidates: vi.fn(),
      read: vi.fn(),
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
  EditorPane: ({ onDocumentPort }: { onDocumentPort: (port: unknown) => void }) => {
    useEffect(() => {
      onDocumentPort(fakePortHarness.port)
    }, [onDocumentPort])
    return null
  },
}))

import App from '../src/App'

const mockedSnapshot = vi.mocked(platform.folders.snapshot)
const mockedSaveDocument = vi.mocked(platform.documents.saveDocument)
const mockedOnCloseRequested = vi.mocked(platform.windows.onCloseRequested)
const mockedListCandidates = vi.mocked(platform.recovery.listCandidates)
const mockedReadRecovery = vi.mocked(platform.recovery.read)
const mockedCheckpoint = vi.mocked(platform.recovery.checkpoint)
const mockedClearActive = vi.mocked(platform.documents.clearActive)
const mockedOpenDocument = vi.mocked(platform.documents.openDocument)
const mockedCommitOpen = vi.mocked(platform.documents.commitOpen)
const mockedMaterializeUntitled = vi.mocked(platform.documents.materializeUntitled)

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

async function flushTicks(count = 12): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve()
  }
}

describe('App folder recovery-error routing (R6B)', () => {
  beforeEach(() => {
    document.documentElement.dataset.platform = 'darwin'
    fakePortHarness.port.setEditable.mockClear()
    fakePortHarness.port.getMarkdown.mockClear()
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedSnapshot.mockReset()
    mockedSnapshot.mockRejectedValue({
      kind: 'recovery-error',
      message: 'poisoned Documents lock',
    })
    mockedOnCloseRequested.mockReset()
    mockedOnCloseRequested.mockResolvedValue(undefined)
    mockedListCandidates.mockReset()
    mockedListCandidates.mockResolvedValue([])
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

  it('routes folder recovery-error into the existing lifecycle recovery path', async () => {
    act(() => {
      root.render(<App />)
    })
    await act(async () => {
      await flushTicks()
    })

    // The existing RecoveryErrorBanner path is active.
    const banner = document.querySelector('[data-testid="recovery-banner"]')
    expect(banner).not.toBeNull()
    expect(document.querySelector('[data-testid="recovery-close-window"]')).not.toBeNull()

    // The editor is readonly through the existing fail-closed latch.
    expect(fakePortHarness.port.setEditable).toHaveBeenCalledWith(false)

    // Document operations are blocked: Save never reaches Rust.
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 's',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await act(async () => {
      await flushTicks()
    })
    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(fakePortHarness.port.getMarkdown).not.toHaveBeenCalled()
  })
})

describe('App recovery candidates access (R6.5D1)', () => {
  beforeEach(() => {
    fakePortHarness.port.setEditable.mockClear()
    fakePortHarness.port.getMarkdown.mockClear()
    fakePortHarness.port.replaceMarkdown.mockClear()
    mockedSaveDocument.mockReset()
    mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
    mockedClearActive.mockReset()
    mockedClearActive.mockResolvedValue({ kind: 'cleared' })
    mockedSnapshot.mockReset()
    mockedSnapshot.mockResolvedValue({
      folderPath: '/tmp/test',
      folderDisplayName: 'test',
      roots: [],
    })
    mockedOnCloseRequested.mockReset()
    mockedOnCloseRequested.mockResolvedValue(undefined)
    mockedListCandidates.mockReset()
    mockedReadRecovery.mockReset()
    mockedOpenDocument.mockReset()
    mockedCommitOpen.mockReset()
    mockedMaterializeUntitled.mockReset()
    mockedMaterializeUntitled.mockResolvedValue({ kind: 'superseded' })
    mockedCheckpoint.mockReset()
    mockedCheckpoint.mockResolvedValue({ recoveryId: 'recovery-default-id' })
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

  it('shows RecoveryNoticeBanner and Document menu item when candidates exist, and opens dialog on Review', async () => {
    mockedListCandidates.mockResolvedValue([
      {
        recoveryId: 'rec-1',
        status: 'ready',
        displayName: 'MyDraft.md',
        updatedAtUnixMs: 1700000000000,
      },
    ])
    mockedReadRecovery.mockResolvedValue({
      recoveryId: 'rec-1',
      markdown: '# Recovered from crash\n',
      editRevision: 5,
      displayName: 'MyDraft.md',
    })

    act(() => {
      root.render(<App />)
    })
    await act(async () => {
      await flushTicks()
    })

    // Notice banner is visible
    const banner = document.querySelector('[data-testid="recovery-notice-banner"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('Recovered changes are available')

    // Document menu contains Recover Changes…
    const menuButton = document.querySelector(
      '[data-testid="document-menu-button"]',
    ) as HTMLButtonElement
    act(() => {
      menuButton.click()
    })
    expect(
      document.querySelector('[data-testid="document-menu-recover-changes"]'),
    ).not.toBeNull()

    // Click Review on the banner to open dialog
    const reviewButton = document.querySelector(
      '[data-testid="recovery-notice-review"]',
    ) as HTMLButtonElement
    act(() => {
      reviewButton.click()
    })
    await act(async () => {
      await flushTicks()
    })

    const dialog = document.querySelector('[data-testid="recovery-candidates-dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('MyDraft.md')

    // Click Open on candidate
    const openCandidateBtn = document.querySelector(
      '[data-testid="recovery-candidate-open"]',
    ) as HTMLButtonElement
    act(() => {
      openCandidateBtn.click()
    })
    await act(async () => {
      await flushTicks()
    })

    expect(mockedReadRecovery).toHaveBeenCalledWith('rec-1')
    expect(fakePortHarness.port.replaceMarkdown).toHaveBeenCalledWith(
      '# Recovered from crash\n',
    )
    expect(document.querySelector('[data-testid="titlebar-doc-name"]')?.textContent).toBe(
      'Recovered — MyDraft.md',
    )
  })

  it('hides RecoveryNoticeBanner when no candidates exist', async () => {
    mockedListCandidates.mockResolvedValue([])

    act(() => {
      root.render(<App />)
    })
    await act(async () => {
      await flushTicks()
    })

    expect(document.querySelector('[data-testid="recovery-notice-banner"]')).toBeNull()
  })

  it('discovers recovery records during same session after quiet transition without restarting', async () => {
    mockedListCandidates.mockResolvedValue([])

    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'selected',
      opId: 'op-open-live',
      displayPath: 'live.md',
    })
    mockedCommitOpen.mockResolvedValueOnce({
      kind: 'committed',
      sessionId: 'session-open-live',
      displayPath: 'live.md',
      markdown: '# live\n',
    })

    act(() => {
      root.render(<App />)
    })
    await act(async () => {
      await flushTicks()
    })

    // Initially, no notice banner because listCandidates was []
    expect(document.querySelector('[data-testid="recovery-notice-banner"]')).toBeNull()

    // Open a file
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'o',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await act(async () => {
      await flushTicks()
    })

    // User makes edits in the opened file
    fakePortHarness.setMarkdown('# live edits that will conflict\n')
    act(() => {
      fakePortHarness.emitUserEdit()
    })

    mockedCheckpoint.mockResolvedValue({ recoveryId: 'rec-live-discovered' })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })
    mockedListCandidates.mockResolvedValue([
      {
        recoveryId: 'rec-live-discovered',
        status: 'ready',
        displayName: 'live.md',
        updatedAtUnixMs: Date.now(),
      },
    ])

    // User triggers New (Cmd+N) -> Quiet New proceeds with journal-only protection
    act(() => {
      nativeCommandListener?.({ kind: 'new-document' })
    })

    await act(async () => {
      await flushTicks(30)
    })


    // Notice banner is NOW visible in the same session without restart!
    const banner = document.querySelector('[data-testid="recovery-notice-banner"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent).toContain('Recovered changes are available')
  })
})

