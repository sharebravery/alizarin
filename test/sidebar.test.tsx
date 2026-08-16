// @vitest-environment jsdom
//
// R6B Sidebar shell coverage (review blocker 1): Files / Outline tab
// switching must keep both panels mounted - only the inactive panel is
// hidden. Opening a folder, expanding the tree, switching to Outline and
// back must preserve the folder/tree state (no unmount, no cache reset).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { SidebarProvider } from '../src/components/ui/sidebar'
import { Sidebar } from '../src/components/Sidebar'
import type { FolderOpenSeam } from '../src/components/FilesSidebar'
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

function renderShell(
  onRegisterFolderOpen?: (seam: FolderOpenSeam | null) => void,
) {
  act(() => {
    root.render(
      <SidebarProvider>
        <Sidebar
          sessionId={null}
          onOpenFolderEntry={() => Promise.resolve({ kind: 'canceled' })}
          onRecoveryError={vi.fn()}
          onRegisterFolderOpen={onRegisterFolderOpen}
        />
      </SidebarProvider>,
    )
  })
}

function renderShellWithSeam(): FolderOpenSeam | null {
  let seam: FolderOpenSeam | null = null
  renderShell((next) => {
    seam = next
  })
  return seam
}

function openFolderViaSeam(seam: FolderOpenSeam | null): void {
  act(() => {
    seam?.openFolder()
  })
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('Sidebar shell', () => {
  beforeEach(() => {
    useUiStore.setState({ sidebarView: 'files' })
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'open_folder') {
        return Promise.resolve({
          kind: 'opened',
          displayName: 'docs',
          children: [
            { id: 'sub', name: 'sub', kind: 'folder' },
            { id: 'a.md', name: 'a.md', kind: 'file' },
          ],
        })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({
          kind: 'children',
          children: [{ id: 'sub/nested.md', name: 'nested.md', kind: 'file' }],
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
    const seam = renderShellWithSeam()

    // Open a folder and expand a nested folder.
    openFolderViaSeam(seam)
    await flush()
    act(() => {
      document.querySelector('[data-testid="folder-row"][data-entry-id="sub"]')?.click()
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
    expect(filesPanel?.classList.contains('hidden')).toBe(true)
    expect(outlinePanel?.classList.contains('hidden')).toBe(false)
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
    expect(filesPanel?.classList.contains('hidden')).toBe(false)
    expect(
      document.querySelector('[data-testid="file-row"][data-entry-id="sub/nested.md"]'),
    ).not.toBeNull()
    expect(
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_folder_children')
        .length,
    ).toBe(listCallsBeforeSwitch)
  })
})
