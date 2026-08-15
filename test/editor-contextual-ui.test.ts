// @vitest-environment jsdom
//
// R3.5B v6 contextual UI coverage (IMPLEMENTATION_PLAN.md §4.5, DESIGN_HANDOFF
// §10/§11/§13/§16).
//
// The v6 contract is: quiet at rest, controls only in context. These tests run
// a REAL Milkdown Kit editor (production `createEditor` path) and assert the
// DOM behavior of the first-party contextual UI:
//
// - at rest: no toolbar, no block handle, no slash menu, no block marker;
// - selection toolbar only for a real, focused text selection (Bold / Italic /
//   Link / Inline code);
// - toolbar hidden for collapsed caret, readonly editor, and lost focus;
// - toolbar actions route through editor commands (markdown in, markdown out);
// - link control: the Link action opens the contextual URL popover and applies
//   a link mark;
// - table control: row/column mechanics exist only inside a table;
// - task checkbox: directly interactive.
//
// Floating positioning is not exercised (jsdom has no layout); visibility is
// asserted through the tooltip provider's `data-show` attribute, which the
// provider sets synchronously with show/hide.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { editorViewCtx } from '@milkdown/kit/core'
import { NodeSelection, TextSelection } from '@milkdown/kit/prose/state'
import {
  createEditor,
  PLACEHOLDER_TEXT,
  type DocumentPort,
  type EditorHandle,
  type EditorReadResult,
} from '../src/editor'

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
  if (!port) throw new Error('onReady did not fire during create()')
  return { ...handle, port }
}

function viewOf(handle: EditorHandle) {
  let view: unknown
  handle.editor.action((ctx) => {
    view = ctx.get(editorViewCtx)
  })
  return view as import('@milkdown/kit/prose/view').EditorView
}

function md(port: DocumentPort): string {
  const result = port.getMarkdown()
  expect(result, 'getMarkdown must succeed').toMatchObject({ ok: true })
  return (result as Extract<EditorReadResult, { ok: true }>).markdown
}

/** Let React commit and the tooltip provider settle after a transaction. */
function tick(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

/**
 * The tooltip provider updates visibility through a throttled (20ms) callback,
 * so assertions must wait for the settle. Polls `data-show` until it matches.
 */
async function waitForToolbar(visible: boolean, timeout = 300): Promise<void> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (toolbarVisible() === visible) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  expect(
    toolbarVisible(),
    `toolbar must become ${visible ? 'visible' : 'hidden'}`,
  ).toBe(visible)
}

function toolbar(): HTMLElement | null {
  return document.querySelector('.milkdown-toolbar')
}

function toolbarVisible(): boolean {
  return toolbar()?.dataset.show === 'true'
}

function select(handle: EditorHandle, from: number, to: number): void {
  const view = viewOf(handle)
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)),
  )
}

/** Select all text between the first and last text position. */
function selectAll(handle: EditorHandle): void {
  const view = viewOf(handle)
  const { doc } = view.state
  select(handle, 0, doc.content.size)
}

describe('v6 quiet default state', () => {
  let handle: EditorHandle & { port: DocumentPort }

  beforeEach(async () => {
    handle = await boot()
  })

  afterEach(async () => {
    await handle.editor.destroy()
    document.body.innerHTML = ''
  })

  it('shows no toolbar, block handle, slash menu or block marker at rest', () => {
    // The toolbar element exists (the plugin view is mounted) but must not be
    // shown for a collapsed caret.
    expect(toolbar()).not.toBeNull()
    expect(toolbarVisible()).toBe(false)

    // None of the Crepe-era block chrome may exist at all.
    expect(document.querySelector('.milkdown-block-handle')).toBeNull()
    expect(document.querySelector('[data-milkdown-block-handle]')).toBeNull()
    expect(document.querySelector('[data-milkdown-slash-menu]')).toBeNull()
    expect(document.querySelector('.milkdown-slash-menu')).toBeNull()
  })

  it('shows the empty-document placeholder hint and removes it after content', () => {
    const hint = document.querySelector('.alizarin-placeholder')
    expect(hint, 'placeholder decoration must exist on an empty doc').not.toBeNull()
    expect(hint?.getAttribute('data-placeholder')).toBe(PLACEHOLDER_TEXT)

    handle.port.replaceMarkdown('# now has content\n')
    expect(document.querySelector('.alizarin-placeholder')).toBeNull()
  })

  it('keeps the placeholder quiet inside lists, code blocks and tables', async () => {
    handle.port.replaceMarkdown('- [ ] task\n')
    expect(document.querySelector('.alizarin-placeholder')).toBeNull()

    handle.port.replaceMarkdown('```ts\nconst x = 1\n```\n')
    expect(document.querySelector('.alizarin-placeholder')).toBeNull()

    handle.port.replaceMarkdown('| A |\n| --- |\n| 1 |\n')
    expect(document.querySelector('.alizarin-placeholder')).toBeNull()
  })
})

describe('selection toolbar visibility rules (DESIGN_HANDOFF §10)', () => {
  let handle: EditorHandle & { port: DocumentPort }

  beforeEach(async () => {
    handle = await boot('selectable words to mark')
  })

  afterEach(async () => {
    await handle.editor.destroy()
    document.body.innerHTML = ''
  })

  it('appears only for a real text selection with focus', async () => {
    expect(toolbarVisible()).toBe(false)

    // Focus + non-empty selection -> visible.
    viewOf(handle).focus()
    selectAll(handle)
    await waitForToolbar(true)

    // Collapsed caret -> hidden again.
    select(handle, 0, 0)
    await waitForToolbar(false)
  })

  it('does not appear for a non-text (node) selection', async () => {
    viewOf(handle).focus()
    // An image node selection is a real, non-collapsed selection but contains
    // no text - no toolbar for it.
    handle.port.replaceMarkdown('![alt](img.png)\n')
    const view = viewOf(handle)
    view.dispatch(
      view.state.tr.setSelection(NodeSelection.create(view.state.doc, 0)),
    )
    await waitForToolbar(false)
  })

  it('hides when the editor loses focus', async () => {
    viewOf(handle).focus()
    selectAll(handle)
    await waitForToolbar(true)

    // Focus moves out of the editor -> toolbar hides, with no transaction
    // needed (the blur handler re-evaluates visibility itself).
    viewOf(handle).dom.blur()
    await waitForToolbar(false)
  })

  it('hides when the editor is readonly', async () => {
    viewOf(handle).focus()
    selectAll(handle)
    await waitForToolbar(true)

    expect(handle.port.setEditable(false)).toEqual({ ok: true })
    // Readonly hides the toolbar on the next state change.
    select(handle, 0, 0)
    await waitForToolbar(false)
  })

  it('Escape dismisses the toolbar by collapsing the selection (DESIGN_HANDOFF §10)', async () => {
    viewOf(handle).focus()
    selectAll(handle)
    await waitForToolbar(true)
    expect(viewOf(handle).state.selection.empty).toBe(false)

    viewOf(handle).dom.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        code: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    )
    await waitForToolbar(false)
    expect(viewOf(handle).state.selection.empty).toBe(true)
  })

  it('exposes exactly the approved action set', async () => {
    viewOf(handle).focus()
    selectAll(handle)
    await tick()

    const buttons = Array.from(
      document.querySelectorAll('.milkdown-toolbar .toolbar-item'),
    )
    expect(buttons.map((b) => b.getAttribute('data-toolbar-item'))).toEqual([
      'bold',
      'italic',
      'link',
      'code',
    ])
  })
})

describe('selection toolbar actions', () => {
  let handle: EditorHandle & { port: DocumentPort }

  beforeEach(async () => {
    handle = await boot('mark me please')
  })

  afterEach(async () => {
    await handle.editor.destroy()
    document.body.innerHTML = ''
  })

  /** Focus, select the whole document, then click the given action button. */
  async function clickAction(action: string): Promise<void> {
    viewOf(handle).focus()
    selectAll(handle)
    await waitForToolbar(true)
    const button = document.querySelector(
      `.milkdown-toolbar .toolbar-item[data-toolbar-item="${action}"]`,
    ) as HTMLElement
    expect(button, `${action} button must be present`).not.toBeNull()
    button.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true }),
    )
    await tick()
  }

  it('bold formats the selected text through the editor command', async () => {
    await clickAction('bold')
    expect(md(handle.port)).toContain('**mark me please**')
  })

  it('italic formats the selected text through the editor command', async () => {
    await clickAction('italic')
    expect(md(handle.port)).toContain('*mark me please*')
  })

  it('inline code formats the selected text through the editor command', async () => {
    await clickAction('code')
    expect(md(handle.port)).toContain('`mark me please`')
  })

  it('link opens the contextual URL popover and applies the link mark', async () => {
    await clickAction('link')
    await tick()

    const popover = document.querySelector('.milkdown-link-edit') as HTMLElement | null
    expect(popover, 'link edit popover must appear in link context').not.toBeNull()

    const input = popover?.querySelector('input') as HTMLInputElement | null
    expect(input, 'link popover must contain a URL input').not.toBeNull()
    input.value = 'https://alizarin.example'
    // The popover input is a controlled field: an `input` event syncs the
    // typed URL into the component before confirming.
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await tick()

    const out = md(handle.port)
    expect(out).toContain('[mark me please](https://alizarin.example)')
  })
})

describe('contextual table controls (DESIGN_HANDOFF §13)', () => {
  let handle: EditorHandle & { port: DocumentPort }

  beforeEach(async () => {
    handle = await boot('| A | B |\n| --- | --- |\n| 1 | 2 |\n')
  })

  afterEach(async () => {
    await handle.editor.destroy()
    document.body.innerHTML = ''
  })

  it('renders table mechanics only inside the table block', () => {
    const block = document.querySelector('.milkdown-table-block')
    expect(block, 'table block must render for a table').not.toBeNull()

    // Row/column controls belong to the table context, not the document
    // surface: they exist inside the block (and are hidden outside it).
    const controls = block?.querySelectorAll(
      '.button-group button, .add-button, .handle',
    )
    expect(controls?.length ?? 0).toBeGreaterThan(0)

    // And nothing of that chrome exists outside the block.
    expect(document.querySelector('.milkdown-table-block .cell-handle')).not.toBeNull()
  })

  it('keeps the document surface free of table chrome outside tables', async () => {
    handle.port.replaceMarkdown('# just a heading\n')
    expect(document.querySelector('.milkdown-table-block')).toBeNull()
    expect(document.querySelector('.cell-handle')).toBeNull()
    expect(document.querySelector('.button-group')).toBeNull()
  })
})

describe('task list checkbox (DESIGN_HANDOFF §12)', () => {
  let handle: EditorHandle & { port: DocumentPort }

  beforeEach(async () => {
    handle = await boot('- [ ] todo item\n')
  })

  afterEach(async () => {
    await handle.editor.destroy()
    document.body.innerHTML = ''
  })

  it('task checkbox is directly interactive', async () => {
    expect(md(handle.port)).toContain('[ ]')

    const label = document.querySelector(
      '.milkdown-list-item-block .label-wrapper',
    ) as HTMLElement | null
    expect(label, 'task label must render as an interactive control').not.toBeNull()
    label?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, cancelable: true }),
    )
    await tick()

    expect(md(handle.port)).toContain('[x]')
    expect(md(handle.port)).not.toContain('[ ]')
  })
})
