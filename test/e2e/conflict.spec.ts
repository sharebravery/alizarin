// Desktop E2E for refreshing open files on focus and detecting conflicts on Save
// (docs/R5_CONFLICT_HARDENING.md §5.3).
//
// Real-product conflict surface on a REAL file:
//
//   open a real Markdown file
//   → edit locally (dirty)
//   → external process replaces the file bytes
//   → normal Save
//   → conflict dialog + titlebar warning appear
//   → disk still holds the external bytes (Alizarin never overwrote them)
//   → Keep Editing dismisses
//   → a fresh Save still conflicts and the dialog is actionable again
//
// The native Open dialog cannot be driven cross-platform by WebDriver, so
// opening the fixture goes through the e2e-only Rust dialog-bypass seam
// (`open_file_for_e2e`, compiled only under the `e2e` Cargo feature). The
// spec then drives the REAL `commit_open` command and adopts the committed
// identity through the e2e-only renderer handle, which calls the lifecycle
// controller's existing public method. Normal Save, the conflict decision,
// the conflict dialog, Keep Editing and the titlebar warning are all the
// production paths - no seam reaches them.

import assert from 'node:assert'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

const EDITOR_SEL = '.milkdown [contenteditable]'

async function pressCmdS(): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown) => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 's',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    },
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

/** Replace the editor Markdown through the real DocumentPort (no user-edit). */
async function replaceMarkdown(markdown: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) => {
      const port = (
        window as unknown as {
          __alizarinEditor?: {
            getDocumentPort: () => {
              replaceMarkdown: (m: string) => unknown
            } | null
          }
        }
      ).__alizarinEditor?.getDocumentPort()
      if (!port) {
        throw new Error('editor port unavailable')
      }
      port.replaceMarkdown(md)
    },
    withExecuteOptions({ windowLabel: 'main' }),
    markdown,
  )
}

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

async function openFixture(file: string, name: string): Promise<void> {
  const opened = (await browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, p: string) =>
      tauri.core.invoke('open_file_for_e2e', { path: p }),
    withExecuteOptions({ windowLabel: 'main' }),
    file,
  )) as { kind: string; opId?: string; markdown?: string; displayPath?: string }
  assert.equal(opened.kind, 'prepared', 'e2e open must prepare the fixture')
  assert.ok(opened.opId && opened.markdown !== undefined, 'prepared result must carry opId + markdown')

  // Real renderer half of Open: place the prepared content, commit the
  // real command, then adopt the committed identity through the
  // controller's existing public method (e2e-only handle).
  await replaceMarkdown(opened.markdown as string)
  const committed = (await browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, opId: string) =>
      tauri.core.invoke('commit_open', { opId }),
    withExecuteOptions({ windowLabel: 'main' }),
    opened.opId as string,
  )) as { kind: string; sessionId?: string; displayPath?: string }
  assert.equal(committed.kind, 'committed', 'commit must succeed')
  await browser.tauri.execute(
    (tauri: unknown, sessionId: string | null, displayPath: string | null) => {
      ;(window as unknown as {
        __alizarinLifecycle?: {
          applyCommittedFileIdentity: (
            sid: string | null,
            path: string | null,
          ) => void
        }
      }).__alizarinLifecycle?.applyCommittedFileIdentity(sessionId, displayPath)
    },
    withExecuteOptions({ windowLabel: 'main' }),
    committed.sessionId as string,
    committed.displayPath as string,
  )

  const docName = await $('[data-testid="titlebar-doc-name"]')
  await browser.waitUntil(
    async () => (await docName.getText()) === name,
    { timeout: 10000, timeoutMsg: 'titlebar must show the opened file name' },
  )
}

function replaceOnDisk(file: string, markdown: string): void {
  const replacement = file + '.replacement'
  writeFileSync(replacement, markdown, 'utf8')
  renameSync(replacement, file)
}

async function dispatchWindowFocus(): Promise<void> {
  await browser.execute(() => {
    window.dispatchEvent(new FocusEvent('focus'))
  })
}

describe('Active-document refresh and external-change conflicts (real files)', () => {
  beforeEach(async () => {
    await browser.tauri.switchWindow('main')
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
  })

  it('reloads a clean document after an external replacement and saves against the refreshed baseline', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-external-refresh-'))
    const file = join(dir, 'refresh.md')
    const original = '# Opened\n\nORIGINAL DISK CONTENT\n'
    const external = '# Opened\n\nEXTERNAL CLEAN REPLACEMENT\n'
    writeFileSync(file, original, 'utf8')

    try {
      await openFixture(file, 'refresh.md')
      const editor = await $(EDITOR_SEL)
      assert.match(await editor.getText(), /ORIGINAL DISK CONTENT/)

      replaceOnDisk(file, external)
      await dispatchWindowFocus()
      await browser.waitUntil(
        async () => (await editor.getText()).includes('EXTERNAL CLEAN REPLACEMENT')
          && (await editor.getAttribute('contenteditable')) === 'true',
        { timeoutMsg: 'a clean editor must display the new disk text and remain editable' },
      )
      assert.doesNotMatch(await editor.getText(), /ORIGINAL DISK CONTENT/)
      assert.equal(await $('[data-testid="titlebar-dirty-dot"]').isExisting(), false)

      await typeText('main', 'EDIT AFTER REFRESH ')
      await pressCmdS()
      await browser.waitUntil(() => {
        const disk = readFileSync(file, 'utf8')
        return disk.includes('EXTERNAL CLEAN REPLACEMENT') && disk.includes('EDIT AFTER REFRESH')
      }, { timeoutMsg: 'Save must preserve the refreshed text and write the local edit' })
      assert.equal(await $('[data-testid="titlebar-warning"]').isExisting(), false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('normal Save conflicts, never overwrites disk, and stays re-triggerable after Keep Editing', async () => {
    // 0) Real fixture on disk + open it through the e2e dialog-bypass seam.
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-conflict-'))
    const file = join(dir, 'conflict.md')
    const ORIGINAL = '# opened\n\noriginal disk content\n'
    const EXTERNAL = '# opened\n\nEXTERNAL REPLACEMENT\n'
    writeFileSync(file, ORIGINAL, 'utf8')

    try {
      await openFixture(file, 'conflict.md')

      // 2) Real local edit → dirty.
      const editor = await $(EDITOR_SEL)
      await editor.waitForExist({ timeout: 15000 })
      await typeText('main', 'LOCAL EDIT ')

      // 3) Replace the file on disk while the local edit is pending.
      replaceOnDisk(file, EXTERNAL)
      await dispatchWindowFocus()
      const warning = await $('[data-testid="titlebar-warning"]')
      await warning.waitForExist({
        timeoutMsg: 'focus must surface a warning for an externally changed dirty document',
      })
      assert.match(await editor.getText(), /LOCAL EDIT/)
      assert.doesNotMatch(await editor.getText(), /EXTERNAL REPLACEMENT/)
      assert.equal(readFileSync(file, 'utf8'), EXTERNAL)

      // 4) Normal Save (Cmd/Ctrl+S) → conflict dialog + warning.
      await pressCmdS()
      const keepEditing = await $('[data-testid="lifecycle-error-keep-editing"]')
      await keepEditing.waitForExist({
        timeout: 10000,
        timeoutMsg: 'Save must surface the conflict dialog',
      })
      assert.ok(
        await $('[data-testid="lifecycle-error-save-as"]').isExisting(),
        'conflict dialog must offer Save As… and no force overwrite',
      )
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'Alizarin must never overwrite the externally changed file',
      )

      // 5) Keep Editing dismisses; the compact warning stays actionable.
      await keepEditing.click()
      await keepEditing.waitForExist({ timeout: 10000, reverse: true })
      await browser.waitUntil(
        async () => await $('[data-testid="titlebar-warning"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'conflict must leave the titlebar warning actionable' },
      )
      assert.equal(readFileSync(file, 'utf8'), EXTERNAL)

      // 6) A fresh Save still conflicts and can be handled again.
      await pressCmdS()
      const keepEditingAgain = await $('[data-testid="lifecycle-error-keep-editing"]')
      await keepEditingAgain.waitForExist({
        timeout: 10000,
        timeoutMsg: 'a repeated Save must still surface the conflict dialog',
      })
      assert.equal(
        readFileSync(file, 'utf8'),
        EXTERNAL,
        'the repeated conflict must still never overwrite disk',
      )
      await keepEditingAgain.click()
      await keepEditingAgain.waitForExist({ timeout: 10000, reverse: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
