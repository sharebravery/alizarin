// Recovery-error real-app acceptance (docs/UI_FOUNDATION.md §16,
// DESIGN_HANDOFF §23.5).
//
// Uses the e2e-only Rust failure-injection seam (`poison_documents`, compiled
// only under the `e2e` Cargo feature): it poisons the `AppState.documents`
// Mutex. A normal product command (New on a clean document) then fails closed
// in Rust with `recovery-error` -> IPC -> the renderer lifecycle controller
// enters recovery -> RecoveryErrorBanner renders through the normal path.
//
// This spec runs LAST because the poisoned lock is irreversible.

import assert from 'node:assert'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

async function typeText(label: string, text: string): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, md: string) => {
      const el = document.querySelector('.milkdown [contenteditable]') as HTMLElement | null
      if (!el) return
      el.focus()
      const sel = window.getSelection()
      if (sel && sel.rangeCount === 0) {
        const range = document.createRange()
        range.selectNodeContents(el)
        range.collapse(false)
        sel.addRange(range)
      }
      document.execCommand('insertText', false, md)
    },
    withExecuteOptions({ windowLabel: label }),
    text,
  )
}

async function pressCmdN(): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown) => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'n',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    },
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

async function editorIsEditable(): Promise<boolean> {
  return browser.tauri.execute(
    (_tauri: unknown) =>
      (document.querySelector('.milkdown [contenteditable]') as HTMLElement | null)
        ?.isContentEditable ?? false,
    withExecuteOptions({ windowLabel: 'main' }),
  )
}

describe('Recovery-error real-app acceptance (runs last; poisons state)', () => {
  it('recovery banner via the real fail-closed path: role/copy/action/readonly', async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)

    // 0) Create a surviving editor window BEFORE poisoning: window
    //    registration locks Documents, which will be poisoned below. It also
    //    keeps the WebDriver session alive after main is destroyed.
    await browser.tauri.execute((tauri: { core: { invoke: (cmd: string) => Promise<unknown> } }) => {
      return tauri.core.invoke('create_editor_window_for_e2e')
    })
    await browser.waitUntil(
      async () => (await browser.tauri.listWindows()).some((w) => w !== 'main'),
      { timeout: 15000, timeoutMsg: 'editor window must appear' },
    )
    const surviving = (await browser.tauri.listWindows()).find(
      (w) => w !== 'main',
    ) as string
    assert.ok(surviving, 'a surviving editor window must exist')

    // Ensure we are focused on main before testing failure on main.
    await browser.tauri.switchWindow('main')

    // 1) e2e-only seam: poison the authoritative Documents lock.
    const poisoned = await browser.tauri.execute(
      (_tauri: unknown) =>
        window.__TAURI_INTERNALS__.invoke('poison_documents'),
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.equal(poisoned, null, 'poison_documents must succeed')

    // 2) Normal product command: edit / New fails closed against the poisoned lock
    //    -> recovery-error -> banner renders.
    await typeText('main', 'poison trigger ')
    await pressCmdN()
    const banner = await $('[data-testid="recovery-banner"]')
    await banner.waitForExist({ timeout: 10000, timeoutMsg: 'New on poisoned state must render recovery banner' })
    assert.equal(await banner.getAttribute('role'), 'alert')
    const bannerText = await banner.getText()
    assert.ok(
      bannerText.includes("This window can't continue safely"),
      'banner must show the fail-closed title',
    )
    assert.ok(
      bannerText.includes('Document operations are disabled'),
      'banner must show the fail-closed body',
    )

    // Only the Close Window action exists; no dismiss-into-editing path.
    const actions = await banner.$$('button')
    assert.equal(actions.length, 1, 'recovery banner must expose exactly one action')
    const closeWindow = await $('[data-testid="recovery-close-window"]')
    assert.equal(await closeWindow.getText(), 'Close Window')

    // The editor is readonly and stays readonly: document commands no longer
    // resume editing.
    assert.equal(await editorIsEditable(), false, 'editor must be readonly')
    await pressCmdN()
    await browser.pause(300)
    assert.equal(await editorIsEditable(), false, 'editor must stay readonly')
    assert.ok(
      await $('[data-testid="recovery-banner"]').isExisting(),
      'recovery banner must persist',
    )

    // 3) Real Close Window interaction through the existing recovery close
    //    path (destroy under recovery, no renderer hook).
    await closeWindow.click()

    // main is destroyed: from the surviving window, executing in `main` must
    // fail (window no longer exists).
    await browser.tauri.switchWindow(surviving)
    await browser.waitUntil(async () => {
      try {
        await browser.tauri.execute(
          () => 1,
          withExecuteOptions({ windowLabel: 'main' }),
        )
        return false
      } catch {
        return true
      }
    }, {
      timeout: 10000,
      timeoutMsg: 'main window must be destroyed after Close Window',
    })
  })
})
