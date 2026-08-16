// R6C targeted desktop E2E - Outline (docs/R6C_OUTLINE.md §8, §9).
//
// Real-product journey on the production editor:
//
//   programmatic whole-document replacement with multiple headings
//   → open the sidebar → Outline tab
//   → heading rows appear in document order
//   → click a lower heading row
//   → the editor scrolls that heading into view
//   → the editor/caret owns focus again (not the sidebar button)
//
// Document content is loaded through the production `DocumentPort`
// `replaceMarkdown()` path (the same path New/Open/rollback use), and the
// Outline is derived from the live ProseMirror document - the E2E asserts the
// real DOM/scroll/focus result, not a test-only parser.

import assert from 'node:assert'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

function fillParagraph(n: number): string {
  return `Body paragraph ${n}. `.repeat(6).trim()
}

/** A long real document: three headings with enough body text to scroll. */
function multiHeadingDocument(): string {
  const body = Array.from({ length: 18 }, (_, i) => fillParagraph(i))
  const body2 = Array.from({ length: 18 }, (_, i) => fillParagraph(100 + i))
  const body3 = Array.from({ length: 18 }, (_, i) => fillParagraph(200 + i))
  return [
    '# Alpha',
    '',
    ...body,
    '## Beta',
    '',
    ...body2,
    '### Gamma',
    '',
    ...body3,
  ].join('\n')
}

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

describe('R6C Outline navigation (real editor document)', () => {
  it('shows headings in order and scrolls/focuses the editor on row click', async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    // Suite shares one app instance: start from a clean collapsed baseline so
    // leftover dialogs/dirty state from earlier specs cannot swallow the
    // outline row click.
    await normalizeMainWindow()

    // 1) Load a real multi-heading document through the production port.
    await replaceMarkdown('main', multiHeadingDocument())

    // 2) Open the sidebar and switch to the Outline tab.
    const toggle = await $('[data-testid="sidebar-toggle"]')
    await toggle.click()
    const outlineTab = await $('[data-testid="sidebar-tab-outline"]')
    await outlineTab.waitForExist({ timeout: 10000 })
    await outlineTab.click()
    await browser.waitUntil(
      async () => await $('[data-testid="outline-row"]').isExisting(),
      { timeout: 10000, timeoutMsg: 'Outline rows must appear after tab switch' },
    )

    // 3) Rows appear in document order with the right heading levels.
    const rows = await $$('[data-testid="outline-row"]')
    assert.equal(rows.length, 3)
    const rowInfo = await browser.tauri.execute(
      (_tauri: unknown) =>
        [...document.querySelectorAll('[data-testid="outline-row"]')].map(
          (row) => ({
            text: (row.textContent ?? '').trim(),
            level: row.getAttribute('data-level'),
          }),
        ),
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.deepEqual(
      rowInfo.map((row) => row.text),
      ['Alpha', 'Beta', 'Gamma'],
      'outline rows must appear in document order',
    )
    assert.deepEqual(
      rowInfo.map((row) => row.level),
      ['1', '2', '3'],
      'outline rows must carry the correct H1-H6 levels',
    )

    // 4) Start the editor scrolled at the top so the navigation scroll is
    //    observable, then click the lowest heading row.
    await browser.tauri.execute(
      (_tauri: unknown) => {
        const scroller = document.querySelector('.alizarin-editor')?.parentElement
        if (scroller) {
          scroller.scrollTop = 0
        }
      },
      withExecuteOptions({ windowLabel: 'main' }),
    )
    // A real pointer action (like the editor blank-area click): WKWebView's
    // synthesized element clicks restore focus to the clicked button AFTER the
    // click event, which would mask the product's navigate-to-editor focus.
    const gammaPoint = await browser.tauri.execute(
      (_tauri: unknown) => {
        const row = document.querySelector(
          '[data-testid="outline-row"][data-level="3"]',
        )
        if (!row) return null
        const rect = row.getBoundingClientRect()
        return {
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
        }
      },
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.ok(gammaPoint, 'Gamma outline row must be mounted for the click')
    await browser
      .action('pointer')
      .move({ x: gammaPoint.x, y: gammaPoint.y })
      .down()
      .up()
      .perform()

    // 5) The editor scrolls the Gamma heading into view.
    await browser.waitUntil(
      async () => {
        const info = await browser.tauri.execute(
          (_tauri: unknown) => {
            const pane = document.querySelector('[data-testid="editor-pane"]')
            const scroller = document.querySelector('.alizarin-editor')?.parentElement
            const heading = [...document.querySelectorAll('.milkdown h3')].find(
              (h) => h.textContent?.trim() === 'Gamma',
            )
            if (!pane || !scroller || !heading) return null
            const paneRect = pane.getBoundingClientRect()
            const headingRect = heading.getBoundingClientRect()
            return {
              scrollTop: scroller.scrollTop,
              headingTop: headingRect.top,
              paneTop: paneRect.top,
              paneBottom: paneRect.bottom,
            }
          },
          withExecuteOptions({ windowLabel: 'main' }),
        )
        if (!info) return false
        return (
          info.scrollTop > 0 &&
          info.headingTop >= info.paneTop - 2 &&
          info.headingTop <= info.paneBottom - 2
        )
      },
      {
        timeout: 10000,
        timeoutMsg: 'editor must scroll the clicked heading into view',
      },
    )

    // 6) The editor/caret owns focus and the caret sits inside Gamma.
    const focusState = await browser.tauri.execute(
      (_tauri: unknown) => {
        const surface = document.querySelector(
          '.milkdown [contenteditable]',
        ) as HTMLElement | null
        const selection = window.getSelection()
        const anchor = selection?.anchorNode
        let caretInGamma = false
        if (anchor) {
          const element =
            anchor.nodeType === Node.TEXT_NODE ? anchor.parentElement : anchor
          const heading = (element as HTMLElement | null)?.closest('h3')
          caretInGamma = heading?.textContent?.trim() === 'Gamma'
        }
        return {
          activeIsSurface: document.activeElement === surface,
          caretInGamma,
        }
      },
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.equal(
      focusState.activeIsSurface,
      true,
      'the editor surface must own focus after outline navigation',
    )
    assert.equal(
      focusState.caretInGamma,
      true,
      'the caret must sit inside the clicked heading',
    )
  })
})
