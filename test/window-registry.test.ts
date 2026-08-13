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

  it('resolveTrustedInvoke accepts only the main frame', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10, false) as never)

    const mainFrame = {}

    // Main frame (senderFrame === sender.mainFrame) -> resolved.
    const main = { sender: { id: 10, mainFrame }, senderFrame: mainFrame }
    expect(registry.resolveTrustedInvoke(main as never)).toBeDefined()

    // Null senderFrame (navigated/destroyed frame) -> rejected.
    const nullFrame = { sender: { id: 10, mainFrame }, senderFrame: null }
    expect(registry.resolveTrustedInvoke(nullFrame as never)).toBeUndefined()

    // Subframe (senderFrame !== mainFrame) -> rejected.
    const subframe = { sender: { id: 10, mainFrame }, senderFrame: {} }
    expect(registry.resolveTrustedInvoke(subframe as never)).toBeUndefined()

    // Unknown sender -> rejected.
    const unknown = { sender: { id: 99, mainFrame }, senderFrame: mainFrame }
    expect(registry.resolveTrustedInvoke(unknown as never)).toBeUndefined()
  })

  it('resolveTrustedInvoke rejects a destroyed window', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10, true) as never) // destroyed
    const mainFrame = {}
    const event = { sender: { id: 10, mainFrame }, senderFrame: mainFrame }
    expect(registry.resolveTrustedInvoke(event as never)).toBeUndefined()
  })

  it('reserveActiveFile: reservation is exclusive until committed or released', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    // A reserves /b.md while holding /a.md; activeFile is unchanged by reserve.
    registry.resolveFromSender({ id: 10 } as never)!.context.activeFile = '/a.md'
    expect(registry.reserveActiveFile(10, '/b.md')).toBe(true)
    expect(registry.resolveFromSender({ id: 10 } as never)!.context.activeFile).toBe('/a.md')

    // B cannot reserve /b.md while A holds the pending reservation.
    expect(registry.reserveActiveFile(20, '/b.md')).toBe(false)

    // Commit switches A's activeFile and frees the reservation for B.
    registry.commitActiveFile(10, '/b.md')
    expect(registry.resolveFromSender({ id: 10 } as never)!.context.activeFile).toBe('/b.md')
    expect(registry.reserveActiveFile(20, '/b.md')).toBe(false) // now held active by A
  })

  it('reserveActiveFile rejects a path held active by another live window', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    registry.resolveFromSender({ id: 10 } as never)!.context.activeFile = '/a.md'
    expect(registry.reserveActiveFile(20, '/a.md')).toBe(false)
  })

  it('releaseReservation preserves prior ownership (no double owner on failure)', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    // A owns /a.md and reserves /b.md, but the operation fails.
    registry.resolveFromSender({ id: 10 } as never)!.context.activeFile = '/a.md'
    expect(registry.reserveActiveFile(10, '/b.md')).toBe(true)
    registry.releaseReservation(10, '/b.md')

    // A still owns /a.md (unchanged), and B can now reserve /b.md.
    expect(registry.resolveFromSender({ id: 10 } as never)!.context.activeFile).toBe('/a.md')
    expect(registry.reserveActiveFile(20, '/b.md')).toBe(true)
    // B cannot take /a.md, which A still holds.
    expect(registry.reserveActiveFile(20, '/a.md')).toBe(false)
  })

  it('unregister cleans up that window\'s pending reservations', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    expect(registry.reserveActiveFile(10, '/b.md')).toBe(true)
    registry.unregister(10) // window closed mid-operation

    // The reservation is gone: B can now reserve /b.md.
    expect(registry.reserveActiveFile(20, '/b.md')).toBe(true)
  })

  it('reserveActiveFile rejects unknown or destroyed windows', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10, true) as never) // destroyed
    expect(registry.reserveActiveFile(10, '/a.md')).toBe(false)
    expect(registry.reserveActiveFile(99, '/a.md')).toBe(false)
  })
})
