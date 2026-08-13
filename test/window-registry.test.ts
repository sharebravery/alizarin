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

    expect(registry.all()).toHaveLength(1)

    registry.resolveFromSender({ id: 20 } as never)!.context.activeFile = '/a.md'
    expect(registry.findByActiveFile('/a.md', 10)).toBeUndefined()
  })

  it('resolveTrustedInvoke accepts only the main frame', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10, false) as never)

    const mainFrame = {}

    const main = { sender: { id: 10, mainFrame }, senderFrame: mainFrame }
    expect(registry.resolveTrustedInvoke(main as never)).toBeDefined()

    const nullFrame = { sender: { id: 10, mainFrame }, senderFrame: null }
    expect(registry.resolveTrustedInvoke(nullFrame as never)).toBeUndefined()

    const subframe = { sender: { id: 10, mainFrame }, senderFrame: {} }
    expect(registry.resolveTrustedInvoke(subframe as never)).toBeUndefined()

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

  it('reserve returns a unique token and holds the path until commit', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = registry.reserve(10, '/b.md', 'open')
    expect(a.ok).toBe(true)
    // activeFile is untouched by a reservation (identity changes only on commit).
    expect(registry.resolveFromSender({ id: 10 } as never)!.context.activeFile).toBeNull()

    // Another window cannot reserve the same path while it is pending.
    expect(registry.reserve(20, '/b.md', 'open')).toEqual({ ok: false, error: 'busy' })

    expect(registry.commitReservation(a.ok ? a.reservationId : '')).toEqual({ ok: true })
    expect(registry.resolveFromSender({ id: 10 } as never)!.context.activeFile).toBe('/b.md')
  })

  it('reserve rejects a path held active by another live window as already-open', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    registry.resolveFromSender({ id: 10 } as never)!.context.activeFile = '/a.md'
    expect(registry.reserve(20, '/a.md', 'open')).toEqual({ ok: false, error: 'already-open' })
  })

  it('releaseReservation frees only its own token (same-window ops do not cross-release)', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = registry.reserve(10, '/a.md', 'open')
    const b = registry.reserve(10, '/b.md', 'save-as')
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)

    registry.releaseReservation(a.ok ? a.reservationId : '')
    // /b.md is still reserved by window 10.
    expect(registry.reserve(20, '/b.md', 'open')).toEqual({ ok: false, error: 'busy' })

    registry.releaseReservation(b.ok ? b.reservationId : '')
    expect(registry.reserve(20, '/b.md', 'open').ok).toBe(true)
  })

  it('commit is superseded when the documentEpoch has moved on', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)

    const a = registry.reserve(10, '/a.md', 'open') // captures epoch 0
    registry.clearActiveFile(10) // bumps epoch to 1 (e.g. New Document)

    expect(registry.commitReservation(a.ok ? a.reservationId : '')).toEqual({
      ok: false,
      error: 'superseded',
    })
    expect(registry.resolveFromSender({ id: 10 } as never)!.context.activeFile).toBeNull()
  })

  it('unregister does not release an in-flight reservation; commit does not attach to a destroyed window', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = registry.reserve(10, '/a.md', 'open')
    registry.unregister(10) // window closes mid-operation

    // Reservation is still held: window 20 cannot reserve the path yet.
    expect(registry.reserve(20, '/a.md', 'open')).toEqual({ ok: false, error: 'busy' })

    // The operation completes: no active session is attached to the gone window,
    // but the reservation is released by its own completion path.
    expect(registry.commitReservation(a.ok ? a.reservationId : '')).toEqual({
      ok: false,
      error: 'superseded',
    })
    expect(registry.reserve(20, '/a.md', 'open').ok).toBe(true)
  })

  it('reserve rejects unknown or destroyed windows as busy', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10, true) as never) // destroyed
    expect(registry.reserve(10, '/a.md', 'open')).toEqual({ ok: false, error: 'busy' })
    expect(registry.reserve(99, '/a.md', 'open')).toEqual({ ok: false, error: 'busy' })
  })

  it('clearActiveFile releases ownership and bumps the documentEpoch', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    const context = registry.resolveFromSender({ id: 10 } as never)!.context

    context.activeFile = '/a.md'
    const before = context.documentEpoch
    registry.clearActiveFile(10)

    expect(context.activeFile).toBeNull()
    expect(context.documentEpoch).toBe(before + 1)
  })
})
