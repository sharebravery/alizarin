import { describe, it, expect } from 'vitest'
import { WindowRegistry } from '../electron/main/window-registry'

interface MockWindow {
  webContents: { id: number }
  isMinimized: () => boolean
  restore: () => void
  focus: () => void
}

function mockWindow(id: number): MockWindow {
  return {
    webContents: { id },
    isMinimized: () => false,
    restore: () => {},
    focus: () => {},
  }
}

describe('WindowRegistry', () => {
  it('registers and resolves windows by webContents id', () => {
    const registry = new WindowRegistry()
    const win1 = mockWindow(10)
    const win2 = mockWindow(20)
    registry.register(win1 as never)
    registry.register(win2 as never)

    expect(registry.count).toBe(2)
    expect(registry.resolveFromSender({ id: 10 } as never)?.window).toBe(win1)
    expect(registry.resolveFromSender({ id: 20 } as never)?.window).toBe(win2)
    expect(registry.resolveFromSender({ id: 99 } as never)).toBeUndefined()
  })

  it('scopes authorizedPaths per window (no cross-window sharing)', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const c1 = registry.resolveFromSender({ id: 10 } as never)!.context
    const c2 = registry.resolveFromSender({ id: 20 } as never)!.context

    c1.authorizedPaths.add('/a.md')
    expect(c1.authorizedPaths.has('/a.md')).toBe(true)
    expect(c2.authorizedPaths.has('/a.md')).toBe(false)
  })

  it('unregisters a window on close', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    expect(registry.count).toBe(1)

    registry.unregister(10)
    expect(registry.count).toBe(0)
    expect(registry.resolveFromSender({ id: 10 } as never)).toBeUndefined()
  })

  it('findByActiveFile returns the other window owning a canonical path', () => {
    const registry = new WindowRegistry()
    const win1 = mockWindow(10)
    const win2 = mockWindow(20)
    registry.register(win1 as never)
    registry.register(win2 as never)

    registry.resolveFromSender({ id: 20 } as never)!.context.activeFile = '/a.md'

    expect(registry.findByActiveFile('/a.md', 10)?.window).toBe(win2)
    // Excludes the sender itself, and misses unrelated paths.
    expect(registry.findByActiveFile('/a.md', 20)).toBeUndefined()
    expect(registry.findByActiveFile('/b.md', 10)).toBeUndefined()
  })
})
