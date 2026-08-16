// @vitest-environment jsdom
//
// R6C Vitest coverage for the OutlinePort (docs/R6C_OUTLINE.md §3-4, §8).
//
// These tests spin up a REAL Milkdown Kit editor through the production
// `createEditor` path (same as editor.test.ts) and drive the outline through
// the delivered `OutlinePort`. The heading projection is exercised against the
// live ProseMirror document: document order, H1-H6 levels, plain-text heading
// titles, empty-heading labels, exclusion of non-heading blocks, user-edit and
// programmatic-replacement refresh, no publication for selection/focus-only
// activity, destroyed-port safety and explicit stale-position navigation
// failures.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { replaceAll } from '@milkdown/kit/utils'
import { TextSelection } from '@milkdown/kit/prose/state'
import {
  createEditor,
  UNTITLED_HEADING,
  type EditorHandle,
  type OutlineItem,
  type OutlinePort,
} from '../src/editor'
import type { DocumentPort } from '../src/editor'

// jsdom does not implement the Range layout APIs that ProseMirror's
// `scrollToSelection` path reaches once the editor owns focus (which the
// production flow requires). Real scroll behavior is covered by the desktop
// E2E; here the calls only need to resolve to empty geometry so the
// state-level assertions stay meaningful.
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
): Promise<EditorHandle & { port: DocumentPort; outline: OutlinePort }> {
  const root = document.createElement('div')
  document.body.appendChild(root)
  let port: DocumentPort | null = null
  let outline: OutlinePort | null = null
  const handle = createEditor(root, {
    defaultValue,
    onReady: (p) => {
      port = p
    },
    onOutlineReady: (o) => {
      outline = o
    },
  })
  await handle.editor.create()
  // Both `onReady` and `onOutlineReady` fire from the `mounted` hook during
  // create(); the initial outline is already published by then.
  if (!port || !outline) {
    throw new Error('onReady/onOutlineReady did not fire during create()')
  }
  return { ...handle, port, outline }
}

/** Resolve the underlying ProseMirror view through the editor ctx. */
function viewOf(handle: EditorHandle) {
  let view: unknown
  handle.editor.action((ctx) => {
    view = ctx.get(editorViewCtx)
  })
  return view as import('@milkdown/kit/prose/view').EditorView
}

describe('OutlinePort', () => {
  let handle: EditorHandle & { port: DocumentPort; outline: OutlinePort }
  let outline: OutlinePort

  beforeEach(async () => {
    handle = await boot()
    outline = handle.outline
  })

  afterEach(async () => {
    try {
      await handle.editor.destroy()
    } catch {
      /* already destroyed in some tests */
    }
  })

  it('projects H1-H6 headings in document order with correct levels', async () => {
    handle.port.replaceMarkdown(
      [
        '# One',
        '',
        '## Two',
        '',
        '### Three',
        '',
        '#### Four',
        '',
        '##### Five',
        '',
        '###### Six',
        '',
        'trailing paragraph',
      ].join('\n'),
    )

    const items = outline.getItems()
    expect(items.map((item) => item.level)).toEqual([1, 2, 3, 4, 5, 6])
    expect(items.map((item) => item.text)).toEqual([
      'One',
      'Two',
      'Three',
      'Four',
      'Five',
      'Six',
    ])
    // Positions strictly increase in document order.
    expect(
      items.every(
        (item, index) => index === 0 || item.position > items[index - 1].position,
      ),
    ).toBe(true)
  })

  it('derives plain presentation text from inline marks, links and code', async () => {
    handle.port.replaceMarkdown(
      '# **Bold** [link](https://example.com) `code`',
    )
    const items = outline.getItems()
    expect(items).toHaveLength(1)
    expect(items[0].level).toBe(1)
    expect(items[0].text).toBe('Bold link code')
  })

  it('labels an empty heading as Untitled heading without dropping it', async () => {
    handle.port.replaceMarkdown('## \n\nbody text')
    const items = outline.getItems()
    expect(items).toHaveLength(1)
    expect(items[0].level).toBe(2)
    expect(items[0].text).toBe(UNTITLED_HEADING)
  })

  it('excludes ordinary paragraphs, lists and code blocks', async () => {
    handle.port.replaceMarkdown(
      [
        '# Title',
        '',
        'plain paragraph text',
        '',
        '- item one',
        '- item two',
        '',
        '```ts',
        'const hidden = true',
        '```',
      ].join('\n'),
    )
    const items = outline.getItems()
    expect(items.map((item) => item.text)).toEqual(['Title'])
  })

  it('publishes no items for a heading-free document', async () => {
    handle.port.replaceMarkdown('just a paragraph\n\n- list item\n')
    expect(outline.getItems()).toEqual([])
  })

  it('publishes the initial outline for the editor defaultValue', async () => {
    const withDefault = await boot('# Boot heading\n\nbody')
    try {
      expect(withDefault.outline.getItems().map((item) => item.text)).toEqual([
        'Boot heading',
      ])
    } finally {
      await withDefault.editor.destroy()
    }
  })

  it('updates the outline on a real user document edit', async () => {
    handle.port.replaceMarkdown('# Before\n\nbody')
    const updates: readonly OutlineItem[][] = []
    const unsubscribe = outline.onChange((items) => updates.push(items))
    try {
      // A real content change through the editor action (user-edit path).
      handle.editor.action(replaceAll('# After\n\n## Nested\n\nbody'))
      expect(updates.length).toBeGreaterThan(0)
      expect(outline.getItems().map((item) => item.text)).toEqual([
        'After',
        'Nested',
      ])
    } finally {
      unsubscribe()
    }
  })

  it('updates the outline after programmatic replaceMarkdown()', async () => {
    handle.port.replaceMarkdown('# Old\n\nbody')
    const updates: readonly OutlineItem[][] = []
    const unsubscribe = outline.onChange((items) => updates.push(items))
    try {
      // flush=true replacement must refresh the outline even though it
      // suppresses onUserEdit() (R6C_OUTLINE.md §3).
      expect(handle.port.replaceMarkdown('# New\n\n## Second\n\nbody')).toEqual({
        ok: true,
      })
      expect(updates.length).toBeGreaterThan(0)
      expect(outline.getItems().map((item) => item.text)).toEqual([
        'New',
        'Second',
      ])
    } finally {
      unsubscribe()
    }
  })

  it('does not publish for selection-only or focus-only activity', async () => {
    handle.port.replaceMarkdown('# One\n\n## Two\n\nbody text')
    const updates: readonly OutlineItem[][] = []
    const unsubscribe = outline.onChange((items) => updates.push(items))
    try {
      const view = viewOf(handle)
      const { doc } = view.state
      // Selection-only transactions: doc unchanged -> no outline publication.
      view.dispatch(
        view.state.tr.setSelection(
          TextSelection.create(doc, doc.content.size),
        ),
      )
      view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, 0)))
      // Focus/blur are not transactions at all.
      const dom = view.dom as HTMLElement
      dom.dispatchEvent(new FocusEvent('focus'))
      dom.dispatchEvent(new FocusEvent('blur'))
      expect(updates).toHaveLength(0)
      expect(outline.getItems()).toHaveLength(2)
    } finally {
      unsubscribe()
    }
  })

  it('unsubscribe stops further outline callbacks', async () => {
    const updates: readonly OutlineItem[][] = []
    const unsubscribe = outline.onChange((items) => updates.push(items))
    unsubscribe()
    handle.port.replaceMarkdown('# Still there\n\nbody')
    expect(updates).toHaveLength(0)
  })

  it('navigateTo moves the caret into the heading and restores editor focus', async () => {
    handle.port.replaceMarkdown('# First\n\n## Second\n\nbody text')
    const items = outline.getItems()
    expect(items).toHaveLength(2)
    const second = items[1]
    const view = viewOf(handle)

    expect(outline.navigateTo(second.position)).toEqual({ ok: true })
    expect(document.activeElement).toBe(view.dom)
    expect(view.state.selection.$from.parent.type.name).toBe('heading')
    // The caret is inside (at the very start of) the targeted heading.
    const headingStart = second.position
    const headingEnd = headingStart + view.state.doc.nodeAt(headingStart)!.nodeSize
    expect(view.state.selection.from).toBeGreaterThanOrEqual(headingStart)
    expect(view.state.selection.from).toBeLessThan(headingEnd)
  })

  it('stale or invalid navigation positions fail explicitly without throwing', async () => {
    handle.port.replaceMarkdown('# A\n\n## B\n\nbody text')
    const stale = outline.getItems()[1].position

    // A stale position from a previous document no longer starts a heading.
    expect(handle.port.replaceMarkdown('# Changed\n\nnew body')).toEqual({
      ok: true,
    })
    expect(outline.navigateTo(stale)).toEqual({
      ok: false,
      message: 'invalid position',
    })

    // Out-of-range / non-integer / non-heading positions.
    const view = viewOf(handle)
    expect(outline.navigateTo(-1)).toEqual({
      ok: false,
      message: 'invalid position',
    })
    expect(outline.navigateTo(view.state.doc.content.size + 1)).toEqual({
      ok: false,
      message: 'invalid position',
    })
    expect(outline.navigateTo(1.5)).toEqual({
      ok: false,
      message: 'invalid position',
    })
    // A resolvable position that is a paragraph, not a heading.
    let bodyPos = -1
    view.state.doc.descendants((node, pos) => {
      if (bodyPos === -1 && node.type.name === 'paragraph') {
        bodyPos = pos
        return false
      }
      return true
    })
    expect(outline.navigateTo(bodyPos)).toEqual({
      ok: false,
      message: 'invalid position',
    })
  })

  it('destroyed port fails safely, clears its projection and drops subscribers', async () => {
    handle.port.replaceMarkdown('# Keep\n\nbody')
    const calls: readonly OutlineItem[][] = []
    outline.onChange((items) => calls.push(items))

    await handle.editor.destroy()

    // Explicit failure, never a throw into React.
    expect(outline.navigateTo(0)).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(outline.getItems()).toEqual([])
    // A subscriber attached to the destroyed port can never be called again.
    const lateCalls: readonly OutlineItem[][] = []
    outline.onChange((items) => lateCalls.push(items))
    expect(calls).toHaveLength(0)
    expect(lateCalls).toHaveLength(0)
  })

  it('create -> destroy -> create yields one fresh outline port per mount', async () => {
    const first = await boot('# First doc')
    const firstOutline = first.outline
    const firstCalls: readonly OutlineItem[][] = []
    firstOutline.onChange((items) => firstCalls.push(items))
    expect(firstOutline.getItems().map((item) => item.text)).toEqual([
      'First doc',
    ])

    await first.editor.destroy()
    expect(firstOutline.getItems()).toEqual([])
    expect(firstOutline.navigateTo(0)).toEqual({
      ok: false,
      message: 'editor unavailable',
    })

    // The second mount delivers a separate port whose publications never
    // reach the destroyed first port's subscribers.
    const second = await boot('# Second doc')
    try {
      expect(second.outline).not.toBe(firstOutline)
      expect(second.outline.getItems().map((item) => item.text)).toEqual([
        'Second doc',
      ])
      expect(firstCalls).toHaveLength(0)
    } finally {
      await second.editor.destroy()
    }
  })
})
