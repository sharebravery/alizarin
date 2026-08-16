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
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

const EDITOR_SEL = '.milkdown [contenteditable]'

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
    writeFileSync(fileA, '# A\n\ncontent a\n', 'utf8')
    writeFileSync(fileB, '# B\n\ncontent b\n', 'utf8')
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
        async () => await $('[data-testid="files-folder-name"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'Files tab must show the opened folder name' },
      )
      assert.equal(
        await $('[data-testid="files-folder-name"]').getText(),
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

      // 4) Dirty edit → click b.md → Dirty Guard → Discard switches.
      const editor = await $(EDITOR_SEL)
      await editor.waitForExist({ timeout: 15000 })
      await typeText('main', 'LOCAL EDIT ')
      await browser.waitUntil(
        async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'editing must mark the document dirty' },
      )
      await $('[data-testid="file-row"][data-entry-id="b.md"]').click()
      const discard = await $('[data-testid="dirty-guard-discard"]')
      await discard.waitForExist({
        timeout: 10000,
        timeoutMsg: 'dirty folder switch must show the Dirty Guard',
      })
      await discard.click()
      await browser.waitUntil(
        async () => (await $('[data-testid="titlebar-doc-name"]').getText()) === 'b.md',
        { timeout: 15000, timeoutMsg: 'Discard must switch to b.md through the lifecycle' },
      )
      await browser.waitUntil(
        async () => await $('[data-testid="file-row"][data-entry-id="b.md"][aria-current="true"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'b.md must become the active file row after Discard' },
      )

      // 5) Dirty edit again → click a.md → Cancel keeps b.md and its edits.
      await typeText('main', 'MORE EDITS ')
      await browser.waitUntil(
        async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'second edit must mark the document dirty' },
      )
      await $('[data-testid="file-row"][data-entry-id="a.md"]').click()
      const cancel = await $('[data-testid="dirty-guard-cancel"]')
      await cancel.waitForExist({
        timeout: 10000,
        timeoutMsg: 'dirty folder switch must show the Dirty Guard again',
      })
      await cancel.click()
      await cancel.waitForExist({ timeout: 10000, reverse: true })
      assert.equal(
        await $('[data-testid="titlebar-doc-name"]').getText(),
        'b.md',
        'Cancel must keep the current document',
      )
      assert.equal(
        await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
        true,
        'Cancel must keep the document dirty',
      )
      assert.equal(
        await $('[data-testid="file-row"][data-entry-id="a.md"][aria-current="true"]').isExisting(),
        false,
        'a.md must not become active after Cancel',
      )
      assert.equal(
        await $('[data-testid="file-row"][data-entry-id="b.md"][aria-current="true"]').isExisting(),
        true,
        'b.md must stay the active row after Cancel',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
