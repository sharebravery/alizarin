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
import { FilesSidebar, type FilesSidebarProps } from '../src/components/FilesSidebar'
import type { FolderEntryOpenOutcome, NewWorkspaceDraft } from '../src/lifecycle/document-lifecycle-controller'
import type { FolderChild, ListFolderChildrenResult } from '../src/platform'
import { applyPlatformHint } from '../src/lib/platform-hint'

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

type SidebarCallbacks = {
  isWorkspace?: boolean
  subscribeToWorkspaceDrafts?: FilesSidebarProps['subscribeToWorkspaceDrafts']
  refreshOnFocus?: boolean
  onRenameEntry?: ReturnType<typeof vi.fn>
  onMoveEntry?: ReturnType<typeof vi.fn>
  onTrashActiveDocument?: ReturnType<typeof vi.fn>
  onOpenInNewWindow?: ReturnType<typeof vi.fn>
  revealPlan?: import('../src/platform/windows').WorkspaceRevealPlan | null
  onRevealHandled?: () => void
}

function renderSidebar(
  onOpenFolderEntry: (id: string) => Promise<FolderEntryOpenOutcome>,
  sessionId: string | null = null,
  callbacks: SidebarCallbacks = {},
) {
  const onRenameEntry =
    callbacks.onRenameEntry ??
    vi.fn().mockResolvedValue({
      kind: 'unchanged',
      entryId: 'unchanged.md',
    })
  const onMoveEntry =
    callbacks.onMoveEntry ??
    vi.fn().mockResolvedValue({
      kind: 'unchanged',
      entryId: 'unchanged.md',
    })
  const onTrashActiveDocument =
    callbacks.onTrashActiveDocument ??
    vi.fn().mockResolvedValue({ kind: 'trashed' })
  act(() => {
    root.render(
      <SidebarProvider>
        <FilesSidebar
          isWorkspace={callbacks.isWorkspace}
          subscribeToWorkspaceDrafts={callbacks.subscribeToWorkspaceDrafts}
          refreshOnFocus={callbacks.refreshOnFocus}
          sessionId={sessionId}
          revealPlan={callbacks.revealPlan}
          onRevealHandled={callbacks.onRevealHandled}
          onOpenFolderEntry={onOpenFolderEntry}
          onRenameEntry={onRenameEntry}
          onMoveEntry={onMoveEntry}
          onTrashActiveDocument={onTrashActiveDocument}
          onOpenInNewWindow={callbacks.onOpenInNewWindow}
          onRecoveryError={onRecoveryError}
        />
      </SidebarProvider>,
    )
  })
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function key(input: HTMLInputElement, value: string): void {
  input.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true }))
}

function contextMenu(target: Element): void {
  target.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      clientX: 20,
      clientY: 20,
    }),
  )
}

function menuItem(label: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>('[data-slot="context-menu-item"]')]
    .find((item) => item.textContent === label) ?? null
}

let pointerHit: Element | null = null

function pointerEvent(
  target: EventTarget,
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
  options: {
    clientX?: number
    clientY?: number
    pointerId?: number
    button?: number
    isPrimary?: boolean
    hit?: Element | null
  } = {},
): void {
  pointerHit = options.hit ?? (target instanceof Element ? target : null)
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    clientX: { value: options.clientX ?? (type === 'pointerdown' ? 0 : 10) },
    clientY: { value: options.clientY ?? 0 },
    pointerId: { value: options.pointerId ?? 7 },
    button: { value: options.button ?? 0 },
    isPrimary: { value: options.isPrimary ?? true },
  })
  target.dispatchEvent(event)
}

function pointerDrag(source: Element, destination: Element): void {
  pointerEvent(source, 'pointerdown', { clientX: 0, clientY: 0 })
  pointerEvent(window, 'pointermove', {
    clientX: 10,
    clientY: 0,
    hit: destination,
  })
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
} {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((next) => {
    resolve = next
  })
  return { promise, resolve }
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
  return (
    [...document.querySelectorAll<HTMLElement>('[data-testid="file-row"]')]
      .find((row) => row.dataset.entryId === entryId) ?? null
  )
}

function workspaceDraftEvents() {
  const listeners = new Set<(draft: NewWorkspaceDraft) => void>()
  return {
    subscribeToWorkspaceDrafts: (listener: (draft: NewWorkspaceDraft) => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    emit: (draft: NewWorkspaceDraft) => {
      act(() => { listeners.forEach((listener) => listener(draft)) })
    },
  }
}

function filesTreeOrder() {
  return [...document.querySelectorAll<HTMLElement>('[data-testid="files-tree"] [data-entry-id]')]
    .map((row) => row.dataset.entryId)
}

function folderRow(entryId: string): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>('[data-testid="folder-row"]')]
      .find((row) => row.dataset.entryId === entryId) ?? null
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
    pointerHit = null
    Object.defineProperty(document, 'elementFromPoint', {
      configurable: true,
      value: vi.fn(() => pointerHit),
    })
  })

  afterEach(() => {
    act(() => {
      root?.unmount()
    })
    container?.remove()
    delete document.documentElement.dataset.platform
  })

  it('shows the quiet empty state when no folder is attached', () => {
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))

    expect(document.querySelector('[data-testid="files-change-folder"]')).toBeNull()
    expect(document.querySelector('[data-testid="file-row"]')).toBeNull()
    const empty = document.querySelector('[data-testid="files-empty"]')!
    expect(empty.textContent).toContain('No folder')
    act(() => contextMenu(empty))
    expect(document.querySelector('[data-testid="files-context-root"]')).toBeNull()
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
    mockedInvoke.mockClear()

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

  it.each([false, true])('shows the first saved Workspace file even with a pending initial listing (%s)', async (pending) => {
    const initial = deferred<ListFolderChildrenResult>()
    let saved = false
    let activeEntry: string | null = null
    const draft = { id: 'Untitled.md', name: 'Untitled.md', kind: 'file' } as const
    const list = vi.fn(() => saved
      ? Promise.resolve({ kind: 'children', children: [...ROOT_A_CHILDREN, draft] })
      : initial.promise)
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'folder_snapshot') return { kind: 'ready', displayName: 'Workspace', activeEntryId: activeEntry }
      if (cmd === 'list_folder_children') return list()
      throw new Error(String(cmd))
    })
    const open = vi.fn().mockResolvedValue({ kind: 'completed' })
    const drafts = workspaceDraftEvents()
    const workspace = { isWorkspace: true, subscribeToWorkspaceDrafts: drafts.subscribeToWorkspaceDrafts }
    if (!pending) initial.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
    renderSidebar(open, null, workspace)
    await flush()
    expect(list).toHaveBeenCalledTimes(1)
    expect(fileRow(draft.id)).toBeNull()

    saved = true
    activeEntry = draft.id
    drafts.emit({ sessionId: 'first-session', name: draft.name })
    renderSidebar(open, 'first-session', workspace)
    await flush()
    initial.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
    await flush()
    expect(fileRow(draft.id)?.getAttribute('aria-current')).toBe('true')
    expect(filesTreeOrder()).toEqual([draft.id, 'sub', 'a.md'])
    expect(list).toHaveBeenCalledTimes(2)

    renderSidebar(open, 'first-session', workspace)
    await flush()
    expect(list).toHaveBeenCalledTimes(2)
    expect(open).not.toHaveBeenCalled()

    activeEntry = 'a.md'
    renderSidebar(open, 'opened-existing', workspace)
    await flush()
    expect(filesTreeOrder()).toEqual([draft.id, 'sub', 'a.md'])
  })

  it('puts both new drafts first if the first listing is superseded', async () => {
    const first = { id: 'Untitled.md', name: 'Untitled.md', kind: 'file' } as const
    const second = { id: 'Untitled 2.md', name: 'Untitled 2.md', kind: 'file' } as const
    const delayed = deferred<ListFolderChildrenResult>()
    const list = vi.fn()
      .mockResolvedValueOnce({ kind: 'children', children: ROOT_A_CHILDREN })
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce({ kind: 'children', children: [...ROOT_A_CHILDREN, first, second] })
    mockedInvoke.mockImplementation(async (cmd) => {
      if (cmd === 'folder_snapshot') return { kind: 'ready', displayName: 'Workspace', activeEntryId: null }
      if (cmd === 'list_folder_children') return list()
      throw new Error(String(cmd))
    })
    const open = vi.fn().mockResolvedValue({ kind: 'completed' })
    const drafts = workspaceDraftEvents()
    renderSidebar(open, 'previous-session', { isWorkspace: true, subscribeToWorkspaceDrafts: drafts.subscribeToWorkspaceDrafts })
    await flush()
    expect(filesTreeOrder()).toEqual(['sub', 'a.md'])

    // Neither event relies on React rendering an intermediate Untitled session.
    drafts.emit({ sessionId: 'first-session', name: first.name })
    drafts.emit({ sessionId: 'second-session', name: second.name })
    await flush()
    expect(filesTreeOrder()).toEqual([second.id, first.id, 'sub', 'a.md'])
    delayed.resolve({ kind: 'children', children: [...ROOT_A_CHILDREN, first] })
    await flush()
    expect(filesTreeOrder()).toEqual([second.id, first.id, 'sub', 'a.md'])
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

  it('renders the context-menu actions for a file, a folder and the root on Linux', async () => {
    applyPlatformHint(document.documentElement, 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15')
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
        return Promise.resolve(parent === 'sub' ? SUB_CHILDREN : { kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'revealed' })
    })
    const onOpenInNewWindow = vi.fn()
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
      onOpenInNewWindow,
    })
    await flush()

    expect(menuItem('New Markdown File')).toBeNull()

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    expect(document.querySelector('[data-testid="files-context-file"]')).not.toBeNull()
    expect(menuItem('Open')).not.toBeNull()
    expect(menuItem('Open in New Window')).not.toBeNull()
    expect(menuItem('Rename')).not.toBeNull()
    expect(menuItem('Show in File Manager')).not.toBeNull()
    expect(menuItem('Move to Trash')).not.toBeNull()
    act(() => menuItem('Open in New Window')?.click())
    await flush()
    expect(onOpenInNewWindow).toHaveBeenCalledWith('a.md')

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()
    act(() => contextMenu(folderRow('sub')!))
    await flush()
    expect(document.querySelector('[data-testid="files-context-folder"]')).not.toBeNull()
    expect(menuItem('New Markdown File')).not.toBeNull()
    expect(menuItem('New Folder')).not.toBeNull()
    expect(menuItem('Open')).toBeNull()

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()
    act(() => folderRow('sub')!.click())
    await flush()
    const subtree = fileRow('sub/nested.md')!.closest('[data-slot="collapsible-content"]')!
    act(() => contextMenu(subtree))
    await flush()
    expect(document.querySelector('[data-testid="files-context-root"]')).not.toBeNull()
    expect(menuItem('New Markdown File')).not.toBeNull()
    expect(menuItem('New Folder')).not.toBeNull()
    expect(menuItem('Rename')).toBeNull()
  })

  it('keeps macOS Control-click on file and folder rows from activating the row', async () => {
    applyPlatformHint(document.documentElement, 'Mozilla/5.0 (Macintosh)')
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      return Promise.resolve(args?.parentEntryId === 'sub'
        ? SUB_CHILDREN
        : { kind: 'children', children: ROOT_A_CHILDREN })
    })
    const onOpen = vi.fn().mockResolvedValue({ kind: 'canceled' })
    renderSidebar(onOpen)
    await flush()

    // WKWebView emits a primary click after the Control-click contextmenu.
    for (const [row, kind] of [[fileRow('a.md')!, 'file'], [folderRow('sub')!, 'folder']] as const) {
      act(() => {
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ctrlKey: true }))
        row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, detail: 1 }))
      })
      await flush()
      expect(document.querySelector(`[data-testid="files-context-${kind}"][data-open]`)).not.toBeNull()
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      await flush()
    }

    expect(onOpen).not.toHaveBeenCalled()
    expect(folderRow('sub')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('hides Open in New Window when the C1 callback seam is not live', async () => {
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

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    expect(menuItem('Open in New Window')).toBeNull()
  })

  it('creates a normalized Markdown file on Enter, refreshes its parent, then uses the existing Open lifecycle', async () => {
    const order: string[] = []
    let created = false
    const onOpenFolderEntry = vi.fn().mockImplementation(async () => {
      order.push('open')
      return { kind: 'canceled' }
    })
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        if (created) order.push('refresh')
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      if (cmd === 'create_markdown_file') {
        created = true
        return Promise.resolve({ kind: 'created', entryId: 'Notes.md' })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(onOpenFolderEntry)
    await flush()

    act(() => contextMenu(document.querySelector('[data-testid="files-tree"]')!))
    await flush()
    act(() => menuItem('New Markdown File')?.click())
    await flush()
    const input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => setInputValue(input, 'Notes'))
    act(() => key(input, 'Enter'))
    await flush(12)

    expect(mockedInvoke).toHaveBeenCalledWith('create_markdown_file', {
      parentEntryId: null,
      fileName: 'Notes.md',
    })
    const calls = mockedInvoke.mock.calls.map(([cmd]) => cmd)
    expect(order).toEqual(['refresh', 'open'])
    expect(onOpenFolderEntry).toHaveBeenCalledWith('Notes.md')
    // Open cancellation does not issue any compensating trash/delete call.
    expect(calls).not.toContain('trash_entry')
  })

  it('preserves existing .md and .markdown extensions when creating files', async () => {
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      if (cmd === 'create_markdown_file') {
        return Promise.resolve({
          kind: 'created',
          entryId: String(args?.fileName),
        })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    for (const fileName of ['Already.md', 'Long.markdown']) {
      act(() => contextMenu(document.querySelector('[data-testid="files-tree"]')!))
      await flush()
      act(() => menuItem('New Markdown File')?.click())
      await flush()
      const input = document.querySelector<HTMLInputElement>(
        '[data-testid="files-inline-editor"] input',
      )!
      act(() => setInputValue(input, fileName))
      act(() => key(input, 'Enter'))
      await flush(12)
    }

    const createdNames = mockedInvoke.mock.calls
      .filter(([cmd]) => cmd === 'create_markdown_file')
      .map(([, args]) => (args as { fileName: string }).fileName)
    expect(createdNames).toEqual(['Already.md', 'Long.markdown'])
  })

  it('creates a folder inline, refreshes only its parent, and does not Open it', async () => {
    const onOpenFolderEntry = vi.fn().mockResolvedValue({ kind: 'canceled' })
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      if (cmd === 'create_folder') {
        return Promise.resolve({ kind: 'created', entryId: 'Archive' })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(onOpenFolderEntry)
    await flush()
    mockedInvoke.mockClear()

    act(() => contextMenu(document.querySelector('[data-testid="files-tree"]')!))
    await flush()
    act(() => menuItem('New Folder')?.click())
    await flush()
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid="files-inline-editor"] input',
    )!
    act(() => setInputValue(input, 'Archive'))
    act(() => key(input, 'Enter'))
    await flush(12)

    expect(mockedInvoke).toHaveBeenCalledWith('create_folder', {
      parentEntryId: null,
      folderName: 'Archive',
    })
    expect(mockedInvoke).toHaveBeenCalledWith('list_folder_children')
    expect(onOpenFolderEntry).not.toHaveBeenCalled()
  })

  it('keeps the mounted children when refreshing an expanded folder after a mutation', async () => {
    const listing = deferred<ListFolderChildrenResult>()
    let created = false
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        if (args?.parentEntryId === 'sub') return created ? listing.promise : Promise.resolve(SUB_CHILDREN)
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      if (cmd === 'create_folder') {
        created = true
        return Promise.resolve({ kind: 'created', entryId: 'sub/Archive' })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()
    act(() => folderRow('sub')!.click())
    await flush()
    const nested = fileRow('sub/nested.md')
    expect(nested).not.toBeNull()

    act(() => contextMenu(folderRow('sub')!))
    await flush()
    act(() => menuItem('New Folder')!.click())
    await flush()
    const input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => setInputValue(input, 'Archive'))
    act(() => key(input, 'Enter'))
    await flush()
    expect(created).toBe(true)
    expect(fileRow('sub/nested.md')).toBe(nested)
    expect(document.querySelector('[data-testid="files-tree"]')?.textContent).not.toContain('Loading…')

    await act(async () => listing.resolve({
      kind: 'children',
      children: [...SUB_CHILDREN.children, { id: 'sub/Archive', name: 'Archive', kind: 'folder' }],
    }))
    expect(fileRow('sub/nested.md')).toBe(nested)
    expect(folderRow('sub/Archive')).not.toBeNull()
  })

  it('discards a delayed focus listing after a rename has begun', async () => {
    const listing = deferred<ListFolderChildrenResult>()
    let refresh = false
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return refresh ? listing.promise : Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, { refreshOnFocus: true })
    await flush()
    refresh = true
    act(() => window.dispatchEvent(new FocusEvent('focus')))
    expect(mockedInvoke.mock.calls.filter(([command]) => command === 'list_folder_children')).toHaveLength(2)

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Rename')!.click())
    await flush()
    const input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    expect(document.activeElement).toBe(input)
    act(() => setInputValue(input, 'selected name'))

    await act(async () => listing.resolve({ kind: 'children', children: [ROOT_A_CHILDREN[0]] }))
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('selected name')
  })

  it.each([true, false])('hands focus to the parent only if the removed row is still focused (%s)', async (recoverFocus) => {
    const listing = deferred<ListFolderChildrenResult>()
    let refresh = false
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        if (args?.parentEntryId === 'sub') return refresh ? listing.promise : Promise.resolve(SUB_CHILDREN)
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, { refreshOnFocus: true })
    await flush()
    const parent = folderRow('sub')!
    act(() => parent.click())
    await flush()
    const outside = document.createElement('button')
    container.appendChild(outside)
    const windowFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const parentBounds = vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 80, 20))
    try {
      act(() => fileRow('sub/nested.md')!.focus())
      refresh = true
      act(() => window.dispatchEvent(new FocusEvent('focus')))
      await flush()
      if (!recoverFocus) act(() => outside.focus())

      await act(async () => listing.resolve({ kind: 'children', children: [SUB_CHILDREN.children[1]] }))
      expect(fileRow('sub/nested.md')).toBeNull()
      expect(document.activeElement).toBe(recoverFocus ? parent : outside)
    } finally {
      parentBounds.mockRestore()
      windowFocus.mockRestore()
    }
  })

  it('cancels inline create on Escape or blur and keeps invalid extensions inline', async () => {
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
    mockedInvoke.mockClear()

    act(() => contextMenu(document.querySelector('[data-testid="files-tree"]')!))
    await flush()
    act(() => menuItem('New Markdown File')?.click())
    await flush()
    let input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => key(input, 'Escape'))
    expect(document.querySelector('[data-testid="files-inline-editor"]')).toBeNull()

    act(() => contextMenu(document.querySelector('[data-testid="files-tree"]')!))
    await flush()
    act(() => menuItem('New Markdown File')?.click())
    await flush()
    input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => input.blur())
    expect(document.querySelector('[data-testid="files-inline-editor"]')).toBeNull()

    act(() => contextMenu(document.querySelector('[data-testid="files-tree"]')!))
    await flush()
    act(() => menuItem('New Markdown File')?.click())
    await flush()
    input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => setInputValue(input, 'Notes.txt'))
    act(() => key(input, 'Enter'))
    await flush()
    expect(document.querySelector('[data-testid="files-inline-error"]')?.textContent).toBe(
      'Use .md or .markdown.',
    )
    expect(mockedInvoke.mock.calls.map(([cmd]) => cmd)).not.toContain(
      'create_markdown_file',
    )
  })

  it('keeps create collision/invalid-name failures inline for correction', async () => {
    let createAttempt = 0
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      if (cmd === 'create_markdown_file') {
        createAttempt += 1
        return Promise.reject(
          createAttempt === 1
            ? { kind: 'exists', entryId: 'a.md' }
            : { kind: 'invalid-name', message: 'reserved' },
        )
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()
    mockedInvoke.mockClear()

    act(() => contextMenu(document.querySelector('[data-testid="files-tree"]')!))
    await flush()
    act(() => menuItem('New Markdown File')?.click())
    await flush()
    const input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => setInputValue(input, 'a.md'))
    act(() => key(input, 'Enter'))
    await flush()

    expect(document.querySelector('[data-testid="files-inline-editor"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="files-inline-error"]')?.textContent).toBe(
      'That name is already in use.',
    )
    expect(mockedInvoke).toHaveBeenCalledWith('list_folder_children')
    expect(mockedInvoke).toHaveBeenCalledWith('folder_snapshot')

    mockedInvoke.mockClear()
    act(() => setInputValue(input, 'reserved.md'))
    act(() => key(input, 'Enter'))
    await flush()
    expect(document.querySelector('[data-testid="files-inline-editor"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="files-inline-error"]')?.textContent).toBe(
      'Choose a valid name.',
    )
    expect(mockedInvoke).toHaveBeenCalledWith('list_folder_children')
    expect(mockedInvoke).toHaveBeenCalledWith('folder_snapshot')
  })

  it('handles rename unchanged, collision correction, and case-only success through the controller seam', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: 'a.md' })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onRenameEntry = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'unchanged', entryId: 'a.md' })
      .mockResolvedValueOnce({ kind: 'collision', entryId: 'A.md' })
      .mockResolvedValueOnce({
        kind: 'moved',
        entryId: 'A.MD',
        sessionId: 'session-1',
      })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), 'session-1', {
      onRenameEntry,
    })
    await flush()

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Rename')?.click())
    await flush()
    let input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => key(input, 'Enter'))
    await flush()
    expect(onRenameEntry).toHaveBeenNthCalledWith(1, 'a.md', 'a.md')
    expect(document.querySelector('[data-testid="files-inline-editor"]')).toBeNull()

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Rename')?.click())
    await flush()
    input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => setInputValue(input, 'A.md'))
    mockedInvoke.mockClear()
    act(() => key(input, 'Enter'))
    await flush()
    expect(document.querySelector('[data-testid="files-inline-editor"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="files-inline-error"]')?.textContent).toBe(
      'That name is already in use.',
    )
    expect(mockedInvoke).toHaveBeenCalledWith('list_folder_children')
    expect(mockedInvoke).toHaveBeenCalledWith('folder_snapshot')

    input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => setInputValue(input, 'A.MD'))
    act(() => key(input, 'Enter'))
    await flush(10)
    expect(onRenameEntry).toHaveBeenNthCalledWith(3, 'a.md', 'A.MD')
    expect(document.querySelector('[data-testid="files-inline-editor"]')).toBeNull()
  })

  it('leaves Enter and Escape to the IME before committing an inline name', async () => {
    mockedInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return { kind: 'ready', displayName: 'Alizarin', activeEntryId: null }
      }
      if (cmd === 'list_folder_children') {
        return { kind: 'children', children: ROOT_A_CHILDREN }
      }
      return { kind: 'none' }
    })
    const onRenameEntry = vi.fn().mockResolvedValue({ kind: 'unchanged', entryId: 'a.md' })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, { onRenameEntry })
    await flush()

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Rename')?.click())
    await flush()
    const input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!

    const onWindowKeyDown = vi.fn()
    window.addEventListener('keydown', onWindowKeyDown)
    try {
      function composeKey(code: KeyboardEventInit) {
        const event = new KeyboardEvent('keydown', { ...code, bubbles: true, cancelable: true })
        act(() => { input.dispatchEvent(event) })
        expect(event.defaultPrevented).toBe(false)
        expect(onRenameEntry).not.toHaveBeenCalled()
        expect(document.querySelector('[data-testid="files-inline-editor"] input')).toBe(input)
      }

      composeKey({ key: 'Enter', isComposing: true })
      act(() => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
      act(() => setInputValue(input, 'zhong'))
      composeKey({ key: 'Enter' })
      composeKey({ key: 'Escape' })
      act(() => {
        setInputValue(input, '中文')
        input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文' }))
      })
      composeKey({ key: 'Enter', keyCode: 229 })
      expect(onWindowKeyDown).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', onWindowKeyDown)
    }

    act(() => key(input, 'Enter'))
    await flush()
    expect(onRenameEntry).toHaveBeenCalledExactlyOnceWith('a.md', '中文.md')
  })

  it('normalizes Markdown file rename: appends .md if missing, preserves .markdown, and rejects other extensions with zero rename calls', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onRenameEntry = vi.fn().mockResolvedValue({
      kind: 'moved',
      entryId: 'renamed',
      sessionId: null,
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
      onRenameEntry,
    })
    await flush()

    // 1. a.md -> Notes => Notes.md
    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Rename')?.click())
    await flush()
    let input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => setInputValue(input, 'Notes'))
    act(() => key(input, 'Enter'))
    await flush()
    expect(onRenameEntry).toHaveBeenNthCalledWith(1, 'a.md', 'Notes.md')
    expect(document.querySelector('[data-testid="files-inline-editor"]')).toBeNull()

    // 2. a.md -> Notes.markdown => Notes.markdown (as-is)
    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Rename')?.click())
    await flush()
    input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => setInputValue(input, 'Notes.markdown'))
    act(() => key(input, 'Enter'))
    await flush()
    expect(onRenameEntry).toHaveBeenNthCalledWith(2, 'a.md', 'Notes.markdown')
    expect(document.querySelector('[data-testid="files-inline-editor"]')).toBeNull()

    // 3. a.md -> Notes.txt => inline error + zero rename call
    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Rename')?.click())
    await flush()
    input = document.querySelector<HTMLInputElement>('[data-testid="files-inline-editor"] input')!
    act(() => setInputValue(input, 'Notes.txt'))
    act(() => key(input, 'Enter'))
    await flush()
    expect(onRenameEntry).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-testid="files-inline-editor"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="files-inline-error"]')?.textContent).toBe(
      'Use .md or .markdown.',
    )
  })

  it('invalidates in-flight subtree listings when a folder identity moves', async () => {
    const oldListing = deferred<ListFolderChildrenResult>()
    let subRequests = 0
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
        if (parent === 'sub') {
          subRequests += 1
          return subRequests === 1
            ? oldListing.promise
            : Promise.resolve(SUB_CHILDREN)
        }
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onRenameEntry = vi.fn().mockResolvedValue({
      kind: 'moved',
      entryId: 'renamed',
      sessionId: null,
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
      onRenameEntry,
    })
    await flush()

    act(() => folderRow('sub')?.click())
    await flush()
    expect(subRequests).toBe(1)
    act(() => contextMenu(folderRow('sub')!))
    await flush()
    act(() => menuItem('Rename')?.click())
    await flush()
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid="files-inline-editor"] input',
    )!
    act(() => setInputValue(input, 'renamed'))
    act(() => key(input, 'Enter'))
    await flush(10)

    // Simulate the old relative id being recreated after the rename. The late
    // result from its previous identity must be discarded, forcing a new Rust
    // listing when the recreated branch expands.
    await act(async () => {
      oldListing.resolve({
        kind: 'children',
        children: [{ id: 'sub/stale.md', name: 'stale.md', kind: 'file' }],
      })
      await Promise.resolve()
    })
    act(() => folderRow('sub')?.click())
    await flush()

    expect(subRequests).toBe(2)
    expect(fileRow('sub/stale.md')).toBeNull()
    expect(fileRow('sub/nested.md')).not.toBeNull()
  })

  it('routes Trash from an exact-latest snapshot: active through controller, unopened directly with null guard', async () => {
    let activeEntryId: string | null = 'a.md'
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      if (cmd === 'trash_entry') {
        return Promise.resolve({ kind: 'trashed', followUp: null })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onTrashActiveDocument = vi.fn().mockResolvedValue({ kind: 'trashed' })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), 'session-1', {
      onTrashActiveDocument,
    })
    await flush()

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Move to Trash')?.click())
    await flush(10)
    expect(onTrashActiveDocument).toHaveBeenCalledWith('a.md')
    expect(mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'trash_entry')).toHaveLength(0)

    activeEntryId = null
    act(() => contextMenu(folderRow('sub')!))
    await flush()
    act(() => menuItem('Move to Trash')?.click())
    await flush(10)
    expect(mockedInvoke).toHaveBeenCalledWith('trash_entry', {
      entryId: 'sub',
      expectedSessionId: null,
    })
  })

  it('fails closed on Trash protection/recovery outcomes, refreshes, and never retries mutation', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: 'a.md' })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onTrashActiveDocument = vi
      .fn()
      .mockResolvedValueOnce({
        kind: 'protection-required',
        message: 'stale exact-latest guard',
      })
      .mockResolvedValueOnce({ kind: 'recovery-error' })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), 'session-1', {
      onTrashActiveDocument,
    })
    await flush()
    const listingBefore = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'list_folder_children',
    ).length

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Move to Trash')?.click())
    await flush(10)
    expect(onTrashActiveDocument).toHaveBeenCalledTimes(1)
    expect(errorText()).toBe('The document changed. Nothing was moved to Trash.')
    expect(
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_folder_children').length,
    ).toBeGreaterThan(listingBefore)

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    act(() => menuItem('Move to Trash')?.click())
    await flush(10)
    expect(onTrashActiveDocument).toHaveBeenCalledTimes(2)
    expect(onRecoveryError).toHaveBeenCalledTimes(1)
  })

  it('routes Reveal through the typed platform seam without path data', async () => {
    applyPlatformHint(
      document.documentElement,
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
    )
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      if (cmd === 'reveal_entry') return Promise.resolve({ kind: 'revealed' })
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    act(() => contextMenu(fileRow('a.md')!))
    await flush()
    expect(menuItem('Show in Finder')).not.toBeNull()
    expect(menuItem('Move to Trash')).not.toBeNull()
    act(() => menuItem('Show in Finder')?.click())
    await flush()
    expect(mockedInvoke).toHaveBeenCalledWith('reveal_entry', { entryId: 'a.md' })
  })

  it('uses Explorer/Recycle Bin copy on Windows and keeps active-descendant rejection non-destructive', async () => {
    applyPlatformHint(
      document.documentElement,
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)',
    )
    let trashCalls = 0
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      if (cmd === 'trash_entry') {
        trashCalls += 1
        return Promise.reject({ kind: 'active-descendant', message: 'active child' })
      }
      return Promise.resolve({ kind: 'none' })
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }))
    await flush()

    act(() => contextMenu(folderRow('sub')!))
    await flush()
    expect(menuItem('Show in File Explorer')).not.toBeNull()
    expect(menuItem('Move to Recycle Bin')).not.toBeNull()
    act(() => menuItem('Move to Recycle Bin')?.click())
    await flush(10)

    expect(trashCalls).toBe(1)
    expect(errorText()).toBe('Close documents in that folder first.')
    expect(folderRow('sub')).not.toBeNull()
  })

  it('moves a file to a folder exactly once and refreshes source/destination branches plus active snapshot', async () => {
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
        return Promise.resolve(parent === 'sub' ? SUB_CHILDREN : { kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onMoveEntry = vi.fn().mockResolvedValue({
      kind: 'moved',
      entryId: 'sub/a.md',
      sessionId: null,
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
      onMoveEntry,
    })
    await flush()
    mockedInvoke.mockClear()
    act(() => pointerDrag(fileRow('a.md')!, folderRow('sub')!))
    expect(folderRow('sub')?.getAttribute('data-drop-state')).toBe('valid')
    act(() => pointerEvent(window, 'pointerup', { clientX: 10, hit: folderRow('sub') }))
    // Duplicate native delivery after the gesture is consumed is inert.
    act(() => pointerEvent(window, 'pointerup', { clientX: 10, hit: folderRow('sub') }))
    await flush(12)

    expect(onMoveEntry).toHaveBeenCalledTimes(1)
    expect(onMoveEntry).toHaveBeenCalledWith('a.md', 'sub')
    expect(mockedInvoke).toHaveBeenCalledWith('list_folder_children')
    expect(
      mockedInvoke.mock.calls.some(
        ([cmd, args]) =>
          cmd === 'list_folder_children' &&
          (args as { parentEntryId?: string } | undefined)?.parentEntryId === 'sub',
      ),
    ).toBe(true)
    expect(
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'folder_snapshot').length,
    ).toBe(1)
    expect(document.querySelector('[data-drop-state="valid"]')).toBeNull()
  })

  it('supports root drops while rejecting file targets and folder self/descendants', async () => {
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
        return Promise.resolve(parent === 'sub' ? SUB_CHILDREN : { kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onMoveEntry = vi.fn().mockResolvedValue({
      kind: 'moved',
      entryId: 'nested.md',
      sessionId: null,
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
      onMoveEntry,
    })
    await flush()
    act(() => folderRow('sub')?.click())
    await flush()

    act(() =>
      pointerDrag(
        fileRow('sub/nested.md')!,
        document.querySelector('[data-testid="files-tab"]')!,
      ),
    )
    expect(document.querySelector('[data-testid="files-tab"]')?.getAttribute('data-drop-state')).toBe('valid')
    act(() =>
      pointerEvent(window, 'pointerup', {
        clientX: 10,
        hit: document.querySelector('[data-testid="files-tab"]'),
      }),
    )
    await flush(10)
    expect(onMoveEntry).toHaveBeenCalledWith('sub/nested.md', null)

    onMoveEntry.mockClear()
    act(() => pointerDrag(folderRow('sub')!, fileRow('a.md')!))
    expect(fileRow('a.md')?.getAttribute('data-drop-state')).toBe('invalid')
    act(() => pointerEvent(window, 'pointerup', { clientX: 10, hit: fileRow('a.md') }))
    await flush()
    expect(onMoveEntry).not.toHaveBeenCalled()

    act(() => pointerDrag(folderRow('sub')!, folderRow('sub/inner')!))
    expect(folderRow('sub/inner')?.getAttribute('data-drop-state')).toBe('invalid')
    act(() =>
      pointerEvent(window, 'pointerup', {
        clientX: 10,
        hit: folderRow('sub/inner'),
      }),
    )
    await flush()
    expect(onMoveEntry).not.toHaveBeenCalled()
  })

  it('treats Windows entry ids as opaque while refreshing structural parents and rejecting descendants', async () => {
    const windowsRoot: FolderChild[] = [
      { id: 'win\\sub', name: 'sub', kind: 'folder' },
      { id: 'other', name: 'other', kind: 'folder' },
    ]
    const windowsChildren: FolderChild[] = [
      { id: 'win\\sub\\inner', name: 'inner', kind: 'folder' },
      { id: 'win\\sub\\note.md', name: 'note.md', kind: 'file' },
    ]
    mockedInvoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
        return Promise.resolve({
          kind: 'children',
          children: parent === 'win\\sub' ? windowsChildren : windowsRoot,
        })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onMoveEntry = vi.fn().mockResolvedValue({
      kind: 'moved',
      entryId: 'note.md',
      sessionId: null,
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
      onMoveEntry,
    })
    await flush()
    act(() => folderRow('win\\sub')?.click())
    await flush()

    act(() =>
      pointerDrag(folderRow('win\\sub')!, folderRow('win\\sub\\inner')!),
    )
    expect(folderRow('win\\sub\\inner')?.getAttribute('data-drop-state')).toBe(
      'invalid',
    )
    act(() =>
      pointerEvent(window, 'pointerup', {
        clientX: 10,
        hit: folderRow('win\\sub\\inner'),
      }),
    )
    expect(onMoveEntry).not.toHaveBeenCalled()

    mockedInvoke.mockClear()
    act(() =>
      pointerDrag(
        fileRow('win\\sub\\note.md')!,
        document.querySelector('[data-testid="files-tab"]')!,
      ),
    )
    act(() =>
      pointerEvent(window, 'pointerup', {
        clientX: 10,
        hit: document.querySelector('[data-testid="files-tab"]'),
      }),
    )
    await flush(10)

    expect(onMoveEntry).toHaveBeenCalledWith('win\\sub\\note.md', null)
    expect(mockedInvoke).toHaveBeenCalledWith('list_folder_children', {
      parentEntryId: 'win\\sub',
    })
    expect(mockedInvoke).toHaveBeenCalledWith('list_folder_children')
  })

  it('clears pointer presentation and consumes the gesture after a failed semantic move', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onMoveEntry = vi.fn().mockResolvedValue({
      kind: 'invalid-move',
      message: 'rejected',
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
      onMoveEntry,
    })
    await flush()

    act(() => pointerDrag(fileRow('a.md')!, folderRow('sub')!))
    expect(folderRow('sub')?.getAttribute('data-drop-state')).toBe('valid')
    act(() =>
      pointerEvent(window, 'pointerup', { clientX: 10, hit: folderRow('sub') }),
    )
    await flush(10)

    expect(onMoveEntry).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[data-drop-state="valid"]')).toBeNull()
    expect(errorText()).toBe('That item can’t be moved there.')
    act(() =>
      pointerEvent(window, 'pointerup', { clientX: 10, hit: folderRow('sub') }),
    )
    expect(onMoveEntry).toHaveBeenCalledTimes(1)
  })

  it('ignores external/cross-window and stale replacement-state drops', async () => {
    mockedInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'folder_snapshot') {
        return Promise.resolve({ kind: 'ready', displayName: 'Alizarin', activeEntryId: null })
      }
      if (cmd === 'list_folder_children') {
        return Promise.resolve({ kind: 'children', children: ROOT_A_CHILDREN })
      }
      return Promise.resolve({ kind: 'none' })
    })
    const onMoveEntry = vi.fn()
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
      onMoveEntry,
    })
    await flush()
    // No local pointer gesture: external and another window's input is ignored.
    act(() =>
      pointerEvent(window, 'pointerup', { clientX: 10, hit: folderRow('sub') }),
    )
    expect(onMoveEntry).not.toHaveBeenCalled()

    // A replacement Files subtree cannot retain the previous local token.
    act(() => pointerDrag(fileRow('a.md')!, folderRow('sub')!))
    act(() => {
      root.unmount()
      root = createRoot(container)
    })
    renderSidebar(() => Promise.resolve({ kind: 'canceled' }), 'replacement', {
      onMoveEntry,
    })
    await flush()
    act(() =>
      pointerEvent(window, 'pointerup', { clientX: 10, hit: folderRow('sub') }),
    )
    expect(onMoveEntry).not.toHaveBeenCalled()
  })

  describe('Show in Workspace reveal determinism (R8C1)', () => {
    it('restores the current highlight when reselecting the open file after a reveal', async () => {
      mockedInvoke.mockImplementation(async (cmd) => {
        if (cmd === 'folder_snapshot') {
          return { kind: 'ready', displayName: 'Workspace', activeEntryId: 'a.md' }
        }
        return {
          kind: 'children',
          children: [...ROOT_A_CHILDREN, { id: 'b.md', name: 'b.md', kind: 'file' }],
        }
      })
      renderSidebar(async () => ({ kind: 'already-current' }), 'session-a', {
        revealPlan: { targetId: 'b.md', ancestorIds: [] },
      })
      await flush()
      expect(fileRow('b.md')?.getAttribute('aria-current')).toBe('true')

      act(() => fileRow('a.md')?.click())
      await flush()
      expect(fileRow('a.md')?.getAttribute('aria-current')).toBe('true')
      expect(fileRow('b.md')?.getAttribute('aria-current')).toBeNull()
    })

    it('executes reveal plan arriving before initial folder snapshot resolves', async () => {
      let resolveSnapshot: (val: unknown) => void = () => {}
      mockedInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'folder_snapshot') {
          return new Promise((resolve) => {
            resolveSnapshot = resolve
          })
        }
        if (cmd === 'list_folder_children') {
          const parentId = (args as { parentEntryId?: string })?.parentEntryId
          if (!parentId) {
            return Promise.resolve({
              kind: 'children',
              children: [
                { id: 'sub', name: 'sub', kind: 'folder' },
                { id: 'root.md', name: 'root.md', kind: 'file' },
              ],
            })
          }
          if (parentId === 'sub') {
            return Promise.resolve({
              kind: 'children',
              children: [
                { id: 'sub/nested.md', name: 'nested.md', kind: 'file' },
              ],
            })
          }
        }
        return Promise.resolve({ kind: 'none' })
      })

      const onRevealHandled = vi.fn()
      // Render with reveal plan arriving before snapshot resolves
      renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
        revealPlan: {
          targetId: 'sub/nested.md',
          ancestorIds: ['sub'],
        },
        onRevealHandled,
      })

      await flush()
      expect(onRevealHandled).not.toHaveBeenCalled()

      // Now resolve snapshot
      act(() => {
        resolveSnapshot({
          kind: 'ready',
          displayName: 'Workspace',
          activeEntryId: 'root.md',
        })
      })
      await flush()

      // Ancestor folder 'sub' must be expanded
      expect(folderRow('sub')).not.toBeNull()
      expect(fileRow('sub/nested.md')).not.toBeNull()

      // Target item must be highlighted and onRevealHandled called
      expect(fileRow('sub/nested.md')?.getAttribute('aria-current')).toBe('true')
      expect(onRevealHandled).toHaveBeenCalledTimes(1)
    })

    it('reveals root-level target without ancestors', async () => {
      mockedInvoke.mockImplementation((cmd) => {
        if (cmd === 'folder_snapshot') {
          return Promise.resolve({
            kind: 'ready',
            displayName: 'Workspace',
            activeEntryId: null,
          })
        }
        if (cmd === 'list_folder_children') {
          return Promise.resolve({
            kind: 'children',
            children: [
              { id: 'root.md', name: 'root.md', kind: 'file' },
            ],
          })
        }
        return Promise.resolve({ kind: 'none' })
      })

      const onRevealHandled = vi.fn()
      renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
        revealPlan: {
          targetId: 'root.md',
          ancestorIds: [],
        },
        onRevealHandled,
      })

      await flush()

      expect(fileRow('root.md')).not.toBeNull()
      expect(fileRow('root.md')?.getAttribute('aria-current')).toBe('true')
      expect(onRevealHandled).toHaveBeenCalledTimes(1)
    })

    it('overlapping reveals: latest wins and stale completion cannot clear or overwrite highlight', async () => {
      let resolveListSub1: (res: ListFolderChildrenResult) => void = () => {}
      const listSub1Promise = new Promise<ListFolderChildrenResult>((resolve) => {
        resolveListSub1 = resolve
      })

      mockedInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'folder_snapshot') {
          return Promise.resolve({
            kind: 'ready',
            displayName: 'Workspace',
            activeEntryId: null,
          })
        }
        if (cmd === 'list_folder_children') {
          const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
          if (!parent) {
            return Promise.resolve({
              kind: 'children',
              children: [
                { id: 'dir1', name: 'dir1', kind: 'folder' },
                { id: 'dir2', name: 'dir2', kind: 'folder' },
              ],
            })
          }
          if (parent === 'dir1') {
            return listSub1Promise
          }
          if (parent === 'dir2') {
            return Promise.resolve({
              kind: 'children',
              children: [
                { id: 'dir2/doc2.md', name: 'doc2.md', kind: 'file' },
              ],
            })
          }
        }
        return Promise.resolve({ kind: 'none' })
      })

      const onRevealHandled = vi.fn()
      // First reveal: dir1/doc1.md (async pending on listSub1Promise)
      renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
        revealPlan: {
          targetId: 'dir1/doc1.md',
          ancestorIds: ['dir1'],
        },
        onRevealHandled,
      })
      await flush()

      // Second reveal arrives for dir2/doc2.md before dir1 resolves
      renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
        revealPlan: {
          targetId: 'dir2/doc2.md',
          ancestorIds: ['dir2'],
        },
        onRevealHandled,
      })
      await flush()

      // dir2/doc2.md should be active and handled
      expect(fileRow('dir2/doc2.md')?.getAttribute('aria-current')).toBe('true')
      expect(onRevealHandled).toHaveBeenCalledTimes(1)
      expect(onRevealHandled).toHaveBeenCalledWith({
        targetId: 'dir2/doc2.md',
        ancestorIds: ['dir2'],
      })

      // Now resolve the older dir1 promise
      act(() => {
        resolveListSub1({
          kind: 'children',
          children: [
            { id: 'dir1/doc1.md', name: 'doc1.md', kind: 'file' },
          ],
        })
      })
      await flush()

      // Active entry must REMAIN dir2/doc2.md (not overwritten by stale dir1 completion)
      expect(fileRow('dir2/doc2.md')?.getAttribute('aria-current')).toBe('true')
      // onRevealHandled must NOT be called for stale dir1
      expect(onRevealHandled).toHaveBeenCalledTimes(1)
    })

    it('missing target or listing failure does not falsely highlight or declare handled', async () => {
      mockedInvoke.mockImplementation((cmd, args) => {
        if (cmd === 'folder_snapshot') {
          return Promise.resolve({
            kind: 'ready',
            displayName: 'Workspace',
            activeEntryId: null,
          })
        }
        if (cmd === 'list_folder_children') {
          const parent = (args as { parentEntryId?: string } | undefined)?.parentEntryId
          if (!parent) {
            return Promise.resolve({
              kind: 'children',
              children: [
                { id: 'existing.md', name: 'existing.md', kind: 'file' },
              ],
            })
          }
          if (parent === 'broken-dir') {
            return Promise.reject({ kind: 'read-failed', message: 'directory missing' })
          }
        }
        return Promise.resolve({ kind: 'none' })
      })

      const onRevealHandled = vi.fn()
      // 1. Reveal for missing target in root
      renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
        revealPlan: {
          targetId: 'missing.md',
          ancestorIds: [],
        },
        onRevealHandled,
      })
      await flush()

      expect(fileRow('missing.md')).toBeNull()
      expect(onRevealHandled).not.toHaveBeenCalled()

      // 2. Reveal for broken ancestor directory
      renderSidebar(() => Promise.resolve({ kind: 'canceled' }), null, {
        revealPlan: {
          targetId: 'broken-dir/file.md',
          ancestorIds: ['broken-dir'],
        },
        onRevealHandled,
      })
      await flush()

      expect(fileRow('broken-dir/file.md')).toBeNull()
      expect(onRevealHandled).not.toHaveBeenCalled()
    })
  })
})
