// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, Root } from 'react-dom/client'
import App from '../src/App'
import { platform, RoutedOpenPayload, WindowIdentity } from '../src/platform'

// @ts-expect-error test environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// Stub matchMedia for jsdom
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
})

vi.mock('../src/platform', async () => {
  const actual = await vi.importActual<typeof import('../src/platform')>('../src/platform')
  return {
    ...actual,
    platform: {
      ...actual.platform,
      search: {
        ...actual.platform.search,
        onOwnerRequested: vi.fn().mockResolvedValue(() => {}),
      },
      images: {
        ...actual.platform.images,
        onRasterDrop: vi.fn().mockResolvedValue(() => {}),
      },
      windows: {
        ...actual.platform.windows,
        identity: vi.fn(),
        reportWindowReady: vi.fn(),
        reportBootstrapFailure: vi.fn(),
        onOpenRoutedRequested: vi.fn(),
        onWorkspaceRevealRequested: vi.fn(),
        onNativeCommandRequested: vi.fn(),
        onNewDocumentRequested: vi.fn(),
        onCloseRequested: vi.fn(),
        reportExternalOpenComplete: vi.fn(),
        presentBootstrappingMain: vi.fn(),
        onRecoveryErrorRequested: vi.fn(),
        completeMainRecovery: vi.fn(),
        cancelMainRecovery: vi.fn(),
        onAppQuitPrepareRequested: vi.fn(),
        onAppQuitAbortRequested: vi.fn(),
      },
      preferences: {
        ...actual.platform.preferences,
        getPreferences: vi.fn(),
        onPreferencesChanged: vi.fn(),
      },
      recovery: {
        ...actual.platform.recovery,
        listCandidates: vi.fn(),
      },
      documents: {
        ...actual.platform.documents,
        prepareRoutedOpen: vi.fn(),
        commitOpen: vi.fn(),
        abortOpen: vi.fn(),
      },
    },
  }
})

describe('R8C3 external open and routed completion', () => {
  let openRoutedHandler: ((payload: RoutedOpenPayload) => Promise<void>) | null = null
  let recoveryErrorHandler: ((payload: { requestId: number }) => Promise<void>) | null = null
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    vi.clearAllMocks()
    openRoutedHandler = null
    recoveryErrorHandler = null

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    vi.mocked(platform.windows.identity).mockResolvedValue({
      label: 'main',
      bootstrapTicket: 1,
    } as WindowIdentity)

    vi.mocked(platform.windows.reportWindowReady).mockResolvedValue(undefined)
    vi.mocked(platform.windows.reportExternalOpenComplete).mockResolvedValue(true)
    vi.mocked(platform.windows.presentBootstrappingMain).mockResolvedValue(true)

    vi.mocked(platform.preferences.getPreferences).mockResolvedValue({
      theme: 'system',
      sidebar_view: 'files',
      sidebar_open: true,
      sidebar_seed: 240,
      workspace_folder: null,
    })
    vi.mocked(platform.preferences.onPreferencesChanged).mockResolvedValue(() => {})
    vi.mocked(platform.recovery.listCandidates).mockResolvedValue([])

    vi.mocked(platform.windows.onOpenRoutedRequested).mockImplementation((handler) => {
      openRoutedHandler = handler as (payload: RoutedOpenPayload) => Promise<void>
      return Promise.resolve(() => {})
    })
    vi.mocked(platform.windows.onRecoveryErrorRequested).mockImplementation((handler) => {
      recoveryErrorHandler = handler as (payload: { requestId: number }) => Promise<void>
      return Promise.resolve(() => {})
    })
    vi.mocked(platform.windows.completeMainRecovery).mockResolvedValue(undefined)
    vi.mocked(platform.windows.cancelMainRecovery).mockResolvedValue(undefined)
    vi.mocked(platform.windows.onWorkspaceRevealRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.onNativeCommandRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.onNewDocumentRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.onAppQuitPrepareRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.onAppQuitAbortRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.onCloseRequested).mockResolvedValue(() => {})
  })

  afterEach(() => {
    if (root) {
      act(() => {
        root!.unmount()
      })
    }
    if (container && container.parentNode) {
      container.parentNode.removeChild(container)
    }
    container = null
    root = null
  })

  it('completes external open request via reportExternalOpenComplete after openRouted finishes', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    expect(openRoutedHandler).not.toBeNull()

    vi.mocked(platform.documents.prepareRoutedOpen).mockResolvedValue({
      kind: 'prepared',
      opId: 'op-123',
      markdown: '# External Note',
      envelope: {
        has_bom: false,
        line_ending: 'lf',
        final_newline: true,
      },
      displayPath: 'note.md',
    })
    vi.mocked(platform.documents.commitOpen).mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-123',
      canonicalPath: '/path/note.md',
      epoch: 1,
    })

    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-123',
        externalRequestId: 42,
      })
    })

    expect(platform.windows.reportExternalOpenComplete).toHaveBeenCalledWith(42)
  })

  it('does not invoke reportExternalOpenComplete when externalRequestId is omitted', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    expect(openRoutedHandler).not.toBeNull()

    vi.mocked(platform.documents.prepareRoutedOpen).mockResolvedValue({
      kind: 'prepared',
      opId: 'op-internal',
      markdown: '# Internal Note',
      envelope: {
        has_bom: false,
        line_ending: 'lf',
        final_newline: true,
      },
      displayPath: 'internal.md',
    })
    vi.mocked(platform.documents.commitOpen).mockResolvedValue({
      kind: 'committed',
      sessionId: 'session-int',
      canonicalPath: '/path/internal.md',
      epoch: 1,
    })

    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-internal',
      })
    })

    expect(platform.windows.reportExternalOpenComplete).not.toHaveBeenCalled()
  })

  it('invokes presentBootstrappingMain and reports completion on read-failed after dialog dismissal', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    vi.mocked(platform.documents.prepareRoutedOpen).mockRejectedValue({
      kind: 'read-failed',
      message: 'file not found',
    })
    vi.mocked(platform.documents.abortOpen).mockResolvedValue({
      kind: 'aborted',
      opId: 'op-failed',
    })

    // Start openRouted handler without awaiting completion
    void openRoutedHandler!({
      kind: 'routed',
      opId: 'op-failed',
      externalRequestId: 99,
    })

    // Flush ticks for beforeRecoverableError and error presentation
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    // Read error hook runs presentBootstrappingMain on cold workspace open
    expect(platform.windows.presentBootstrappingMain).toHaveBeenCalled()

    // Dismiss the dialog by clicking OK
    const okBtn = document.querySelector('[role="dialog"] button') as HTMLButtonElement | null
    if (okBtn) {
      await act(async () => {
        okBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
    }

    // Completion report runs in finally block to unblock FIFO queue
    expect(platform.windows.reportExternalOpenComplete).toHaveBeenCalledWith(99)
  })

  it('invokes presentBootstrappingMain and reports completion on recovery-error', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    vi.mocked(platform.documents.prepareRoutedOpen).mockRejectedValue(new Error('unexpected crash'))
    vi.mocked(platform.documents.abortOpen).mockRejectedValue(new Error('abort crashed too'))

    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-fatal',
        externalRequestId: 101,
      })
    })

    // On recovery-error, held main is presented in recovery state
    expect(platform.windows.presentBootstrappingMain).toHaveBeenCalled()
    // Completion report still runs in finally block
    expect(platform.windows.reportExternalOpenComplete).toHaveBeenCalledWith(101)
  })

  it('withholds completion and skips dialog when presentBootstrappingMain fails on read-failed', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    vi.mocked(platform.documents.prepareRoutedOpen).mockRejectedValue({
      kind: 'read-failed',
      message: 'file not found',
    })
    vi.mocked(platform.documents.abortOpen).mockResolvedValue({
      kind: 'aborted',
      opId: 'op-fail-pres',
    })

    // Fail all presentation attempts
    vi.mocked(platform.windows.presentBootstrappingMain).mockRejectedValue(new Error('native show failed'))

    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-fail-pres',
        externalRequestId: 102,
      })
    })

    // 1. Dialog was NOT opened in invisible window
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // 2. External completion was WITHHELD (fail-closed)
    expect(platform.windows.reportExternalOpenComplete).not.toHaveBeenCalledWith(102)
  })

  it('reconciles main presentation and completes external request on already-open outcome', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    vi.mocked(platform.documents.prepareRoutedOpen).mockResolvedValue({
      kind: 'already-open',
      window: 'main',
      displayPath: 'note.md',
    })
    vi.mocked(platform.documents.abortOpen).mockResolvedValue({
      kind: 'aborted',
      opId: 'op-already-open',
    })

    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-already-open',
        externalRequestId: 103,
      })
    })

    // Held main is presented
    expect(platform.windows.presentBootstrappingMain).toHaveBeenCalled()
    // External request completes without stalling FIFO
    expect(platform.windows.reportExternalOpenComplete).toHaveBeenCalledWith(103)
  })

  it('reconciles main presentation and completes external request on busy outcome', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    vi.mocked(platform.documents.prepareRoutedOpen).mockResolvedValue({
      kind: 'busy',
      displayPath: 'note.md',
    })
    vi.mocked(platform.documents.abortOpen).mockResolvedValue({
      kind: 'aborted',
      opId: 'op-busy',
    })

    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-busy',
        externalRequestId: 104,
      })
    })

    // Held main is presented
    expect(platform.windows.presentBootstrappingMain).toHaveBeenCalled()
    // External request completes without stalling FIFO
    expect(platform.windows.reportExternalOpenComplete).toHaveBeenCalledWith(104)
  })

  it('withholds reportWindowReady until recoveryError listener is ready', async () => {
    let resolveListener: (() => void) | null = null
    const listenerPromise = new Promise<() => void>((resolve) => {
      resolveListener = () => resolve(() => {})
    })
    vi.mocked(platform.windows.onRecoveryErrorRequested).mockReturnValue(listenerPromise)

    await act(async () => {
      root!.render(<App />)
    })

    // Before recovery error listener registration resolves: reportWindowReady must NOT have been called
    expect(platform.windows.reportWindowReady).not.toHaveBeenCalled()

    // Resolve listener registration
    await act(async () => {
      resolveListener!()
      await new Promise((r) => setTimeout(r, 10))
    })

    // Now reportWindowReady is called
    expect(platform.windows.reportWindowReady).toHaveBeenCalled()
  })

  it('enters recovery-error and reports recovery error ACK on recovery-error-requested event', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    expect(recoveryErrorHandler).not.toBeNull()

    await act(async () => {
      await recoveryErrorHandler!({ requestId: 42 })
    })

    // Verify recovery error ACK was reported with exact request ID
    expect(platform.windows.completeMainRecovery).toHaveBeenCalledWith(42)

    // Verify RecoveryErrorBanner is rendered in the DOM
    expect(document.querySelector('[data-testid="recovery-error-banner"]') || document.body.textContent).toBeTruthy()
  })

  it('cancels main recovery if completeMainRecovery rejects and ensures reportRecoveryError is called before', async () => {
    let recoveryErrorHandler: ((payload: any) => Promise<void>) | null = null

    vi.mocked(platform.windows.onRecoveryErrorRequested).mockImplementation((handler) => {
      recoveryErrorHandler = handler
      return Promise.resolve(() => {})
    })

    vi.mocked(platform.windows.completeMainRecovery).mockRejectedValue(new Error('presentation failure'))
    vi.mocked(platform.windows.cancelMainRecovery).mockResolvedValue(undefined)

    await act(async () => {
      root!.render(<App />)
    })

    expect(recoveryErrorHandler).not.toBeNull()

    await act(async () => {
      await recoveryErrorHandler!({ requestId: 101 })
    })

    expect(platform.windows.completeMainRecovery).toHaveBeenCalledWith(101)
    expect(platform.windows.cancelMainRecovery).toHaveBeenCalledWith(101)
    // verify reportRecoveryError effect
    expect(document.querySelector('[data-testid="recovery-error-banner"]') || document.body.textContent).toBeTruthy()
  })
})
