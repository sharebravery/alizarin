// R2.7 WebdriverIO Tauri editor E2E (IMPLEMENTATION_PLAN.md R2.7).
//
// Drives the real Milkdown Kit editor inside the running Tauri app and verifies the
// desktop-editor baseline: load + focus, typing, paste (markdown), undo/redo,
// the selection toolbar, programmatic replacement, and per-window
// content/history independence.
//
// Input goes through ProseMirror's own event paths via `browser.tauri.execute`
// rather than WebDriver character keystrokes: WKWebView's WebDriver typing does
// not emit the `beforeinput`/`input` events ProseMirror needs, so `browser.keys`
// can drive keyboard shortcuts but not character insertion. Typing dispatches a
// real `beforeinput` (insertText), undo/redo dispatch real `keydown` events
// matching Milkdown's history keymap (Mod-z / Shift-Mod-z), and paste dispatches
// a real `paste` ClipboardEvent carrying only `text/plain`, which Milkdown's
// clipboard plugin routes through the Markdown parser.
//
// The `e2e` capability is scoped to the `main` window, so wdio IPC commands like
// `listWindows()` are only called while switched to `main`; `execute` with an
// explicit `windowLabel` reaches editor-* windows (proven by windows.spec.ts).

import assert from 'node:assert'
import { Key } from 'webdriverio'
import { withExecuteOptions } from '@wdio/tauri-service'

const EDITOR_SEL = '.milkdown [contenteditable]'

/** Switch to a window and wait for its Milkdown Kit contentEditable to mount. */
async function waitForEditor(label = 'main'): Promise<WebdriverIO.Element> {
  await browser.tauri.switchWindow(label)
  const ed = await $(EDITOR_SEL)
  await ed.waitForExist({ timeout: 15000 })
  return ed
}

async function focusEditor(label = 'main'): Promise<WebdriverIO.Element> {
  const ed = await waitForEditor(label)
  await ed.click()
  return ed
}

/** Read the live document Markdown of a window (no switch needed). */
async function getMarkdown(label = 'main'): Promise<string> {
  const result = await browser.tauri.execute(
    (_tauri: unknown) =>
      (window as unknown as {
        __alizarinEditor?: {
          getDocumentPort: () => {
            getMarkdown: () =>
              | { ok: true; markdown: string }
              | { ok: false; message: string }
              | null
          } | null
        }
      }).__alizarinEditor?.getDocumentPort()?.getMarkdown() ?? null,
    withExecuteOptions({ windowLabel: label }),
  )
  // R3.5B: the port returns an explicit EditorReadResult. An unavailable or
  // failed read must fail the test loudly - it must never masquerade as an
  // empty document.
  if (result && typeof result === 'object' && 'ok' in result) {
    if (result.ok === true && typeof result.markdown === 'string') {
      return result.markdown
    }
    throw new Error(`editor read failed: ${JSON.stringify(result)}`)
  }
  throw new Error(
    `editor unavailable: expected { ok: true, markdown }, got ${JSON.stringify(result)}`,
  )
}

/** Programmatic replacement through DocumentPort (no switch needed). */
async function replaceMarkdown(label: string, markdown: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) =>
      (window as unknown as {
        __alizarinEditor?: {
          getDocumentPort: () => { replaceMarkdown: (m: string) => unknown } | null
        }
      }).__alizarinEditor?.getDocumentPort()?.replaceMarkdown(md),
    withExecuteOptions({ windowLabel: label }),
    markdown,
  )
}

/** Type text the way browser typing reaches ProseMirror: a native text
 *  insertion into the contentEditable, which the DOM observer reconciles into
 *  a real (undoable) document transaction. WKWebView's WebDriver keystrokes and
 *  synthetic `beforeinput` both fail to produce this. */
async function typeText(label: string, text: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      if (!el) return
      el.focus()
      document.execCommand('insertText', false, md)
    },
    withExecuteOptions({ windowLabel: label }),
    text,
  )
}

/** Trigger undo/redo via a real `keydown` matching Milkdown's history keymap. */
async function historyKey(label: string, redo: boolean): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, isRedo: boolean) => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      if (!el) return
      el.focus()
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'z',
          code: 'KeyZ',
          keyCode: 90,
          which: 90,
          metaKey: true, // Mod on macOS
          shiftKey: isRedo,
          bubbles: true,
          cancelable: true,
        }),
      )
      el.dispatchEvent(
        new KeyboardEvent('keyup', {
          key: 'z',
          metaKey: true,
          shiftKey: isRedo,
          bubbles: true,
        }),
      )
    },
    withExecuteOptions({ windowLabel: label }),
    redo,
  )
}

/** Dispatch a real paste event carrying `text/plain` Markdown (no HTML), which
 *  Milkdown's clipboard plugin parses as Markdown. */
async function pasteMarkdown(label: string, text: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      if (!el) return
      el.focus()
      const dt = new DataTransfer()
      dt.setData('text/plain', md)
      const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
      // clipboardData is read-only in some engines; shadow it on the instance.
      Object.defineProperty(ev, 'clipboardData', { value: dt, configurable: true })
      el.dispatchEvent(ev)
    },
    withExecuteOptions({ windowLabel: label }),
    text,
  )
}

/** Whether the editor contentEditable is actually editable. */
async function isEditable(label = 'main'): Promise<boolean> {
  return browser.tauri.execute(
    (_tauri: unknown) =>
      (document.querySelector('.milkdown [contenteditable]') as HTMLElement | null)?.isContentEditable ?? false,
    withExecuteOptions({ windowLabel: label }),
  )
}

describe('Alizarin R2 editor', () => {
  // Label of the second window created by the two-window test (Rust allocates
  // monotonic labels, so it is NOT always `editor-1` - windows.spec.ts runs
  // first and may have consumed that label).
  let secondWindow = ''

  // Reset the main editor between single-window tests so they don't leak state.
  beforeEach(async () => {
    await replaceMarkdown('main', '')
  })

  it('loads the Milkdown Kit editor and receives focus', async () => {
    const ed = await focusEditor('main')
    assert.ok(await ed.isExisting(), 'Milkdown Kit .milkdown surface must mount')
    assert.equal(await isEditable('main'), true, 'editor surface must be editable')
  })

  it('supports ordinary typing', async () => {
    await typeText('main', 'Hello Alizarin')
    const md = await getMarkdown('main')
    assert.ok(md.includes('Hello Alizarin'), `typed text must be in the document, got: ${md}`)
  })

  it('parses pasted Markdown', async () => {
    await pasteMarkdown('main', '**pasted bold**')
    const md = await getMarkdown('main')
    assert.ok(md.includes('pasted bold'), `pasted markdown must appear, got: ${md}`)
    assert.ok(md.includes('**'), `pasted bold must survive as a mark, got: ${md}`)
  })

  it('supports undo and redo', async () => {
    await typeText('main', 'undoable text')
    let md = await getMarkdown('main')
    assert.ok(md.includes('undoable text'), 'text must be present before undo')

    // Undo (Mod-z) -> text removed.
    await historyKey('main', false)
    md = await getMarkdown('main')
    assert.ok(!md.includes('undoable text'), `undo must remove the typed text, got: ${md}`)

    // Redo (Shift-Mod-z) -> text restored.
    await historyKey('main', true)
    md = await getMarkdown('main')
    assert.ok(md.includes('undoable text'), `redo must restore the typed text, got: ${md}`)
  })

  it('shows the selection toolbar on a text selection', async () => {
    await replaceMarkdown('main', 'selectable word')
    await focusEditor('main')
    // Select all -> a non-empty text selection -> the Milkdown Kit toolbar appears.
    await browser.keys([Key.Ctrl, 'a'])
    const toolbar = await $('.milkdown-toolbar')
    await toolbar.waitForExist({ timeout: 5000 })
    assert.ok(await toolbar.isExisting(), 'selection toolbar must appear for a selection')
  })

  it('applies programmatic replacement through DocumentPort', async () => {
    await replaceMarkdown('main', '# Replaced\n\nby the lifecycle port')
    const md = await getMarkdown('main')
    assert.ok(md.includes('Replaced'), `programmatic replacement must take effect, got: ${md}`)
    assert.ok(md.includes('lifecycle port'), `replacement body must be present, got: ${md}`)
  })

  it('keeps two windows content/history independent', async () => {
    // Type distinct content into main through the real input path.
    await typeText('main', 'MAIN content')

    // Open a second window and type distinct content there.
    await browser.tauri.switchWindow('main')
    const newWindow = await $('[aria-label="New window"]')
    await newWindow.click()
    await browser.waitUntil(
      async () => (await browser.tauri.listWindows()).some((w) => w !== 'main'),
      { timeout: 15000, timeoutMsg: 'second editor window never appeared' },
    )
    secondWindow = (await browser.tauri.listWindows()).find((w) => w !== 'main') as string
    await waitForEditor(secondWindow)
    await typeText(secondWindow, 'OTHER content')

    const mainMd = await getMarkdown('main')
    const otherMd = await getMarkdown(secondWindow)
    assert.ok(mainMd.includes('MAIN content'), `main must keep its own content, got: ${mainMd}`)
    assert.ok(!mainMd.includes('OTHER'), `main must not contain editor-1 content, got: ${mainMd}`)
    assert.ok(
      otherMd.includes('OTHER content'),
      `editor-1 must keep its own content, got: ${otherMd}`,
    )
    assert.ok(
      !otherMd.includes('MAIN'),
      `editor-1 must not contain main content, got: ${otherMd}`,
    )

    // Undo in main must not affect the second window's history.
    await historyKey('main', false)
    const mainAfterUndo = await getMarkdown('main')
    const otherAfterMainUndo = await getMarkdown(secondWindow)
    assert.ok(
      !mainAfterUndo.includes('MAIN content'),
      `main undo must remove main content, got: ${mainAfterUndo}`,
    )
    assert.ok(
      otherAfterMainUndo.includes('OTHER content'),
      `editor-1 history must be independent of main undo, got: ${otherAfterMainUndo}`,
    )
  })

  it('closing one window does not affect the other', async () => {
    // The second window exists from the previous test; main still has its content.
    const mainMdBefore = await getMarkdown('main')
    assert.ok(secondWindow !== '', 'a second window must have been created first')

    // listWindows is only callable while switched to main (e2e capability scope).
    await browser.tauri.switchWindow('main')
    const windowsBefore = await browser.tauri.listWindows()
    assert.ok(windowsBefore.includes(secondWindow), 'second window must exist before closing')

    await browser.tauri.switchWindow(secondWindow)
    await browser.closeWindow()
    await browser.tauri.switchWindow('main')

    const windowsAfter = await browser.tauri.listWindows()
    assert.ok(windowsAfter.includes('main'), 'main must survive closing the second window')
    assert.ok(!windowsAfter.includes(secondWindow), 'the second window must be closed')

    // main is untouched: its editor still mounts, its content survived, and it
    // is still editable through the same port.
    const ed = await $(EDITOR_SEL)
    assert.ok(await ed.isExisting(), 'main editor must still mount after editor-1 close')
    const mainMdAfter = await getMarkdown('main')
    assert.equal(
      mainMdAfter,
      mainMdBefore,
      'main content must survive closing editor-1 unchanged',
    )
    await replaceMarkdown('main', '# still here')
    const md = await getMarkdown('main')
    assert.ok(md.includes('still here'), `main must remain editable, got: ${md}`)
  })
})
