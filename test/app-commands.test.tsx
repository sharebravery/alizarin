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

vi.mock('@/platform', () => ({
  platform: {
    windows: {
      newWindow: vi.fn(),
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
    },
  },
}))

vi.mock('@/components/EditorPane', () => ({
  EditorPane: ({ onDocumentPort }: { onDocumentPort: (port: unknown) => void }) => {
    onDocumentPort(fakePortHarness.port)
    return null
  },
}))

vi.mock('@/components/Sidebar', () => ({
  Sidebar: () => null,
}))

import App from '../src/App'

const mockedNewWindow = vi.mocked(platform.windows.newWindow)
const mockedSaveDocument = vi.mocked(platform.documents.saveDocument)
const mockedSaveAsDocument = vi.mocked(platform.documents.saveAsDocument)
const mockedOpenDocument = vi.mocked(platform.documents.openDocument)
const mockedCommitOpen = vi.mocked(platform.documents.commitOpen)
const mockedClearActive = vi.mocked(platform.documents.clearActive)
const mockedOnCloseRequested = vi.mocked(platform.windows.onCloseRequested)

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

function renderApp() {
  act(() => {
    root.render(<App />)
  })
}

/** Drive Open through the mocked native dialog + commit so the window has a session. */
async function openActiveFile() {
  mockedOpenDocument.mockResolvedValueOnce({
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
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)

  mockedNewWindow.mockReset()
  mockedNewWindow.mockResolvedValue({ label: 'editor-1' })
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
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  container.remove()
})

describe('R4F document command keyboard shortcuts', () => {
  it('Cmd/Ctrl+N routes New through the identity lane', async () => {
    renderApp()

    await pressShortcut('n', { metaKey: true })

    expect(mockedClearActive).toHaveBeenCalledTimes(1)
  })

  it('Cmd/Ctrl+O routes Open through the native dialog boundary', async () => {
    renderApp()

    await pressShortcut('o', { metaKey: true })

    expect(mockedOpenDocument).toHaveBeenCalledTimes(1)
  })

  it('Cmd/Ctrl+S saves the active document with its session and markdown', async () => {
    renderApp()
    await openActiveFile()

    await pressShortcut('s', { metaKey: true })

    expect(mockedSaveDocument).toHaveBeenCalledWith('session-1', '# hello\n')
  })

  it('Cmd/Ctrl+S on an Untitled document routes through the Save As flow', async () => {
    renderApp()

    await pressShortcut('s', { metaKey: true })

    expect(mockedSaveDocument).not.toHaveBeenCalled()
    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
  })

  it('Cmd/Ctrl+Shift+S routes Save As', async () => {
    renderApp()

    await pressShortcut('S', { metaKey: true, shiftKey: true })

    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
  })

  it('Cmd/Ctrl+Shift+N creates a new window through the platform boundary', async () => {
    renderApp()

    await pressShortcut('N', { metaKey: true, shiftKey: true })

    expect(mockedNewWindow).toHaveBeenCalledTimes(1)
  })
})

describe('R4F warning indicator reopens the existing error dialog', () => {
  it('reopens LifecycleErrorDialog for a still-actionable save conflict', async () => {
    renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })
    await pressShortcut('s', { metaKey: true })

    const warning = container.querySelector(
      '[data-testid="titlebar-warning"]',
    ) as HTMLButtonElement
    expect(warning).not.toBeNull()

    act(() => {
      warning.click()
    })
    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const titleId = dialog?.getAttribute('aria-labelledby') ?? ''
    expect(document.getElementById(titleId)?.textContent).toBe(
      'This file changed outside Alizarin',
    )

    const keepEditing = container.querySelector(
      '[data-testid="lifecycle-error-keep-editing"]',
    ) as HTMLButtonElement
    act(() => {
      keepEditing.click()
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    // The document stays dirty and the warning stays actionable.
    expect(
      container.querySelector('[data-testid="titlebar-warning"]'),
    ).not.toBeNull()
  })

  it('Save As… from the reopened dialog routes through the existing Save As flow', async () => {
    renderApp()
    await openActiveFile()
    act(() => {
      fakePortHarness.emitUserEdit()
    })
    mockedSaveDocument.mockResolvedValueOnce({ kind: 'conflict' })
    await pressShortcut('s', { metaKey: true })

    act(() => {
      ;(
        container.querySelector('[data-testid="titlebar-warning"]') as HTMLButtonElement
      ).click()
    })
    act(() => {
      ;(
        container.querySelector(
          '[data-testid="lifecycle-error-save-as"]',
        ) as HTMLButtonElement
      ).click()
    })
    await act(async () => {
      await flushTicks()
    })

    expect(mockedSaveAsDocument).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })
})
