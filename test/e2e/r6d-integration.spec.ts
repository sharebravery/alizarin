// R6D targeted desktop E2E - R6 integration journey over the remaining
// boundaries not covered by the R6B/R6C specs (docs/R6D_ACCEPTANCE.md §3-4).
//
// Real-product journey on a REAL fixture folder tree:
//
//   open folder A → expand nested folder → unsupported file never becomes a
//   row → open a.md → edit → Save → switch to b.markdown without Dirty Guard
//   → Files ↔ Outline keeps Files tree state and Outline reflects the current
//   document → a listed file disappears on disk → compact folder error, the
//   current document is untouched → Change Folder leaves the active document
//   untouched → second window gets its own independent FolderContext →
//   selecting a file already owned by the first window focuses the owner and
//   creates no second writer → changing/closing one window never mutates the
//   other's folder/document state.

import assert from 'node:assert'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

type FolderOpenResult = {
  kind: string
  displayName?: string
  children?: Array<{ id: string; name: string; kind: string }>
}

async function typeText(label: string, text: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) => {
      const el = document.querySelector(
        '.milkdown [contenteditable]',
      ) as HTMLElement | null
      if (!el) return
      el.focus()
      document.execCommand('insertText', false, md)
    },
    withExecuteOptions({ windowLabel: label }),
    text,
  )
}

async function pressCmd(label: string, key: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, k: string) => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: k,
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    },
    withExecuteOptions({ windowLabel: label }),
    key,
  )
}

async function openFolderForE2e(
  label: string,
  path: string,
): Promise<FolderOpenResult> {
  return (await browser.tauri.execute(
    (
      tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } },
      p: string,
    ) => tauri.core.invoke('open_folder_for_e2e', { path: p }),
    withExecuteOptions({ windowLabel: label }),
    path,
  )) as FolderOpenResult
}

async function adoptFolder(label: string, result: unknown): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, r: unknown) => {
      ;(window as unknown as {
        __alizarinFolder?: { adopt: (r: unknown) => void }
      }).__alizarinFolder?.adopt(r)
    },
    withExecuteOptions({ windowLabel: label }),
    result,
  )
}

async function docName(label: string): Promise<string> {
  return browser.tauri.execute(
    () =>
      document.querySelector('[data-testid="titlebar-doc-name"]')?.textContent?.trim() ??
      '',
    withExecuteOptions({ windowLabel: label }),
  )
}

async function folderName(label: string): Promise<string> {
  return browser.tauri.execute(
    () =>
      document.querySelector('[data-testid="files-folder-name"]')?.textContent?.trim() ??
      '',
    withExecuteOptions({ windowLabel: label }),
  )
}

async function focusedIn(label: string): Promise<boolean> {
  return browser.tauri.execute(
    () => document.hasFocus(),
    withExecuteOptions({ windowLabel: label }),
  )
}

async function activeRowIn(label: string, entryId: string): Promise<boolean> {
  return browser.tauri.execute(
    (_tauri: unknown, id: string) =>
      document.querySelector(
        `[data-testid="file-row"][data-entry-id="${id}"][aria-current="true"]`,
      ) !== null,
    withExecuteOptions({ windowLabel: label }),
    entryId,
  )
}

describe('R6D integration journey (real folder tree + two windows)', () => {
  it('keeps the document safe across folder changes, saves, vanished entries and owner focus', async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    await normalizeMainWindow()

    const root = mkdtempSync(join(tmpdir(), 'alizarin-r6d-'))
    const dirA = join(root, 'docs-a')
    const dirB = join(root, 'docs-b')
    const dirC = join(root, 'docs-c')
    mkdirSync(join(dirA, 'nested'), { recursive: true })
    mkdirSync(dirB, { recursive: true })
    mkdirSync(dirC, { recursive: true })
    writeFileSync(join(dirA, 'a.md'), '# Alpha\n\nbody alpha\n\n## Alpha Two\n', 'utf8')
    const longBody = Array.from(
      { length: 24 },
      (_, i) => `Body paragraph ${i}. `.repeat(5).trim(),
    )
    writeFileSync(
      join(dirA, 'b.markdown'),
      ['# Beta', '', ...longBody, '### Beta Deep', '', ...longBody].join('\n'),
      'utf8',
    )
    writeFileSync(join(dirA, 'c.md'), '# Cee\n', 'utf8')
    writeFileSync(join(dirA, 'nested', 'nested.md'), '# Nested\n', 'utf8')
    writeFileSync(join(dirA, 'notes.txt'), 'not markdown', 'utf8')
    writeFileSync(join(dirB, 'other.md'), '# Other\n', 'utf8')
    writeFileSync(join(dirC, 'third.md'), '# Third\n', 'utf8')

    try {
      // ── Window 1: open folder A, expand nested, open a.md ──────────────
      const openedA = await openFolderForE2e('main', dirA)
      assert.equal(openedA.kind, 'opened')
      assert.ok(openedA.displayName && openedA.children)
      await adoptFolder('main', {
        displayName: openedA.displayName,
        children: openedA.children,
      })

      await $('[data-testid="sidebar-toggle"]').click()
      await $('[data-testid="files-folder-name"]').waitForExist({
        timeout: 10000,
      })
      assert.equal(await folderName('main'), openedA.displayName)

      // Unsupported files never become selectable document rows.
      assert.equal(
        await $('[data-testid="file-row"][data-entry-id="notes.txt"]').isExisting(),
        false,
        'unsupported files must not appear as document rows',
      )

      // Expand the nested folder through real disclosure clicks.
      await $('[data-testid="folder-row"][data-entry-id="nested"]').click()
      await $('[data-testid="file-row"][data-entry-id="nested/nested.md"]').waitForExist({
        timeout: 10000,
      })

      // Open a.md through the existing lifecycle; the active row follows.
      await $('[data-testid="file-row"][data-entry-id="a.md"]').click()
      await browser.waitUntil(
        async () => (await docName('main')) === 'a.md',
        { timeout: 15000, timeoutMsg: 'a.md must open through the lifecycle' },
      )
      assert.equal(await activeRowIn('main', 'a.md'), true)

      // ── Edit → Save → switch without Dirty Guard ────────────────────────
      await typeText('main', 'R6D EDIT ')
      await browser.waitUntil(
        async () =>
          await browser.tauri.execute(
            () =>
              document.querySelector('[data-testid="titlebar-dirty-dot"]') !== null,
            withExecuteOptions({ windowLabel: 'main' }),
          ),
        { timeout: 10000, timeoutMsg: 'editing must mark the document dirty' },
      )
      await pressCmd('main', 's')
      await browser.waitUntil(
        async () =>
          !(await browser.tauri.execute(
            () =>
              document.querySelector('[data-testid="titlebar-dirty-dot"]') !== null,
            withExecuteOptions({ windowLabel: 'main' }),
          )),
        { timeout: 15000, timeoutMsg: 'Save must clear the dirty state' },
      )
      await $('[data-testid="file-row"][data-entry-id="b.markdown"]').click()
      await browser.waitUntil(
        async () => (await docName('main')) === 'b.markdown',
        { timeout: 15000, timeoutMsg: 'clean Save must switch without a guard' },
      )
      assert.equal(
        await $('[data-testid="dirty-guard-save"]').isExisting(),
        false,
        'no Dirty Guard after a successful Save',
      )
      assert.equal(await activeRowIn('main', 'a.md'), false)
      assert.equal(await activeRowIn('main', 'b.markdown'), true)

      // ── Files ↔ Outline: Files tree state survives; Outline follows doc ─
      await $('[data-testid="sidebar-tab-outline"]').click()
      await $('[data-testid="outline-row"]').waitForExist({ timeout: 10000 })
      const outlineInfo = await browser.tauri.execute(
        () =>
          [...document.querySelectorAll('[data-testid="outline-row"]')].map(
            (row) => ({
              text: (row.textContent ?? '').trim(),
              level: row.getAttribute('data-level'),
            }),
          ),
        withExecuteOptions({ windowLabel: 'main' }),
      )
      assert.deepEqual(
        outlineInfo.map((row) => row.text),
        ['Beta', 'Beta Deep'],
        'Outline must reflect the current document (b.markdown)',
      )
      assert.deepEqual(
        outlineInfo.map((row) => row.level),
        ['1', '3'],
        'Outline must carry the current document heading levels',
      )

      await $('[data-testid="sidebar-tab-files"]').click()
      assert.equal(
        await folderName('main'),
        openedA.displayName,
        'Files tree folder must survive the Outline round-trip',
      )
      assert.equal(
        await $('[data-testid="file-row"][data-entry-id="nested/nested.md"]').isExisting(),
        true,
        'expanded nested tree state must survive the Outline round-trip',
      )
      assert.equal(await activeRowIn('main', 'b.markdown'), true)

      // ── Vanished listed entry: compact error, document untouched ────────
      unlinkSync(join(dirA, 'c.md'))
      await $('[data-testid="file-row"][data-entry-id="c.md"]').click()
      await $('[data-testid="files-error"]').waitForExist({ timeout: 10000 })
      assert.equal(
        await $('[data-testid="recovery-banner"]').isExisting(),
        false,
        'a vanished folder entry must never enter recovery-error',
      )
      assert.equal(
        await docName('main'),
        'b.markdown',
        'a vanished entry must not change the current document',
      )

      // ── Change Folder: current document and dirty state untouched ───────
      const openedB = await openFolderForE2e('main', dirB)
      await adoptFolder('main', {
        displayName: openedB.displayName,
        children: openedB.children,
      })
      await browser.waitUntil(
        async () => (await folderName('main')) === openedB.displayName,
        { timeout: 10000, timeoutMsg: 'Files tab must show the new folder' },
      )
      assert.equal(
        await docName('main'),
        'b.markdown',
        'changing folder must not change the active document',
      )
      assert.equal(
        await activeRowIn('main', 'b.markdown'),
        false,
        'an active document outside the new root must not be highlighted',
      )

      // ── Window 2: independent FolderContext + already-open owner focus ──
      await browser.tauri.execute((tauri: { core: { invoke: (cmd: string) => Promise<unknown> } }) => {
        return tauri.core.invoke('create_editor_window_for_e2e')
      })
      await browser.waitUntil(
        async () =>
          (await browser.tauri.listWindows()).some((w) => w.startsWith('editor-')),
        { timeout: 15000, timeoutMsg: 'second window must appear' },
      )
      const second = (await browser.tauri.listWindows()).find(
        (w) => w.startsWith('editor-'),
      ) as string

      await browser.tauri.switchWindow(second)
      // The new window reuses the approved product default geometry; wait for
      // its webview shell instead of racing a fresh-window resize.
      await $('[data-testid="alizarin-shell"]').waitForExist({
        timeout: 15000,
      })
      const opened2 = await openFolderForE2e(second, dirA)
      await adoptFolder(second, {
        displayName: opened2.displayName,
        children: opened2.children,
      })
      await $('[data-testid="sidebar-toggle"]').click()
      await $('[data-testid="files-folder-name"]').waitForExist({
        timeout: 10000,
      })
      assert.equal(await folderName(second), opened2.displayName)
      assert.equal(
        await folderName('main'),
        openedB.displayName,
        'window 2 folder state must not leak into window 1',
      )

      // Selecting a file owned by window 1: owner gets focus, no second writer.
      await $('[data-testid="file-row"][data-entry-id="b.markdown"]').click()
      let ownerFocused = false
      let focusState = ''
      for (let attempt = 0; attempt < 20; attempt += 1) {
        ownerFocused = await focusedIn('main')
        if (ownerFocused) {
          break
        }
        focusState = JSON.stringify({
          mainDoc: await docName('main'),
          secondDoc: await docName(second),
          mainActive: await activeRowIn('main', 'b.markdown'),
          secondActive: await activeRowIn(second, 'b.markdown'),
          mainFocus: await focusedIn('main'),
          secondFocus: await focusedIn(second),
        })
        await browser.pause(500)
      }
      assert.ok(
        ownerFocused,
        `already-open must focus the owner window; state=${focusState}`,
      )
      assert.equal(
        await docName(second),
        'Untitled',
        'already-open must not switch the second window document',
      )
      assert.equal(
        await activeRowIn(second, 'b.markdown'),
        false,
        'already-open must not highlight a second writer row',
      )

      // Window 2 changes its own folder; window 1 state stays untouched.
      const openedC = await openFolderForE2e(second, dirC)
      await adoptFolder(second, {
        displayName: openedC.displayName,
        children: openedC.children,
      })
      await browser.waitUntil(
        async () => (await folderName(second)) === openedC.displayName,
        { timeout: 10000, timeoutMsg: 'window 2 must show its own new folder' },
      )
      assert.equal(
        await folderName('main'),
        openedB.displayName,
        'window 2 folder change must not mutate window 1',
      )
      assert.equal(
        await docName('main'),
        'b.markdown',
        'window 1 document must stay intact',
      )

      // Closing window 2 leaves window 1 folder/document state intact.
      await browser.closeWindow()
      await browser.tauri.switchWindow('main')
      assert.equal(
        await folderName('main'),
        openedB.displayName,
        'closing window 2 must not mutate window 1 folder',
      )
      assert.equal(
        await docName('main'),
        'b.markdown',
        'closing window 2 must not mutate window 1 document',
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
