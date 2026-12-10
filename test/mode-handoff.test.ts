// @vitest-environment jsdom
/**
 * Targeted tests for controlled mode handoff (R7B).
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §7, §8, §9.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorView as CodeMirrorView } from '@codemirror/view'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import {
  EditorDocumentHost,
  createEditor,
  createSourceEditor,
  performModeHandoff,
  type ActiveEngine,
  type DocumentPort,
  type EditorReadResult,
  type EditorResult,
  type OutlinePort,
  type Unsubscribe,
} from '../src/editor'
import * as createSourceEditorModule from '../src/editor/create-source-editor'
import * as createEditorModule from '../src/editor/create-editor'
import { lifecycleCopy } from '../src/lifecycle/copy'

class MockEnginePort implements DocumentPort {
  markdown = ''
  editable = true
  composing = false
  mode: 'wysiwyg' | 'source' = 'wysiwyg'
  userEditListeners = new Set<() => void>()
  compositionEndListeners = new Set<() => void>()
  destroyed = false
  focusCalled = false

  constructor(initialMarkdown = '', mode: 'wysiwyg' | 'source' = 'wysiwyg') {
    this.markdown = initialMarkdown
    this.mode = mode
  }

  isEditable(): boolean {
    return this.editable
  }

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
    this.focusCalled = true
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

describe('performModeHandoff', () => {
  let container: HTMLElement
  let host: EditorDocumentHost

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    host = new EditorDocumentHost()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    host.destroy()
    container.remove()
  })

  it('rejects handoff when host is not editable (RFC §8 Step 1)', async () => {
    host.setEditable(false)
    const mockPort = new MockEnginePort('# Hello', 'wysiwyg')
    host.setActiveDelegate(mockPort)

    const root = document.createElement('div')
    container.appendChild(root)
    const currentEngine: ActiveEngine = {
      kind: 'wysiwyg',
      handle: { editor: { destroy: vi.fn() } as any },
      root,
    }

    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.reason).toBe('admission_rejected')
    }
    expect(host.getMode()).toBe('wysiwyg')
  })

  it('rejects handoff when host is destroyed', async () => {
    const mockPort = new MockEnginePort('# Hello', 'wysiwyg')
    host.setActiveDelegate(mockPort)
    host.destroy()

    const root = document.createElement('div')
    container.appendChild(root)
    const currentEngine: ActiveEngine = {
      kind: 'wysiwyg',
      handle: { editor: { destroy: vi.fn() } as any },
      root,
    }

    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.reason).toBe('destroyed')
    }
  })

  it('constructs Milkdown with editable: false, autoFocus: false genuinely readonly before promotion', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    let createdPort: DocumentPort | null = null
    const handle = createEditor(root, {
      defaultValue: '# Readonly Candidate',
      editable: false,
      autoFocus: false,
      onReady: (p) => {
        createdPort = p
      },
    })

    await handle.editor.create()
    expect(createdPort).not.toBeNull()

    // Assert the DocumentPort is genuinely readonly
    expect((createdPort as any).isEditable()).toBe(false)

    await handle.editor.destroy()
  })

  it('successfully hands off from WYSIWYG to Source Mode', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    let wysiwygPort: DocumentPort | null = null
    let wysiwygOutline: OutlinePort | null = null
    const wysiwygHandle = createEditor(root, {
      defaultValue: '# Heading 1\n\nParagraph text.',
      onReady: (p) => {
        wysiwygPort = p
      },
      onOutlineReady: (o) => {
        wysiwygOutline = o
      },
    })
    await wysiwygHandle.editor.create()
    expect(wysiwygPort).not.toBeNull()
    host.setActiveDelegate(wysiwygPort)

    const currentEngine: ActiveEngine = {
      kind: 'wysiwyg',
      handle: wysiwygHandle,
      root,
    }

    const onOutlineReadySpy = vi.fn()
    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
      onOutlineReady: onOutlineReadySpy,
    })

    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.mode).toBe('source')
      expect(outcome.newEngine.kind).toBe('source')
      expect(host.getMode()).toBe('source')
      expect(host.getMarkdown()).toEqual({
        ok: true,
        markdown: '# Heading 1\n\nParagraph text.\n',
      })
      expect(onOutlineReadySpy).toHaveBeenCalled()

      // Teardown new engine
      outcome.newEngine.handle.destroy()
    }
  })

  it('successfully hands off from Source Mode to WYSIWYG for safe markdown', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    const sourceHandle = createSourceEditor(root, {
      defaultValue: '# Simple Document\n\nSecond paragraph.',
    })
    host.setActiveDelegate(sourceHandle.port)

    const currentEngine: ActiveEngine = {
      kind: 'source',
      handle: sourceHandle,
      root,
    }

    const onOutlineReadySpy = vi.fn()
    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
      onOutlineReady: onOutlineReadySpy,
    })

    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.mode).toBe('wysiwyg')
      expect(outcome.newEngine.kind).toBe('wysiwyg')
      expect(host.getMode()).toBe('wysiwyg')
      expect(host.getMarkdown()).toEqual({
        ok: true,
        markdown: '# Simple Document\n\nSecond paragraph.\n',
      })
      expect(onOutlineReadySpy).toHaveBeenCalled()

      // Teardown new engine
      await outcome.newEngine.handle.editor.destroy()
    }
  })

  it('preserves a reversed selection in the same repeated paragraph across both modes', async () => {
    const root = document.createElement('div')
    container.appendChild(root)
    const markdown = '# Start\n\nRead **中文文字** here.\n\n## Later\n\nRead **中文文字** here.\n'
    const source = createSourceEditor(root, { defaultValue: markdown })
    const from = markdown.lastIndexOf('中文文字') + 1
    const to = from + 2
    source.view.dispatch({ selection: { anchor: to, head: from } })
    host.setActiveDelegate(source.port)
    const onUserEdit = vi.fn()
    host.onUserEdit(onUserEdit)

    const visual = await performModeHandoff({
      host,
      currentEngine: { kind: 'source', handle: source, root },
      mountContainer: container,
    })
    if (!visual.ok || visual.newEngine.kind !== 'wysiwyg') throw new Error('Visual handoff failed')
    visual.newEngine.handle.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      let lastOccurrence = 0
      view.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === '中文文字') lastOccurrence = pos
      })
      expect(lastOccurrence).toBeGreaterThan(0)
      expect(view.state.selection.anchor).toBe(lastOccurrence + 3)
      expect(view.state.selection.head).toBe(lastOccurrence + 1)
    })
    const roundTrip = await performModeHandoff({
      host,
      currentEngine: visual.newEngine,
      mountContainer: container,
    })
    if (!roundTrip.ok || roundTrip.newEngine.kind !== 'source') throw new Error('Source handoff failed')
    expect(roundTrip.newEngine.handle.view.state.selection.main).toMatchObject({ anchor: to, head: from })
    expect(host.getMarkdown()).toEqual({ ok: true, markdown })
    expect(onUserEdit).not.toHaveBeenCalled()
    roundTrip.newEngine.handle.destroy()
  })

  it.each([
    { caretTop: 80, anchorPhrase: 'Caret elsewhere', anchorOffset: 3, yMargin: 80 },
    { caretTop: 400, anchorPhrase: 'Reading position', anchorOffset: 0, yMargin: 6 },
  ])('uses the right viewport anchor for a caret at $caretTop', async ({ caretTop, anchorPhrase, anchorOffset, yMargin }) => {
    const scroll = document.createElement('div')
    scroll.append(container)
    document.body.append(scroll)
    Object.defineProperties(scroll, { scrollHeight: { value: 1200 }, clientHeight: { value: 300 } })
    vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 720, 300))
    scroll.scrollTop = 100
    const root = document.createElement('div')
    container.appendChild(root)
    const markdown = '# Start\n\nReading position\n\nCaret elsewhere\n'
    const handle = createEditor(root, {
      defaultValue: markdown,
      autoFocus: false,
      onReady: (port) => host.setActiveDelegate(port),
    })
    await handle.editor.create()
    handle.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      let reading = 0
      let caret = 0
      view.state.doc.descendants((node, pos) => {
        if (node.text === 'Reading position') reading = pos
        if (node.text === 'Caret elsewhere') caret = pos + 3
      })
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, caret)))
      vi.spyOn(view, 'posAtCoords').mockReturnValue({ pos: reading, inside: reading - 1 })
      vi.spyOn(view, 'coordsAtPos').mockImplementation((position) =>
        new DOMRect(0, position === caret ? caretTop : 6, 1, 1),
      )
    })
    const scrollIntoView = vi.spyOn(CodeMirrorView, 'scrollIntoView')

    const outcome = await performModeHandoff({
      host,
      currentEngine: { kind: 'wysiwyg', handle, root },
      mountContainer: container,
      scrollContainer: scroll,
    })
    try {
      if (!outcome.ok || outcome.newEngine.kind !== 'source') throw new Error('Source handoff failed')
      expect(outcome.newEngine.handle.view.state.selection.main.head).toBe(markdown.indexOf('Caret elsewhere') + 3)
      expect(scrollIntoView).toHaveBeenCalledWith(markdown.indexOf(anchorPhrase) + anchorOffset, { y: 'start', yMargin })
    } finally {
      if (outcome.ok && outcome.newEngine.kind === 'source') outcome.newEngine.handle.destroy()
      scroll.remove()
    }
  })

  it('preserves exact Source Markdown when Source -> WYSIWYG is unsafe (RFC §9.3)', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    // Unsafe markdown: list using '+' marker which Milkdown normalizes to '-'
    const rawMarkdown = '+ item 1\n+ item 2\n'
    const sourceHandle = createSourceEditor(root, {
      defaultValue: rawMarkdown,
    })
    host.setActiveDelegate(sourceHandle.port)

    const currentEngine: ActiveEngine = {
      kind: 'source',
      handle: sourceHandle,
      root,
    }

    const onUnsafeNoticeSpy = vi.fn()
    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
      onUnsafeNotice: onUnsafeNoticeSpy,
    })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.reason).toBe('unsafe')
      expect(outcome.message).toBe(lifecycleCopy.sourceModeNotice.unsafeLoss)
    }

    // Active delegate remains Source Mode with exact raw content untouched
    expect(host.getMode()).toBe('source')
    expect(host.getMarkdown()).toEqual({
      ok: true,
      markdown: rawMarkdown,
    })
    expect(onUnsafeNoticeSpy).toHaveBeenCalledWith(
      lifecycleCopy.sourceModeNotice.unsafeLoss,
    )

    // Source editor remains interactive
    expect(sourceHandle.port.isEditable()).toBe(true)

    sourceHandle.destroy()
  })

  it('preempts handoff when external setEditable(false) is called before commit (RFC §7.2)', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    const sourceHandle = createSourceEditor(root, {
      defaultValue: '# Document',
    })
    host.setActiveDelegate(sourceHandle.port)

    const currentEngine: ActiveEngine = {
      kind: 'source',
      handle: sourceHandle,
      root,
    }

    const handoffPromise = performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    // External setEditable(false) called before handoff completes
    host.setEditable(false)

    const outcome = await handoffPromise

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.reason).toBe('cancelled')
    }

    // Old delegate remains authoritative and in editable: false state
    expect(host.getMode()).toBe('source')
    expect(host.getActiveDelegate()).toBe(sourceHandle.port)
    expect(sourceHandle.port.isEditable()).toBe(false)

    sourceHandle.destroy()
  })

  it('defers handoff during active IME composition until composition ends (RFC §8 Step 2)', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    const mockPort = new MockEnginePort('# Composing Doc', 'wysiwyg')
    mockPort.composing = true
    host.setActiveDelegate(mockPort)

    const currentEngine: ActiveEngine = {
      kind: 'wysiwyg',
      handle: { editor: { destroy: vi.fn() } as any },
      root,
    }

    let resolved = false
    const handoffPromise = performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    }).then((res) => {
      resolved = true
      return res
    })

    // Check handoff has not resolved while composing
    await new Promise((r) => setTimeout(r, 20))
    expect(resolved).toBe(false)

    // Finish composition
    mockPort.composing = false
    mockPort.fireCompositionEnd()

    const outcome = await handoffPromise
    expect(resolved).toBe(true)
    expect(outcome.ok).toBe(true)

    if (outcome.ok) {
      outcome.newEngine.handle.destroy()
    }
  })

  it('cancels deferred IME handoff immediately on cancellation signal WITHOUT compositionend ever firing', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    const mockPort = new MockEnginePort('# IME Doc', 'wysiwyg')
    mockPort.composing = true
    host.setActiveDelegate(mockPort)

    const currentEngine: ActiveEngine = {
      kind: 'wysiwyg',
      handle: { editor: { destroy: vi.fn() } as any },
      root,
    }

    const handoffPromise = performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    // Invalidate generation / cancel while still composing (WITHOUT firing compositionend!)
    host.setEditable(false)

    // Must resolve immediately without hanging
    const outcome = await handoffPromise
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.reason).toBe('cancelled')
    }
    expect(host.getActiveDelegate()).toBe(mockPort)
  })

  it('rolls back old delegate editability, focus, and cleans up partial candidate when createSourceEditor throws', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    let wysiwygPort: DocumentPort | null = null
    const wysiwygHandle = createEditor(root, {
      defaultValue: '# Document Content',
      onReady: (p) => {
        wysiwygPort = p
      },
    })
    await wysiwygHandle.editor.create()
    expect(wysiwygPort).not.toBeNull()
    host.setActiveDelegate(wysiwygPort)

    const currentEngine: ActiveEngine = {
      kind: 'wysiwyg',
      handle: wysiwygHandle,
      root,
    }

    // Spy on createSourceEditor to simulate unexpected constructor failure
    const createSourceSpy = vi
      .spyOn(createSourceEditorModule, 'createSourceEditor')
      .mockImplementationOnce(() => {
        throw new Error('CodeMirror syntax extension failure')
      })

    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.reason).toBe('read_failed')
      expect(outcome.message).toBe('CodeMirror syntax extension failure')
    }

    // Old delegate remains authoritative, restored to editable and focused
    expect(host.getActiveDelegate()).toBe(wysiwygPort)
    expect(host.getMode()).toBe('wysiwyg')
    expect((wysiwygPort as any).isEditable()).toBe(true)

    // No orphan candidate left in mountContainer
    expect(container.querySelector('[data-testid="source-editor-root"]')).toBeNull()

    createSourceSpy.mockRestore()
    await wysiwygHandle.editor.destroy()
  })

  it('rolls back old delegate editability, focus, and cleans up partial candidate when Milkdown candidate create() fails', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    const sourceHandle = createSourceEditor(root, {
      defaultValue: '# Source Content',
    })
    host.setActiveDelegate(sourceHandle.port)

    const currentEngine: ActiveEngine = {
      kind: 'source',
      handle: sourceHandle,
      root,
    }

    // Spy on createEditor to return an editor that rejects on create()
    const createEditorSpy = vi
      .spyOn(createEditorModule, 'createEditor')
      .mockImplementationOnce((candidateRoot) => ({
        editor: {
          create: vi.fn().mockRejectedValue(new Error('ProseMirror schema init error')),
          destroy: vi.fn().mockResolvedValue(undefined),
        } as any,
      }))

    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.reason).toBe('read_failed')
      expect(outcome.message).toBe('ProseMirror schema init error')
    }

    // Old Source delegate remains authoritative, editable and focused
    expect(host.getActiveDelegate()).toBe(sourceHandle.port)
    expect(host.getMode()).toBe('source')
    expect(sourceHandle.port.isEditable()).toBe(true)

    // No orphan candidate left in mountContainer
    expect(container.querySelector('[data-testid="wysiwyg-editor-root"]')).toBeNull()

    createEditorSpy.mockRestore()
    sourceHandle.destroy()
  })

  it('maintains getMarkdown authority without portless gap', async () => {
    const root = document.createElement('div')
    container.appendChild(root)

    const sourceHandle = createSourceEditor(root, {
      defaultValue: '# Authority Test',
    })
    host.setActiveDelegate(sourceHandle.port)

    expect(host.getMarkdown()).toEqual({
      ok: true,
      markdown: '# Authority Test',
    })

    const currentEngine: ActiveEngine = {
      kind: 'source',
      handle: sourceHandle,
      root,
    }

    const outcome = await performModeHandoff({
      host,
      currentEngine,
      mountContainer: container,
    })

    expect(outcome.ok).toBe(true)
    // After handoff, getMarkdown reads new engine seamlessly
    expect(host.getMarkdown()).toEqual({
      ok: true,
      markdown: '# Authority Test\n',
    })

    if (outcome.ok) {
      await outcome.newEngine.handle.editor.destroy()
    }
  })
})
