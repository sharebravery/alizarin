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

let nativeCommandListener: ((command: import('../src/platform').NativeCommand) => void) | null = null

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
      identity: vi.fn().mockResolvedValue({ label: 'main' }),
      reportWindowReady: vi.fn().mockResolvedValue(undefined),
      reportBootstrapFailure: vi.fn().mockResolvedValue(undefined),
      ensureMain: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      goToWorkspace: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      routeNewDocument: vi.fn().mockResolvedValue({ label: 'main', recreated: false }),
      onNewDocumentRequested: vi.fn().mockResolvedValue(() => {}),
      onNativeCommandRequested: vi.fn((handler: (command: import('../src/platform').NativeCommand) => void) => {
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

      onCloseRequested: vi.fn().mockResolvedValue(() => {}),
      closeCurrentWindow: vi.fn().mockResolvedValue(undefined),
    },

    recovery: {
      listCandidates: vi.fn().mockResolvedValue([]),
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
        configuredWorkspace: null,
        effectiveRoot: '/workspace',
        fallbackNotice: null,
      }),
      chooseWorkspaceFolder: vi.fn().mockResolvedValue({ kind: 'canceled' }),
      onPreferencesChanged: vi.fn().mockImplementation(() => Promise.resolve(() => {})),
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

  it('refocuses query input on subsequent openFind and openReplace when already open', async () => {
    const host = new EditorDocumentHost()
    const ref = createRef<EditorPaneHandle>()

    await act(async () => {
      root.render(<EditorPane ref={ref} host={host} />)
    })

    // 1. Open Find
    await act(async () => {
      ref.current?.openFind()
    })

    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    expect(document.activeElement).toBe(queryInput)

    // 2. Move focus away to close button or outside
    const closeBtn = container.querySelector<HTMLButtonElement>('[data-testid="find-close-button"]')!
    await act(async () => {
      closeBtn.focus()
    })
    expect(document.activeElement).toBe(closeBtn)

    // 3. Call openFind() again while already open
    await act(async () => {
      ref.current?.openFind()
    })

    // Query input is refocused
    expect(document.activeElement).toBe(queryInput)

    // 4. Move focus away again
    await act(async () => {
      closeBtn.focus()
    })
    expect(document.activeElement).toBe(closeBtn)

    // 5. Call openReplace() while already open
    await act(async () => {
      ref.current?.openReplace()
    })

    // Row 2 is expanded and query input is refocused
    expect(container.querySelector('[data-testid="replace-input"]')).not.toBeNull()
    expect(document.activeElement).toBe(queryInput)

    host.destroy()
  })

  it('lets an IME handle Enter and Escape before applying Find or Replace shortcuts', async () => {
    const host = new EditorDocumentHost()
    const ref = createRef<EditorPaneHandle>()
    await act(async () => {
      root.render(<EditorPane ref={ref} host={host} />)
    })
    await act(async () => {
      ref.current?.openReplace()
    })

    for (const id of ['find-query-input', 'replace-input']) {
      const input = container.querySelector<HTMLInputElement>(`[data-testid="${id}"]`)!
      input.focus()
      for (const key of ['Enter', 'Escape']) {
        const event = new KeyboardEvent('keydown', {
          key,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        })
        await act(async () => {
          input.dispatchEvent(event)
        })
        expect(event.defaultPrevented).toBe(false)
        expect(document.activeElement).toBe(input)
      }
    }

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => {
      document.activeElement?.dispatchEvent(escape)
    })
    expect(escape.defaultPrevented).toBe(true)
    expect(container.querySelector('[data-testid="find-replace-bar"]')).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('.milkdown [contenteditable]'))
    host.destroy()
  })

  it('App responds to native Find/Replace commands and does not hijack macOS Cmd+H', async () => {
    // --- Test macOS (darwin) ---
    document.documentElement.dataset.platform = 'darwin'
    await act(async () => {
      root.render(<App />)
    })

    // Initially hidden
    expect(container.querySelector('[data-testid="find-replace-bar"]')).toBeNull()

    // 1. macOS: Cmd+H MUST NOT be intercepted or prevented by DOM (preserves Hide App)
    const cmdHEvent = new KeyboardEvent('keydown', {
      key: 'h',
      code: 'KeyH',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
    await act(async () => {
      window.dispatchEvent(cmdHEvent)
    })
    expect(cmdHEvent.defaultPrevented).toBe(false)
    expect(container.querySelector('[data-testid="find-replace-bar"]')).toBeNull()

    // 2. native command 'find' opens Find
    await act(async () => {
      nativeCommandListener?.({ kind: 'find' })
    })
    expect(container.querySelector('[data-testid="find-replace-bar"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="replace-input"]')).toBeNull()

    // 3. native command 'replace' opens and expands Replace
    await act(async () => {
      nativeCommandListener?.({ kind: 'replace' })
    })
    expect(container.querySelector('[data-testid="replace-input"]')).not.toBeNull()

  })


  it('retains visible query across close and reopen, restoring backend search state', async () => {
    const host = new EditorDocumentHost()
    const ref = createRef<EditorPaneHandle>()

    await act(async () => {
      root.render(<EditorPane ref={ref} host={host} />)
    })

    await act(async () => {
      host.replaceMarkdown('first target second target third target')
    })

    // Open find and type query
    await act(async () => {
      ref.current?.openFind()
    })

    const queryInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    await act(async () => {
      setInputValue(queryInput, 'target')
    })

    // Close find bar (clears backend search state)
    await act(async () => {
      ref.current?.closeFind()
    })
    expect(container.querySelector('[data-testid="find-replace-bar"]')).toBeNull()

    // Reopen find bar without typing
    await act(async () => {
      ref.current?.openFind()
    })
    expect(container.querySelector('[data-testid="find-replace-bar"]')).not.toBeNull()
    const reopenedInput = container.querySelector<HTMLInputElement>('[data-testid="find-query-input"]')!
    expect(reopenedInput.value).toBe('target')

    // Press Enter immediately: finds match without re-typing
    await act(async () => {
      reopenedInput.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      )
    })

    // Verify match was found by checking next match exists
    const findNextBtn = container.querySelector<HTMLButtonElement>('[data-testid="find-next-button"]')!
    await act(async () => {
      findNextBtn.click()
    })

    host.destroy()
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
