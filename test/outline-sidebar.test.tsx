// @vitest-environment jsdom
//
// R6C Outline tab UI coverage (docs/R6C_OUTLINE.md §5-6, §8):
//
// - no headings → quiet `No headings` state;
// - heading rows render in order with H1-H6 level data;
// - H1-H6 hierarchy is expressed by restrained indentation/typography;
// - subscription updates arrive without remounting the editor;
// - Files ↔ Outline switching keeps R6B Files state (folder/tree/cache);
// - a row click delegates ONLY to `OutlinePort.navigateTo(position)`.
//
// The OutlinePort is stubbed at the interface - no ProseMirror/Milkdown
// internals reach the component tests.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { invoke } from '@tauri-apps/api/core'
import { SidebarProvider } from '../src/components/ui/sidebar'
import { OutlineSidebar } from '../src/components/OutlineSidebar'
import { Sidebar } from '../src/components/Sidebar'
import type { FolderOpenSeam } from '../src/components/FilesSidebar'
import { useUiStore } from '../src/stores/ui-store'
import type { EditorResult, OutlineItem, OutlinePort } from '../src/editor'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

const mockedInvoke = vi.mocked(invoke)

/** Interface-only OutlinePort stub: publishes like the real editor port. */
class StubOutlinePort implements OutlinePort {
  items: readonly OutlineItem[]
  private readonly listeners = new Set<(items: readonly OutlineItem[]) => void>()
  readonly navigateTo = vi.fn<(position: number) => EditorResult>(
    () => ({ ok: true }),
  )

  constructor(items: readonly OutlineItem[] = []) {
    this.items = items
  }

  getItems(): readonly OutlineItem[] {
    return this.items
  }

  onChange(listener: (items: readonly OutlineItem[]) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  publish(items: readonly OutlineItem[]): void {
    this.items = items
    for (const listener of [...this.listeners]) {
      listener(items)
    }
  }
}

function item(level: OutlineItem['level'], text: string, position: number): OutlineItem {
  return { level, text, position }
}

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
  useUiStore.setState({ sidebarView: 'files', sidebarOpen: false })
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLElement
let root: Root

function renderSidebar(outlinePort: OutlinePort | null) {
  act(() => {
    root.render(
      <SidebarProvider>
        <OutlineSidebar outlinePort={outlinePort} />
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

describe('OutlineSidebar', () => {
  beforeEach(() => {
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

  it('shows the quiet No headings state when the projection is empty', () => {
    renderSidebar(new StubOutlinePort([]))
    const empty = document.querySelector('[data-testid="outline-empty"]')
    expect(empty).not.toBeNull()
    expect(empty?.textContent).toBe('No headings')
    expect(document.querySelector('[data-testid="outline-row"]')).toBeNull()
  })

  it('shows the same quiet state when no port is available yet', () => {
    renderSidebar(null)
    expect(document.querySelector('[data-testid="outline-empty"]')?.textContent).toBe(
      'No headings',
    )
  })

  it('renders heading rows in order with H1-H6 level data', () => {
    const port = new StubOutlinePort([
      item(1, 'One', 0),
      item(2, 'Two', 10),
      item(3, 'Three', 20),
      item(4, 'Four', 30),
      item(5, 'Five', 40),
      item(6, 'Six', 50),
    ])
    renderSidebar(port)

    const rows = [...document.querySelectorAll('[data-testid="outline-row"]')]
    expect(rows).toHaveLength(6)
    expect(rows.map((row) => row.textContent)).toEqual([
      'One',
      'Two',
      'Three',
      'Four',
      'Five',
      'Six',
    ])
    expect(rows.map((row) => row.getAttribute('data-level'))).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
    ])
    expect(rows.map((row) => row.getAttribute('data-position'))).toEqual([
      '0',
      '10',
      '20',
      '30',
      '40',
      '50',
    ])
  })

  it('expresses H1-H6 hierarchy with restrained indentation classes', () => {
    const port = new StubOutlinePort([
      item(1, 'One', 0),
      item(4, 'Four', 30),
      item(6, 'Six', 50),
    ])
    renderSidebar(port)

    const rows = [...document.querySelectorAll('[data-testid="outline-row"]')]
    const classes = rows.map((row) => row.className)
    expect(classes[0]).toContain('pl-1') // H1 shallowest indent
    expect(classes[1]).toContain('pl-[22px]') // H4 deeper
    expect(classes[2]).toContain('pl-[34px]') // H6 deepest
  })

  it('updates rows from the subscription without remounting the editor', async () => {
    const port = new StubOutlinePort([item(1, 'Before', 0)])
    renderSidebar(port)
    expect(document.querySelector('[data-testid="outline-row"]')?.textContent).toBe(
      'Before',
    )

    act(() => {
      port.publish([
        item(1, 'First', 0),
        item(2, 'Second', 12),
      ])
    })
    await flush()

    const rows = [...document.querySelectorAll('[data-testid="outline-row"]')]
    expect(rows.map((row) => row.textContent)).toEqual(['First', 'Second'])
    expect(port.navigateTo).not.toHaveBeenCalled()

    // A second publication still reaches the same subscription (no resubscribe
    // churn); the empty projection returns to the quiet state.
    act(() => {
      port.publish([item(3, 'Third', 24)])
    })
    await flush()
    expect(
      [...document.querySelectorAll('[data-testid="outline-row"]')].map(
        (row) => row.textContent,
      ),
    ).toEqual(['Third'])
    act(() => {
      port.publish([])
    })
    await flush()
    expect(document.querySelector('[data-testid="outline-empty"]')).not.toBeNull()
  })

  it('clicking a row calls only OutlinePort.navigateTo with that position', () => {
    const port = new StubOutlinePort([
      item(1, 'One', 0),
      item(2, 'Two', 10),
    ])
    renderSidebar(port)

    const rows = [...document.querySelectorAll('[data-testid="outline-row"]')]
    act(() => {
      ;(rows[1] as HTMLElement).click()
    })

    expect(port.navigateTo).toHaveBeenCalledTimes(1)
    expect(port.navigateTo).toHaveBeenCalledWith(10)
  })
})

describe('Sidebar shell with Outline', () => {
  beforeEach(() => {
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

  it('Files ↔ Outline switching keeps Files folder/tree/lazy cache intact', async () => {
    const outlinePort = new StubOutlinePort([item(1, 'Heading One', 0)])
    act(() => {
      root.render(
        <SidebarProvider>
          <Sidebar
            sessionId={null}
            onOpenFolderEntry={() => Promise.resolve({ kind: 'canceled' })}
            onRecoveryError={vi.fn()}
            outlinePort={outlinePort}
          />
        </SidebarProvider>,
      )
    })
    await flush()

    // Expand a nested folder in Files.
    act(() => {
      document
        .querySelector<HTMLElement>('[data-testid="folder-row"][data-entry-id="sub"]')
        ?.click()
    })
    await flush()
    expect(
      document.querySelector(
        '[data-testid="file-row"][data-entry-id="sub/nested.md"]',
      ),
    ).not.toBeNull()
    const listCallsBeforeSwitch = mockedInvoke.mock.calls.filter(
      ([cmd]) => cmd === 'list_folder_children',
    ).length

    // Switch to Outline: both panels stay mounted; Outline rows render.
    act(() => {
      useUiStore.getState().setSidebarView('outline')
    })
    const filesPanel = document.querySelector('[data-testid="sidebar-files-panel"]')
    const outlinePanel = document.querySelector('[data-testid="sidebar-outline-panel"]')
    expect(filesPanel?.classList.contains('hidden')).toBe(true)
    expect(outlinePanel?.classList.contains('hidden')).toBe(false)
    expect(
      document.querySelector('[data-testid="outline-row"]')?.textContent,
    ).toBe('Heading One')
    // FilesSidebar stays mounted: its tree rows remain in the DOM.
    expect(
      document.querySelector('[data-testid="file-row"][data-entry-id="a.md"]'),
    ).not.toBeNull()
    expect(
      document.querySelector(
        '[data-testid="file-row"][data-entry-id="sub/nested.md"]',
      ),
    ).not.toBeNull()

    // Back to Files: expansion + lazy children survive, no second list request.
    act(() => {
      useUiStore.getState().setSidebarView('files')
    })
    expect(filesPanel?.classList.contains('hidden')).toBe(false)
    expect(
      document.querySelector(
        '[data-testid="file-row"][data-entry-id="sub/nested.md"]',
      ),
    ).not.toBeNull()
    expect(
      mockedInvoke.mock.calls.filter(([cmd]) => cmd === 'list_folder_children')
        .length,
    ).toBe(listCallsBeforeSwitch)
  })
})
