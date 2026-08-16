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
import { act } from 'react'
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

vi.mock('@/platform', () => ({
  platform: {
    windows: {
      newWindow: vi.fn(),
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
      openFolder: vi.fn(),
      listFolderChildren: vi.fn(),
      snapshot: vi.fn(),
      prepareOpenFolderEntry: vi.fn(),
    },
  },
}))

vi.mock('@/components/EditorPane', () => ({
  EditorPane: ({ onDocumentPort }: { onDocumentPort: (port: unknown) => void }) => {
    onDocumentPort(fakePortHarness.port)
    return null
  },
}))

import App from '../src/App'

const mockedSnapshot = vi.mocked(platform.folders.snapshot)
const mockedSaveDocument = vi.mocked(platform.documents.saveDocument)
const mockedOnCloseRequested = vi.mocked(platform.windows.onCloseRequested)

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
