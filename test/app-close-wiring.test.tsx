// @vitest-environment jsdom
//
// R4E4D shell wiring coverage:
//
// - the App subscribes to the typed native close-requested boundary exactly
//   once and routes every request through `DocumentLifecycleController
//   .closeWindow()` (which destroys only after the guard confirms);
// - the subscription is unlistened when the shell unmounts, including the
//   race where the native listener resolves after unmount.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { platform } from '@/platform'
import type { CloseRequestedHandler } from '@/platform'

vi.mock('@/platform', () => ({
  platform: {
    windows: {
      onCloseRequested: vi.fn(),
      destroyCurrent: vi.fn(),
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
  EditorPane: () => null,
}))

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

vi.mock('@/components/Sidebar', () => ({
  Sidebar: () => null,
}))

import App from '../src/App'

const mockedOnCloseRequested = vi.mocked(platform.windows.onCloseRequested)
const mockedDestroyCurrent = vi.mocked(platform.windows.destroyCurrent)

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  mockedOnCloseRequested.mockReset()
  mockedDestroyCurrent.mockReset()
  mockedDestroyCurrent.mockResolvedValue(undefined)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
})

describe('App guarded-close wiring', () => {
  it('subscribes once and routes a native close request through closeWindow to destroy', async () => {
    const unlisten = vi.fn()
    mockedOnCloseRequested.mockResolvedValue(unlisten)

    await act(async () => {
      root.render(<App />)
      await flush()
    })

    expect(mockedOnCloseRequested).toHaveBeenCalledTimes(1)
    const handler = mockedOnCloseRequested.mock.calls[0][0] as CloseRequestedHandler
    expect(typeof handler).toBe('function')

    await act(async () => {
      handler()
      await flush()
    })

    expect(mockedDestroyCurrent).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.unmount()
      await flush()
    })
    expect(unlisten).toHaveBeenCalledTimes(1)
  })

  it('unlistens immediately when the shell unmounts before the listener resolves', async () => {
    let resolveListener!: (unlisten: () => void) => void
    mockedOnCloseRequested.mockReturnValue(
      new Promise((resolve) => {
        resolveListener = resolve
      }),
    )

    await act(async () => {
      root.render(<App />)
      await flush()
    })

    await act(async () => {
      root.unmount()
      await flush()
    })

    const unlisten = vi.fn()
    await act(async () => {
      resolveListener(unlisten)
      await flush()
    })

    expect(unlisten).toHaveBeenCalledTimes(1)
  })
})
