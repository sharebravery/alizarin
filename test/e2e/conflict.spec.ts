// R5C targeted desktop E2E - external-change conflict hardening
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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

describe('R5C external-change conflict hardening (real file)', () => {
  it('normal Save conflicts, never overwrites disk, and stays re-triggerable after Keep Editing', async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)

    // 0) Real fixture on disk + open it through the e2e dialog-bypass seam.
    const dir = mkdtempSync(join(tmpdir(), 'alizarin-e2e-conflict-'))
    const file = join(dir, 'conflict.md')
    const ORIGINAL = '# opened\n\noriginal disk content\n'
    const EXTERNAL = '# opened\n\nEXTERNAL REPLACEMENT\n'
    writeFileSync(file, ORIGINAL, 'utf8')

    try {
      const opened = (await browser.tauri.execute(
        (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }, p: string) =>
          tauri.core.invoke('open_file_for_e2e', { path: p }),
        withExecuteOptions({ windowLabel: 'main' }),
        file,
      )) as { kind: string; opId?: string; markdown?: string; displayPath?: string }
      assert.equal(opened.kind, 'prepared', 'e2e open must prepare the fixture')
      assert.ok(opened.opId && opened.markdown !== undefined, 'prepared result must carry opId + markdown')

      // 1) Real renderer half of Open: place the prepared content, commit the
      //    real command, then adopt the committed identity through the
      //    controller's existing public method (e2e-only handle).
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
        async () => (await docName.getText()) === 'conflict.md',
        { timeout: 10000, timeoutMsg: 'titlebar must show the opened file name' },
      )

      // 2) Real local edit → dirty.
      const editor = await $(EDITOR_SEL)
      await editor.waitForExist({ timeout: 15000 })
      await typeText('main', 'LOCAL EDIT ')
      await browser.waitUntil(
        async () => await $('[data-testid="titlebar-dirty-dot"]').isExisting(),
        { timeout: 10000, timeoutMsg: 'editing must mark the document dirty' },
      )

      // 3) External process replaces the file bytes while the document is
      //    dirty and still opened.
      writeFileSync(file, EXTERNAL, 'utf8')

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
