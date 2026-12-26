// R2.7 WebdriverIO Tauri editor E2E (IMPLEMENTATION_PLAN.md R2.7).
//
// Startup autofocus note: the fresh-main-window writing surface mounts during
// app boot, before the embedded WebDriver session attaches, so boot-time
// `document.activeElement` is not observable through this harness. Autofocus
// is verified two ways: the new-window autofocus E2E in windows.spec.ts (the
// surface mounts after the session attaches) and the real-input first-key
// acceptance on macOS (docs/E2E_TESTING.md §6), which passes.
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
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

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
// This helper intentionally focuses the editor because WebDriver cannot type
// into the surface on its own. It is an INPUT helper and must never be used as
// evidence for startup autofocus (docs/E2E_TESTING.md §6).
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

/** Collapse the native selection back to a caret (what ArrowRight/clicking
 *  does); ProseMirror's DOM observer syncs it into a real state change. */
async function collapseSelection(label = 'main'): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown) => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      if (!el) return
      el.focus()
      const selection = window.getSelection()
      if (!selection) return
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      selection.removeAllRanges()
      selection.addRange(range)
    },
    withExecuteOptions({ windowLabel: label }),
  )
}

/** Dispatch a synthetic keydown/keyup pair inside the editor (for keys
 *  Milkdown handles through its keymap, e.g. Escape). */
async function keydown(
  label: string,
  key: string,
  code: string,
  keyCode: number,
): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, args: { key: string; code: string; keyCode: number }) => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      if (!el) return
      el.focus()
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: args.key,
          code: args.code,
          keyCode: args.keyCode,
          which: args.keyCode,
          bubbles: true,
          cancelable: true,
        }),
      )
      el.dispatchEvent(
        new KeyboardEvent('keyup', { key: args.key, code: args.code, bubbles: true }),
      )
    },
    withExecuteOptions({ windowLabel: label }),
    { key, code, keyCode },
  )
}

describe('Alizarin R2 editor', () => {
  // Label of the second window created by the two-window test (Rust allocates
  // monotonic labels, so it is NOT always `editor-1` - windows.spec.ts runs
  // first and may have consumed that label).
  let secondWindow = ''

  before(async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
  })

  // Reset the main editor between single-window tests so they don't leak state.
  beforeEach(async () => {
    await replaceMarkdown('main', '')
  })

  it('editor mounts and is editable', async () => {
    const ed = await focusEditor('main')
    assert.ok(await ed.isExisting(), 'Milkdown Kit .milkdown surface must mount')
    assert.equal(await isEditable('main'), true, 'editor surface must be editable')
  })

  it('shows live Find counts, reveals an off-screen match and highlights matches in Source Mode', async () => {
    await waitForEditor()
    await replaceMarkdown('main', `# Find demo\n\n${'Ordinary paragraph.\n\n'.repeat(50)}rare needle\n`)
    const shortcut = (key: string) => browser.execute((key, mac) => {
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true,
      }))
    }, key, process.platform === 'darwin')
    const query = () => $('[data-testid="find-query-input"]')
    const count = () => $('[data-testid="find-match-count"]')
    const close = () => $('[data-testid="find-close-button"]')
    const source = () => $('.cm-content')

    try {
      await shortcut('f')
      await query().waitForDisplayed()
      await query().setValue('rare needle')
      await browser.waitUntil(async () => await count().getText() === '1 match')
      await browser.execute(() => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter', bubbles: true, cancelable: true,
        }))
      })
      await browser.waitUntil(() => browser.execute(() => {
        const viewport = document.querySelector('[data-testid="editor-root"]')?.parentElement
        const target = viewport?.querySelector('.ProseMirror-active-search-match')
        if (!viewport || !target || viewport.scrollTop === 0) return false
        const match = target.getBoundingClientRect()
        const area = viewport.getBoundingClientRect()
        return match.top >= area.top && match.bottom <= area.bottom
      }))
      assert.equal(await browser.execute(() => document.activeElement?.getAttribute('data-testid')), 'find-query-input')

      await replaceMarkdown('main', '# Another document\n\nrare needle; rare needle\n')
      await browser.waitUntil(async () => await count().getText() === '2 matches')
      assert.equal(await query().getValue(), 'rare needle')
      await close().click()
      await shortcut('/')
      await source().waitForDisplayed()
      await $('[data-testid="document-menu-button"]').click()
      const modeItem = $('[data-testid="document-menu-toggle-source"]')
      await browser.waitUntil(async () => (await modeItem.getText()).includes('Visual Mode'))
      await browser.keys(Key.Escape)
      await modeItem.waitForDisplayed({ reverse: true })
      await shortcut('f')
      await query().waitForDisplayed()
      await browser.waitUntil(async () => await count().getText() === '2 matches' &&
        await browser.execute(() => {
          const matches = [...document.querySelectorAll('.cm-searchMatch')]
          return matches.length === 2 && matches.every((match) => {
            const color = getComputedStyle(match).backgroundColor
            return color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent'
          })
        }))
    } finally {
      if (await close().isDisplayed()) await close().click()
      if (await source().isDisplayed()) {
        await shortcut('/')
        await source().waitForDisplayed({ reverse: true })
      }
    }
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

  it('stays quiet at rest: placeholder + caret only, no contextual chrome', async () => {
    await replaceMarkdown('main', '')
    await focusEditor('main')

    // Empty-document placeholder hint is the only visible editor chrome.
    const placeholder = await $('.alizarin-placeholder')
    await placeholder.waitForExist({ timeout: 5000 })

    // Focus is represented by the accent caret alone - no focus outline
    // around the writing surface.
    const surface = (await browser.tauri.execute(
      (_tauri: unknown) => {
        const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
        if (!el) return null
        const style = getComputedStyle(el)
        return {
          caretColor: style.caretColor,
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
        }
      },
      withExecuteOptions({ windowLabel: 'main' }),
    )) as { caretColor: string; outlineStyle: string; outlineWidth: string } | null
    assert.ok(surface, 'editor surface must be mounted')
    assert.match(
      surface.caretColor,
      /227,\s*38,\s*54/,
      `caret must be the Alizarin accent, got ${surface.caretColor}`,
    )
    // outline-style is the real "no ring" signal (WKWebView reports a phantom
    // width even for outline-style: none).
    assert.equal(surface.outlineStyle, 'none', 'no editor focus outline')

    // The floating contextual surfaces exist in the DOM but are genuinely
    // invisible at rest (data-show=false -> display:none).
    for (const sel of ['.milkdown-toolbar', '.milkdown-link-edit', '.milkdown-link-preview']) {
      assert.equal(await $(sel).isDisplayed(), false, `${sel} must not be displayed at rest`)
    }

    // Block-handle / slash / persistent `+` chrome must not exist at all.
    for (const sel of [
      '.milkdown-block-handle',
      '[data-milkdown-block-handle]',
      '[data-milkdown-slash-menu]',
      '.milkdown-slash-menu',
    ]) {
      assert.equal((await $$(sel)).length, 0, `${sel} must not exist at rest`)
    }
  })

  it('shows the selection toolbar only for a real text selection', async () => {
    await replaceMarkdown('main', 'selectable words')
    await focusEditor('main')
    const toolbar = await $('.milkdown-toolbar')
    assert.equal(await toolbar.isDisplayed(), false, 'no toolbar for a collapsed caret')

    // A real text selection -> the toolbar becomes visible.
    await browser.keys([Key.Ctrl, 'a'])
    await toolbar.waitForDisplayed({ timeout: 5000 })

    // Collapsing the selection hides it again.
    await collapseSelection('main')
    await toolbar.waitForDisplayed({ timeout: 5000, reverse: true })

    // Re-select -> visible; Escape dismisses it (DESIGN_HANDOFF §10).
    await browser.keys([Key.Ctrl, 'a'])
    await toolbar.waitForDisplayed({ timeout: 5000 })
    await keydown('main', 'Escape', 'Escape', 27)
    await toolbar.waitForDisplayed({ timeout: 5000, reverse: true })
  })

  it('hides the selection toolbar on focus loss', async () => {
    await replaceMarkdown('main', 'selectable words')
    await focusEditor('main')
    await browser.keys([Key.Ctrl, 'a'])
    const toolbar = await $('.milkdown-toolbar')
    await toolbar.waitForDisplayed({ timeout: 5000 })

    // Clicking outside the editor moves focus away -> the toolbar hides with
    // no further state change.
    const toggle = await $('[aria-label="Toggle sidebar"]')
    await toggle.click()
    await toolbar.waitForDisplayed({ timeout: 5000, reverse: true })

    // Refocus the editor so later tests start from a clean focused state.
    await focusEditor('main')
  })

  it('shows the link edit popover only in link context', async () => {
    await replaceMarkdown('main', 'selectable words')
    await focusEditor('main')
    const linkEdit = await $('.milkdown-link-edit')
    const linkPreview = await $('.milkdown-link-preview')
    assert.equal(await linkEdit.isDisplayed(), false, 'no link popover at rest')
    assert.equal(await linkPreview.isDisplayed(), false, 'no link preview at rest')

    // Select text and trigger the toolbar's Link action -> the contextual URL
    // popover appears. The action is driven with a real pointerdown dispatched
    // in-page: WKWebView WebDriver element clicks do not hit the floating
    // toolbar (they fall through to the editor and clear the selection).
    await browser.keys([Key.Ctrl, 'a'])
    const toolbar = await $('.milkdown-toolbar')
    await toolbar.waitForDisplayed({ timeout: 5000 })
    await browser.tauri.execute(
      (_tauri: unknown) => {
        const button = document.querySelector(
          '.milkdown-toolbar .toolbar-item[data-toolbar-item="link"]',
        ) as HTMLElement | null
        button?.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true }),
        )
      },
      withExecuteOptions({ windowLabel: 'main' }),
    )
    await linkEdit.waitForDisplayed({ timeout: 5000 })

    // Confirm the URL -> the link is applied and the popover leaves the
    // surface again; no preview shows outside link context.
    await browser.tauri.execute(
      (_tauri: unknown, url: string) => {
        const input = document.querySelector('.milkdown-link-edit input') as HTMLInputElement | null
        if (!input) return
        input.value = url
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          }),
        )
      },
      withExecuteOptions({ windowLabel: 'main' }),
      'https://example.com/quiet',
    )

    await linkEdit.waitForDisplayed({ timeout: 5000, reverse: true })
    assert.equal(await linkPreview.isDisplayed(), false, 'no link preview outside link context')
    const out = await getMarkdown('main')
    assert.ok(
      out.includes('[selectable words](https://example.com/quiet)'),
      `link must be applied, got: ${out}`,
    )
  })

  it('the blank editor area belongs to the ProseMirror surface (real pointer click)', async () => {
    // A short document leaves the contenteditable (laid out to cover the
    // visible writing area) mostly blank below the content.
    await replaceMarkdown('main', 'short')
    await browser.pause(300)

    // A real WebDriver pointer action (element clicks synthesize no mouse
    // events in WKWebView) at a point in the large white area below the
    // content. This verifies the layout contract structurally: the point lies
    // inside the ProseMirror bounding rect and the real hit target there is
    // the ProseMirror contenteditable itself. Caret placement from synthetic
    // events is intentionally not asserted - real pointer input behavior is
    // confirmed by real-app acceptance.
    const blankPoint = await browser.tauri.execute(
      (_tauri: unknown) => {
        const ed = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
        if (!ed) return null
        const r = ed.getBoundingClientRect()
        const x = Math.round(r.left + 100)
        const y = Math.round(r.bottom - 24)
        const hit = document.elementFromPoint(x, y)
        return {
          x,
          y,
          inRect: x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
          hitIsProseMirror: hit === ed || ed.contains(hit),
        }
      },
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.ok(blankPoint, 'editor surface must be mounted')
    assert.equal(
      blankPoint.inRect,
      true,
      'the clicked point must lie inside the ProseMirror bounding rect',
    )
    assert.equal(
      blankPoint.hitIsProseMirror,
      true,
      'the real hit target must be the ProseMirror contenteditable',
    )
    await browser
      .action('pointer')
      .move({ x: blankPoint.x, y: blankPoint.y })
      .down()
      .up()
      .perform()
    await browser.pause(300)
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
    await browser.tauri.execute((tauri: { core: { invoke: (cmd: string) => Promise<unknown> } }) => {
      return tauri.core.invoke('create_editor_window_for_e2e')
    })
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
