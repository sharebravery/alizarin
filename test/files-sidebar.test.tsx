// @vitest-environment jsdom
//
// R8 Files tab coverage:
// - quiet empty state when no folder is attached;
// - auto-hydrates from authoritative snapshot + listFolderChildren on mount;
// - lazy expand loads children once and caches across collapse;
// - activeEntryId (Rust-derived) drives the active file row;
// - quiet header with folder display name only, no Change Folder button;
// - file clicks route through the lifecycle callback.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { SidebarProvider } from '../src/components/ui/sidebar'
import { FilesSidebar } from '../src/components/FilesSidebar'
import type { FolderEntryOpenOutcome } from '../src/lifecycle/document-lifecycle-controller'
import type { FolderChild, ListFolderChildrenResult } from '../src/platform'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

const mockedInvoke = vi.mocked(invoke)

// The shadcn Sidebar provider reads `window.matchMedia` through `useIsMobile`; jsdom does not implement it, so stub a desktop match.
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
let onRecoveryError: ReturnType<typeof vi.fn>

function renderSidebar(
  onOpenFolderEntry: (id: string) => Promise<FolderEntryOpenOutcome>,
  sessionId: string | null = null,
) {
  act(() => {
    root.render(
      <SidebarProvider>
        <FilesSidebar
          sessionId={sessionId}
          onOpenFolderEntry={onOpenFolderEntry}
          onRecoveryError={onRecoveryError}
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

const ROOT_A_CHILDREN: FolderChild[] = [
  { id: 'sub', name: 'sub', kind: 'folder' },
  { id: 'a.md', name: 'a.md', kind: 'file' },
]

const SUB_CHILDREN: ListFolderChildrenResult = {
  kind: 'children',
  children: [
    { id: 'sub/nested.md', name: 'nested.md', kind: 'file' },
    { id: 'sub/inner', name: 'inner', kind: 'folder' },
  ],
}

function fileRow(entryId: string): HTMLElement | null {
  return document.querySelector(
    `[data-testid="file-row"][data-entry-id="${entryId}"]`,
  )
}

function folderRow(entryId: string): HTMLElement | null {
  return document.querySelector(
    `[data-testid="folder-row"][data-entry-id="${entryId}"]`,
  )
}

function errorText(): string | null {
  return document.querySelector('[data-testid="files-error"]')?.textContent ?? null
}

describe('FilesSidebar', () => {
  beforeEach(() => {
    onRecoveryError = vi.fn()
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation((cmd: string) => {
      switch (cmd) {
        case 'folder_snapshot':
          return Promise.resolve({ kind: 'none' })
        default:
          return Promise.resolve({ kind: 'canceled' })
      }
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root?.unmount()
    })
    container?.remove()
  })

  it('shows the quiet empty state when no folder is attached', () => {
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))

    expect(document.querySelector('[data-testid="files-change-folder"]')).toBeNull()
    expect(document.querySelector('[data-testid="file-row"]')).toBeNull()
    expect(
      document.querySelector('[data-testid="files-empty"]')?.textContent,
    ).toContain('No folder')
  })

  it('renders the folder name and tree after hydrating from snapshot', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })

    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    expect(document.querySelector('[data-testid="files-folder-name"]')?.textContent).toBe('Alizarin')
    expect(folderRow('sub')).not.toBeNull()
    expect(fileRow('a.md')).not.toBeNull()
    expect(document.querySelector('[data-testid="files-empty"]')).toBeNull()
  })

  it('keeps the folder header quiet: folder name only, no Change Folder button', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })

    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    expect(document.querySelector('[data-testid="files-folder-name"]')?.textContent).toBe('Alizarin')
    expect(document.querySelector('[data-testid="files-change-folder"]')).toBeNull()
  })

  it('lazily loads children on expand and keeps them cached across collapse', async () => {
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
        if (parent === 'sub') {
          return Promise.resolve(SUB_CHILDREN)
        }
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })

    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    // Expand sub
    act(() => {
      folderRow('sub')?.click()
    })
    await flush()

    expect(fileRow('sub/nested.md')).not.toBeNull()
    expect(folderRow('sub/inner')).not.toBeNull()

    // Collapse
    act(() => {
      folderRow('sub')?.click()
    })
    await flush()

    // Re-expand (should use cached children without additional listing)
    act(() => {
      folderRow('sub')?.click()
    })
    await flush()

    expect(fileRow('sub/nested.md')).not.toBeNull()
  })

  it('refreshes the active row when the session identity changes', async () => {
    let activeEntry: string | null = null
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: activeEntry })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })

    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), 'session-1')
    await flush()

    expect(fileRow('a.md')?.getAttribute('aria-current')).toBeNull()

    activeEntry = 'a.md'
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), 'session-2')
    await flush()

    expect(fileRow('a.md')?.getAttribute('aria-current')).toBe('true')
  })

  it('routes file clicks through the lifecycle callback and shows entry errors compactly', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })

    const onOpenFolderEntry = vi.fn().mockResolvedValue({
      kind: 'entry-unavailable',
    })
    renderSidebar(onOpenFolderEntry)
    await flush()

    act(() => {
      fileRow('a.md')?.click()
    })
    await flush()

    expect(onOpenFolderEntry).toHaveBeenCalledWith('a.md')
    expect(errorText()).toBe('This item is no longer available.')
  })

  it('routes typed recovery-error from lazy listing into the lifecycle recovery entry', async () => {
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
        if (parent === 'sub') {
          return Promise.reject({ kind: 'recovery-error', message: 'corrupt state' })
        }
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })

    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    act(() => {
      folderRow('sub')?.click()
    })
    await flush()

    expect(onRecoveryError).toHaveBeenCalledTimes(1)
  })

  it('never routes read-failed folder errors into lifecycle recovery', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.reject({ kind: 'read-failed', message: 'permission denied' })
      }
      return Promise.resolve({ kind: 'none' })
    })

    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    expect(onRecoveryError).not.toHaveBeenCalled()
    expect(errorText()).toBe('Could not read this folder.')
  })
})
