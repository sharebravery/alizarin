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

function expectReserve(
  registry: WindowRegistry,
  id: number,
  path: string,
  kind: 'open' | 'save-as',
): string {
  const r = registry.reserve(id, path, kind)
  expect(r.ok).toBe(true)
  return (r as { ok: true; reservationId: string }).reservationId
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

    const a = expectReserve(registry, 10, '/b.md', 'save-as')
    // activeFile is untouched by a reservation (identity changes only on commit).
    expect(registry.resolveFromSender({ id: 10 } as never)!.context.activeFile).toBeNull()

    // Another window cannot reserve the same path while it is pending.
    expect(registry.reserve(20, '/b.md', 'save-as')).toEqual({ ok: false, error: 'busy' })

    expect(registry.commitSaveAs(10, a)).toEqual({ ok: true, canonicalPath: '/b.md' })
    expect(registry.resolveFromSender({ id: 10 } as never)!.context.activeFile).toBe('/b.md')
  })

  it('reserve rejects a path held active by another live window as already-open', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    registry.resolveFromSender({ id: 10 } as never)!.context.activeFile = '/a.md'
    expect(registry.reserve(20, '/a.md', 'open')).toEqual({ ok: false, error: 'already-open' })
  })

  it('releaseSaveAs frees only its own token (same-window ops do not cross-release)', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = expectReserve(registry, 10, '/a.md', 'save-as')
    const b = expectReserve(registry, 10, '/b.md', 'save-as')

    registry.releaseSaveAs(10, a)
    // /b.md is still reserved by window 10.
    expect(registry.reserve(20, '/b.md', 'save-as')).toEqual({ ok: false, error: 'busy' })

    registry.releaseSaveAs(10, b)
    expect(registry.reserve(20, '/b.md', 'save-as').ok).toBe(true)
  })

  it('a window cannot commit or release another window\'s reservation', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = expectReserve(registry, 10, '/a.md', 'save-as')

    // Window 20 cannot commit the token owned by window 10.
    expect(registry.commitSaveAs(20, a)).toEqual({ ok: false, error: 'superseded' })
    // The reservation is still held: window 20 cannot reserve /a.md.
    expect(registry.reserve(20, '/a.md', 'save-as')).toEqual({ ok: false, error: 'busy' })

    // Window 20 cannot release it either.
    registry.releaseSaveAs(20, a)
    expect(registry.reserve(20, '/a.md', 'save-as')).toEqual({ ok: false, error: 'busy' })

    // The rightful owner (window 10) can still commit it.
    expect(registry.commitSaveAs(10, a)).toEqual({ ok: true, canonicalPath: '/a.md' })
  })

  it('commit is superseded when the documentEpoch has moved on', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)

    const a = expectReserve(registry, 10, '/a.md', 'save-as') // captures epoch 0
    registry.clearActiveFile(10) // bumps epoch to 1 (e.g. New Document)

    expect(registry.commitSaveAs(10, a)).toEqual({ ok: false, error: 'superseded' })
    expect(registry.resolveFromSender({ id: 10 } as never)!.context.activeFile).toBeNull()
  })

  it('unregister does not release an in-flight reservation; commit does not attach to a destroyed window', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = expectReserve(registry, 10, '/a.md', 'save-as') // in-flight
    registry.unregister(10) // window closes mid-operation

    // Reservation is still held: window 20 cannot reserve the path yet.
    expect(registry.reserve(20, '/a.md', 'save-as')).toEqual({ ok: false, error: 'busy' })

    // The operation completes: no active session is attached to the gone window,
    // but the reservation is released by its own completion path.
    expect(registry.commitSaveAs(10, a)).toEqual({ ok: false, error: 'superseded' })
    expect(registry.reserve(20, '/a.md', 'save-as').ok).toBe(true)
  })

  it('unregister releases a prepared reservation (read done, renderer gone)', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = expectReserve(registry, 10, '/a.md', 'open')
    expect(registry.finishPrepareOpen(10, a)).toEqual({ ok: true })
    registry.unregister(10)

    // The prepared token was cleaned up: window 20 can now reserve /a.md.
    expect(registry.reserve(20, '/a.md', 'open').ok).toBe(true)
  })

  it('a window closed during an Open read releases the reservation on finish', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = expectReserve(registry, 10, '/a.md', 'open') // in-flight read
    registry.unregister(10) // window closes during the read (NOT released here)

    // Still held: window 20 cannot reserve the path yet.
    expect(registry.reserve(20, '/a.md', 'open')).toEqual({ ok: false, error: 'busy' })

    // Read finishes: finishPrepareOpen detects the gone window, releases the
    // reservation (its own completion path), and reports superseded.
    expect(registry.finishPrepareOpen(10, a)).toEqual({ ok: false, error: 'superseded' })

    // Now released: window 20 can reserve the path.
    expect(registry.reserve(20, '/a.md', 'open').ok).toBe(true)
  })

  it('finishPrepareOpen releases and reports superseded when the epoch is stale', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = expectReserve(registry, 10, '/a.md', 'open') // captures epoch 0
    registry.clearActiveFile(10) // bumps epoch to 1 during the read

    expect(registry.finishPrepareOpen(10, a)).toEqual({ ok: false, error: 'superseded' })
    // Reservation released: window 20 can reserve the path.
    expect(registry.reserve(20, '/a.md', 'open').ok).toBe(true)
  })

  it('commitOpen/abortOpen cannot commit or release a Save As reservation', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = expectReserve(registry, 10, '/a.md', 'save-as')

    // Open protocol (finish/commit/abort) rejects a save-as token.
    expect(registry.finishPrepareOpen(10, a)).toEqual({ ok: false, error: 'superseded' })
    expect(registry.commitOpen(10, a)).toEqual({ ok: false, error: 'superseded' })
    registry.abortOpen(10, a)

    // The save-as reservation is still held (window 20 cannot reserve /a.md).
    expect(registry.reserve(20, '/a.md', 'open')).toEqual({ ok: false, error: 'busy' })

    // The save-as owner can still commit it.
    expect(registry.commitSaveAs(10, a)).toEqual({ ok: true, canonicalPath: '/a.md' })
  })

  it('commitSaveAs/releaseSaveAs cannot commit or release an Open reservation', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = expectReserve(registry, 10, '/a.md', 'open')
    expect(registry.finishPrepareOpen(10, a)).toEqual({ ok: true })

    // Save As protocol rejects an open token.
    expect(registry.commitSaveAs(10, a)).toEqual({ ok: false, error: 'superseded' })
    registry.releaseSaveAs(10, a)

    // The prepared open reservation is still held.
    expect(registry.reserve(20, '/a.md', 'open')).toEqual({ ok: false, error: 'busy' })

    // The open owner can still commit it.
    expect(registry.commitOpen(10, a)).toEqual({ ok: true, canonicalPath: '/a.md' })
  })

  it('failOpen releases an in-flight Open reservation after a read failure', () => {
    const registry = new WindowRegistry()
    registry.register(mockWindow(10) as never)
    registry.register(mockWindow(20) as never)

    const a = expectReserve(registry, 10, '/a.md', 'open')
    registry.failOpen(10, a)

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
