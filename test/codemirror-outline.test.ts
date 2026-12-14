// @vitest-environment jsdom
//
// R7B Vitest coverage for CodeMirror OutlinePort (docs/R6C_OUTLINE.md §3-4, R7_SOURCE_MODE_FIND_REPLACE.md §5, §6).
//
// These tests spin up a REAL CodeMirror Source editor through the production
// `createSourceEditor` path and drive the outline through the delivered
// `OutlinePort`. The heading projection is exercised against the live
// CodeMirror syntax tree: document order, H1-H6 levels, Setext headings,
// plain-text heading titles, empty-heading labels, exclusion of non-heading
// blocks, user-edit and programmatic-replacement refresh, no publication for
// selection/focus-only activity, destroyed-port safety and explicit
// stale-position navigation failures.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  createSourceEditor,
  UNTITLED_HEADING,
  type SourceEditorHandle,
  type OutlineItem,
  type OutlinePort,
  type DocumentPort,
} from '../src/editor'

/** Boot a real CodeMirror Source editor on a fresh DOM node. */
function boot(
  defaultValue = '',
): SourceEditorHandle & { port: DocumentPort; outline: OutlinePort } {
  const root = document.createElement('div')
  document.body.appendChild(root)
  let port: DocumentPort | null = null
  let outline: OutlinePort | null = null
  const handle = createSourceEditor(root, {
    defaultValue,
    onReady: (p) => {
      port = p
    },
    onOutlineReady: (o) => {
      outline = o
    },
  })
  if (!port || !outline) {
    throw new Error('onReady/onOutlineReady did not fire during createSourceEditor')
  }
  return { ...handle, port, outline }
}

describe('CodeMirrorOutlinePort', () => {
  let handle: SourceEditorHandle & { port: DocumentPort; outline: OutlinePort }
  let outline: OutlinePort

  beforeEach(() => {
    handle = boot()
    outline = handle.outline
  })

  afterEach(() => {
    try {
      handle.destroy()
    } catch {
      /* already destroyed in some tests */
    }
  })

  it('projects H1-H6 headings in document order with correct levels', () => {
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

  it('projects Setext H1 and H2 headings with correct levels', () => {
    handle.port.replaceMarkdown(
      [
        'Setext Heading One',
        '===',
        '',
        'Setext Heading Two',
        '---',
        '',
        'trailing text',
      ].join('\n'),
    )

    const items = outline.getItems()
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({
      level: 1,
      text: 'Setext Heading One',
      position: 0,
    })
    expect(items[1].level).toBe(2)
    expect(items[1].text).toBe('Setext Heading Two')
    expect(items[1].position).toBeGreaterThan(items[0].position)
  })

  it('strips leading and trailing hashes from headings', () => {
    handle.port.replaceMarkdown(
      [
        '### Heading with trailing hashes ###',
        '#### Heading with extra hashes and spaces   ####   ',
        '# Heading with inner # hashes #',
      ].join('\n'),
    )

    const items = outline.getItems()
    expect(items.map((item) => item.text)).toEqual([
      'Heading with trailing hashes',
      'Heading with extra hashes and spaces',
      'Heading with inner # hashes',
    ])
  })

  it('preserves literal hashes when removing Markdown heading marks', () => {
    const source = [
      '# C#',
      '',
      '# Escaped \\#',
      '',
      '# Literal # hash ###',
      '',
      '# #',
      '',
      '#hashtag',
      '===',
      '',
      'C#',
      '---',
      '',
      '> # Nested C#',
      '',
      '> #nested',
      '> ===',
    ].join('\n')
    handle.port.replaceMarkdown(source)

    const items = outline.getItems()
    expect(items.map((item) => item.text)).toEqual([
      'C#',
      'Escaped \\#',
      'Literal # hash',
      UNTITLED_HEADING,
      '#hashtag',
      'C#',
      'Nested C#',
      '#nested',
    ])
    expect(items.slice(-2).map((item) => item.position)).toEqual([
      source.indexOf('# Nested C#'),
      source.indexOf('#nested'),
    ])
  })

  it('extracts plain heading text and retains inline markdown text', () => {
    handle.port.replaceMarkdown(
      '# **Bold** [link](https://example.com) `code`',
    )
    const items = outline.getItems()
    expect(items).toHaveLength(1)
    expect(items[0].level).toBe(1)
    expect(items[0].text).toBe('**Bold** [link](https://example.com) `code`')
  })

  it('labels an empty heading as Untitled heading without dropping it', () => {
    handle.port.replaceMarkdown('## \n\nbody text')
    const items = outline.getItems()
    expect(items).toHaveLength(1)
    expect(items[0].level).toBe(2)
    expect(items[0].text).toBe(UNTITLED_HEADING)

    handle.port.replaceMarkdown('###')
    const items2 = outline.getItems()
    expect(items2).toHaveLength(1)
    expect(items2[0].level).toBe(3)
    expect(items2[0].text).toBe(UNTITLED_HEADING)

    handle.port.replaceMarkdown('####   ####')
    const items3 = outline.getItems()
    expect(items3).toHaveLength(1)
    expect(items3[0].level).toBe(4)
    expect(items3[0].text).toBe(UNTITLED_HEADING)
  })

  it('excludes ordinary paragraphs, lists and code blocks', () => {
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
        '# Not a heading in code block',
        'const hidden = true',
        '```',
      ].join('\n'),
    )
    const items = outline.getItems()
    expect(items.map((item) => item.text)).toEqual(['Title'])
  })

  it('publishes no items for a heading-free document', () => {
    handle.port.replaceMarkdown('just a paragraph\n\n- list item\n')
    expect(outline.getItems()).toEqual([])
  })

  it('publishes the initial outline for the editor defaultValue', () => {
    const withDefault = boot('# Boot heading\n\nbody')
    try {
      expect(withDefault.outline.getItems().map((item) => item.text)).toEqual([
        'Boot heading',
      ])
    } finally {
      withDefault.destroy()
    }
  })

  it('updates the outline on a real user document edit', () => {
    handle.port.replaceMarkdown('# Before\n\nbody')
    const updates: readonly OutlineItem[][] = []
    const unsubscribe = outline.onChange((items) => updates.push(items))
    try {
      // User edit dispatched through CodeMirror view transactions.
      handle.view.dispatch({
        changes: {
          from: 0,
          to: handle.view.state.doc.length,
          insert: '# After\n\n## Nested\n\nbody',
        },
      })
      expect(updates.length).toBeGreaterThan(0)
      expect(outline.getItems().map((item) => item.text)).toEqual([
        'After',
        'Nested',
      ])
    } finally {
      unsubscribe()
    }
  })

  it('updates the outline after programmatic replaceMarkdown()', () => {
    handle.port.replaceMarkdown('# Old\n\nbody')
    const updates: readonly OutlineItem[][] = []
    const unsubscribe = outline.onChange((items) => updates.push(items))
    try {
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

  it('does not publish for selection-only or focus-only activity', () => {
    handle.port.replaceMarkdown('# One\n\n## Two\n\nbody text')
    const updates: readonly OutlineItem[][] = []
    const unsubscribe = outline.onChange((items) => updates.push(items))
    try {
      const view = handle.view
      // Selection-only transactions: doc unchanged -> no outline publication.
      view.dispatch({
        selection: { anchor: view.state.doc.length },
      })
      view.dispatch({
        selection: { anchor: 0 },
      })
      // Focus/blur events are DOM events, not document changes.
      view.contentDOM.dispatchEvent(new FocusEvent('focus'))
      view.contentDOM.dispatchEvent(new FocusEvent('blur'))
      expect(updates).toHaveLength(0)
      expect(outline.getItems()).toHaveLength(2)
    } finally {
      unsubscribe()
    }
  })

  it('unsubscribe stops further outline callbacks', () => {
    const updates: readonly OutlineItem[][] = []
    const unsubscribe = outline.onChange((items) => updates.push(items))
    unsubscribe()
    handle.port.replaceMarkdown('# Still there\n\nbody')
    expect(updates).toHaveLength(0)
  })

  it('navigateTo moves the caret to the heading, scrolls into view and restores focus', () => {
    handle.port.replaceMarkdown('# First\n\n## Second\n\nbody text')
    const items = outline.getItems()
    expect(items).toHaveLength(2)
    const second = items[1]
    const view = handle.view

    expect(outline.navigateTo(second.position)).toEqual({ ok: true })
    expect(document.activeElement).toBe(view.contentDOM)
    expect(view.state.selection.main.from).toBe(second.position)
    expect(view.state.selection.main.to).toBe(second.position)
  })

  it('stale or invalid navigation positions fail explicitly without throwing', () => {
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
    const view = handle.view
    expect(outline.navigateTo(-1)).toEqual({
      ok: false,
      message: 'invalid position',
    })
    expect(outline.navigateTo(view.state.doc.length + 10)).toEqual({
      ok: false,
      message: 'invalid position',
    })
    expect(outline.navigateTo(1.5)).toEqual({
      ok: false,
      message: 'invalid position',
    })

    // A resolvable position in paragraph text, not a heading.
    const paragraphPos = view.state.doc.toString().indexOf('new body')
    expect(outline.navigateTo(paragraphPos)).toEqual({
      ok: false,
      message: 'invalid position',
    })
  })

  it('destroyed port fails safely, clears its projection and drops subscribers', () => {
    handle.port.replaceMarkdown('# Keep\n\nbody')
    const calls: readonly OutlineItem[][] = []
    outline.onChange((items) => calls.push(items))

    handle.destroy()

    // Explicit failure, never throws.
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

  it('create -> destroy -> create yields one fresh outline port per mount', () => {
    const first = boot('# First doc')
    const firstOutline = first.outline
    const firstCalls: readonly OutlineItem[][] = []
    firstOutline.onChange((items) => firstCalls.push(items))
    expect(firstOutline.getItems().map((item) => item.text)).toEqual([
      'First doc',
    ])

    first.destroy()
    expect(firstOutline.getItems()).toEqual([])
    expect(firstOutline.navigateTo(0)).toEqual({
      ok: false,
      message: 'editor unavailable',
    })

    // The second mount delivers a separate port whose publications never
    // reach the destroyed first port's subscribers.
    const second = boot('# Second doc')
    try {
      expect(second.outline).not.toBe(firstOutline)
      expect(second.outline.getItems().map((item) => item.text)).toEqual([
        'Second doc',
      ])
      expect(firstCalls).toHaveLength(0)
    } finally {
      second.destroy()
    }
  })
})
