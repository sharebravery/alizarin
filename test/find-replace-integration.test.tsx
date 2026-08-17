// @vitest-environment jsdom
/**
 * Integration tests for R7C Find/Replace in EditorPane and App shell.
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §12, §13.
 */

import { act } from 'react'
import { createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorPane, type EditorPaneHandle } from '../src/components/EditorPane'
import { EditorDocumentHost } from '../src/editor'

// Mock matchMedia for jsdom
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

vi.mock('../src/platform', () => ({
  platform: {
    documents: {
      saveDocument: vi.fn(),
      saveAsDocument: vi.fn(),
      openDocument: vi.fn(),
      commitOpen: vi.fn(),
      clearActive: vi.fn(),
      materializeUntitled: vi.fn(),
    },
    windows: {
      newWindow: vi.fn().mockResolvedValue(undefined),
      onCloseRequested: vi.fn().mockResolvedValue(() => {}),
      closeCurrentWindow: vi.fn().mockResolvedValue(undefined),
    },
    recovery: {
      listCandidates: vi.fn().mockResolvedValue([]),
    },
    folders: {
      openFolder: vi.fn(),
      listFolderChildren: vi.fn(),
      snapshot: vi.fn(),
      prepareOpenFolderEntry: vi.fn(),
    },
  },
}))

import App from '../src/App'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function setInputValue(input: HTMLInputElement, value: string) {
  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  if (nativeInputValueSetter) {
    nativeInputValueSetter.call(input, value)
  } else {
    input.value = value
  }
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('Find/Replace Integration', () => {
  let container: HTMLElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
    vi.restoreAllMocks()
  })

  it('EditorPane opens find, expands replace, and closes find restoring focus', async () => {
    const host = new EditorDocumentHost()
    const ref = createRef<EditorPaneHandle>()

    await act(async () => {
      root.render(<EditorPane ref={ref} host={host} />)
    })

    // Find bar is hidden at rest
    expect(container.querySelector('[data-testid="find-replace-bar"]')).toBeNull()

    // openFind() shows Row 1 only
    await act(async () => {
      ref.current?.openFind()
    })

    expect(container.querySelector('[data-testid="find-replace-bar"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="find-query-input"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="replace-input"]')).toBeNull()

    // openReplace() expands Row 2
    await act(async () => {
      ref.current?.openReplace()
    })

    expect(container.querySelector('[data-testid="replace-input"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="replace-button"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="replace-all-button"]')).not.toBeNull()

    // closeFind() hides the bar and restores editor focus
    const focusSpy = vi.spyOn(host, 'focus')
    await act(async () => {
      ref.current?.closeFind()
    })

    expect(container.querySelector('[data-testid="find-replace-bar"]')).toBeNull()
    expect(focusSpy).toHaveBeenCalled()

    host.destroy()
  })

  it('App responds to Cmd+F and Option+Cmd+F / Ctrl+H shortcuts', async () => {
    await act(async () => {
      root.render(<App />)
    })

    // Initially hidden
    expect(container.querySelector('[data-testid="find-replace-bar"]')).toBeNull()

    // Dispatch Cmd+F
    const findEvent = new KeyboardEvent('keydown', {
      key: 'f',
      code: 'KeyF',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    await act(async () => {
      window.dispatchEvent(findEvent)
    })

    expect(findEvent.defaultPrevented).toBe(true)
    expect(container.querySelector('[data-testid="find-replace-bar"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="replace-input"]')).toBeNull()

    // Dispatch Option+Cmd+F (macOS)
    const replaceEvent = new KeyboardEvent('keydown', {
      key: 'f',
      code: 'KeyF',
      metaKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    })
    await act(async () => {
      window.dispatchEvent(replaceEvent)
    })

    expect(replaceEvent.defaultPrevented).toBe(true)
    expect(container.querySelector('[data-testid="replace-input"]')).not.toBeNull()

    // Close via close button
    const closeButton = container.querySelector('[data-testid="find-close-button"]') as HTMLButtonElement
    await act(async () => {
      closeButton.click()
    })
    expect(container.querySelector('[data-testid="find-replace-bar"]')).toBeNull()

    // Dispatch Ctrl+H (Windows/Linux)
    const ctrlHEvent = new KeyboardEvent('keydown', {
      key: 'h',
      code: 'KeyH',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    await act(async () => {
      window.dispatchEvent(ctrlHEvent)
    })

    expect(ctrlHEvent.defaultPrevented).toBe(true)
    expect(container.querySelector('[data-testid="replace-input"]')).not.toBeNull()
  })

  it('successful mode switch closes Find bar and updates active find-replace port', async () => {
    const host = new EditorDocumentHost()
    const ref = createRef<EditorPaneHandle>()

    await act(async () => {
      root.render(<EditorPane ref={ref} host={host} />)
    })

    // Open find
    await act(async () => {
      ref.current?.openFind()
    })
    expect(container.querySelector('[data-testid="find-replace-bar"]')).not.toBeNull()

    // Toggle mode
    await act(async () => {
      await ref.current?.toggleMode()
    })

    // Find bar is closed on mode switch
    expect(container.querySelector('[data-testid="find-replace-bar"]')).toBeNull()

    // Open find in Source Mode - uses new active Source engine's port
    await act(async () => {
      ref.current?.openFind()
    })
    expect(container.querySelector('[data-testid="find-replace-bar"]')).not.toBeNull()

    host.destroy()
  })

  it('clean search/navigation does not change dirty or editRevision, while Replace updates them', async () => {
    const { DocumentLifecycleController } = await import('../src/lifecycle/document-lifecycle-controller')
    const host = new EditorDocumentHost()
    const controller = new DocumentLifecycleController()
    controller.bindDocumentPort(host)

    const ref = createRef<EditorPaneHandle>()
    await act(async () => {
      root.render(<EditorPane ref={ref} host={host} />)
    })

    const initialRevision = controller.getState().editRevision
    expect(controller.getState().dirty).toBe(false)

    // Open find and set query
    await act(async () => {
      ref.current?.openFind()
    })

    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    await act(async () => {
      setInputValue(queryInput, 'hello')
    })

    // Search query does NOT change editRevision or dirty
    expect(controller.getState().editRevision).toBe(initialRevision)
    expect(controller.getState().dirty).toBe(false)

    // Replace text
    await act(async () => {
      ref.current?.openReplace()
    })

    const replaceInput = container.querySelector<HTMLInputElement>('[data-testid="replace-input"]')!
    await act(async () => {
      setInputValue(replaceInput, 'world')
    })

    expect(controller.getState().editRevision).toBe(initialRevision)
    expect(controller.getState().dirty).toBe(false)

    // Test replace action on document
    await act(async () => {
      host.replaceMarkdown('hello foo hello bar')
    })
    const baseRevision = controller.getState().editRevision

    // Open find, search 'hello', replace with 'alizarin'
    await act(async () => {
      ref.current?.openReplace()
    })

    await act(async () => {
      setInputValue(queryInput, 'hello')
      setInputValue(replaceInput, 'alizarin')
    })

    // Search query does not change revision
    expect(controller.getState().editRevision).toBe(baseRevision)

    // Click Replace All
    const replaceAllBtn = container.querySelector<HTMLButtonElement>('[data-testid="replace-all-button"]')!
    await act(async () => {
      replaceAllBtn.click()
    })

    // Document changed -> editRevision incremented and dirty true
    expect(controller.getState().editRevision).toBeGreaterThan(baseRevision)
    expect(controller.getState().dirty).toBe(true)

    // Verify document content
    expect(host.getMarkdown()).toEqual({
      ok: true,
      markdown: 'alizarin foo alizarin bar\n',
    })

    host.destroy()
  })
})
