// @vitest-environment jsdom
//
// R8A4 Sidebar seed + resize targeted test suite.
// Covers:
// 1. Zustand remains presentation-only.
// 2. Remember ON window birth uses sidebarSeed.
// 3. Remember OFF window birth uses collapsed/232/Files.
// 4. Seed is applied only once; subsequent preferences-changed events do not mutate open window state.
// 5. Remember OFF does not reset current window.
// 6. Remember OFF -> ON atomic update with initiator window's current state.
// 7. Remember ON open/view/resize updates seed.
// 8. Remember OFF open/view/resize does not write seed.
// 9. Resize live updates current width and clamps 200-360.
// 10. pointermove does no persistence; pointerup does exactly one persistence commit.
// 11. Responsive clamp does not overwrite preferred width or seed.
// 12. Fresh window uses latest seed.
// 13. Tree expansion, scroll, selected row, document, and FolderContext are never persisted.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { DocumentPort, EditorResult } from '@/editor'
import type { PreferencesUpdate, PreferencesV1 } from '@/platform'
import {
  useUiStore,
  clampSidebarWidth,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
} from '@/stores/ui-store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

const mockPreferences: PreferencesV1 = {
  theme: 'pure',
  editorTextSize: 16,
  showWordCount: false,
  rememberSidebarState: true,
  sidebarSeed: {
    open: false,
    preferredWidth: 232,
    view: 'files',
  },
  workspaceFolder: null,
}

let preferencesChangeListener: ((prefs: PreferencesV1) => void) | null = null
let updatePreferencesCalls: PreferencesUpdate[] = []

const fakePort: DocumentPort = {
  getMarkdown: vi.fn((): EditorResult<string> => ({ ok: true, markdown: '# Hello' })),
  replaceMarkdown: vi.fn((): EditorResult => ({ ok: true })),
  setMarkdown: vi.fn((): EditorResult<void> => ({ ok: true, markdown: '' })),
  focus: vi.fn((): EditorResult => ({ ok: true })),
  setEditable: vi.fn((): EditorResult => ({ ok: true })),
  isComposing: vi.fn(() => false),
  onCompositionEnd: vi.fn(() => () => {}),
  getMode: vi.fn(() => 'wysiwyg'),
  isDestroyed: vi.fn(() => false),
  onUserEdit: vi.fn(() => () => {}),
}

const mockedReportWindowReady = vi.fn().mockResolvedValue(undefined)
const mockedReportBootstrapFailure = vi.fn().mockResolvedValue(undefined)
let windowIdentity = { label: 'main', isMain: true }

let nativeCommandListener: ((command: import('@/platform').NativeCommand) => void) | null = null

vi.mock('@/platform', () => ({
  platform: {
    windows: {
      identity: vi.fn().mockImplementation(() => Promise.resolve(windowIdentity)),
      ensureMain: vi.fn().mockResolvedValue(true),
      goToWorkspace: vi.fn().mockResolvedValue(true),
      routeNewDocument: vi.fn().mockResolvedValue(undefined),
      reportWindowReady: (...args: unknown[]) => mockedReportWindowReady(...args),
      reportBootstrapFailure: (...args: unknown[]) => mockedReportBootstrapFailure(...args),
      onCloseRequested: vi.fn().mockResolvedValue(() => {}),
      onNewDocumentRequested: vi.fn().mockResolvedValue(() => {}),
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
    },
    preferences: {
      getPreferences: vi.fn().mockImplementation(() => Promise.resolve({ ...mockPreferences })),
      updatePreferences: vi.fn().mockImplementation((update: PreferencesUpdate) => {
        updatePreferencesCalls.push(update)
        if (update.theme) mockPreferences.theme = update.theme
        if (update.editorTextSize) mockPreferences.editorTextSize = update.editorTextSize
        if (update.showWordCount !== undefined) mockPreferences.showWordCount = update.showWordCount
        if (update.rememberSidebarState !== undefined)
          mockPreferences.rememberSidebarState = update.rememberSidebarState
        if (update.sidebarSeed) {
          mockPreferences.sidebarSeed = {
            open: update.sidebarSeed.open ?? mockPreferences.sidebarSeed.open,
            preferredWidth:
              update.sidebarSeed.preferredWidth ?? mockPreferences.sidebarSeed.preferredWidth,
            view: update.sidebarSeed.view ?? mockPreferences.sidebarSeed.view,
          }
        }
        return Promise.resolve({ ...mockPreferences })
      }),
      getWorkspaceRuntime: vi.fn().mockResolvedValue({
        configuredWorkspace: null,
        effectiveRoot: '/default/workspace',
        fallbackNotice: null,
      }),
      chooseWorkspaceFolder: vi.fn().mockResolvedValue({ kind: 'canceled' }),
      onPreferencesChanged: vi.fn().mockImplementation((cb) => {
        preferencesChangeListener = cb
        return Promise.resolve(() => {
          preferencesChangeListener = null
        })
      }),
    },
  },
}))

vi.mock('@/components/EditorPane', () => ({
  EditorPane: ({ onDocumentPort }: { onDocumentPort: (port: unknown) => void }) => {
    useEffect(() => {
      onDocumentPort(fakePort)
    }, [onDocumentPort])
    return <div data-testid="editor-pane" />
  },
}))

import App from '@/App'
import { platform } from '@/platform'

async function flush(count = 8): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('R8A4: Sidebar Seed and Resize', () => {
  beforeEach(() => {
    windowIdentity = { label: 'main', isMain: true }
    mockedReportWindowReady.mockClear()
    mockedReportBootstrapFailure.mockClear()
    updatePreferencesCalls = []

    useUiStore.setState({
      sidebarOpen: false,
      sidebarView: 'files',
      sidebarPreferredWidth: DEFAULT_SIDEBAR_WIDTH,
      sidebarInitialized: false,
    })

    Object.assign(mockPreferences, {
      theme: 'pure',
      editorTextSize: 16,
      showWordCount: false,
      rememberSidebarState: true,
      sidebarSeed: {
        open: false,
        preferredWidth: 232,
        view: 'files',
      },
      workspaceFolder: null,
    })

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

    document.documentElement.dataset.theme = 'pure'
    document.documentElement.dataset.platform = 'darwin'
    document.documentElement.style.setProperty('--editor-size', '16px')

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    vi.unstubAllGlobals()
  })

  describe('1. Zustand presentation-only store invariants', () => {
    it('initializes to baseline defaults and clamps within 200..360', () => {
      expect(MIN_SIDEBAR_WIDTH).toBe(200)
      expect(MAX_SIDEBAR_WIDTH).toBe(360)
      expect(DEFAULT_SIDEBAR_WIDTH).toBe(232)

      expect(clampSidebarWidth(150)).toBe(200)
      expect(clampSidebarWidth(500)).toBe(360)
      expect(clampSidebarWidth(280)).toBe(280)
      expect(clampSidebarWidth(NaN)).toBe(232)

      const state = useUiStore.getState()
      expect(state.sidebarOpen).toBe(false)
      expect(state.sidebarView).toBe('files')
      expect(state.sidebarPreferredWidth).toBe(232)
      expect(state.sidebarInitialized).toBe(false)

      // Test setSidebarPreferredWidth clamp
      useUiStore.getState().setSidebarPreferredWidth(100)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(200)

      useUiStore.getState().setSidebarPreferredWidth(450)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(360)

      useUiStore.getState().setSidebarPreferredWidth(275)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(275)
    })

    it('does not store document identity, folder context, tree, or scroll state', () => {
      const keys = Object.keys(useUiStore.getState())
      expect(keys).not.toContain('document')
      expect(keys).not.toContain('markdown')
      expect(keys).not.toContain('folderContext')
      expect(keys).not.toContain('treeExpansion')
      expect(keys).not.toContain('scrollPosition')
      expect(keys).not.toContain('selectedRow')
    })
  })

  describe('2. Window birth seed application', () => {
    it('Remember ON: seeds window with preferences.sidebarSeed', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 300,
          view: 'outline',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      expect(useUiStore.getState().sidebarOpen).toBe(true)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(300)
      expect(useUiStore.getState().sidebarView).toBe('outline')
      expect(useUiStore.getState().sidebarInitialized).toBe(true)

      const shell = document.querySelector('[data-testid="alizarin-shell"]') as HTMLElement
      expect(shell.style.getPropertyValue('--sidebar-width')).toBe('300px')
      expect(mockedReportWindowReady).toHaveBeenCalledTimes(1)
    })

    it('Remember OFF: seeds window with baseline collapsed/232/Files', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: false,
        sidebarSeed: {
          open: true,
          preferredWidth: 350,
          view: 'outline',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      // Even though sidebarSeed had open:true / 350 / outline, Remember OFF forces baseline!
      expect(useUiStore.getState().sidebarOpen).toBe(false)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(232)
      expect(useUiStore.getState().sidebarView).toBe('files')
      expect(useUiStore.getState().sidebarInitialized).toBe(true)

      const shell = document.querySelector('[data-testid="alizarin-shell"]') as HTMLElement
      expect(shell.style.getPropertyValue('--sidebar-width')).toBe('232px')
      expect(mockedReportWindowReady).toHaveBeenCalledTimes(1)
    })

    it('seeds only once: subsequent preferences-changed event does not mutate current open window', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 280,
          view: 'outline',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      expect(useUiStore.getState().sidebarOpen).toBe(true)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(280)
      expect(useUiStore.getState().sidebarView).toBe('outline')

      // Simulate an external preferences update from another window
      act(() => {
        preferencesChangeListener?.({
          ...mockPreferences,
          theme: 'dark',
          sidebarSeed: {
            open: false,
            preferredWidth: 200,
            view: 'files',
          },
        })
      })
      await flush()

      // Theme syncs live
      expect(document.documentElement.dataset.theme).toBe('dark')

      // BUT the current window's sidebar state is strictly preserved!
      expect(useUiStore.getState().sidebarOpen).toBe(true)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(280)
      expect(useUiStore.getState().sidebarView).toBe('outline')
    })
  })

  describe('3. Remember Sidebar State ON / OFF transitions and persistence', () => {
    it('Remember ON: toggle sidebar button persists updated seed', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: false,
          preferredWidth: 250,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      updatePreferencesCalls = []

      // Click titlebar sidebar toggle
      const toggleBtn = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-toggle"]')
      expect(toggleBtn).not.toBeNull()

      act(() => {
        toggleBtn?.click()
      })
      await flush()

      expect(useUiStore.getState().sidebarOpen).toBe(true)
      expect(updatePreferencesCalls).toHaveLength(1)
      expect(updatePreferencesCalls[0]).toEqual({
        sidebarSeed: {
          open: true,
          preferredWidth: 250,
          view: 'files',
        },
      })
    })

    it('Remember ON: switching sidebar tab persists updated seed', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 260,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      updatePreferencesCalls = []

      const outlineTab = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-tab-outline"]')
      expect(outlineTab).not.toBeNull()

      act(() => {
        outlineTab?.click()
      })
      await flush()

      expect(useUiStore.getState().sidebarView).toBe('outline')
      expect(updatePreferencesCalls).toHaveLength(1)
      expect(updatePreferencesCalls[0]).toEqual({
        sidebarSeed: {
          open: true,
          preferredWidth: 260,
          view: 'outline',
        },
      })
    })

    it('Remember OFF: toggle, tab switch, and resize do NOT write sidebarSeed', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: false,
        sidebarSeed: {
          open: false,
          preferredWidth: 232,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      updatePreferencesCalls = []

      // Toggle sidebar
      const toggleBtn = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-toggle"]')
      act(() => {
        toggleBtn?.click()
      })
      await flush()

      expect(useUiStore.getState().sidebarOpen).toBe(true)
      expect(updatePreferencesCalls).toHaveLength(0)

      // Switch tab
      const outlineTab = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-tab-outline"]')
      act(() => {
        outlineTab?.click()
      })
      await flush()

      expect(useUiStore.getState().sidebarView).toBe('outline')
      expect(updatePreferencesCalls).toHaveLength(0)

      // Pointer resize
      const handle = document.querySelector<HTMLDivElement>('[data-testid="sidebar-resize-handle"]')
      expect(handle).not.toBeNull()

      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointerdown', { clientX: 232, button: 0, bubbles: true }),
        )
        handle?.dispatchEvent(
          new PointerEvent('pointermove', { clientX: 290, button: 0, bubbles: true }),
        )
        handle?.dispatchEvent(
          new PointerEvent('pointerup', { clientX: 290, button: 0, bubbles: true }),
        )
      })
      await flush()

      expect(useUiStore.getState().sidebarPreferredWidth).toBe(290)
      expect(updatePreferencesCalls).toHaveLength(0)
    })

    it('Remember OFF -> ON in Settings atomically persists rememberSidebarState:true + current window state', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: false,
        sidebarSeed: {
          open: false,
          preferredWidth: 232,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      // Set window to open: true, 310px, outline
      act(() => {
        useUiStore.setState({
          sidebarOpen: true,
          sidebarPreferredWidth: 310,
          sidebarView: 'outline',
        })
      })
      await flush()

      // Open Settings dialog
      act(() => {
        nativeCommandListener?.({ kind: 'settings' })
      })
      await flush()

      updatePreferencesCalls = []

      const rememberSwitch = document.querySelector<HTMLButtonElement>(
        '[data-testid="settings-remember-sidebar-switch"]',
      )
      expect(rememberSwitch).not.toBeNull()

      act(() => {
        rememberSwitch?.click()
      })
      await flush()

      // Exactly ONE atomic update with rememberSidebarState=true + current window state!
      expect(updatePreferencesCalls).toHaveLength(1)
      expect(updatePreferencesCalls[0]).toEqual({
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 310,
          view: 'outline',
        },
      })
    })

    it('Remember ON -> OFF in Settings keeps current window state untouched', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 300,
          view: 'outline',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      expect(useUiStore.getState().sidebarOpen).toBe(true)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(300)

      // Open Settings dialog
      act(() => {
        nativeCommandListener?.({ kind: 'settings' })
      })
      await flush()



      updatePreferencesCalls = []

      const rememberSwitch = document.querySelector<HTMLButtonElement>(
        '[data-testid="settings-remember-sidebar-switch"]',
      )
      act(() => {
        rememberSwitch?.click()
      })
      await flush()

      expect(updatePreferencesCalls).toHaveLength(1)
      expect(updatePreferencesCalls[0]).toEqual({
        rememberSidebarState: false,
      })

      // Current window state is NOT reset
      expect(useUiStore.getState().sidebarOpen).toBe(true)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(300)
      expect(useUiStore.getState().sidebarView).toBe('outline')
    })
  })

  describe('4. Direct divider resize interaction and pointer events', () => {
    it('live updates current width during drag and clamps to 200..360', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 232,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      const handle = document.querySelector<HTMLDivElement>('[data-testid="sidebar-resize-handle"]')
      expect(handle).not.toBeNull()

      updatePreferencesCalls = []

      // 1. Pointer down
      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointerdown', { clientX: 232, button: 0, bubbles: true }),
        )
      })

      const shell = document.querySelector('[data-testid="alizarin-shell"]') as HTMLElement
      expect(shell.getAttribute('data-resizing')).toBe('true')

      const nextPreviewFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      // 2. Several events before a frame publish only the latest preview.
      const widths: number[] = []
      const unsubscribe = useUiStore.subscribe((state) => widths.push(state.sidebarPreferredWidth))
      act(() => {
        for (const clientX of [265, 270, 280]) {
          handle?.dispatchEvent(new PointerEvent('pointermove', { clientX, bubbles: true }))
        }
      })
      expect(shell.style.getPropertyValue('--sidebar-width-preview')).toBe('')
      await nextPreviewFrame()
      expect(widths).toEqual([])
      expect(shell.style.getPropertyValue('--sidebar-width-preview')).toBe('280px')

      // 3. Pointer move - drag below min (150px -> clamped to 200px)
      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointermove', { clientX: 150, button: 0, bubbles: true }),
        )
      })
      await nextPreviewFrame()
      expect(shell.style.getPropertyValue('--sidebar-width-preview')).toBe('200px')

      // 4. Pointer move - drag above max (420px -> clamped to 360px)
      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointermove', { clientX: 420, button: 0, bubbles: true }),
        )
      })
      await nextPreviewFrame()
      expect(shell.style.getPropertyValue('--sidebar-width-preview')).toBe('360px')

      // Proves pointermove does ZERO persistence calls!
      expect(updatePreferencesCalls).toHaveLength(0)

      // 5. Pointer up - finishes resize and commits exactly ONCE
      act(() => {
        handle?.dispatchEvent(new PointerEvent('pointermove', {
          clientX: 320, pointerType: 'mouse', buttons: 0, bubbles: true,
        }))
        expect(shell.dataset.resizing).toBe('true')
        handle?.dispatchEvent(
          new PointerEvent('pointerup', { clientX: 320, button: 0, bubbles: true }),
        )
      })
      await flush()

      await nextPreviewFrame()
      unsubscribe()
      expect(widths).toEqual([320])
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(320)
      expect(shell.style.getPropertyValue('--sidebar-width-preview')).toBe('')
      expect(shell.getAttribute('data-resizing')).toBeNull()

      expect(updatePreferencesCalls).toHaveLength(1)
      expect(updatePreferencesCalls[0]).toEqual({
        sidebarSeed: {
          open: true,
          preferredWidth: 320,
          view: 'files',
        },
      })
    })

    it('divider click without drag does not change preferred width and does not write seed', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 240,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      const handle = document.querySelector<HTMLDivElement>('[data-testid="sidebar-resize-handle"]')
      updatePreferencesCalls = []

      // Click: pointerdown then pointerup at same clientX without moving
      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointerdown', { clientX: 240, button: 0, bubbles: true }),
        )
      })
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(240)

      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointerup', { clientX: 240, button: 0, bubbles: true }),
        )
      })
      await flush()

      expect(useUiStore.getState().sidebarPreferredWidth).toBe(240)
      // Exactly 0 persistence calls when clicked without drag
      expect(updatePreferencesCalls).toHaveLength(0)
    })

    it('ignores a second pointer, discards a queued frame on Escape, and resizes with the keyboard', async () => {
      vi.stubGlobal('innerWidth', 720)
      mockPreferences.sidebarSeed = { open: true, preferredWidth: 232, view: 'files' }
      act(() => root.render(<App />))
      await flush()

      const shell = container.querySelector<HTMLElement>('[data-testid="alizarin-shell"]')!
      const handle = container.querySelector<HTMLElement>('[role="separator"][aria-orientation="vertical"]')!
      const key = (value: string) => handle.dispatchEvent(new KeyboardEvent('keydown', {
        key: value, bubbles: true, cancelable: true,
      }))
      const pointer = (type: string, pointerId: number, clientX: number, button = 0) =>
        handle.dispatchEvent(new PointerEvent(type, { pointerId, clientX, button, bubbles: true }))
      updatePreferencesCalls = []

      expect(handle.tabIndex).toBe(0)
      expect(handle.getAttribute('aria-valuemax')).toBe('240')
      act(() => {
        pointer('pointerdown', 1, 232)
        pointer('pointermove', 1, 210)
        pointer('pointerup', 2, 210)
      })
      expect(shell.dataset.resizing).toBe('true')
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(232)
      act(() => {
        key('ArrowRight')
        key('Escape')
        pointer('pointerup', 1, 210)
      })
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      expect(shell.dataset.resizing).toBeUndefined()
      expect(shell.style.getPropertyValue('--sidebar-width-preview')).toBe('')
      expect(updatePreferencesCalls).toHaveLength(0)

      act(() => {
        pointer('pointerdown', 1, 232)
        pointer('pointerup', 1, 220, 2)
      })
      expect(shell.dataset.resizing).toBeUndefined()
      expect(updatePreferencesCalls).toHaveLength(0)

      act(() => { key('End') })
      expect(handle.getAttribute('aria-valuenow')).toBe('240')
      act(() => { key('Home') })
      expect(handle.getAttribute('aria-valuenow')).toBe('200')
      expect(updatePreferencesCalls.map((call) => call.sidebarSeed?.preferredWidth)).toEqual([240, 200])
    })

    it('pointercancel cleanly terminates drag, restores original width, and subsequent actions do not leak canceled width', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 250,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      const handle = document.querySelector<HTMLDivElement>('[data-testid="sidebar-resize-handle"]')
      updatePreferencesCalls = []

      // 1. Pointer down at 250
      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointerdown', { clientX: 250, button: 0, bubbles: true }),
        )
      })

      // 2. Drag to 330
      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointermove', { clientX: 330, button: 0, bubbles: true }),
        )
      })
      const shell = document.querySelector<HTMLElement>('[data-testid="alizarin-shell"]')!
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      expect(shell.style.getPropertyValue('--sidebar-width-preview')).toBe('330px')
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(250)

      // 3. Pointer cancel fires (e.g. system gesture / blur)
      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointercancel', { clientX: 330, button: 0, bubbles: true }),
        )
      })
      await flush()

      // Width is cleanly restored to 250, no persistence
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(250)
      expect(updatePreferencesCalls).toHaveLength(0)

      // 4. Now toggle sidebar tab to Outline - must persist the restored 250 width, NOT the cancelled 330 width!
      const outlineTab = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-tab-outline"]')
      act(() => {
        outlineTab?.click()
      })
      await flush()

      expect(updatePreferencesCalls).toHaveLength(1)
      expect(updatePreferencesCalls[0]).toEqual({
        sidebarSeed: {
          open: true,
          preferredWidth: 250,
          view: 'outline',
        },
      })
    })

    it('collapsing sidebar via production titlebar toggle mid-drag persists stable pre-drag width and never leaks uncommitted width', async () => {
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 260,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      expect(useUiStore.getState().sidebarPreferredWidth).toBe(260)
      updatePreferencesCalls.length = 0

      const handle = document.querySelector<HTMLDivElement>('[data-testid="sidebar-resize-handle"]')
      const toggleBtn = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-toggle"]')
      expect(handle).not.toBeNull()
      expect(toggleBtn).not.toBeNull()

      // 1. Pointerdown at 260
      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointerdown', { clientX: 260, button: 0, bubbles: true }),
        )
      })

      // 2. Pointermove to 340 (temporary uncommitted width)
      act(() => {
        window.dispatchEvent(
          new PointerEvent('pointermove', { clientX: 340, button: 0, bubbles: true }),
        )
      })
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(260)

      // 3. Real titlebar toggle button click collapses sidebar mid-drag
      act(() => {
        toggleBtn?.click()
      })
      await flush()

      // Persistence on collapse MUST use stable pre-drag width 260, NEVER 340!
      expect(updatePreferencesCalls).toHaveLength(1)
      expect(updatePreferencesCalls[0]).toEqual({
        sidebarSeed: {
          open: false,
          preferredWidth: 260,
          view: 'files',
        },
      })

      expect(useUiStore.getState().sidebarPreferredWidth).toBe(260)
      expect(useUiStore.getState().sidebarOpen).toBe(false)

      // 4. Re-open sidebar via titlebar toggle button
      act(() => {
        toggleBtn?.click()
      })
      await flush()

      expect(updatePreferencesCalls).toHaveLength(2)
      expect(updatePreferencesCalls[1]).toEqual({
        sidebarSeed: {
          open: true,
          preferredWidth: 260,
          view: 'files',
        },
      })

      // 5. Switch tab to Outline
      const outlineTab = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-tab-outline"]')
      act(() => {
        outlineTab?.click()
      })
      await flush()

      expect(updatePreferencesCalls).toHaveLength(3)
      expect(updatePreferencesCalls[2]).toEqual({
        sidebarSeed: {
          open: true,
          preferredWidth: 260,
          view: 'outline',
        },
      })

      // Verify that 340 was never persisted in any update
      for (const call of updatePreferencesCalls) {
        if (call.sidebarSeed) {
          expect(call.sidebarSeed.preferredWidth).not.toBe(340)
          expect(call.sidebarSeed.preferredWidth).toBe(260)
        }
      }
    })
  })

  describe('5. Future window birth and multi-window isolation', () => {
    it('fresh window correctly receives updated seed from previous window', async () => {
      // Window 1 mounts, Remember is ON, user sets 295px and Outline
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 232,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      // User in Window 1 changes tab and resizes
      const outlineTab = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-tab-outline"]')
      act(() => {
        outlineTab?.click()
      })
      const handle = document.querySelector<HTMLDivElement>('[data-testid="sidebar-resize-handle"]')
      act(() => {
        handle?.dispatchEvent(
          new PointerEvent('pointerdown', { clientX: 232, button: 0, bubbles: true }),
        )
        handle?.dispatchEvent(
          new PointerEvent('pointerup', { clientX: 295, button: 0, bubbles: true }),
        )
      })
      await flush()

      // Unmount Window 1
      act(() => {
        root.unmount()
      })
      container.remove()

      // Now create fresh Window 2
      useUiStore.setState({
        sidebarOpen: false,
        sidebarView: 'files',
        sidebarPreferredWidth: DEFAULT_SIDEBAR_WIDTH,
        sidebarInitialized: false,
      })

      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)

      act(() => {
        root.render(<App />)
      })
      await flush()

      // Window 2 receives Window 1's latest persisted seed!
      expect(useUiStore.getState().sidebarOpen).toBe(true)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(295)
      expect(useUiStore.getState().sidebarView).toBe('outline')
    })
  })

  describe('6. Responsive effective width invariants', () => {
    it('drags from the visible compact divider and preserves the wider seed when the divider stays put', async () => {
      vi.stubGlobal('innerWidth', 720)
      mockPreferences.sidebarSeed = { open: true, preferredWidth: 350, view: 'files' }

      act(() => {
        root.render(<App />)
      })
      await flush()

      const handle = document.querySelector<HTMLDivElement>('[data-testid="sidebar-resize-handle"]')!
      updatePreferencesCalls = []
      const pointer = (type: string, clientX: number) => {
        act(() => {
          handle.dispatchEvent(new PointerEvent(type, { clientX, button: 0, bubbles: true }))
        })
      }

      pointer('pointerdown', 240)
      pointer('pointermove', 265)
      pointer('pointerup', 265)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(350)
      expect(updatePreferencesCalls).toHaveLength(0)

      pointer('pointerdown', 240)
      pointer('pointermove', 220)
      expect(useUiStore.getState().sidebarPreferredWidth).toBe(350)
      expect(updatePreferencesCalls).toHaveLength(0)
      pointer('pointerup', 220)
      await flush()
      expect(updatePreferencesCalls.map((call) => call.sidebarSeed?.preferredWidth)).toEqual([220])

      pointer('pointerdown', 220)
      pointer('pointerup', 260)
      await flush()
      expect(updatePreferencesCalls.map((call) => call.sidebarSeed?.preferredWidth)).toEqual([220, 240])
    })

    it('preserves preferred=200 without widening and preserves preferred=300 without overwriting seed', async () => {
      // 1. Preferred width 200
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 200,
          view: 'files',
        },
      })

      act(() => {
        root.render(<App />)
      })
      await flush()

      expect(useUiStore.getState().sidebarPreferredWidth).toBe(200)
      const shell = document.querySelector('[data-testid="alizarin-shell"]') as HTMLElement
      expect(shell.style.getPropertyValue('--sidebar-width')).toBe('200px')
      expect(mockPreferences.sidebarSeed.preferredWidth).toBe(200)

      // Unmount
      act(() => {
        root.unmount()
      })
      container.remove()

      // 2. Preferred width 300
      Object.assign(mockPreferences, {
        rememberSidebarState: true,
        sidebarSeed: {
          open: true,
          preferredWidth: 300,
          view: 'files',
        },
      })
      useUiStore.setState({
        sidebarOpen: false,
        sidebarView: 'files',
        sidebarPreferredWidth: DEFAULT_SIDEBAR_WIDTH,
        sidebarInitialized: false,
      })

      container = document.createElement('div')
      document.body.appendChild(container)
      root = createRoot(container)

      act(() => {
        root.render(<App />)
      })
      await flush()

      expect(useUiStore.getState().sidebarPreferredWidth).toBe(300)
      const shell300 = document.querySelector('[data-testid="alizarin-shell"]') as HTMLElement
      expect(shell300.style.getPropertyValue('--sidebar-width')).toBe('300px')
      expect(mockPreferences.sidebarSeed.preferredWidth).toBe(300)
    })
  })
})
