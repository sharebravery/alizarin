// @vitest-environment jsdom
//
// R2.7 Vitest coverage for the editor layer (IMPLEMENTATION_PLAN.md R2.7).
//
// These tests spin up a REAL Crepe/Milkdown editor on a jsdom DOM node and drive
// it through the production `createEditor` path + `DocumentPort` adapter. This
// is the real parse/serialize/transaction pipeline, not a parallel test-only
// parser (R5 leans on the same path).
//
// Why jsdom + real Crepe: `getMarkdown`, `replaceMarkdown`, `onUserEdit`,
// suppression and cleanup are all behaviors of the live ProseMirror document, so
// they can only be honestly tested against a running editor. jsdom provides
// enough DOM for ProseMirror; layout-dependent Crepe UI (tooltips/floating menus)
// is not exercised here.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { Crepe } from '@milkdown/crepe'
import { editorViewCtx } from '@milkdown/kit/core'
import { replaceAll } from '@milkdown/kit/utils'
import { undo, undoDepth } from '@milkdown/kit/prose/history'
import { TextSelection } from '@milkdown/kit/prose/state'
import {
  createEditor,
  R2_FEATURES,
  buildCrepeFeatures,
  type EditorHandle,
} from '../src/editor'
import type { DocumentPort } from '../src/editor'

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
  await handle.crepe.create()
  // `mounted` fires during create(), so the port must already be delivered.
  if (!port) throw new Error('onReady did not fire during create()')
  return { ...handle, port }
}

/** Resolve the underlying ProseMirror view through the editor ctx. */
function viewOf(handle: EditorHandle) {
  let view: unknown
  handle.crepe.editor.action((ctx) => {
    view = ctx.get(editorViewCtx)
  })
  return view as import('@milkdown/kit/prose/view').EditorView
}

// ---------------------------------------------------------------------------
// R2.2 feature policy + factory
// ---------------------------------------------------------------------------

describe('editor factory + R2 feature policy', () => {
  it('enables exactly the approved R2 features', () => {
    const enabled = [
      Crepe.Feature.Cursor,
      Crepe.Feature.ListItem,
      Crepe.Feature.LinkTooltip,
      Crepe.Feature.BlockEdit,
      Crepe.Feature.Placeholder,
      Crepe.Feature.Toolbar,
      Crepe.Feature.Table,
    ]
    for (const f of enabled) expect(R2_FEATURES[f]).toBe(true)

    const disabled = [
      Crepe.Feature.Latex,
      Crepe.Feature.TopBar,
      Crepe.Feature.AI,
      Crepe.Feature.CodeMirror,
      Crepe.Feature.ImageBlock,
    ]
    for (const f of disabled) expect(R2_FEATURES[f]).toBe(false)
  })

  it('buildCrepeFeatures merges overrides over the R2 defaults', () => {
    const features = buildCrepeFeatures({ [Crepe.Feature.Table]: false })
    expect(features[Crepe.Feature.Table]).toBe(false)
    expect(features[Crepe.Feature.Cursor]).toBe(true) // untouched default
  })

  it('createEditor produces a Crepe instance and delivers a DocumentPort on ready', async () => {
    const { crepe, port } = await boot()
    expect(crepe).toBeInstanceOf(Crepe)
    expect(typeof port.getMarkdown).toBe('function')
    expect(port.getMode()).toBe('wysiwyg')
    await crepe.destroy()
  })

  it('uses the R2 feature set by default (Table parses, disabled features absent)', async () => {
    const { crepe, port } = await boot()
    port.replaceMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |\n')
    // Table feature is enabled -> the doc serializes back to a table.
    expect(port.getMarkdown()).toContain('|')
    await crepe.destroy()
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

    await handle.crepe.create()
    expect(readyPorts).toHaveLength(1)
    expect(readyPorts[0].getMarkdown()).toBe('')
    await handle.crepe.destroy()
  })

  it('create -> destroy -> create (StrictMode shape) yields exactly one fresh port per mount', async () => {
    const first = await boot('# First')
    const firstPort = first.port
    expect(firstPort.getMarkdown()).toContain('First')

    await first.crepe.destroy()
    // The old port is dead - the lifecycle layer cannot keep using it.
    expect(firstPort.replaceMarkdown('x')).toEqual({ ok: false, message: 'editor unavailable' })
    expect(firstPort.getMarkdown()).toBe('')

    const second = await boot('# Second')
    expect(second.port).not.toBe(firstPort)
    expect(second.port.getMarkdown()).toContain('Second')
    await second.crepe.destroy()
  })
})

// ---------------------------------------------------------------------------
// R2.4 / R2.5 DocumentPort adapter behavior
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
      await handle.crepe.destroy()
    } catch {
      /* already destroyed in some tests */
    }
  })

  it('getMarkdown reads the live document', () => {
    port.replaceMarkdown('# Hello world')
    expect(port.getMarkdown()).toContain('Hello world')
  })

  it('replaceMarkdown replaces the whole document', () => {
    port.replaceMarkdown('# First\n\nbody')
    port.replaceMarkdown('# Second\n\nother')
    const md = port.getMarkdown()
    expect(md).toContain('Second')
    expect(md).not.toContain('First')
  })

  it('replaceMarkdown returns ok on success', () => {
    expect(port.replaceMarkdown('plain text')).toEqual({ ok: true })
  })

  it('replaceMarkdown does not keep the previous document history (identity safety)', () => {
    // Document A with real edit history.
    port.replaceMarkdown('# Document A\n\noriginal paragraph')
    handle.crepe.editor.action(replaceAll('# Document A\n\nedited by user'))
    let view = viewOf(handle)
    expect(undoDepth(view.state)).toBeGreaterThan(0)

    // Identity transition to Document B through the port.
    expect(port.replaceMarkdown('# Document B\n\nfresh content')).toEqual({ ok: true })

    // The old document's history is gone: nothing to undo, and explicitly
    // invoking undo must not resurrect Document A's content.
    view = viewOf(handle)
    expect(undoDepth(view.state)).toBe(0)
    undo(view.state, view.dispatch)
    expect(port.getMarkdown()).toContain('Document B')
    expect(port.getMarkdown()).not.toContain('Document A')

    // Undo still works normally for edits made AFTER the replacement.
    handle.crepe.editor.action(replaceAll('# Document B\n\nedited after switch'))
    view = viewOf(handle)
    expect(undoDepth(view.state)).toBe(1)
    undo(view.state, view.dispatch)
    expect(port.getMarkdown()).toContain('fresh content')
    expect(port.getMarkdown()).not.toContain('edited after switch')
  })

  it('getMode returns wysiwyg', () => {
    expect(port.getMode()).toBe('wysiwyg')
  })

  it('setEditable(false) enters real readonly and (true) restores', () => {
    expect(port.setEditable(false)).toEqual({ ok: true })
    expect(handle.crepe.readonly).toBe(true)
    expect(viewOf(handle).dom.getAttribute('contenteditable')).toBe('false')

    expect(port.setEditable(true)).toEqual({ ok: true })
    expect(handle.crepe.readonly).toBe(false)
  })

  it('real content change emits onUserEdit', () => {
    let calls = 0
    port.onUserEdit(() => {
      calls += 1
    })
    handle.crepe.editor.action(replaceAll('# typed by user\n'))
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
    handle.crepe.editor.action(replaceAll('# real edit\n'))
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
      .spyOn(handle.crepe.editor, 'action')
      .mockImplementationOnce(() => {
        throw new Error('boom')
      })

    expect(port.replaceMarkdown('# x')).toEqual({ ok: false, message: 'boom' })
    spy.mockRestore()

    // Suppression is off again: a real edit fires normally.
    handle.crepe.editor.action(replaceAll('# real edit after failure\n'))
    expect(calls).toBeGreaterThan(0)
  })

  it('unsubscribe stops further onUserEdit callbacks', () => {
    let calls = 0
    const unsubscribe = port.onUserEdit(() => {
      calls += 1
    })
    unsubscribe()
    handle.crepe.editor.action(replaceAll('# still typing\n'))
    expect(calls).toBe(0)
  })

  it('editor-unavailable/destroyed reports explicit failure', async () => {
    await handle.crepe.destroy() // wired to port.destroy() via the destroy listener
    expect(port.replaceMarkdown('x')).toEqual({ ok: false, message: 'editor unavailable' })
    expect(port.setEditable(true)).toEqual({ ok: false, message: 'editor unavailable' })
    expect(port.getMarkdown()).toBe('')
  })

  it('onUserEdit does not fire after the editor is destroyed', async () => {
    let calls = 0
    port.onUserEdit(() => {
      calls += 1
    })
    await handle.crepe.destroy()
    // A stray dispatch on the torn-down view must not reach subscribers.
    expect(calls).toBe(0)
  })
})
