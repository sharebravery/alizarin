// @vitest-environment jsdom
//
// R3.5B Vitest coverage for the editor layer (IMPLEMENTATION_PLAN.md §4.5).
//
// These tests spin up a REAL Milkdown Kit editor on a jsdom DOM node and drive
// it through the production `createEditor` path + `DocumentPort` adapter. This
// is the real parse/serialize/transaction pipeline, not a parallel test-only
// parser (R5 leans on the same path).
//
// Why jsdom + real Milkdown: `getMarkdown`, `replaceMarkdown`, `onUserEdit`,
// suppression and cleanup are all behaviors of the live ProseMirror document, so
// they can only be honestly tested against a running editor. jsdom provides
// enough DOM for ProseMirror; layout-dependent floating UI (tooltips/menus)
// lives in editor-contextual-ui.test.ts.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { replaceAll } from '@milkdown/kit/utils'
import { redo, undo, undoDepth } from '@milkdown/kit/prose/history'
import { AllSelection, TextSelection } from '@milkdown/kit/prose/state'
import { CellSelection, TableMap } from '@milkdown/kit/prose/tables'
import {
  commonmark,
  docSchema,
  linkSchema,
} from '@milkdown/kit/preset/commonmark'
import { gfm, strikethroughSchema, tableEditingPlugin, tableSchema } from '@milkdown/kit/preset/gfm'
import { historyProviderPlugin } from '@milkdown/kit/plugin/history'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { listener } from '@milkdown/kit/plugin/listener'
import { block } from '@milkdown/kit/plugin/block'
import { cursor } from '@milkdown/kit/plugin/cursor'
import { toggleLinkCommand } from '@milkdown/kit/component/link-tooltip'
import { tableBlockConfig } from '@milkdown/kit/component/table-block'
import { listItemBlockConfig } from '@milkdown/kit/component/list-item-block'
import {
  createEditor,
  R35_EDITOR_PLUGINS,
  type EditorHandle,
} from '../src/editor'
import type { DocumentPort, EditorReadResult } from '../src/editor'

/** Boot a real editor on a fresh DOM node and wait for it to be created. */
async function boot(defaultValue = ''): Promise<EditorHandle & { port: DocumentPort }> {
  const root = document.createElement('div')
  document.body.appendChild(root)
  let port: DocumentPort | null = null
  const handle = createEditor(root, {
    defaultValue,
    onReady: (p) => {
      port = p
    },
  })
  await handle.editor.create()
  // `mounted` fires during create(), so the port must already be delivered.
  if (!port) throw new Error('onReady did not fire during create()')
  return { ...handle, port }
}

/** Resolve the underlying ProseMirror view through the editor ctx. */
function viewOf(handle: EditorHandle) {
  let view: unknown
  handle.editor.action((ctx) => {
    view = ctx.get(editorViewCtx)
  })
  return view as import('@milkdown/kit/prose/view').EditorView
}

/** Read markdown through the port, asserting the read succeeds. */
function md(port: DocumentPort): string {
  const result = port.getMarkdown()
  expect(result, 'getMarkdown must succeed').toMatchObject({ ok: true })
  return (result as Extract<EditorReadResult, { ok: true }>).markdown
}

// ---------------------------------------------------------------------------
// R3.5B plugin policy + factory
// ---------------------------------------------------------------------------

describe('editor factory + R3.5B plugin policy', () => {
  it('uses exactly the approved kit plugin set', () => {
    // The approved set (IMPLEMENTATION_PLAN.md §4.2): core presets + history,
    // clipboard, listener + the three official contextual components, all
    // flattened into one plugin list. Assert on the leaf plugins.
    expect(R35_EDITOR_PLUGINS).toContain(docSchema) // commonmark schema
    expect(R35_EDITOR_PLUGINS).toContain(tableEditingPlugin) // gfm tables
    expect(R35_EDITOR_PLUGINS).toContain(listener)
    expect(R35_EDITOR_PLUGINS).toContain(historyProviderPlugin)
    expect(R35_EDITOR_PLUGINS).toContain(clipboard)
    expect(R35_EDITOR_PLUGINS).toContain(toggleLinkCommand) // link tooltip
    expect(R35_EDITOR_PLUGINS).toContain(tableBlockConfig) // table block
    expect(R35_EDITOR_PLUGINS).toContain(listItemBlockConfig) // task list

    // v6 frozen exclusions (DESIGN_HANDOFF §16): no block handle, no `+`, no
    // slash palette, no caret plugin in the baseline.
    expect(R35_EDITOR_PLUGINS).not.toContain(block)
    expect(R35_EDITOR_PLUGINS).not.toContain(cursor)
  })

  it('keeps table + strikethrough schemas available through the approved presets', () => {
    expect(commonmark.length).toBeGreaterThan(0)
    expect(gfm.length).toBeGreaterThan(0)
    expect(strikethroughSchema).toBeDefined()
    expect(linkSchema).toBeDefined()
    expect(tableSchema).toBeDefined()
  })

  it('createEditor produces a Milkdown Editor and delivers a DocumentPort on ready', async () => {
    const { editor, port } = await boot()
    expect(typeof editor.action).toBe('function')
    expect(typeof port.getMarkdown).toBe('function')
    expect(port.getMode()).toBe('wysiwyg')
    await editor.destroy()
  })

  it('does not expose the DocumentPort before the editor is created', async () => {
    const root = document.createElement('div')
    document.body.appendChild(root)
    const readyPorts: DocumentPort[] = []
    const handle = createEditor(root, {
      onReady: (p) => readyPorts.push(p),
    })
    // Not awaiting create() yet: the editor is not Created/mounted, so the
    // lifecycle-facing port must not have been handed out.
    expect(readyPorts).toHaveLength(0)

    await handle.editor.create()
    expect(readyPorts).toHaveLength(1)
    expect(md(readyPorts[0])).toBe('')
    await handle.editor.destroy()
  })

  it('create -> destroy -> create (StrictMode shape) yields exactly one fresh port per mount', async () => {
    const first = await boot('# First')
    const firstPort = first.port
    expect(md(firstPort)).toContain('First')

    await first.editor.destroy()
    // The old port is dead - the lifecycle layer cannot keep using it.
    expect(firstPort.replaceMarkdown('x')).toEqual({ ok: false, message: 'editor unavailable' })
    expect(firstPort.getMarkdown()).toEqual({ ok: false, message: 'editor unavailable' })

    const second = await boot('# Second')
    expect(second.port).not.toBe(firstPort)
    expect(md(second.port)).toContain('Second')
    await second.editor.destroy()
  })
})

// ---------------------------------------------------------------------------
// DocumentPort adapter behavior
// ---------------------------------------------------------------------------

describe('DocumentPort adapter', () => {
  let handle: EditorHandle & { port: DocumentPort }
  let port: DocumentPort

  beforeEach(async () => {
    handle = await boot()
    port = handle.port
  })

  afterEach(async () => {
    try {
      await handle.editor.destroy()
    } catch {
      /* already destroyed in some tests */
    }
  })

  it('updates readonly visual image nodes without reviving a deleted image from the old folder', () => {
    const oldSource = 'assets/photo.png'
    const newSource = '../assets/photo.png'
    port.replaceMarkdown(`A photo ![first](${oldSource}) and ![second](${oldSource})`)
    const view = viewOf(handle)
    const onUserEdit = vi.fn()
    port.onUserEdit(onUserEdit)
    let firstImagePosition = -1
    view.state.doc.descendants((node, position) => {
      if (node.type.name === 'image' && firstImagePosition < 0) firstImagePosition = position
    })
    expect(firstImagePosition).toBeGreaterThan(0)
    const deletion = view.state.tr.delete(firstImagePosition, firstImagePosition + 1)
    view.dispatch(deletion.setSelection(TextSelection.create(deletion.doc, 1, 5)))
    const selection = view.state.selection
    const current = md(port)
    const from = current.indexOf(oldSource)
    expect(port.getImageLinkSources?.()).toEqual([oldSource])
    port.setEditable(false)

    expect(port.applyImageLinkEdits?.(current, [{
      fromUtf16: from, toUtf16: from + oldSource.length,
      insert: newSource, oldSource, newSource,
    }])).toEqual({ ok: true })
    const rewritten = current.replace(oldSource, newSource)
    expect(md(port)).toBe(rewritten)
    expect(view.state.selection.eq(selection)).toBe(true)
    expect(onUserEdit).toHaveBeenCalledTimes(1)

    port.setEditable(true)
    expect(undo(view.state, view.dispatch)).toBe(false)
    expect(redo(view.state, view.dispatch)).toBe(false)
    view.dispatch(view.state.tr.insertText('Draft ', 1))
    expect(undo(view.state, view.dispatch)).toBe(true)
    expect(md(port)).toBe(rewritten)
  })

  it('inserts a waiting image before intervening typing and preserves the visual caret', () => {
    port.replaceMarkdown('Original')
    const view = viewOf(handle)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1)))
    const image = port.captureImageAnchor?.()
    expect(image?.current()).toBe(true)

    view.dispatch(view.state.tr.insertText('继续 '))
    const typedCaret = view.state.selection.from
    const focus = vi.spyOn(view, 'focus')
    expect(image?.insert(['assets/photo.png'])).toBe(true)
    expect(focus).not.toHaveBeenCalled()
    focus.mockRestore()
    expect(view.state.doc.firstChild?.firstChild?.attrs.src).toBe('assets/photo.png')
    expect(view.state.doc.textContent).toBe('继续 Original')
    expect(view.state.selection.from).toBe(typedCaret + 1)
    expect(image?.insert(['assets/other.png'])).toBe(false)

    expect(undo(view.state, view.dispatch)).toBe(true)
    expect(view.state.doc.textContent).toBe('继续 Original')
    expect(md(port)).not.toContain('photo.png')
  })

  it('abandons image insertion when its selection is edited or the editor becomes readonly', () => {
    port.replaceMarkdown('Original')
    const view = viewOf(handle)
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 5)))
    const selected = port.captureImageAnchor?.()
    view.dispatch(view.state.tr.insertText('x', 2, 3))
    expect(selected?.insert(['assets/photo.png'])).toBe(false)

    const formatted = port.captureImageAnchor?.()
    view.dispatch(view.state.tr.addMark(2, 3, view.state.schema.marks.strong.create()))
    expect(formatted?.insert(['assets/photo.png'])).toBe(false)

    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)))
    const deleted = port.captureImageAnchor?.()
    view.dispatch(view.state.tr.delete(3, 5))
    expect(deleted?.insert(['assets/photo.png'])).toBe(false)

    const preempted = port.captureImageAnchor?.()
    expect(preempted?.current()).toBe(true)
    port.setEditable(false)
    port.setEditable(true)
    expect(preempted?.insert(['assets/photo.png'])).toBe(false)
    expect(view.state.doc.textContent).toBe('Oxinal')
  })

  it('reports a refused image insertion when the selection includes protected frontmatter', () => {
    const markdown = '---\ntitle: Notes\n---\n\nOriginal\n'
    expect(port.replaceMarkdown(markdown).ok).toBe(true)
    const view = viewOf(handle)
    view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)))
    const target = port.captureImageAnchor?.()
    expect(target?.insert(['assets/photo.png'])).toBe(false)
    expect(md(port)).toBe(markdown)
    target?.release?.()
  })

  it('pastes into the exact table-cell selection and rejects a changed multi-range selection', () => {
    const markdown = '| First | Second |\n| --- | --- |\n| Left | Right |\n\nDraft\n'
    expect(port.replaceMarkdown(markdown).ok).toBe(true)
    const view = viewOf(handle)
    const selectRow = () => {
      const { doc } = view.state
      const table = doc.firstChild!
      const [, , left, right] = TableMap.get(table).map
      view.dispatch(view.state.tr.setSelection(
        new CellSelection(doc.resolve(1 + left), doc.resolve(1 + right)),
      ))
    }

    selectRow()
    const exactSelection = port.captureImageAnchor?.()
    expect(exactSelection?.insert(['assets/photo.png'])).toBe(true)
    const rewritten = md(port)
    expect(rewritten).toContain('assets/photo.png')
    expect(rewritten).not.toContain('Left')
    expect(rewritten).not.toContain('Right')

    expect(port.replaceMarkdown(markdown).ok).toBe(true)
    selectRow()
    const oldSelection = port.captureImageAnchor?.()
    const paragraphEnd = view.state.doc.content.size - 1
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, paragraphEnd)))
    view.dispatch(view.state.tr.insertText(' continued'))
    const caret = view.state.selection
    expect(oldSelection?.insert(['assets/photo.png'])).toBe(false)
    oldSelection?.release?.()
    expect(view.state.selection).toEqual(caret)
    const kept = md(port)
    expect(kept).toMatch(/Left\s+\|\s+Right/)
    expect(kept).toContain('Draft continued')
    expect(kept).not.toContain('assets/photo.png')
  })

  it('getMarkdown reads the live document', () => {
    port.replaceMarkdown('# Hello world')
    expect(md(port)).toContain('Hello world')
  })

  it('a save admission/restore cycle never changes DocumentPort or visible content', () => {
    // Regression (real-user report): after a successful Save / first Save As,
    // the editor body must keep the current EditorView, content and editing
    // ability. This runs the exact lifecycle admission sequence around a save:
    // readonly -> read -> restore editable -> focus. The save itself never
    // writes back to the editor, so both the port Markdown and the
    // user-visible ProseMirror body must remain identical.
    port.replaceMarkdown('# Keep this\n\nvisible body text')
    const before = md(port)
    expect(before).toContain('Keep this')
    expect(before).toContain('visible body text')

    expect(port.setEditable(false)).toEqual({ ok: true })
    const savedMarkdown = md(port)
    expect(savedMarkdown).toBe(before)
    expect(port.setEditable(true)).toEqual({ ok: true })
    expect(port.focus()).toEqual({ ok: true })

    const after = md(port)
    expect(after).toBe(before)
    expect(after).toBe(savedMarkdown)

    // The user-visible writing surface still renders the same body.
    const visible = (viewOf(handle).dom as HTMLElement).textContent ?? ''
    expect(visible).toContain('Keep this')
    expect(visible).toContain('visible body text')
  })

  it('replaceMarkdown replaces the whole document', () => {
    port.replaceMarkdown('# First\n\nbody')
    port.replaceMarkdown('# Second\n\nother')
    const out = md(port)
    expect(out).toContain('Second')
    expect(out).not.toContain('First')
  })

  it('replaceMarkdown returns ok on success', () => {
    expect(port.replaceMarkdown('plain text')).toEqual({ ok: true })
  })

  it('replaceMarkdown does not keep the previous document history (identity safety)', () => {
    // Document A with real edit history.
    port.replaceMarkdown('# Document A\n\noriginal paragraph')
    handle.editor.action(replaceAll('# Document A\n\nedited by user'))
    let view = viewOf(handle)
    expect(undoDepth(view.state)).toBeGreaterThan(0)

    // Identity transition to Document B through the port.
    expect(port.replaceMarkdown('# Document B\n\nfresh content')).toEqual({ ok: true })

    // The old document's history is gone: nothing to undo, and explicitly
    // invoking undo must not resurrect Document A's content.
    view = viewOf(handle)
    expect(undoDepth(view.state)).toBe(0)
    undo(view.state, view.dispatch)
    expect(md(port)).toContain('Document B')
    expect(md(port)).not.toContain('Document A')

    // Undo still works normally for edits made AFTER the replacement.
    handle.editor.action(replaceAll('# Document B\n\nedited after switch'))
    view = viewOf(handle)
    expect(undoDepth(view.state)).toBe(1)
    undo(view.state, view.dispatch)
    expect(md(port)).toContain('fresh content')
    expect(md(port)).not.toContain('edited after switch')
  })

  it('getMode returns wysiwyg', () => {
    expect(port.getMode()).toBe('wysiwyg')
  })

  it('setEditable(false) enters real readonly and (true) restores', () => {
    expect(port.setEditable(false)).toEqual({ ok: true })
    expect(viewOf(handle).editable).toBe(false)
    expect(viewOf(handle).dom.getAttribute('contenteditable')).toBe('false')

    expect(port.setEditable(true)).toEqual({ ok: true })
    expect(viewOf(handle).editable).toBe(true)
  })

  it('focus returns ok and focuses the ProseMirror view through the formal API', () => {
    const view = viewOf(handle)
    expect(port.focus()).toEqual({ ok: true })
    expect(document.activeElement).toBe(view.dom)
  })

  it('real content change emits onUserEdit', () => {
    let calls = 0
    port.onUserEdit(() => {
      calls += 1
    })
    handle.editor.action(replaceAll('# typed by user\n'))
    expect(calls).toBeGreaterThan(0)
  })

  it('selection-only changes do not emit onUserEdit', () => {
    port.replaceMarkdown('# Hello\n\nworld body here') // suppressed programmatic
    let calls = 0
    port.onUserEdit(() => {
      calls += 1
    })

    const view = viewOf(handle)
    // Move selection to the end, then back to the start: doc unchanged.
    const { doc } = view.state
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, doc.content.size)))
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 0)))
    expect(calls).toBe(0)
  })

  it('focus/blur do not emit onUserEdit', () => {
    let calls = 0
    port.onUserEdit(() => {
      calls += 1
    })
    const dom = viewOf(handle).dom as HTMLElement
    dom.dispatchEvent(new FocusEvent('focus'))
    dom.dispatchEvent(new FocusEvent('blur'))
    expect(calls).toBe(0)
  })

  it('programmatic replaceMarkdown does not emit onUserEdit', () => {
    let calls = 0
    port.onUserEdit(() => {
      calls += 1
    })
    port.replaceMarkdown('# replaced programmatically\n')
    expect(calls).toBe(0)

    // ...but a subsequent real edit still fires (suppression was restored).
    handle.editor.action(replaceAll('# real edit\n'))
    expect(calls).toBeGreaterThan(0)
  })

  it('suppression recovers after a replacement failure', () => {
    let calls = 0
    port.onUserEdit(() => {
      calls += 1
    })

    // Force the underlying editor action to throw once, simulating a failed
    // replacement. The adapter must restore suppression in `finally`.
    const spy = vi
      .spyOn(handle.editor, 'action')
      .mockImplementationOnce(() => {
        throw new Error('boom')
      })

    expect(port.replaceMarkdown('# x')).toEqual({ ok: false, message: 'boom' })
    spy.mockRestore()

    // Suppression is off again: a real edit fires normally.
    handle.editor.action(replaceAll('# real edit after failure\n'))
    expect(calls).toBeGreaterThan(0)
  })

  it('unsubscribe stops further onUserEdit callbacks', () => {
    let calls = 0
    const unsubscribe = port.onUserEdit(() => {
      calls += 1
    })
    unsubscribe()
    handle.editor.action(replaceAll('# still typing\n'))
    expect(calls).toBe(0)
  })

  it('editor-unavailable/destroyed reports explicit failure', async () => {
    await handle.editor.destroy() // wired to port.destroy() via the destroy listener
    expect(port.replaceMarkdown('x')).toEqual({ ok: false, message: 'editor unavailable' })
    expect(port.setEditable(true)).toEqual({ ok: false, message: 'editor unavailable' })
    expect(port.getMarkdown()).toEqual({ ok: false, message: 'editor unavailable' })
    expect(port.focus()).toEqual({ ok: false, message: 'editor unavailable' })
  })

  it('onUserEdit does not fire after the editor is destroyed', async () => {
    let calls = 0
    port.onUserEdit(() => {
      calls += 1
    })
    await handle.editor.destroy()
    // A stray dispatch on the torn-down view must not reach subscribers.
    expect(calls).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// R5B — YAML frontmatter read-only block (docs/R5_FIDELITY_MATRIX.md)
// ---------------------------------------------------------------------------

describe('R5B frontmatter read-only block', () => {
  let handle: EditorHandle & { port: DocumentPort }
  let view: ReturnType<typeof viewOf>

  beforeEach(async () => {
    handle = await boot('---\ntitle: My Doc\n---\n\nBody text.\n')
    view = viewOf(handle)
  })

  afterEach(async () => {
    try {
      await handle.editor.destroy()
    } catch {
      /* already destroyed in some tests */
    }
  })

  it('renders the raw YAML as a visible read-only block with an accessibility label', () => {
    const node = view.dom.querySelector('[data-type="frontmatter"]')
    expect(node).not.toBeNull()
    expect(node?.getAttribute('aria-label')).toBe('Read-only YAML frontmatter')
    expect(node?.getAttribute('contenteditable')).toBe('false')
    expect(node?.textContent).toContain('title: My Doc')
  })

  it('rejects transactions that delete or alter the frontmatter', () => {
    const before = md(handle.port)
    let fmPos = 0
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'frontmatter') fmPos = pos
    })
    // User-style deletion of the whole frontmatter block must be rejected.
    view.dispatch(view.state.tr.delete(fmPos, fmPos + 2))
    expect(md(handle.port)).toBe(before)
  })

  it('rejects inserting a paragraph before the frontmatter', () => {
    const before = md(handle.port)
    // Build a document whose first block is a regular paragraph followed by
    // the frontmatter. ProseMirror cannot reach a position before the atom
    // frontmatter through plain `insert(1, ...)` (it maps the insertion after
    // the block), so this is the transaction-level construction that violates
    // the "frontmatter is always doc.firstChild" invariant.
    const displaced = view.state.schema.node('doc', null, [
      view.state.schema.node('paragraph', null, view.state.schema.text('inserted before')),
      view.state.schema.node('frontmatter', { value: 'title: My Doc' }),
      view.state.schema.node('paragraph', null, view.state.schema.text('Body text.')),
    ]).content
    view.dispatch(
      view.state.tr.replaceWith(0, view.state.doc.content.size, displaced),
    )
    expect(md(handle.port)).toBe(before)
  })

  it('rejects modifying the frontmatter value', () => {
    const before = md(handle.port)
    let fmPos = 0
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === 'frontmatter') fmPos = pos
    })
    view.dispatch(
      view.state.tr.setNodeMarkup(fmPos, undefined, { value: 'title: Changed' }),
    )
    expect(md(handle.port)).toBe(before)
  })

  it('rejects creating a frontmatter block when the document has none', async () => {
    await handle.editor.destroy()
    handle = await boot('Only body text.\n')
    view = viewOf(handle)
    const before = md(handle.port)
    const fm = view.state.schema.nodes.frontmatter.create({
      value: 'title: Sneaky',
    })
    view.dispatch(view.state.tr.insert(1, fm))
    expect(md(handle.port)).toBe(before)
  })

  it('still allows editing the body', () => {
    view.dispatch(
      view.state.tr.insertText(' edited', view.state.doc.content.size - 1),
    )
    expect(md(handle.port)).toContain('Body text. edited')
  })
})

describe('DocumentPort composition seam (R6.5C)', () => {
  let handle: EditorHandle & { port: DocumentPort }
  let view: import('@milkdown/kit/prose/view').EditorView

  beforeEach(async () => {
    handle = await boot('Initial text\n')
    view = viewOf(handle)
  })

  afterEach(async () => {
    await handle.editor.destroy()
    document.body.innerHTML = ''
  })

  it('isComposing() queries live ProseMirror view composing state', () => {
    expect(handle.port.isComposing()).toBe(false)

    // Simulate active IME composition on the real ProseMirror view
    const spy = vi.spyOn(view, 'composing', 'get').mockReturnValue(true)
    expect(handle.port.isComposing()).toBe(true)

    spy.mockReturnValue(false)
    expect(handle.port.isComposing()).toBe(false)
    spy.mockRestore()
  })

  it('onCompositionEnd fires when ProseMirror view receives compositionend', () => {
    const listener = vi.fn()
    const unsubscribe = handle.port.onCompositionEnd(listener)

    // Dispatch a real compositionend event to the ProseMirror contenteditable DOM
    const event = new CompositionEvent('compositionend', {
      bubbles: true,
      cancelable: true,
      data: 'test',
    })
    view.dom.dispatchEvent(event)

    expect(listener).toHaveBeenCalledTimes(1)

    // Unsubscribe stops notifications
    unsubscribe()
    view.dom.dispatchEvent(event)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('destroyed port returns isComposing=false and clears composition subscribers', async () => {
    const listener = vi.fn()
    handle.port.onCompositionEnd(listener)

    await handle.editor.destroy()
    expect(handle.port.isComposing()).toBe(false)

    const event = new CompositionEvent('compositionend', { bubbles: true })
    view.dom.dispatchEvent(event)
    expect(listener).not.toHaveBeenCalled()
  })
})
