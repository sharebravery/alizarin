import { describe, expect, it, vi } from 'vitest'
import { EditorDocumentHost } from '@/editor/document-host'
import type { DocumentPort, EditorReadResult, EditorResult, Unsubscribe } from '@/editor/types'

class MockDocumentPort implements DocumentPort {
  markdown = 'initial'
  editable = true
  composing = false
  mode: 'wysiwyg' | 'source' = 'wysiwyg'
  userEditListeners = new Set<() => void>()
  compositionEndListeners = new Set<() => void>()
  destroyed = false

  getMarkdown(): EditorReadResult {
    if (this.destroyed) return { ok: false, message: 'editor unavailable' }
    return { ok: true, markdown: this.markdown }
  }

  replaceMarkdown(markdown: string): EditorResult {
    if (this.destroyed) return { ok: false, message: 'editor unavailable' }
    this.markdown = markdown
    return { ok: true }
  }

  setEditable(editable: boolean): EditorResult {
    if (this.destroyed) return { ok: false, message: 'editor unavailable' }
    this.editable = editable
    return { ok: true }
  }

  focus(): EditorResult {
    if (this.destroyed) return { ok: false, message: 'editor unavailable' }
    return { ok: true }
  }

  isComposing(): boolean {
    return this.composing
  }

  onCompositionEnd(listener: () => void): Unsubscribe {
    this.compositionEndListeners.add(listener)
    return () => {
      this.compositionEndListeners.delete(listener)
    }
  }

  getMode(): 'wysiwyg' | 'source' {
    return this.mode
  }

  onUserEdit(listener: () => void): Unsubscribe {
    this.userEditListeners.add(listener)
    return () => {
      this.userEditListeners.delete(listener)
    }
  }

  fireUserEdit(): void {
    for (const listener of this.userEditListeners) {
      listener()
    }
  }

  fireCompositionEnd(): void {
    for (const listener of this.compositionEndListeners) {
      listener()
    }
  }

  destroy(): void {
    this.destroyed = true
    this.userEditListeners.clear()
    this.compositionEndListeners.clear()
  }
}

describe('EditorDocumentHost', () => {
  it('fails explicitly when no active delegate is attached', () => {
    const host = new EditorDocumentHost()
    expect(host.getMarkdown()).toEqual({ ok: false, message: 'editor unavailable' })
    expect(host.replaceMarkdown('hello')).toEqual({ ok: false, message: 'editor unavailable' })
    expect(host.focus()).toEqual({ ok: false, message: 'editor unavailable' })
    expect(host.isComposing()).toBe(false)
    expect(host.getMode()).toBe('wysiwyg')
    expect(host.getExternalEditable()).toBe(true)
  })

  it('delegates operations to the active delegate', () => {
    const host = new EditorDocumentHost()
    const mock = new MockDocumentPort()
    mock.markdown = '# Title'
    mock.mode = 'source'

    host.setActiveDelegate(mock)

    expect(host.getMarkdown()).toEqual({ ok: true, markdown: '# Title' })
    expect(host.getMode()).toBe('source')

    expect(host.replaceMarkdown('## Subtitle')).toEqual({ ok: true })
    expect(mock.markdown).toBe('## Subtitle')

    expect(host.focus()).toEqual({ ok: true })
    expect(host.isComposing()).toBe(false)

    mock.composing = true
    expect(host.isComposing()).toBe(true)
  })

  it('tracks externalEditable and applies it when swapping delegates', () => {
    const host = new EditorDocumentHost()
    expect(host.getExternalEditable()).toBe(true)

    // Set editable to false before any delegate is attached
    host.setEditable(false)
    expect(host.getExternalEditable()).toBe(false)

    // Attaching delegate should immediately sync externalEditable to false
    const mock1 = new MockDocumentPort()
    expect(mock1.editable).toBe(true)
    host.setActiveDelegate(mock1)
    expect(mock1.editable).toBe(false)

    // Set editable to true updates host and delegate
    host.setEditable(true)
    expect(host.getExternalEditable()).toBe(true)
    expect(mock1.editable).toBe(true)

    // Set editable to false updates host and delegate
    host.setEditable(false)
    expect(host.getExternalEditable()).toBe(false)
    expect(mock1.editable).toBe(false)

    // Swap to a new delegate, which should receive externalEditable = false
    const mock2 = new MockDocumentPort()
    expect(mock2.editable).toBe(true)
    host.setActiveDelegate(mock2)
    expect(mock2.editable).toBe(false)
  })

  it('forwards user edit events from active delegate to stable subscribers', () => {
    const host = new EditorDocumentHost()
    const userEditSpy = vi.fn()
    const unsubscribe = host.onUserEdit(userEditSpy)

    const mock1 = new MockDocumentPort()
    host.setActiveDelegate(mock1)

    mock1.fireUserEdit()
    expect(userEditSpy).toHaveBeenCalledTimes(1)

    // Swap to delegate 2
    const mock2 = new MockDocumentPort()
    host.setActiveDelegate(mock2)

    // Old delegate firing must NOT reach host listeners
    mock1.fireUserEdit()
    expect(userEditSpy).toHaveBeenCalledTimes(1)

    // New delegate firing forwards cleanly
    mock2.fireUserEdit()
    expect(userEditSpy).toHaveBeenCalledTimes(2)

    // Unsubscribing external listener
    unsubscribe()
    mock2.fireUserEdit()
    expect(userEditSpy).toHaveBeenCalledTimes(2)
  })

  it('forwards composition end events from active delegate to stable subscribers', () => {
    const host = new EditorDocumentHost()
    const compositionEndSpy = vi.fn()
    const unsubscribe = host.onCompositionEnd(compositionEndSpy)

    const mock1 = new MockDocumentPort()
    host.setActiveDelegate(mock1)

    mock1.fireCompositionEnd()
    expect(compositionEndSpy).toHaveBeenCalledTimes(1)

    // Swap to delegate 2
    const mock2 = new MockDocumentPort()
    host.setActiveDelegate(mock2)

    mock1.fireCompositionEnd()
    expect(compositionEndSpy).toHaveBeenCalledTimes(1)

    mock2.fireCompositionEnd()
    expect(compositionEndSpy).toHaveBeenCalledTimes(2)

    unsubscribe()
    mock2.fireCompositionEnd()
    expect(compositionEndSpy).toHaveBeenCalledTimes(2)
  })

  it('manages generation tokens and invalidates on setEditable(false)', () => {
    const host = new EditorDocumentHost()
    const token1 = host.nextGeneration()
    expect(host.isCurrentGeneration(token1)).toBe(true)

    // Invalidation cancels the token
    host.invalidateGeneration()
    expect(host.isCurrentGeneration(token1)).toBe(false)

    // Next token is valid
    const token2 = host.nextGeneration()
    expect(host.isCurrentGeneration(token2)).toBe(true)

    // RFC §7.2: external setEditable(false) preempts in-flight handoff
    host.setEditable(false)
    expect(host.isCurrentGeneration(token2)).toBe(false)
  })

  it('handles destruction safely', () => {
    const host = new EditorDocumentHost()
    const mock = new MockDocumentPort()
    host.setActiveDelegate(mock)

    const userEditSpy = vi.fn()
    host.onUserEdit(userEditSpy)

    const token = host.nextGeneration()
    expect(host.isCurrentGeneration(token)).toBe(true)

    host.destroy()

    expect(host.isCurrentGeneration(token)).toBe(false)
    expect(host.getMarkdown()).toEqual({ ok: false, message: 'editor unavailable' })
    expect(host.replaceMarkdown('doc')).toEqual({ ok: false, message: 'editor unavailable' })
    expect(host.setEditable(false)).toEqual({ ok: false, message: 'editor unavailable' })
    expect(host.focus()).toEqual({ ok: false, message: 'editor unavailable' })
    expect(host.isComposing()).toBe(false)
    expect(host.getActiveDelegate()).toBeNull()

    // Firing on mock after destroy does not reach spy
    mock.fireUserEdit()
    expect(userEditSpy).not.toHaveBeenCalled()
  })
})
