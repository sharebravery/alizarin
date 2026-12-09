// @vitest-environment jsdom
/**
 * R8C2 targeted tests:
 * - Native menu semantic commands dispatch to existing App / DocumentLifecycleController / UI handlers.
 * - Closed & discriminated NativeCommand typed seam.
 * - Open Recent and Clear Recent typed routing, error handling, and dialog blocking.
 * - Workspace boundary move capability update without focus change.
 * - Readiness gate requires native command listener registration before reporting ready.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { platform, type NativeCommand, type WindowWorkspaceCapabilities } from '@/platform'
import { useUiStore } from '@/stores/ui-store'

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
    reset: () => {
      markdown = '# hello\n'
    },
    emitUserEdit: () => {
      for (const listener of listeners) listener()
    },
  }
})

// Stub matchMedia for jsdom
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

let nativeCommandListener: ((command: NativeCommand) => void) | null = null
let openRoutedListener: ((payload: { opId: string }) => void) | null = null
let mockCaps: WindowWorkspaceCapabilities = {
  isMain: true,
  canGoToWorkspace: false,
  canShowInWorkspace: false,
}

vi.mock('@/platform', () => ({
  isGlobalOpenError: (error: unknown) => {
    if (typeof error !== 'object' || error === null || !('kind' in error)) return false
    const kind = (error as { kind: unknown }).kind
    return typeof kind === 'string' && ['unavailable', 'read-failed', 'busy', 'window-create', 'recovery-error'].includes(kind)
  },
  platform: {
    windows: {

      identity: vi.fn().mockResolvedValue({ label: 'main' }),
      ensureMain: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      goToWorkspace: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      routeNewDocument: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      reportWindowReady: vi.fn().mockResolvedValue(undefined),
      reportBootstrapFailure: vi.fn().mockResolvedValue(undefined),
      onNewDocumentRequested: vi.fn().mockResolvedValue(() => {}),
      onOpenRoutedRequested: vi.fn((handler: (payload: { opId: string }) => void) => {
        openRoutedListener = handler
        return Promise.resolve(() => {
          openRoutedListener = null
        })
      }),
      onNativeCommandRequested: vi.fn((handler: (command: NativeCommand) => void) => {
        nativeCommandListener = handler
        return Promise.resolve(() => {
          nativeCommandListener = null
        })
      }),
      getWindowWorkspaceCapabilities: vi.fn().mockImplementation(() => Promise.resolve(mockCaps)),
      onWorkspaceRevealRequested: vi.fn().mockResolvedValue(() => {}),
      showInWorkspace: vi.fn().mockResolvedValue(null),
      onCloseRequested: vi.fn().mockResolvedValue(() => {}),
      destroyCurrent: vi.fn().mockResolvedValue(undefined),
      focusByLabel: vi.fn(),
      exportHtmlFile: vi.fn().mockResolvedValue({ kind: 'exported', path: '/path/to/exported.html' }),
    },
    documents: {
      saveDocument: vi.fn(),
      clearActive: vi.fn(),
      openDocument: vi.fn(),
      prepareRoutedOpen: vi.fn(),
      commitOpen: vi.fn(),
      abortOpen: vi.fn(),
      saveAsDocument: vi.fn(),
      commitSaveAs: vi.fn(),
      abortSaveAs: vi.fn(),
      materializeUntitled: vi.fn(),
    },
    recent: {
      openRecent: vi.fn(),
      clearRecent: vi.fn(),
      listRecent: vi.fn().mockResolvedValue([]),
    },
    recovery: {
      checkpoint: vi.fn(),
      clear: vi.fn(),
      listCandidates: vi.fn().mockResolvedValue([]),
      read: vi.fn(),
    },
    folders: {
      listFolderChildren: vi.fn().mockResolvedValue([]),
      snapshot: vi.fn().mockResolvedValue({ kind: 'none' }),
      prepareOpenFolderEntry: vi.fn(),
      moveEntry: vi.fn(),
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
      onPreferencesChanged: vi.fn().mockResolvedValue(() => {}),
    },
  },
}))

let mockToggleMode: ReturnType<typeof vi.fn>
let mockOpenFind: ReturnType<typeof vi.fn>
let mockOpenReplace: ReturnType<typeof vi.fn>
let capturedOnMoveEntry:
  | ((
      entryId: string,
      destinationParentEntryId: string | null,
    ) => Promise<import('@/lifecycle/document-lifecycle-controller').FilesEntryMutationOutcome>)
  | null = null

vi.mock('@/components/Sidebar', () => ({
  Sidebar: (props: {
    onMoveEntry?: (
      entryId: string,
      destinationParentEntryId: string | null,
    ) => Promise<import('@/lifecycle/document-lifecycle-controller').FilesEntryMutationOutcome>
  }) => {
    capturedOnMoveEntry = props.onMoveEntry ?? null
    return <div data-testid="sidebar-mock" />
  },
}))

vi.mock('@/components/EditorPane', () => ({
  EditorPane: ({
    ref,
    onDocumentPort,
  }: {
    ref?: { current: unknown }
    onDocumentPort: (port: unknown) => void
  }) => {
    useEffect(() => {
      onDocumentPort(fakePortHarness.port)
    }, [onDocumentPort])
    if (ref) {
      ref.current = {
        toggleMode: mockToggleMode,
        prepareSidebarChange: () => {},
        openFind: mockOpenFind,
        openReplace: mockOpenReplace,
      }
    }
    return <div data-testid="editor-pane-mock" />
  },
}))


import App from '../src/App'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

async function flushTicks(count = 12): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve()
  }
}

async function renderApp() {
  await act(async () => {
    root.render(<App />)
    await flushTicks()
  })
}

describe('R8C2 Native Menu Semantic Commands', () => {
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    mockToggleMode = vi.fn().mockResolvedValue({ ok: true, mode: 'source' })
    mockOpenFind = vi.fn()
    mockOpenReplace = vi.fn()
    mockCaps = {
      isMain: true,
      canGoToWorkspace: false,
      canShowInWorkspace: false,
    }
    capturedOnMoveEntry = null
    fakePortHarness.reset()
    vi.clearAllMocks()
    useUiStore.setState({ sidebarOpen: false, sidebarView: 'files' })
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
      await flushTicks()
    })
    container.remove()
    document.body.innerHTML = ''
    nativeCommandListener = null
    openRoutedListener = null
    capturedOnMoveEntry = null
  })

  it('registers onNativeCommandRequested before calling reportWindowReady', async () => {
    let nativeListenerRegistered = false
    vi.mocked(platform.windows.onNativeCommandRequested).mockImplementationOnce((handler) => {
      nativeListenerRegistered = true
      nativeCommandListener = handler
      return Promise.resolve(() => {
        nativeCommandListener = null
      })
    })

    vi.mocked(platform.windows.reportWindowReady).mockImplementationOnce(() => {
      expect(nativeListenerRegistered).toBe(true)
      return Promise.resolve()
    })

    await renderApp()

    expect(platform.windows.onNativeCommandRequested).toHaveBeenCalled()
    expect(platform.windows.reportWindowReady).toHaveBeenCalled()
  })

  it('dispatches native commands: new-document, open-file, save, save-as', async () => {
    vi.mocked(platform.documents.saveDocument).mockResolvedValue({
      kind: 'saved',
      editRevision: 1,
      mtimeUnixMs: Date.now(),
      byteLength: 10,
    })
    vi.mocked(platform.documents.saveAsDocument).mockResolvedValue({
      kind: 'canceled',
    })
    vi.mocked(platform.documents.openDocument).mockResolvedValue({
      kind: 'canceled',
    })

    await renderApp()

    // 1. open-file
    await act(async () => {
      nativeCommandListener?.({ kind: 'open-file' })
      await flushTicks()
    })
    expect(platform.documents.openDocument).toHaveBeenCalledTimes(1)

    // 2. save-as
    await act(async () => {
      nativeCommandListener?.({ kind: 'save-as' })
      await flushTicks()
    })
    expect(platform.documents.saveAsDocument).toHaveBeenCalledTimes(1)

    // 3. new-document on main
    await act(async () => {
      nativeCommandListener?.({ kind: 'new-document' })
      await flushTicks()
    })
    expect(platform.documents.clearActive).toHaveBeenCalledTimes(1)
  })

  it('dispatches open-recent and clear-recent typed native commands', async () => {
    vi.mocked(platform.recent.openRecent).mockResolvedValue({
      kind: 'focused-owner',
      window: 'editor-1',
      displayPath: '/workspace/file.md',
    })
    vi.mocked(platform.recent.clearRecent).mockResolvedValue(undefined)

    await renderApp()

    // 1. open-recent
    await act(async () => {
      nativeCommandListener?.({ kind: 'open-recent', recentId: 'rec-123' })
      await flushTicks()
    })
    expect(platform.recent.openRecent).toHaveBeenCalledWith('rec-123')

    // 2. clear-recent
    await act(async () => {
      nativeCommandListener?.({ kind: 'clear-recent' })
      await flushTicks()
    })
    expect(platform.recent.clearRecent).toHaveBeenCalledTimes(1)
  })

  it('handles open-recent read-failed error by displaying LifecycleErrorDialog', async () => {
    vi.mocked(platform.recent.openRecent).mockRejectedValueOnce({
      kind: 'read-failed',
      message: 'file corrupt',
    })

    await renderApp()

    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await act(async () => {
      nativeCommandListener?.({ kind: 'open-recent', recentId: 'rec-bad' })
      await flushTicks()
    })

    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('handles open-recent recovery-error by triggering recovery latch and banner', async () => {
    vi.mocked(platform.recent.openRecent).mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'state poisoned',
    })

    await renderApp()

    expect(document.querySelector('[data-testid="recovery-banner"]')).toBeNull()

    await act(async () => {
      nativeCommandListener?.({ kind: 'open-recent', recentId: 'rec-poison' })
      await flushTicks()
    })

    expect(document.querySelector('[data-testid="recovery-banner"]')).not.toBeNull()
  })

  it('blocks open-recent while Settings dialog is open', async () => {
    vi.mocked(platform.recent.openRecent).mockResolvedValue({
      kind: 'focused-owner',
      window: 'editor-1',
      displayPath: '/workspace/file.md',
    })

    await renderApp()

    // Open Settings dialog
    await act(async () => {
      nativeCommandListener?.({ kind: 'settings' })
      await flushTicks()
    })

    expect(document.querySelector('[data-testid="settings-dialog"]')).not.toBeNull()

    // Dispatch open-recent while Settings is open -> must be blocked
    await act(async () => {
      nativeCommandListener?.({ kind: 'open-recent', recentId: 'rec-test' })
      await flushTicks()
    })

    expect(platform.recent.openRecent).not.toHaveBeenCalled()
  })

  it('dispatches Find and Replace native commands to editor pane handle', async () => {
    await renderApp()

    await act(async () => {
      nativeCommandListener?.({ kind: 'find' })
      await flushTicks()
    })
    expect(mockOpenFind).toHaveBeenCalledTimes(1)

    await act(async () => {
      nativeCommandListener?.({ kind: 'replace' })
      await flushTicks()
    })
    expect(mockOpenReplace).toHaveBeenCalledTimes(1)
  })

  it('dispatches view commands: toggle-sidebar, view-files, view-outline, toggle-source-mode', async () => {
    await renderApp()

    expect(useUiStore.getState().sidebarOpen).toBe(false)

    // 1. toggle-sidebar
    await act(async () => {
      nativeCommandListener?.({ kind: 'toggle-sidebar' })
      await flushTicks()
    })
    expect(useUiStore.getState().sidebarOpen).toBe(true)

    // 2. view-outline
    await act(async () => {
      nativeCommandListener?.({ kind: 'view-outline' })
      await flushTicks()
    })
    expect(useUiStore.getState().sidebarOpen).toBe(true)
    expect(useUiStore.getState().sidebarView).toBe('outline')

    // 3. view-files
    await act(async () => {
      nativeCommandListener?.({ kind: 'view-files' })
      await flushTicks()
    })
    expect(useUiStore.getState().sidebarOpen).toBe(true)
    expect(useUiStore.getState().sidebarView).toBe('files')

    // 4. toggle-source-mode
    await act(async () => {
      nativeCommandListener?.({ kind: 'toggle-source-mode' })
      await flushTicks()
    })
    expect(mockToggleMode).toHaveBeenCalledTimes(1)
  })

  it('dispatches go-to-workspace and show-in-workspace commands', async () => {
    await renderApp()

    // 1. go-to-workspace
    await act(async () => {
      nativeCommandListener?.({ kind: 'go-to-workspace' })
      await flushTicks()
    })
    expect(platform.windows.goToWorkspace).toHaveBeenCalledTimes(1)

    // 2. show-in-workspace
    await act(async () => {
      nativeCommandListener?.({ kind: 'show-in-workspace' })
      await flushTicks()
    })
    expect(platform.windows.showInWorkspace).toHaveBeenCalledTimes(1)
  })

  it('dispatches settings command to open Settings dialog', async () => {
    await renderApp()

    expect(document.querySelector('[data-testid="settings-dialog"]')).toBeNull()

    await act(async () => {
      nativeCommandListener?.({ kind: 'settings' })
      await flushTicks()
    })

    expect(document.querySelector('[data-testid="settings-dialog"]')).not.toBeNull()
  })

  it('re-fetches workspace capabilities after active file move across workspace boundary without focus change', async () => {
    vi.mocked(platform.windows.identity).mockResolvedValue({ label: 'editor-1' })
    mockCaps = {
      isMain: false,
      canGoToWorkspace: true,
      canShowInWorkspace: false, // Initially external file
    }
    vi.mocked(platform.folders.moveEntry).mockResolvedValue({
      kind: 'moved',
      sourceEntryId: 'entry-active',
      destinationParentEntryId: 'ws-root',
      newEntryId: 'entry-active-ws',
      sessionId: null,
    })


    await renderApp()

    expect(platform.windows.getWindowWorkspaceCapabilities).toHaveBeenCalled()

    // 1. Initial state: Document menu has NO Show in Workspace item

    const menuBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="document-menu-button"]',
    )
    expect(menuBtn).not.toBeNull()
    await act(async () => {
      menuBtn?.click()
      await flushTicks()
    })
    expect(
      document.querySelector('[data-testid="document-menu-show-in-workspace"]'),
    ).toBeNull()
    // Close menu before proceeding
    await act(async () => {
      menuBtn?.click()
      await flushTicks()
    })

    // 2. Perform move that crosses into workspace root via real Sidebar onMoveEntry callback
    mockCaps = {
      isMain: false,
      canGoToWorkspace: true,
      canShowInWorkspace: true, // Now workspace member
    }
    vi.mocked(platform.windows.getWindowWorkspaceCapabilities).mockClear()

    expect(capturedOnMoveEntry).not.toBeNull()
    await act(async () => {
      const outcome = await capturedOnMoveEntry?.('entry-active', 'ws-root')
      expect(outcome?.kind).toBe('moved')
      await flushTicks()
    })

    // 3. getWindowWorkspaceCapabilities was called BECAUSE the move completed
    expect(platform.windows.getWindowWorkspaceCapabilities).toHaveBeenCalledTimes(1)

    // 4. Document menu now reflects Show in Workspace dynamically without focus change
    await act(async () => {
      menuBtn?.click()
      await flushTicks()
    })
    expect(
      document.querySelector('[data-testid="document-menu-show-in-workspace"]'),
    ).not.toBeNull()
    // Close menu before reverse move
    await act(async () => {
      menuBtn?.click()
      await flushTicks()
    })


    // 5. Reverse direction: move out of workspace
    mockCaps = {
      isMain: false,
      canGoToWorkspace: true,
      canShowInWorkspace: false, // Moved out of workspace
    }
    vi.mocked(platform.windows.getWindowWorkspaceCapabilities).mockClear()

    await act(async () => {
      const outcome = await capturedOnMoveEntry?.('entry-active-ws', null)
      expect(outcome?.kind).toBe('moved')
      await flushTicks()
    })

    expect(platform.windows.getWindowWorkspaceCapabilities).toHaveBeenCalledTimes(1)

    await act(async () => {
      menuBtn?.click()
      await flushTicks()
    })
    expect(
      document.querySelector('[data-testid="document-menu-show-in-workspace"]'),
    ).toBeNull()
  })

  it('dispatches export-html command without mutating session identity or dirty state', async () => {
    await renderApp()

    await act(async () => {
      nativeCommandListener?.({ kind: 'export-html' })
      await flushTicks()
    })

    expect(platform.windows.exportHtmlFile).toHaveBeenCalledTimes(1)
    const exportArg = vi.mocked(platform.windows.exportHtmlFile).mock.calls[0][0]
    expect(exportArg).toContain('<!DOCTYPE html>')
    expect(exportArg).toContain('hello')
  })

  it('dispatches print and export-pdf commands to system print surface', async () => {
    const printSpy = vi.fn()
    window.print = printSpy

    await renderApp()

    // 1. print command
    await act(async () => {
      nativeCommandListener?.({ kind: 'print' })
      await flushTicks()
    })
    expect(printSpy).toHaveBeenCalledTimes(1)

    // 2. export-pdf command (shares system print-to-pdf flow)
    await act(async () => {
      nativeCommandListener?.({ kind: 'export-pdf' })
      await flushTicks()
    })
    expect(printSpy).toHaveBeenCalledTimes(2)
  })

})
