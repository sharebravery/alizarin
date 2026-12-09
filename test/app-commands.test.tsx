// @vitest-environment jsdom
//
// R4F command wiring coverage:
//
// - keyboard shortcuts route to the existing DocumentLifecycleController /
//   platform boundary (New/Open/Save/Save As/New Window);
// - Cmd/Ctrl+S on an Untitled document routes through the native Save As
//   flow instead of a raw save;
// - the titlebar warning indicator reopens the SAME LifecycleErrorDialog for
//   a still-actionable save conflict, and Save As… / Keep Editing keep the
//   existing dialog semantics.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, StrictMode, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { platform } from '@/platform'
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

let openRoutedListener: ((payload: { opId: string }) => void) | null = null
let nativeCommandListener: ((command: import('@/platform').NativeCommand) => void) | null = null

vi.mock('@/platform', () => ({
  platform: {
    windows: {
      identity: vi.fn(),
      ensureMain: vi.fn(),
      goToWorkspace: vi.fn(),
      routeNewDocument: vi.fn(),
      reportWindowReady: vi.fn(),
      reportBootstrapFailure: vi.fn(),
      onNewDocumentRequested: vi.fn(),
      onOpenRoutedRequested: vi.fn((handler: (payload: { opId: string }) => void) => {
        openRoutedListener = handler
        return Promise.resolve(() => {
          openRoutedListener = null
        })
      }),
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

      onWorkspaceRevealRequested: vi.fn().mockResolvedValue(() => {}),
      showInWorkspace: vi.fn(),
      onCloseRequested: vi.fn(),
      destroyCurrent: vi.fn(),
      focusByLabel: vi.fn(),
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
    recovery: {
      checkpoint: vi.fn(),
      clear: vi.fn(),
      listCandidates: vi.fn(),
      read: vi.fn(),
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
        configuredWorkspace: '/workspace',
        effectiveRoot: '/workspace',
        fallbackNotice: null,
      }),
      chooseWorkspaceFolder: vi.fn().mockResolvedValue({ kind: 'canceled' }),
      onPreferencesChanged: vi.fn().mockResolvedValue(() => {}),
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

const mockedIdentity = vi.mocked(platform.windows.identity)
const mockedEnsureMain = vi.mocked(platform.windows.ensureMain)
const mockedGoToWorkspace = vi.mocked(platform.windows.goToWorkspace)
const mockedRouteNewDocument = vi.mocked(platform.windows.routeNewDocument)
const mockedReportWindowReady = vi.mocked(platform.windows.reportWindowReady)
const mockedReportBootstrapFailure = vi.mocked(platform.windows.reportBootstrapFailure)
const mockedOnNewDocumentRequested = vi.mocked(platform.windows.onNewDocumentRequested)
const mockedSaveDocument = vi.mocked(platform.documents.saveDocument)
const mockedSaveAsDocument = vi.mocked(platform.documents.saveAsDocument)
const mockedOpenDocument = vi.mocked(platform.documents.openDocument)
const mockedPrepareRoutedOpen = vi.mocked(platform.documents.prepareRoutedOpen)
const mockedCommitOpen = vi.mocked(platform.documents.commitOpen)
const mockedClearActive = vi.mocked(platform.documents.clearActive)
const mockedOnCloseRequested = vi.mocked(platform.windows.onCloseRequested)
const mockedFolderSnapshot = vi.mocked(platform.folders.snapshot)
const mockedListFolderChildren = vi.mocked(platform.folders.listFolderChildren)
const mockedMaterializeUntitled = vi.mocked(
  platform.documents.materializeUntitled,
)

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

async function flushTicks(count = 12): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve()
  }
}

function dispatchKeydown(key: string, options: KeyboardEventInit = {}) {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
  )
}

/** Dispatch a shortcut and flush the full controller promise chain inside act. */
async function pressShortcut(key: string, options: KeyboardEventInit = {}) {
  await act(async () => {
    dispatchKeydown(key, options)
    await flushTicks()
  })
}




async function renderApp() {
  await act(async () => {
    root.render(<App />)
    await flushTicks()
  })
}

/** Drive Open through the routed open flow so the window has an active session. */
async function openActiveFile() {
  mockedOpenDocument.mockImplementationOnce(async () => {
    openRoutedListener?.({ opId: 'op-1' })
    return {
      kind: 'dispatched',
      window: 'main',
      displayPath: 'hello.md',
    }
  })
  mockedPrepareRoutedOpen.mockResolvedValueOnce({
    kind: 'prepared',
    opId: 'op-1',
    markdown: '# hello\n',
    displayPath: 'hello.md',
  })
  mockedCommitOpen.mockResolvedValueOnce({
    kind: 'committed',
    sessionId: 'session-1',
    displayPath: 'hello.md',
  })
  await pressShortcut('o', { metaKey: true })
}

beforeEach(() => {
  // These tests exercise explicit commands. Autosave has its own clock-driven
  // suite, and its pending timer must never write into the next fixture's mocks.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  document.documentElement.dataset.platform = 'darwin'
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)

  mockedIdentity.mockReset()
  mockedIdentity.mockResolvedValue({ label: 'main' })
  mockedEnsureMain.mockReset()
  mockedEnsureMain.mockResolvedValue({ label: 'main', recreated: false })
  mockedGoToWorkspace.mockReset()
  mockedGoToWorkspace.mockResolvedValue({ label: 'main', recreated: false })
  mockedRouteNewDocument.mockReset()
  mockedRouteNewDocument.mockResolvedValue({ label: 'main', recreated: false })
  mockedReportWindowReady.mockReset()
  mockedReportWindowReady.mockResolvedValue(undefined)
  mockedReportBootstrapFailure.mockReset()
  mockedReportBootstrapFailure.mockResolvedValue(undefined)
  mockedOnNewDocumentRequested.mockReset()
  mockedOnNewDocumentRequested.mockResolvedValue(vi.fn())
  mockedSaveDocument.mockReset()
  mockedSaveDocument.mockResolvedValue({ kind: 'saved' })
  mockedSaveAsDocument.mockReset()
  mockedSaveAsDocument.mockResolvedValue({ kind: 'canceled' })
  mockedOpenDocument.mockReset()
  mockedOpenDocument.mockResolvedValue({ kind: 'canceled' })
  mockedCommitOpen.mockReset()
  mockedClearActive.mockReset()
  mockedClearActive.mockResolvedValue({ kind: 'cleared' })
  mockedOnCloseRequested.mockReset()
  mockedOnCloseRequested.mockResolvedValue(vi.fn())
  mockedFolderSnapshot.mockReset()
  mockedFolderSnapshot.mockResolvedValue({ kind: 'none' })
  mockedListFolderChildren.mockReset()
  mockedListFolderChildren.mockResolvedValue({ kind: 'children', children: [] })
  mockedMaterializeUntitled.mockReset()
  mockedMaterializeUntitled.mockResolvedValue({ kind: 'superseded' })
  vi.mocked(platform.recovery.listCandidates).mockReset()
  vi.mocked(platform.recovery.listCandidates).mockResolvedValue([])
  vi.mocked(platform.recovery.checkpoint).mockReset()
  vi.mocked(platform.recovery.checkpoint).mockResolvedValue({
    kind: 'checkpointed',
    recoveryId: 'rec-1',
  })
  vi.mocked(platform.recovery.clear).mockReset()
  vi.mocked(platform.recovery.clear).mockResolvedValue({ kind: 'cleared' })
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('R4F/R8 document command keyboard shortcuts and routing', () => {
  it('Cmd/Ctrl+N in main window routes New through the local identity lane', async () => {
    mockedIdentity.mockResolvedValue({ label: 'main', bootstrapTicket: 1 })
    await renderApp()
    await act(async () => {
      await flushTicks()
    })

    await pressShortcut('n', { metaKey: true })

    expect(mockedClearActive).toHaveBeenCalledTimes(1)
    expect(mockedRouteNewDocument).not.toHaveBeenCalled()
    expect(mockedReportWindowReady).toHaveBeenCalledWith()
  })

  it('Cmd/Ctrl+N in secondary window routes New Document to main', async () => {
    mockedIdentity.mockResolvedValue({ label: 'editor-1' })
    await renderApp()
    await act(async () => {
      await flushTicks()
    })

    await pressShortcut('n', { metaKey: true })

    expect(mockedRouteNewDocument).toHaveBeenCalledTimes(1)
    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(mockedReportWindowReady).toHaveBeenCalledWith()
  })

  it.each(['main', 'editor-1'])('the sidebar New button uses the shared command in %s', async (label) => {
    mockedIdentity.mockResolvedValue({ label, bootstrapTicket: label === 'main' ? 1 : undefined })
    await renderApp()
    await act(async () => useUiStore.getState().setSidebarOpen(false))

    const quickNew = '[data-testid="sidebar-new-document"]'
    expect(container.querySelector(quickNew)?.closest('[inert]')).toBeTruthy()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="sidebar-toggle"]')?.click()
      await flushTicks()
    })

    const button = container.querySelector<HTMLButtonElement>(quickNew)
    expect(button?.getAttribute('aria-label')).toBe(label === 'main' ? 'New Document' : 'New Document in Workspace')
    expect(button?.closest('[data-testid="files-toolbar"]')).toBeTruthy()
    expect(button?.closest('[inert], [role="tablist"], [data-tauri-drag-region], [data-files-drop-kind]')).toBeNull()
    expect(container.querySelectorAll(quickNew)).toHaveLength(1)
    const outline = container.querySelector<HTMLButtonElement>('[data-testid="sidebar-tab-outline"]')
    const files = container.querySelector<HTMLButtonElement>('[data-testid="sidebar-tab-files"]')
    await act(async () => outline?.click())
    expect(button?.closest('[hidden]')).toBeTruthy()
    await act(async () => files?.click())
    await act(async () => {
      button?.click()
      await flushTicks()
    })

    expect(mockedClearActive).toHaveBeenCalledTimes(label === 'main' ? 1 : 0)
    expect(mockedRouteNewDocument).toHaveBeenCalledTimes(label === 'main' ? 0 : 1)
  })

  it('Cmd/Ctrl+N with unresolved identity does not execute local new or route', async () => {
    mockedIdentity.mockReturnValue(new Promise(() => {}))
    await renderApp()

    await pressShortcut('n', { metaKey: true })

    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(mockedRouteNewDocument).not.toHaveBeenCalled()
  })

  it('Cmd/Ctrl+N with rejected identity stays fail-closed, does not route New, and reports bootstrap failure', async () => {
    mockedIdentity.mockRejectedValue(new Error('identity IPC failed'))
    await renderApp()

    await pressShortcut('n', { metaKey: true })

    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(mockedRouteNewDocument).not.toHaveBeenCalled()
    expect(mockedReportWindowReady).not.toHaveBeenCalled()
    expect(mockedReportBootstrapFailure).toHaveBeenCalledWith('identity IPC failed')
  })

  it('failure to register new document listener reports bootstrap failure', async () => {
    mockedIdentity.mockResolvedValue({ label: 'main', bootstrapTicket: 2 })
    mockedOnNewDocumentRequested.mockRejectedValue(new Error('IPC listener failed'))
    await renderApp()
    await act(async () => {
      await flushTicks()
    })

    expect(mockedReportBootstrapFailure).toHaveBeenCalledWith(
      'failed to register new document listener: IPC listener failed',
    )
    expect(mockedReportWindowReady).not.toHaveBeenCalled()
  })

  it('failure of reportWindowReady reports bootstrap failure', async () => {
    mockedIdentity.mockResolvedValue({ label: 'main', bootstrapTicket: 3 })
    mockedReportWindowReady.mockRejectedValue(new Error('window show IPC error'))
    await renderApp()
    await act(async () => {
      await flushTicks()
    })

    expect(mockedReportBootstrapFailure).toHaveBeenCalledWith(
      'reportWindowReady failed: window show IPC error',
    )
  })

  it('canceled identity promise after unmount does not report bootstrap failure', async () => {
    let rejectIdentity: (err: unknown) => void = () => {}
    mockedIdentity.mockReturnValue(
      new Promise((_, reject) => {
        rejectIdentity = reject
      }),
    )
    await renderApp()
    act(() => {
      root.unmount()
    })
    // Reject identity after unmount
    act(() => {
      rejectIdentity(new Error('late rejection'))
    })
    await act(async () => {
      await flushTicks()
    })

    expect(mockedReportBootstrapFailure).not.toHaveBeenCalled()
  })

  it('does not call reportWindowReady until workspace reveal listener resolves', async () => {
    let resolveRevealListener: (unlisten: () => void) => void = () => {}
    vi.mocked(platform.windows.onWorkspaceRevealRequested).mockReturnValue(
      new Promise((resolve) => {
        resolveRevealListener = resolve
      }),
    )

    await renderApp()
    await act(async () => {
      await flushTicks()
    })

    // While onWorkspaceRevealRequested promise is still pending, reportWindowReady must NOT be called
    expect(mockedReportWindowReady).not.toHaveBeenCalled()

    // When the listener resolves, reportWindowReady is called
    await act(async () => {
      resolveRevealListener(() => {})
      await flushTicks()
    })

    expect(mockedReportWindowReady).toHaveBeenCalledTimes(1)
  })

  it('Cmd/Ctrl+O routes Open through the native dialog boundary', async () => {
    await renderApp()

    await pressShortcut('o', { metaKey: true })

    expect(mockedOpenDocument).toHaveBeenCalledTimes(1)
  })

  it('Cmd+O on dirty initiator calls platform openDocument without locking or guarding initiator', async () => {
    await renderApp()
    await openActiveFile()

    fakePortHarness.port.setEditable.mockClear()

    // Mark document dirty in editor
    act(() => {
      fakePortHarness.emitUserEdit()
    })

    mockedOpenDocument.mockResolvedValueOnce({
      kind: 'dispatched',
      window: 'editor-1',
      displayPath: 'other.md',
    })

    await pressShortcut('o', { metaKey: true })

    // platform.documents.openDocument was called directly
    expect(mockedOpenDocument).toHaveBeenCalledTimes(2) // 1 in openActiveFile, 1 from Cmd+O

    // No dirty guard dialog or error dialog appeared
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // Initiator editor remains writable (never set to non-editable during global open)
    expect(fakePortHarness.port.setEditable).not.toHaveBeenCalledWith(false)
  })

  it('Cmd+O rejecting with recovery-error transitions the controller to recovery-error', async () => {
    await renderApp()
    await openActiveFile()

    mockedOpenDocument.mockRejectedValueOnce({
      kind: 'recovery-error',
      message: 'poisoned documents lock',
    })

    await pressShortcut('o', { metaKey: true })

    // Controller transitions to recovery-error: RecoveryErrorBanner is displayed
    expect(document.querySelector('[data-testid="recovery-banner"]')).not.toBeNull()
    expect(document.querySelector('[role="alert"]')).not.toBeNull()

    // Editor is locked in readonly
    expect(fakePortHarness.port.setEditable).toHaveBeenCalledWith(false)
  })

  it('Cmd+O rejecting with read-failed presents the LifecycleErrorDialog read-error surface', async () => {
    await renderApp()
    await openActiveFile()

    mockedOpenDocument.mockRejectedValueOnce({
      kind: 'read-failed',
      message: 'permission denied',
    })

    await pressShortcut('o', { metaKey: true })

    // LifecycleErrorDialog opens with read-error dialog surface
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()

    // Dismiss dialog with OK
    act(() => {
      ;(
        document.querySelector(
          '[data-testid="lifecycle-error-ok"]',
        ) as HTMLButtonElement
      )?.click()
    })
    await act(async () => {
      await flushTicks()
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('Cmd/Ctrl+S saves the active document with its session and markdown', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })

    await pressShortcut('s', { metaKey: true })

    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', '# hello\n')
  })

  it('Cmd/Ctrl+S on an Untitled document routes through the Save As flow', async () => {
    await renderApp()

    await pressShortcut('s', { metaKey: true })

    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
  })

  it('Cmd/Ctrl+Shift+S routes Save As', async () => {
    await renderApp()

    await pressShortcut('S', { metaKey: true, shiftKey: true })

    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
  })

  it('Cmd/Ctrl+Shift+N is unbound and does not create a window or route', async () => {
    await renderApp()

    await pressShortcut('N', { metaKey: true, shiftKey: true })

    expect(mockedEnsureMain).not.toHaveBeenCalled()
    expect(mockedRouteNewDocument).not.toHaveBeenCalled()
    expect(mockedClearActive).not.toHaveBeenCalled()
  })
})

describe('R4F recoverable failures show the existing error dialog immediately', () => {
  it('Save conflict immediately shows the conflict dialog', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })
    await pressShortcut('s', { metaKey: true })

    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(document.getElementById(titleId)?.textContent).toBe(
      'This file changed outside Alizarin',
    )
  })

  it('Save write failure immediately shows the write-error dialog', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'disk full',
    })
    await pressShortcut('s', { metaKey: true })

    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(document.getElementById(titleId)?.textContent).toBe(
      'Couldn\'t save “hello.md”',
    )
  })

  it('Save read failure immediately shows the write-error dialog', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockRejectedValueOnce({
      kind: 'read-failed',
      message: 'cannot read',
    })
    await pressShortcut('s', { metaKey: true })

    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(document.getElementById(titleId)?.textContent).toBe(
      'Couldn\'t save “hello.md”',
    )
  })

  it('Save As conflict immediately shows the conflict dialog', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveAsDocument.mockResolvedValueOnce({ kind: 'conflict' })
    await pressShortcut('S', { metaKey: true, shiftKey: true })

    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(document.getElementById(titleId)?.textContent).toBe(
      'This file changed outside Alizarin',
    )
  })

  it('Save As write failure immediately shows the write-error dialog', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveAsDocument.mockRejectedValueOnce({
      kind: 'write-failed',
      message: 'disk full',
    })
    await pressShortcut('S', { metaKey: true, shiftKey: true })

    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(document.getElementById(titleId)?.textContent).toBe(
      'Couldn\'t save “hello.md”',
    )
  })

  it('Save As… from the failure dialog loops back on a repeated recoverable failure', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })
    mockedSaveAsDocument.mockResolvedValueOnce({ kind: 'conflict' })
    await pressShortcut('s', { metaKey: true })

    let dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    await act(async () => {
      ;(
        document.querySelector(
          '[data-testid="lifecycle-error-save-as"]',
        ) as HTMLButtonElement
      ).click()
    })
    await act(async () => {
      await flushTicks()
    })

    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
    // The repeated Save As conflict reopens the conflict dialog.
    dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(document.getElementById(titleId)?.textContent).toBe(
      'This file changed outside Alizarin',
    )
  })

  it('Save As… from the failure dialog routes through the existing public Save As flow', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })
    await pressShortcut('s', { metaKey: true })

    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()

    act(() => {
      ;(
        document.querySelector(
          '[data-testid="lifecycle-error-save-as"]',
        ) as HTMLButtonElement
      ).click()
    })
    await act(async () => {
      await flushTicks()
    })

    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('the titlebar warning reopens the dialog after the user closed it', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })
    await pressShortcut('s', { metaKey: true })

    // The failure dialog opened immediately from the Save command.
    let dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    act(() => {
      ;(
        document.querySelector(
          '[data-testid="lifecycle-error-keep-editing"]',
        ) as HTMLButtonElement
      ).click()
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // The titlebar warning remains the entry to reopen it.
    const warning = document.querySelector(
      '[data-testid="titlebar-warning"]',
    ) as HTMLButtonElement
    expect(warning).not.toBeNull()
    act(() => {
      warning.click()
    })
    dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(document.getElementById(titleId)?.textContent).toBe(
      'This file changed outside Alizarin',
    )
  })

  it('Keep Editing then Save again still surfaces the conflict dialog', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockResolvedValue({ kind: 'conflict' })
    await pressShortcut('s', { metaKey: true })
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()

    act(() => {
      ;(
        document.querySelector(
          '[data-testid="lifecycle-error-keep-editing"]',
        ) as HTMLButtonElement
      ).click()
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // Dismissal must not absorb the external change: a fresh Save still asks
    // Rust and still surfaces the conflict dialog (R5C §3A).
    await pressShortcut('s', { metaKey: true })
    expect(mockedSaveDocument).toHaveBeenCalledTimes(2)
    const dialog = document.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(document.getElementById(titleId)?.textContent).toBe(
      'This file changed outside Alizarin',
    )
  })
})

describe('R4F blocking dialogs disable document shortcuts', () => {
  it('does not execute document shortcuts while the protection failure dialog is open', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    vi.mocked(platform.recovery.checkpoint).mockRejectedValue({
      kind: 'write-failed',
      message: 'journal failed',
    })
    mockedSaveDocument.mockResolvedValue({
      kind: 'conflict',
    })
    await pressShortcut('n', { metaKey: true })

    const keepEditingButton = document.querySelector(
      '[data-testid="lifecycle-error-keep-editing"]',
    ) as HTMLButtonElement
    expect(keepEditingButton).not.toBeNull()
    expect(mockedClearActive).not.toHaveBeenCalled()

    await pressShortcut('o', { metaKey: true })
    await pressShortcut('s', { metaKey: true })
    await pressShortcut('S', { metaKey: true, shiftKey: true })

    // openActiveFile already called Open once; blocked shortcut must not grow it.
    expect(mockedOpenDocument).toHaveBeenCalledTimes(1)
    expect(mockedSaveAsDocument).not.toHaveBeenCalled()
    expect(mockedClearActive).not.toHaveBeenCalled()

    // Dismissing the dialog restores shortcuts.
    act(() => {
      keepEditingButton.click()
    })
    await act(async () => {
      await flushTicks()
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // Shortcuts are restored: Save As runs directly.
    await pressShortcut('S', { metaKey: true, shiftKey: true })
    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
  })

  it('does not execute document shortcuts while the LifecycleErrorDialog is open', async () => {
    await renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })
    await pressShortcut('s', { metaKey: true })

    expect(document.querySelector('[role="dialog"]')).not.toBeNull()

    await pressShortcut('n', { metaKey: true })
    await pressShortcut('o', { metaKey: true })
    await pressShortcut('S', { metaKey: true, shiftKey: true })

    expect(mockedClearActive).not.toHaveBeenCalled()
    expect(mockedSaveAsDocument).not.toHaveBeenCalled()
    // openActiveFile already called Open once; the blocked shortcuts must not
    // grow that count.
    expect(mockedOpenDocument).toHaveBeenCalledTimes(1)

    // Keep Editing closes the dialog; shortcuts work again.
    act(() => {
      ;(
        document.querySelector(
          '[data-testid="lifecycle-error-keep-editing"]',
        ) as HTMLButtonElement
      ).click()
    })
    await act(async () => {
      await flushTicks()
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    await pressShortcut('o', { metaKey: true })
    expect(mockedOpenDocument).toHaveBeenCalledTimes(2)
  })

  it('retains active DocumentPort and routes document commands after StrictMode effect replay', async () => {
    act(() => {
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      )
    })
    await act(async () => {
      await flushTicks()
    })

    // 1. Open an active file through native dialog boundary
    await openActiveFile()
    expect(fakePortHarness.port.replaceMarkdown).toHaveBeenCalledWith('# hello\n')

    // 2. User edit and save active file
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    await pressShortcut('s', { metaKey: true })
    expect(fakePortHarness.port.getMarkdown).toHaveBeenCalled()
    expect(mockedSaveDocument).toHaveBeenCalled()

    // 3. New document command routes to replaceMarkdown on active delegate
    mockedClearActive.mockResolvedValueOnce({ kind: 'cleared' })
    await pressShortcut('n', { metaKey: true })
    expect(fakePortHarness.port.replaceMarkdown).toHaveBeenCalledWith('')
  })

  it('workspace reveal opens collapsed sidebar and selects Files tab without mutating active document session', async () => {
    let emitReveal: (plan: import('@/platform/windows').WorkspaceRevealPlan) => void = () => {}
    vi.mocked(platform.windows.onWorkspaceRevealRequested).mockImplementation((listener) => {
      emitReveal = listener
      return Promise.resolve(() => {})
    })

    await renderApp()
    await openActiveFile()
    fakePortHarness.port.replaceMarkdown.mockClear()

    // 1. Set sidebar to collapsed and Outline view
    act(() => {
      useUiStore.setState({ sidebarOpen: false, sidebarView: 'outline' })
    })
    expect(useUiStore.getState().sidebarOpen).toBe(false)
    expect(useUiStore.getState().sidebarView).toBe('outline')

    // 2. Receive a Workspace reveal request for target 'sub/note.md'
    await act(async () => {
      emitReveal({
        targetId: 'sub/note.md',
        ancestorIds: ['sub'],
      })
      await flushTicks()
    })

    // 3. Sidebar is now opened and switched to Files tab
    expect(useUiStore.getState().sidebarOpen).toBe(true)
    expect(useUiStore.getState().sidebarView).toBe('files')

    // 4. Active document session and content remain completely unchanged
    expect(fakePortHarness.port.replaceMarkdown).not.toHaveBeenCalled()
    expect(mockedClearActive).not.toHaveBeenCalled()
  })
})
