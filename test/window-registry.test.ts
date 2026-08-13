import { describe, it, expect } from 'vitest'
import { WindowRegistry } from '../electron/main/window-registry'

interface MockWindow {
  webContents: { id: number; mainFrame: object }
  isDestroyed: () => boolean
  isMinimized: () => boolean
  restore: () => void
  focus: () => void
}

function mockWindow(id: number, destroyed = false): MockWindow {
  return {
    webContents: { id, mainFrame: {} },
    isDestroyed: () => destroyed,
    isMinimized: () => false,
    restore: () => {},
    focus: () => {},
  }
}

function mockEvent(id: number, senderFrame: object | null) {
  return {
    sender: { id, mainFrame: {} },
    senderFrame,
  }
}

describe('WindowRegistry', () => {
  it('registers and resolves windows by webContents id', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    expect(registry.count).toBe(2)
    expect(registry.resolveFromSender({ id: 10 } as never)?.window).toBeDefined()
    expect(registry.resolveFromSender({ id: 20 } as never)?.window).toBeDefined()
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

  it('findByActiveFile returns the other live window owning a canonical path', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    registry.resolveFromSender({ id: 20 } as never)!.context.activeFile = '/a.md'

    expect(registry.findByActiveFile('/a.md', 10)?.window).toBeDefined()
    expect(registry.findByActiveFile('/a.md', 20)).toBeUndefined()
    expect(registry.findByActiveFile('/b.md', 10)).toBeUndefined()
  })

  it('all() and findByActiveFile skip destroyed windows', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10, false) as never)
    registry.register(mockWindow(20, true) as never) // destroyed

    // all() returns only live windows.
    expect(registry.all()).toHaveLength(1)

    // findByActiveFile skips the destroyed window.
    registry.resolveFromSender({ id: 20 } as never)!.context.activeFile = '/a.md'
    expect(registry.findByActiveFile('/a.md', 10)).toBeUndefined()
  })

  it('resolveTrustedInvoke accepts the main frame and rejects subframes/destroyed', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10, false) as never)

    // Main frame (senderFrame null) -> resolved.
    expect(registry.resolveTrustedInvoke(mockEvent(10, null) as never)).toBeDefined()

    // Subframe (senderFrame !== mainFrame) -> rejected.
    expect(registry.resolveTrustedInvoke(mockEvent(10, { sub: true }) as never)).toBeUndefined()

    // Unknown sender -> rejected.
    expect(registry.resolveTrustedInvoke(mockEvent(99, null) as never)).toBeUndefined()
  })

  it('resolveTrustedInvoke rejects a destroyed window', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10, true) as never) // destroyed
    expect(registry.resolveTrustedInvoke(mockEvent(10, null) as never)).toBeUndefined()
  })
})
