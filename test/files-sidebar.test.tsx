// @vitest-environment jsdom
//
// R6B Files tab coverage (R6_FOLDER_SIDEBAR.md §7, R6B_SHADCN_SIDEBAR.md §6):
//
// - no folder → quiet empty state with one Open Folder… action;
// - opened folder → display name + lazy tree rows;
// - lazy expand loads children once; collapse hides them and re-expand uses
//   the cache without a second request;
// - changing folder clears all old tree/expansion/cache state;
// - stale async list responses from a previous folder are ignored;
// - activeEntryId (Rust-derived) drives the active file row;
// - folder open / entry open failures show compact inline errors and never
//   touch the document;
// - clicking a file routes through the App-provided lifecycle callback.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { SidebarProvider } from '../src/components/ui/sidebar'
import { FilesSidebar } from '../src/components/FilesSidebar'
import type { FolderEntryOpenOutcome } from '../src/lifecycle/document-lifecycle-controller'
import type { ListFolderChildrenResult, OpenFolderResult } from '../src/platform'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

const mockedInvoke = vi.mocked(invoke)

// The shadcn Sidebar provider reads `window.matchMedia` through
// `useIsMobile`; jsdom does not implement it, so stub a desktop match.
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

function renderSidebar(onOpenFolderEntry: (id: string) => Promise<FolderEntryOpenOutcome>, sessionId: string | null = null) {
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

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const ROOT_A: OpenFolderResult = {
  kind: 'opened',
  displayName: 'docs-a',
  children: [
    { id: 'sub', name: 'sub', kind: 'folder' },
    { id: 'a.md', name: 'a.md', kind: 'file' },
  ],
}

const ROOT_B: OpenFolderResult = {
  kind: 'opened',
  displayName: 'docs-b',
  children: [{ id: 'b.md', name: 'b.md', kind: 'file' }],
}

/** Two folders that both contain a file with the same relative id. */
const ROOT_A_SAME_NAME: OpenFolderResult = {
  kind: 'opened',
  displayName: 'docs-a',
  children: [
    { id: 'sub', name: 'sub', kind: 'folder' },
    { id: 'README.md', name: 'README.md', kind: 'file' },
  ],
}

const ROOT_B_SAME_NAME: OpenFolderResult = {
  kind: 'opened',
  displayName: 'docs-b',
  children: [{ id: 'README.md', name: 'README.md', kind: 'file' }],
}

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
  })

  afterEach(() => {
    act(() => {
      root?.unmount()
    })
    container?.remove()
  })

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  it('shows the quiet empty state with one Open Folder… action when no folder is open', () => {
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))

    expect(document.querySelector('[data-testid="files-open-folder"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="file-row"]')).toBeNull()
    expect(document.body.textContent).toContain('No folder open.')
  })

  it('renders the folder name and tree after opening a folder', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_A)
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))

    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()

    expect(document.querySelector('[data-testid="files-folder-name"]')?.textContent).toBe('docs-a')
    expect(folderRow('sub')).not.toBeNull()
    expect(fileRow('a.md')).not.toBeNull()
    expect(document.querySelector('[data-testid="files-open-folder"]')).toBeNull()
  })

  it('lazily loads children on expand and keeps them cached across collapse', async () => {
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_A)
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve(SUB_CHILDREN)
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()

    // Expand: lazy request fires once and nested rows appear.
    act(() => {
      folderRow('sub')?.click()
    })
    await flush()
    expect(mockedInvoke).toHaveBeenCalledWith('list_folder_children', {
      parentEntryId: 'sub',
    })
    expect(fileRow('sub/nested.md')).not.toBeNull()
    expect(folderRow('sub/inner')).not.toBeNull()

    // Collapse hides the subtree; re-expand uses the cache, no second request.
    const listCalls = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'list_folder_children',
    ).length
    act(() => {
      folderRow('sub')?.click()
    })
    await flush()
    expect(fileRow('sub/nested.md')).toBeNull()

    act(() => {
      folderRow('sub')?.click()
    })
    await flush()
    expect(fileRow('sub/nested.md')).not.toBeNull()
    expect(
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_folder_children')
        .length,
    ).toBe(listCalls)
  })

  it('changing folder clears old expansion and cache state', async () => {
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_A)
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve(SUB_CHILDREN)
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()
    act(() => {
      folderRow('sub')?.click()
    })
    await flush()
    expect(fileRow('sub/nested.md')).not.toBeNull()

    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_B)
      }
      return Promise.resolve({ kind: 'none' })
    })
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-change-folder"]')?.click()
    })
    await flush()

    expect(document.querySelector('[data-testid="files-folder-name"]')?.textContent).toBe('docs-b')
    expect(fileRow('a.md')).toBeNull()
    expect(folderRow('sub')).toBeNull()
    expect(fileRow('sub/nested.md')).toBeNull()
    expect(fileRow('b.md')).not.toBeNull()
  })

  it('ignores stale async list responses from the previous folder', async () => {
    const list = deferred<ListFolderChildrenResult>()
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'list_folder_children') {
        return list.promise
      }
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_A)
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()

    // Expand sub: the list request stays in flight.
    act(() => {
      folderRow('sub')?.click()
    })
    await flush()

    // The user changes folder while the old request is pending.
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_B)
      }
      return Promise.resolve({ kind: 'none' })
    })
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-change-folder"]')?.click()
    })
    await flush()

    // The stale response arrives after the folder changed and is ignored.
    act(() => {
      list.resolve(SUB_CHILDREN)
    })
    await flush()

    expect(fileRow('sub/nested.md')).toBeNull()
    expect(folderRow('sub')).toBeNull()
    expect(fileRow('b.md')).not.toBeNull()
    expect(document.body.textContent).not.toContain('nested.md')
  })

  it('highlights the active file row from the Rust-derived activeEntryId', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({
          kind: 'ready',
          displayName: 'docs-a',
          activeEntryId: 'a.md',
        })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A.children })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()
    await flush()

    expect(fileRow('a.md')?.getAttribute('aria-current')).toBe('true')
    expect(fileRow('a.md')?.getAttribute('data-active')).not.toBeNull()
    expect(fileRow('a.md')?.textContent).toContain('a.md')
    expect(
      fileRow('a.md')?.querySelector('[data-testid="active-signal"]'),
    ).not.toBeNull()
  })

  it('rehydrates the folder presentation from the authoritative snapshot after a remount', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({
          kind: 'ready',
          displayName: 'docs-a',
          activeEntryId: 'a.md',
        })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A.children })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()
    await flush()

    // The Files tab must show the Rust FolderContext again instead of
    // regressing to the "No folder" empty state.
    expect(document.querySelector('[data-testid="files-open-folder"]')).toBeNull()
    expect(document.querySelector('[data-testid="files-folder-name"]')?.textContent).toBe('docs-a')
    expect(fileRow('a.md')).not.toBeNull()
    expect(folderRow('sub')).not.toBeNull()
    expect(fileRow('a.md')?.getAttribute('aria-current')).toBe('true')
  })

  it('does not clobber a folder adopted while the mount snapshot is in flight', async () => {
    const snapshot = deferred<{ kind: 'ready'; displayName: string; activeEntryId: string | null }>()
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return snapshot.promise
      }
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_A)
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    // The user opens a folder while the mount snapshot is still in flight.
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()
    expect(document.querySelector('[data-testid="files-folder-name"]')?.textContent).toBe('docs-a')

    // The delayed mount snapshot resolves after the adopt; it must not
    // replace the adopted folder or re-list its children.
    act(() => {
      snapshot.resolve({
        kind: 'ready',
        displayName: 'docs-a',
        activeEntryId: 'a.md',
      })
    })
    await flush()

    expect(document.querySelector('[data-testid="files-folder-name"]')?.textContent).toBe('docs-a')
    expect(fileRow('a.md')).not.toBeNull()
    expect(
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_folder_children').length,
    ).toBe(0)
  })

  it('refreshes the active row when the session identity changes', async () => {
    let active = false
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve(
          active
            ? { kind: 'ready', displayName: 'docs-a', activeEntryId: 'a.md' }
            : { kind: 'none' },
        )
      }
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_A)
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null)
    await flush()
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()
    expect(fileRow('a.md')?.getAttribute('aria-current')).toBeNull()

    // A new session identity triggers a snapshot refresh with the new active id.
    active = true
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), 'session-2')
    await flush()
    expect(fileRow('a.md')?.getAttribute('aria-current')).toBe('true')
  })

  it('shows a compact inline error when opening the folder fails', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'open_folder') {
        return Promise.reject({ kind: 'read-failed', message: 'boom' })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))

    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()

    expect(errorText()).toBe('Could not read this folder.')
    expect(document.body.textContent).not.toContain('boom')
    expect(document.querySelector('[data-testid="files-open-folder"]')).not.toBeNull()
  })

  it('routes file clicks through the lifecycle callback and shows entry errors compactly', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_A)
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onOpenFolderEntry = vi.fn((entryId: string) => {
      return Promise.resolve<FolderEntryOpenOutcome>(
        entryId === 'a.md'
          ? { kind: 'entry-unavailable', message: 'gone' }
          : { kind: 'canceled' },
      )
    })
    renderSidebar(onOpenFolderEntry)
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()

    act(() => {
      fileRow('a.md')?.click()
    })
    await flush()

    expect(onOpenFolderEntry).toHaveBeenCalledWith('a.md')
    expect(errorText()).toBe('This item is no longer available.')
  })

  it('refreshes the snapshot after a completed folder-entry switch', async () => {
    let active = false
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve(
          active
            ? { kind: 'ready', displayName: 'docs-a', activeEntryId: 'a.md' }
            : { kind: 'ready', displayName: 'docs-a', activeEntryId: null },
        )
      }
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_A)
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A.children })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onOpenFolderEntry = vi.fn(() =>
      Promise.resolve<FolderEntryOpenOutcome>({ kind: 'completed' }),
    )
    renderSidebar(onOpenFolderEntry)
    await flush()
    await flush()
    expect(fileRow('a.md')?.getAttribute('aria-current')).toBeNull()

    active = true
    act(() => {
      fileRow('a.md')?.click()
    })
    await flush()

    expect(onOpenFolderEntry).toHaveBeenCalledWith('a.md')
    expect(fileRow('a.md')?.getAttribute('aria-current')).toBe('true')
  })

  it('ignores a delayed snapshot response from the previous folder (same-name README.md regression)', async () => {
    const snapshotRequests: Array<{
      resolve: (value: unknown) => void
    }> = []
    let openFolderCalls = 0
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        const request = deferred<unknown>()
        snapshotRequests.push(request)
        return request.promise
      }
      if (cmd === 'open_folder') {
        openFolderCalls += 1
        return Promise.resolve(
          openFolderCalls === 1 ? ROOT_A_SAME_NAME : ROOT_B_SAME_NAME,
        )
      }
      return Promise.resolve({ kind: 'canceled' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    // Open folder A (its snapshot request stays in flight).
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()

    // Switch to folder B while A's snapshot is still pending.
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-change-folder"]')?.click()
    })
    await flush()
    expect(document.querySelector('[data-testid="files-folder-name"]')?.textContent).toBe('docs-b')

    // B's snapshot resolves first: no active document inside B.
    act(() => {
      snapshotRequests[2].resolve({
        kind: 'ready',
        displayName: 'docs-b',
        activeEntryId: null,
      })
    })
    await flush()
    expect(fileRow('README.md')?.getAttribute('aria-current')).toBeNull()

    // A's delayed snapshot (old folder, activeEntryId README.md) lands last
    // and must NOT highlight B's same-named README.md row.
    act(() => {
      snapshotRequests[1].resolve({
        kind: 'ready',
        displayName: 'docs-a',
        activeEntryId: 'README.md',
      })
    })
    await flush()
    expect(fileRow('README.md')?.getAttribute('aria-current')).toBeNull()
    expect(
      document.querySelector('[data-testid="file-row"][aria-current="true"]'),
    ).toBeNull()

    // The mount-time snapshot request is also stale and ignored.
    act(() => {
      snapshotRequests[0].resolve({
        kind: 'ready',
        displayName: 'docs-a',
        activeEntryId: 'README.md',
      })
    })
    await flush()
    expect(
      document.querySelector('[data-testid="file-row"][aria-current="true"]'),
    ).toBeNull()
  })

  it('routes typed recovery-error from openFolder into the lifecycle recovery entry', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'open_folder') {
        return Promise.reject({ kind: 'recovery-error', message: 'poisoned' })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))

    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()

    expect(onRecoveryError).toHaveBeenCalledTimes(1)
    expect(errorText()).toBeNull()
  })

  it('routes typed recovery-error from folder_snapshot into the lifecycle recovery entry', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.reject({ kind: 'recovery-error', message: 'poisoned' })
      }
      return Promise.resolve({ kind: 'canceled' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    expect(onRecoveryError).toHaveBeenCalledTimes(1)
  })

  it('routes typed recovery-error from lazy listing into the lifecycle recovery entry', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'open_folder') {
        return Promise.resolve(ROOT_A)
      }
      if (cmd === 'list_folder_children') {
        return Promise.reject({ kind: 'recovery-error', message: 'poisoned' })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()

    act(() => {
      folderRow('sub')?.click()
    })
    await flush()

    expect(onRecoveryError).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-testid="folder-load-error"]')).toBeNull()
  })

  it('never routes read-failed folder errors into lifecycle recovery', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'open_folder') {
        return Promise.reject({ kind: 'read-failed', message: 'boom' })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))

    act(() => {
      document.querySelector<HTMLButtonElement>('[data-testid="files-open-folder"]')?.click()
    })
    await flush()

    expect(onRecoveryError).not.toHaveBeenCalled()
    expect(errorText()).toBe('Could not read this folder.')
  })
})
