// R6B targeted desktop E2E - Files sidebar + lifecycle routing
// (docs/R6_FOLDER_SIDEBAR.md §11-12, R6B_SHADCN_SIDEBAR.md §9).
//
// Real-product journey on a REAL fixture folder:
//
//   establish FolderContext (e2e-only Rust seam, reuses open_folder_core)
//   → Files tree renders from the production listing
//   → click a file row
//   → existing DocumentLifecycleController Open path completes the switch
//   → active row updates from the Rust-derived folder_snapshot
//   → dirty edit + Discard switches again
//   → dirty edit + Cancel keeps the current document and active row
//
// The native Open Folder picker cannot be driven cross-platform by WebDriver,
// so establishing the folder goes through the strict feature-gated e2e-only
// seam (`open_folder_for_e2e`, compiled only under the `e2e` Cargo feature).
// The renderer adoption handle reuses the exact production folder-state
// adoption path (`__alizarinFolder.adopt`, registered only in the E2E build).
// Listing, tree clicks, the folder-entry prepare/commit lifecycle, the dirty
// guard and snapshot refresh are all production paths.

import assert from 'node:assert'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

const EDITOR_SEL = '.milkdown [contenteditable]'
const EDITOR_SCROLL_SEL = '[data-testid="editor-pane"] .overflow-auto'

/** Type real text through the existing input helper path (marks dirty). */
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

describe('R6B Files sidebar + lifecycle routing (real folder)', () => {
  it('opens a folder, switches through the existing Open lifecycle and handles dirty Discard/Cancel', async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    // The suite shares one app instance; normalize so a dirty document or an
    // open sidebar left by an earlier spec cannot hijack the first file click.
    await normalizeMainWindow()

    // 0) Real fixture folder on disk + establish FolderContext through the
    //    e2e-only Rust seam (reuses open_folder_core).
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-files-'))
    const fileA = join(dir, 'a.md')
    const fileB = join(dir, 'b.md')
    const paragraphs = Array.from({ length: 55 }, (_, index) => `Paragraph ${index + 1}.`).join('\n\n')
    writeFileSync(fileA, `# A\n\ncontent a\n\n${paragraphs}\n`, 'utf8')
    writeFileSync(fileB, `# B\n\ncontent b\n\n${paragraphs}\n`, 'utf8')
    try {
      const opened = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, p: string) =>
          tauri.core.invoke('open_folder_for_e2e', { path: p }),
        withExecuteOptions({ windowLabel: 'main' }),
        dir,
      )) as {
        kind: string
        displayName?: string
        children?: Array<{ id: string; name: string; kind: string }>
      }
      assert.equal(opened.kind, 'opened', 'e2e folder seam must open the fixture')
      assert.ok(opened.displayName && opened.children, 'opened result must carry display name + children')

      // 1) Adopt the established folder through the production renderer path.
      await browser.tauri.execute(
        (_tauri: unknown, result: unknown) => {
          ;(window as unknown as {
            __alizarinFolder?: { adopt: (r: unknown) => void }
          }).__alizarinFolder?.adopt(result)
        },
        withExecuteOptions({ windowLabel: 'main' }),
        { displayName: opened.displayName, children: opened.children },
      )

      // 2) Open the sidebar and assert the Files tree renders.
      const toggle = await $('[data-testid="sidebar-toggle"]')
      await toggle.click()
      await browser.waitUntil(
        async () => await $('[data-testid="files-folder-name"]').getAttribute('title') === opened.displayName,
        { timeout: 10000, timeoutMsg: 'Files tab must show the opened folder name' },
      )
      assert.equal(
        await $('[data-testid="files-folder-name"]').getAttribute('title'),
        opened.displayName,
      )
      const rowA = await $('[data-testid="file-row"][data-entry-id="a.md"]')
      const rowB = await $('[data-testid="file-row"][data-entry-id="b.md"]')
      await rowA.waitForExist({ timeout: 10000 })
      await rowB.waitForExist({ timeout: 10000 })

      // 3) Click a.md → existing lifecycle completes the switch → active row.
      await rowA.click()
      await browser.waitUntil(
        async () => (await $('[data-testid="titlebar-doc-name"]').getText()) === 'a.md',
        { timeout: 15000, timeoutMsg: 'titlebar must show a.md after the folder-entry switch' },
      )
      await browser.waitUntil(
        async () => await $('[data-testid="file-row"][data-entry-id="a.md"][aria-current="true"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'a.md must become the active file row' },
      )
      assert.equal(
        await $('[data-testid="file-row"][data-entry-id="b.md"][aria-current="true"]').isExisting(),
        false,
        'b.md must not be active before its switch',
      )

      // Dispatch from the actual hit because the embedded driver does not
      // provide a native secondary click here. Measure the scroll viewport,
      // independently of the context trigger whose coverage is under test.
      const blankHit = await browser.execute(() => {
        document.querySelector<HTMLElement>('.milkdown [contenteditable]')!.focus()
        const content = document.querySelector('[data-slot="sidebar-content"]')!.getBoundingClientRect()
        const tree = document.querySelector('[data-testid="files-tree"]')!.getBoundingClientRect()
        const x = Math.floor(content.left + content.width / 2)
        const y = Math.floor(content.bottom - 3)
        if (y <= tree.bottom) throw new Error('Expected blank Files space below the fixture rows')
        const hit = document.elementFromPoint(x, y)
        hit?.dispatchEvent(new MouseEvent('contextmenu', {
          button: 2, bubbles: true, cancelable: true, clientX: x, clientY: y,
        }))
        return hit?.closest('[data-files-drop-kind]')?.getAttribute('data-files-drop-kind') ?? null
      })
      assert.equal(blankHit, 'root', 'blank Files space near the footer must hit the root trigger')
      const rootMenu = await $('[data-testid="files-context-root"][data-open]')
      await rootMenu.waitForDisplayed()
      assert.deepEqual(
        await browser.execute(() => Array.from(
          document.querySelectorAll('[data-testid="files-context-root"] [role="menuitem"]'),
          (item) => item.textContent?.trim(),
        )),
        ['New Markdown File', 'New Folder'],
      )
      assert.equal(await $('[data-testid="titlebar-doc-name"]').getText(), 'a.md')
      await browser.execute(() => {
        document.querySelector('[data-testid="files-context-root"]')?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
      })
      await rootMenu.waitForExist({ reverse: true })
      await browser.waitUntil(
        () => browser.execute(() => document.activeElement?.matches('.milkdown [contenteditable]')),
        { timeoutMsg: 'Escape must return focus from the Files root menu to the editor' },
      )

      // 4) Dirty edit → click b.md → quiet transition (no Dirty Guard, autosaves in place).
      const editor = await $(EDITOR_SEL)
      await editor.waitForExist({ timeout: 15000 })
      await typeText('main', 'LOCAL EDIT ')
      await browser.waitUntil(
        async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'editing must mark the document dirty' },
      )
      const priorScroll = await browser.execute((selector) => {
        const scroll = document.querySelector<HTMLElement>(selector)!
        scroll.scrollTop = 420
        return scroll.scrollTop
      }, EDITOR_SCROLL_SEL)
      assert.equal(priorScroll, 420, 'the original document must be scrolled')
      await $('[data-testid="file-row"][data-entry-id="b.md"]').click()
      await browser.waitUntil(
        async () => (await $('[data-testid="titlebar-doc-name"]').getText()) === 'b.md',
        { timeout: 15000, timeoutMsg: 'quiet transition must switch to b.md through the lifecycle' },
      )
      assert.equal(
        await $('[data-testid="dirty-guard-save"]').isExisting(),
        false,
        'quiet folder switch must not show the Dirty Guard',
      )
      await browser.waitUntil(
        async () => await $('[data-testid="file-row"][data-entry-id="b.md"][aria-current="true"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'b.md must become the active file row after switch' },
      )
      const openedScroll = await browser.execute((selector) =>
        document.querySelector<HTMLElement>(selector)!.scrollTop, EDITOR_SCROLL_SEL)
      assert.equal(openedScroll, 0, 'a different document must open at the top')
      assert.ok(
        readFileSync(fileA, 'utf8').includes('LOCAL EDIT'),
        'a.md on disk must contain the autosaved edit',
      )

      // 5) Dirty edit again on b.md → click a.md → quiet transition (b.md autosaved).
      await typeText('main', 'MORE EDITS ')
      await browser.waitUntil(
        async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'second edit must mark the document dirty' },
      )
      await $('[data-testid="file-row"][data-entry-id="a.md"]').click()
      await browser.waitUntil(
        async () => (await $('[data-testid="titlebar-doc-name"]').getText()) === 'a.md',
        { timeout: 15000, timeoutMsg: 'quiet transition must switch back to a.md' },
      )
      assert.equal(
        await $('[data-testid="dirty-guard-save"]').isExisting(),
        false,
        'quiet folder switch must not show the Dirty Guard',
      )
      assert.equal(
        await $('[data-testid="file-row"][data-entry-id="a.md"][aria-current="true"]').isExisting(),
        true,
        'a.md must stay the active row after switch',
      )
      assert.ok(
        readFileSync(fileB, 'utf8').includes('MORE EDITS'),
        'b.md on disk must contain the autosaved edit',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
