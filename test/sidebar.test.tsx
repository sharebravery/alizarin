// @vitest-environment jsdom
//
// R6B Sidebar shell coverage (review blocker 1): Files / Outline tab
// switching must keep both panels mounted - only the inactive panel is
// hidden. Expanding the tree, switching to Outline and
// back must preserve the folder/tree state (no unmount, no cache reset).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { SidebarProvider } from '../src/components/ui/sidebar'
import { Sidebar } from '../src/components/Sidebar'
import { useUiStore } from '../src/stores/ui-store'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

const mockedInvoke = vi.mocked(invoke)

beforeEach(() => {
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
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

function renderShell() {
  act(() => {
    root.render(
      <SidebarProvider>
        <Sidebar
          sessionId={null}
          onOpenFolderEntry={() => Promise.resolve({ kind: 'canceled' })}
          onRecoveryError={vi.fn()}
        />
      </SidebarProvider>,
    )
  })
}

async function flush(count = 6): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('Sidebar shell', () => {
  beforeEach(() => {
    useUiStore.setState({ sidebarView: 'files' })
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({
          kind: 'ready',
          displayName: 'docs',
          activeEntryId: null,
        })
      }
      if (cmd === 'list_folder_children') {
        const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
        if (parent === 'sub') {
          return Promise.resolve({
            kind: 'children',
            children: [{ id: 'sub/nested.md', name: 'nested.md', kind: 'file' }],
          })
        }
        return Promise.resolve({
          kind: 'children',
          children: [
            { id: 'sub', name: 'sub', kind: 'folder' },
            { id: 'a.md', name: 'a.md', kind: 'file' },
          ],
        })
      }
      return Promise.resolve({ kind: 'none' })
    })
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

  it('keeps both panels mounted across tab switches and preserves tree state', async () => {
    renderShell()
    await flush()

    // Expand nested folder sub
    act(() => {
      document.querySelector<HTMLElement>('[data-testid="folder-row"][data-entry-id="sub"]')?.click()
    })
    await flush()
    expect(
      document.querySelector('[data-testid="file-row"][data-entry-id="sub/nested.md"]'),
    ).not.toBeNull()

    const listCallsBeforeSwitch = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'list_folder_children',
    ).length

    // Switch to Outline: both panels stay mounted, Files is only hidden.
    act(() => {
      useUiStore.getState().setSidebarView('outline')
    })
    const filesPanel = document.querySelector('[data-testid="sidebar-files-panel"]')
    const outlinePanel = document.querySelector('[data-testid="sidebar-outline-panel"]')
    expect(filesPanel).not.toBeNull()
    expect(outlinePanel).not.toBeNull()
    expect(filesPanel?.hasAttribute('hidden')).toBe(true)
    expect(outlinePanel?.hasAttribute('hidden')).toBe(false)
    // FilesSidebar is still mounted: its rows remain in the DOM.
    expect(
      document.querySelector('[data-testid="file-row"][data-entry-id="a.md"]'),
    ).not.toBeNull()
    expect(
      document.querySelector('[data-testid="file-row"][data-entry-id="sub/nested.md"]'),
    ).not.toBeNull()

    // Back to Files: tree state (expansion + lazy children) is intact and no
    // second list request was made.
    act(() => {
      useUiStore.getState().setSidebarView('files')
    })
    expect(filesPanel?.hasAttribute('hidden')).toBe(false)
    expect(
      document.querySelector('[data-testid="file-row"][data-entry-id="sub/nested.md"]'),
    ).not.toBeNull()
    expect(
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_folder_children')
        .length,
    ).toBe(listCallsBeforeSwitch)
  })

  it('renders settings footer button and invokes onOpenSettings on click', async () => {
    const onOpenSettings = vi.fn()
    act(() => {
      root.render(
        <SidebarProvider>
          <Sidebar
            sessionId={null}
            onOpenFolderEntry={() => Promise.resolve({ kind: 'canceled' })}
            onRecoveryError={vi.fn()}
            onOpenSettings={onOpenSettings}
          />
        </SidebarProvider>,
      )
    })
    await flush()

    const settingsBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="sidebar-settings-button"]',
    )
    expect(settingsBtn).not.toBeNull()
    expect(settingsBtn?.textContent).toContain('Settings')

    act(() => {
      settingsBtn?.click()
    })
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('remembers each pane scroll position across tab switches', async () => {
    renderShell()
    await flush()
    const files = document.querySelector<HTMLElement>('[data-testid="sidebar-files-panel"]')!
    const outline = document.querySelector<HTMLElement>('[data-testid="sidebar-outline-panel"]')!

    act(() => {
      files.scrollTop = 160
      files.dispatchEvent(new Event('scroll'))
      useUiStore.getState().setSidebarView('outline')
    })
    expect(outline.scrollTop).toBe(0)
    act(() => {
      outline.scrollTop = 90
      outline.dispatchEvent(new Event('scroll'))
      files.scrollTop = 0
      useUiStore.getState().setSidebarView('files')
    })
    expect(files.scrollTop).toBe(160)
    act(() => {
      outline.scrollTop = 0
      useUiStore.getState().setSidebarView('outline')
    })
    expect(outline.scrollTop).toBe(90)
  })

  it('refreshes the visible and expanded Files tree on window focus without moving focus', async () => {
    renderShell()
    await flush()
    act(() => document.querySelector<HTMLElement>('[data-entry-id="sub"]')!.click())
    await flush()
    const nested = document.querySelector<HTMLElement>('[data-entry-id="sub/nested.md"]')!
    act(() => nested.focus())
    mockedInvoke.mockClear()
    act(() => {
      window.dispatchEvent(new FocusEvent('focus'))
      window.dispatchEvent(new FocusEvent('focus'))
    })
    await flush()
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_folder_children')).toEqual([
      ['list_folder_children'],
      ['list_folder_children', { parentEntryId: 'sub' }],
    ])
    expect(document.activeElement).toBe(nested)

    act(() => useUiStore.getState().setSidebarView('outline'))
    mockedInvoke.mockClear()
    act(() => window.dispatchEvent(new FocusEvent('focus')))
    await flush()
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_folder_children')).toEqual([])
  })
})
