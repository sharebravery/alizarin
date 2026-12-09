// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { createRoot, Root } from 'react-dom/client'
import App from '../src/App'
import { platform, RoutedOpenPayload, WindowIdentity } from '../src/platform'

// @ts-expect-error test environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true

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
        reportWindowRouteAdmitted: vi.fn(),
        reportWindowRouteRejected: vi.fn(),
        reportAppQuitPrepared: vi.fn(),
        reportAppQuitRejected: vi.fn(),
        reportAppQuitAborted: vi.fn(),
        requestAppQuit: vi.fn(),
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

describe('R8C4 App-wide Quit and Route Admission Protocol', () => {
  let openRoutedHandler: ((payload: RoutedOpenPayload) => Promise<void>) | null = null
  let quitPrepareHandler: ((payload: { token: number }) => Promise<void>) | null = null
  let quitAbortHandler: ((payload: { token: number }) => Promise<void>) | null = null
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  beforeEach(() => {
    vi.clearAllMocks()
    openRoutedHandler = null
    quitPrepareHandler = null
    quitAbortHandler = null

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
    vi.mocked(platform.windows.onAppQuitPrepareRequested).mockImplementation((handler) => {
      quitPrepareHandler = handler
      return Promise.resolve(() => {})
    })
    vi.mocked(platform.windows.onAppQuitAbortRequested).mockImplementation((handler) => {
      quitAbortHandler = handler
      return Promise.resolve(() => {})
    })

    vi.mocked(platform.windows.onRecoveryErrorRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.onCloseRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.completeMainRecovery).mockResolvedValue(undefined)
    vi.mocked(platform.windows.cancelMainRecovery).mockResolvedValue(undefined)
    vi.mocked(platform.windows.onWorkspaceRevealRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.onNativeCommandRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.onNewDocumentRequested).mockResolvedValue(() => {})
    vi.mocked(platform.windows.reportWindowRouteAdmitted).mockResolvedValue(undefined)
    vi.mocked(platform.windows.reportWindowRouteRejected).mockResolvedValue(undefined)
    vi.mocked(platform.windows.reportAppQuitPrepared).mockResolvedValue(undefined)
    vi.mocked(platform.windows.reportAppQuitRejected).mockResolvedValue(undefined)
    vi.mocked(platform.windows.reportAppQuitAborted).mockResolvedValue(undefined)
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

  it('withholds reportWindowReady until quit prepare and abort listeners are registered', async () => {
    let resolvePrepare: (() => void) | null = null
    const preparePromise = new Promise<() => void>((resolve) => {
      resolvePrepare = () => resolve(() => {})
    })
    vi.mocked(platform.windows.onAppQuitPrepareRequested).mockReturnValue(preparePromise)

    await act(async () => {
      root!.render(<App />)
    })

    expect(platform.windows.reportWindowReady).not.toHaveBeenCalled()

    await act(async () => {
      resolvePrepare!()
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(platform.windows.reportWindowReady).toHaveBeenCalled()
  })

  it('handles routed open instance mismatch by rejecting route admission without enqueueing', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-mismatch',
        routeAdmissionId: 88,
        expectedWindowInstance: {
          label: 'main',
          generation: 999, // Mismatch with bootstrapTicket 1
        },
      })
    })

    expect(platform.windows.reportWindowRouteRejected).toHaveBeenCalledWith(88)
    expect(platform.windows.reportWindowRouteAdmitted).not.toHaveBeenCalled()
  })

  it('handles routed open matching instance by admitting route immediately', async () => {
    vi.mocked(platform.documents.prepareRoutedOpen).mockResolvedValue({
      kind: 'prepared',
      opId: 'op-match',
      markdown: '# Content',
      displayPath: 'test.md',
    })

    await act(async () => {
      root!.render(<App />)
    })

    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-match',
        routeAdmissionId: 42,
        expectedWindowInstance: {
          label: 'main',
          generation: 1, // Matches current identity
        },
      })
    })

    expect(platform.windows.reportWindowRouteAdmitted).toHaveBeenCalledWith(42)
  })

  it('deduplicates routed open delivery for the same routeAdmissionId', async () => {
    vi.mocked(platform.documents.prepareRoutedOpen).mockResolvedValue({
      kind: 'prepared',
      opId: 'op-match',
      markdown: '# Content',
      displayPath: 'test.md',
    })

    await act(async () => {
      root!.render(<App />)
    })

    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-match',
        routeAdmissionId: 77,
        expectedWindowInstance: {
          label: 'main',
          generation: 1,
        },
      })
    })

    expect(platform.windows.reportWindowRouteAdmitted).toHaveBeenCalledTimes(1)

    // Send duplicate delivery
    await act(async () => {
      await openRoutedHandler!({
        kind: 'routed',
        opId: 'op-match',
        routeAdmissionId: 77,
        expectedWindowInstance: {
          label: 'main',
          generation: 1,
        },
      })
    })

    // Repeated delivery only repeats admission ACK, does not enqueue second operation
    expect(platform.windows.reportWindowRouteAdmitted).toHaveBeenCalledTimes(2)
  })

  it('handles app-quit-prepare-requested and reports prepared', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    await act(async () => {
      await quitPrepareHandler!({ token: 10 })
    })

    expect(platform.windows.reportAppQuitPrepared).toHaveBeenCalledWith(10)
    expect(platform.windows.reportAppQuitRejected).not.toHaveBeenCalled()
  })

  it('handles app-quit-abort-requested and reports aborted', async () => {
    await act(async () => {
      root!.render(<App />)
    })

    await act(async () => {
      await quitPrepareHandler!({ token: 11 })
    })

    await act(async () => {
      await quitAbortHandler!({ token: 11 })
    })

    expect(platform.windows.reportAppQuitAborted).toHaveBeenCalledWith(11)
  })
})
