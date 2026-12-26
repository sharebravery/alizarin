// @vitest-environment jsdom
//
// R7C Vitest coverage for ProseMirrorFindReplacePort (R7_SOURCE_MODE_FIND_REPLACE.md §12, §13.1).
//
// These tests spin up a REAL Milkdown Kit editor through the production
// `createEditor` path and drive find/replace through the delivered `FindReplacePort`.
//
// Verifies:
// - Fixed search configuration (caseSensitive: false, literal: true, regexp: false, wholeWord: false)
// - Search across rendered ProseMirror text (headings, paragraphs, lists, marks)
// - setQuery / findNext / findPrevious / clear do NOT fire onUserEdit
// - replaceCurrent and replaceAll execute real document transactions and DO fire onUserEdit
// - Wrap-around on findNext / findPrevious
// - Destroyed/unattached editor returns { ok: false, message: 'editor unavailable' }

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { TextSelection } from '@milkdown/kit/prose/state'
import { getMatchHighlights } from 'prosemirror-search'
import {
  createEditor,
  type EditorHandle,
  type DocumentPort,
  type FindReplacePort,
} from '../src/editor'

// jsdom does not implement the Range layout APIs that ProseMirror's
// `scrollToSelection` path reaches once the editor owns focus.
if (typeof Range.prototype.getClientRects !== 'function') {
  Range.prototype.getClientRects = (() => []) as unknown as Range['getClientRects']
  Range.prototype.getBoundingClientRect = (() => ({
    top: 0,
    left: 0,
    bottom: 0,
    right: 0,
    width: 0,
    height: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })) as unknown as Range['getBoundingClientRect']
}

/** Boot a real editor on a fresh DOM node and wait for it to be created. */
async function boot(
  defaultValue = '',
): Promise<EditorHandle & { port: DocumentPort; findReplace: FindReplacePort }> {
  const root = document.createElement('div')
  document.body.appendChild(root)
  let port: DocumentPort | null = null
  let findReplace: FindReplacePort | null = null
  const handle = createEditor(root, {
    defaultValue,
    onReady: (p) => {
      port = p
    },
    onFindReplaceReady: (fr) => {
      findReplace = fr
    },
  })
  await handle.editor.create()
  if (!port || !findReplace) {
    throw new Error('onReady/onFindReplaceReady did not fire during create()')
  }
  return { ...handle, port, findReplace }
}

/** Resolve the underlying ProseMirror view through the editor ctx. */
function viewOf(handle: EditorHandle) {
  let view: unknown
  handle.editor.action((ctx) => {
    view = ctx.get(editorViewCtx)
  })
  return view as import('@milkdown/kit/prose/view').EditorView
}

describe('ProseMirrorFindReplacePort', () => {
  let handle: EditorHandle & { port: DocumentPort; findReplace: FindReplacePort }
  let port: DocumentPort
  let findReplace: FindReplacePort

  beforeEach(async () => {
    handle = await boot()
    port = handle.port
    findReplace = handle.findReplace
  })

  afterEach(async () => {
    try {
      await handle.editor.destroy()
    } catch {
      /* already destroyed in some tests */
    }
  })

  it('exposes findReplace on EditorHandle and fires onFindReplaceReady', () => {
    expect(handle.findReplace).toBeDefined()
    expect(typeof handle.findReplace.setQuery).toBe('function')
    expect(typeof handle.findReplace.findNext).toBe('function')
    expect(typeof handle.findReplace.findPrevious).toBe('function')
    expect(typeof handle.findReplace.replaceCurrent).toBe('function')
    expect(typeof handle.findReplace.replaceAll).toBe('function')
    expect(typeof handle.findReplace.clear).toBe('function')
  })

  it('counts rendered matches and retains the query when the document is replaced', () => {
    port.replaceMarkdown('# Target\n\nA **target** here.')
    const counts: number[] = []
    const stop = findReplace.onMatchCountChange(() => counts.push(findReplace.getMatchCount()))

    findReplace.setQuery('target', 'updated')
    expect(findReplace.getMatchCount()).toBe(2)
    expect(findReplace.findNext()).toEqual({ ok: true, found: true })

    port.replaceMarkdown('Other target text and another TARGET.')
    expect(counts).toEqual([2])
    expect(findReplace.findNext()).toEqual({ ok: true, found: true })

    port.replaceMarkdown('One target in this document.')
    expect(counts).toEqual([2, 1])
    expect(findReplace.replaceAll()).toEqual({ ok: true, found: true })
    expect(counts).toEqual([2, 1, 0])
    expect(port.getMarkdown()).toMatchObject({ markdown: expect.stringContaining('One updated') })
    stop()
  })

  it('setQuery sets query and replacement without firing onUserEdit', () => {
    port.replaceMarkdown('The quick brown fox jumps over the lazy dog.')
    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      const res = findReplace.setQuery('fox', 'cat')
      expect(res).toEqual({ ok: true })
      expect(editCount).toBe(0)

      const view = viewOf(handle)
      const deco = getMatchHighlights(view.state)
      // Decoration set should contain the match highlight
      expect(deco.find().length).toBe(1)
    } finally {
      unsub()
    }
  })

  it('setQuery with empty string clears search state, while whitespace searches literal spaces', () => {
    port.replaceMarkdown('Hello world hello   space')
    findReplace.setQuery('hello', 'hi')

    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      // Empty query clears search state
      const res = findReplace.setQuery('', '')
      expect(res).toEqual({ ok: true })
      expect(editCount).toBe(0)

      const view = viewOf(handle)
      const deco = getMatchHighlights(view.state)
      expect(deco.find().length).toBe(0)

      // Whitespace-only query searches literal spaces
      const resSpace = findReplace.setQuery('   ', '')
      expect(resSpace).toEqual({ ok: true })
      expect(getMatchHighlights(viewOf(handle).state).find().length).toBe(1)
      expect(findReplace.findNext()).toEqual({ ok: true, found: true })
      expect(editCount).toBe(0)
    } finally {
      unsub()
    }
  })

  it('findNext advances matches, wraps around, and does NOT fire onUserEdit', () => {
    port.replaceMarkdown('apple banana apple cherry apple')
    findReplace.setQuery('apple', 'pear')

    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      const view = viewOf(handle)

      // Match 1
      const res1 = findReplace.findNext()
      expect(res1).toEqual({ ok: true, found: true })
      const sel1 = view.state.selection
      expect(view.state.doc.textBetween(sel1.from, sel1.to)).toBe('apple')
      expect(editCount).toBe(0)

      // Match 2
      const res2 = findReplace.findNext()
      expect(res2).toEqual({ ok: true, found: true })
      const sel2 = view.state.selection
      expect(view.state.doc.textBetween(sel2.from, sel2.to)).toBe('apple')
      expect(sel2.from).toBeGreaterThan(sel1.from)
      expect(editCount).toBe(0)

      // Match 3
      const res3 = findReplace.findNext()
      expect(res3).toEqual({ ok: true, found: true })
      const sel3 = view.state.selection
      expect(view.state.doc.textBetween(sel3.from, sel3.to)).toBe('apple')
      expect(sel3.from).toBeGreaterThan(sel2.from)
      expect(editCount).toBe(0)

      // Wrap around -> back to Match 1
      const res4 = findReplace.findNext()
      expect(res4).toEqual({ ok: true, found: true })
      const sel4 = view.state.selection
      expect(sel4.from).toBe(sel1.from)
      expect(sel4.to).toBe(sel1.to)
      expect(editCount).toBe(0)
    } finally {
      unsub()
    }
  })

  it('wraps in both directions when the caret is inside the only match', () => {
    port.replaceMarkdown('target')
    findReplace.setQuery('target', '')
    const view = viewOf(handle)

    for (const method of ['findNext', 'findPrevious'] as const) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)))
      expect(findReplace[method]()).toEqual({ ok: true, found: true })
      const { from, to } = view.state.selection
      expect(view.state.doc.textBetween(from, to)).toBe('target')
    }
  })

  it('findNext returns found: false when query has no matches', () => {
    port.replaceMarkdown('The quick brown fox')
    findReplace.setQuery('elephant', '')

    const res = findReplace.findNext()
    expect(res).toEqual({ ok: true, found: false })
  })

  it('findPrevious moves backwards with wrap around and does NOT fire onUserEdit', () => {
    port.replaceMarkdown('one two one three one')
    findReplace.setQuery('one', '')

    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      const view = viewOf(handle)

      // findPrevious from start wraps to the last match
      const res1 = findReplace.findPrevious()
      expect(res1).toEqual({ ok: true, found: true })
      const sel1 = view.state.selection
      expect(view.state.doc.textBetween(sel1.from, sel1.to)).toBe('one')
      expect(editCount).toBe(0)

      // findPrevious moves to middle match
      const res2 = findReplace.findPrevious()
      expect(res2).toEqual({ ok: true, found: true })
      const sel2 = view.state.selection
      expect(sel2.from).toBeLessThan(sel1.from)
      expect(editCount).toBe(0)

      // findPrevious moves to first match
      const res3 = findReplace.findPrevious()
      expect(res3).toEqual({ ok: true, found: true })
      const sel3 = view.state.selection
      expect(sel3.from).toBeLessThan(sel2.from)
      expect(editCount).toBe(0)

      // findPrevious wraps to last match again
      const res4 = findReplace.findPrevious()
      expect(res4).toEqual({ ok: true, found: true })
      expect(view.state.selection.from).toBe(sel1.from)
      expect(editCount).toBe(0)
    } finally {
      unsub()
    }
  })

  it('findPrevious returns found: false when query has no matches', () => {
    port.replaceMarkdown('The quick brown fox')
    findReplace.setQuery('elephant', '')

    const res = findReplace.findPrevious()
    expect(res).toEqual({ ok: true, found: false })
  })

  it('is case-insensitive by default', () => {
    port.replaceMarkdown('Alpha alpha ALPHA aLpHa')
    findReplace.setQuery('alpha', '')

    const view = viewOf(handle)
    const deco = getMatchHighlights(view.state)
    expect(deco.find().length).toBe(4)

    findReplace.setQuery('ALPHA', '')
    expect(getMatchHighlights(viewOf(handle).state).find().length).toBe(4)
  })

  it('treats regex special characters as literal text', () => {
    port.replaceMarkdown('cost is $10.00 (approx [x]*y?)')
    findReplace.setQuery('$10.00', '')
    expect(findReplace.findNext()).toEqual({ ok: true, found: true })

    findReplace.setQuery('[x]*y?', '')
    expect(findReplace.findNext()).toEqual({ ok: true, found: true })

    findReplace.setQuery('.*', '')
    expect(findReplace.findNext()).toEqual({ ok: true, found: false })
  })

  it('searches rendered WYSIWYG text across headings, lists, and formatted marks', () => {
    port.replaceMarkdown(
      [
        '# Main Heading Target',
        '',
        'Paragraph with **bold target** and *italic target*.',
        '',
        '- List item Target',
      ].join('\n'),
    )

    findReplace.setQuery('target', '')
    const view = viewOf(handle)
    const matches = getMatchHighlights(view.state).find()
    expect(matches.length).toBe(4)

    // Verify navigating through all 4
    for (let i = 0; i < 4; i++) {
      expect(findReplace.findNext()).toEqual({ ok: true, found: true })
    }
  })

  it('replaceCurrent replaces the currently selected match and fires onUserEdit', () => {
    port.replaceMarkdown('alpha beta alpha')
    findReplace.setQuery('alpha', 'gamma')

    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      // Find first match
      expect(findReplace.findNext()).toEqual({ ok: true, found: true })
      expect(editCount).toBe(0)

      // Replace first match
      const repRes = findReplace.replaceCurrent()
      expect(repRes).toEqual({ ok: true, found: true })
      expect(editCount).toBe(1)

      const markdown = port.getMarkdown()
      expect(markdown.ok && markdown.markdown).toContain('gamma beta alpha')
    } finally {
      unsub()
    }
  })

  it('replaceCurrent advances to next match and replaces it when selection is not on a match', () => {
    port.replaceMarkdown('intro foo remainder')
    findReplace.setQuery('foo', 'bar')

    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      const repRes = findReplace.replaceCurrent()
      expect(repRes).toEqual({ ok: true, found: true })
      expect(editCount).toBe(1)

      const markdown = port.getMarkdown()
      expect(markdown.ok && markdown.markdown).toContain('intro bar remainder')
    } finally {
      unsub()
    }
  })

  it('replaceCurrent returns found: false and does not fire onUserEdit when query does not exist', () => {
    port.replaceMarkdown('hello world')
    findReplace.setQuery('missing', 'replacement')

    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      const repRes = findReplace.replaceCurrent()
      expect(repRes).toEqual({ ok: true, found: false })
      expect(editCount).toBe(0)
    } finally {
      unsub()
    }
  })

  it('replaceAll replaces all matches in the document and fires onUserEdit', () => {
    port.replaceMarkdown(
      [
        '# Title with target',
        '',
        'Paragraph one with target.',
        '',
        'Paragraph two with TARGET.',
      ].join('\n'),
    )

    findReplace.setQuery('target', 'replacement')

    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      const res = findReplace.replaceAll()
      expect(res).toEqual({ ok: true, found: true })
      expect(editCount).toBeGreaterThan(0)

      const readRes = port.getMarkdown()
      expect(readRes.ok).toBe(true)
      if (readRes.ok) {
        expect(readRes.markdown).not.toContain('target')
        expect(readRes.markdown).not.toContain('TARGET')
        expect(readRes.markdown).toContain('Title with replacement')
        expect(readRes.markdown).toContain('Paragraph one with replacement.')
        expect(readRes.markdown).toContain('Paragraph two with replacement.')
      }
    } finally {
      unsub()
    }
  })

  it('replaceAll returns found: false and does not fire onUserEdit when no match exists', () => {
    port.replaceMarkdown('Just some text')
    findReplace.setQuery('nonexistent', 'replacement')

    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      const res = findReplace.replaceAll()
      expect(res).toEqual({ ok: true, found: false })
      expect(editCount).toBe(0)
    } finally {
      unsub()
    }
  })

  it('clear clears search state and decorations without firing onUserEdit', () => {
    port.replaceMarkdown('hello world hello')
    findReplace.setQuery('hello', 'bye')

    const view = viewOf(handle)
    expect(getMatchHighlights(view.state).find().length).toBe(2)

    let editCount = 0
    const unsub = port.onUserEdit(() => {
      editCount++
    })

    try {
      const res = findReplace.clear()
      expect(res).toEqual({ ok: true })
      expect(editCount).toBe(0)
      expect(getMatchHighlights(viewOf(handle).state).find().length).toBe(0)

      // Subsequent findNext returns found: false
      expect(findReplace.findNext()).toEqual({ ok: true, found: false })
    } finally {
      unsub()
    }
  })

  it('destroyed port fails safely without throwing', async () => {
    port.replaceMarkdown('some text')
    findReplace.setQuery('text', 'words')

    await handle.editor.destroy()

    expect(findReplace.setQuery('text', 'words')).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(findReplace.findNext()).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(findReplace.findPrevious()).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(findReplace.replaceCurrent()).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(findReplace.replaceAll()).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(findReplace.clear()).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
  })
})
