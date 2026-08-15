// R1 WebdriverIO Tauri multi-window + command-boundary E2E.
//
// Drives the real Tauri app binary and proves the R1 invariants:
//   - the app starts with only the static `main` window;
//   - the New Window entry creates a dynamically-owned `editor-1`;
//   - `identity()` derives the caller from the real WebviewWindow, so each
//     window reports its own distinct label;
//   - closing the editor window leaves `main` alive and responsive.
//
// The @wdio/tauri-service exposes label-based multi-window control:
//   - browser.tauri.listWindows()           -> all Tauri window labels
//   - browser.tauri.switchWindow(label)     -> switches the active window
//   - browser.tauri.execute(fn, { windowLabel }) -> run JS in a target window
// `switchWindow` routes through the standard WebDriver switch, so
// browser.closeWindow() closes the currently-switched window.

import assert from 'node:assert'
import { withExecuteOptions } from '@wdio/tauri-service'

/** Invoke the Rust `identity` command from a specific window's context. */
async function invokeIdentity(windowLabel: string): Promise<string> {
  const result = await browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<{ label: string }> } }) =>
      tauri.core.invoke('identity'),
    withExecuteOptions({ windowLabel }),
  )
  return result.label
}

describe('Alizarin R1 multi-window boundary', () => {
  it('starts with only the main window', async () => {
    const shell = await $('[data-testid="alizarin-shell"]')
    await shell.waitForExist({ timeout: 15000 })

    const windows = await browser.tauri.listWindows()
    assert.ok(windows.includes('main'), `main must exist, got ${JSON.stringify(windows)}`)
    assert.ok(
      !windows.some((w) => w.startsWith('editor-')),
      `no editor window at start, got ${JSON.stringify(windows)}`,
    )
  })

  it("main's identity() returns its own real label", async () => {
    assert.equal(await invokeIdentity('main'), 'main')
  })

  it('creates a second editor window from the New Window entry', async () => {
    const menuButton = await $('[data-testid="document-menu-button"]')
    assert.ok(await menuButton.isExisting(), 'document menu must render')
    await menuButton.click()
    const newWindowItem = await $('[data-testid="document-menu-new-window"]')
    assert.ok(await newWindowItem.isExisting(), 'New Window entry must render')
    await newWindowItem.click()

    await browser.waitUntil(
      async () => (await browser.tauri.listWindows()).includes('editor-1'),
      { timeout: 15000, timeoutMsg: 'editor-1 window never appeared' },
    )

    const windows = await browser.tauri.listWindows()
    assert.ok(windows.includes('main'), 'main must still exist')
    assert.ok(windows.includes('editor-1'), 'editor-1 must exist')
  })

  it('each window identity() returns its own distinct real label', async () => {
    const labels = [await invokeIdentity('main'), await invokeIdentity('editor-1')]
    assert.deepEqual(
      [...labels].sort(),
      ['editor-1', 'main'],
      `main and editor-1 must report distinct real labels, got ${JSON.stringify(labels)}`,
    )
  })

  it('keeps main working after the editor window is closed', async () => {
    await browser.tauri.switchWindow('editor-1')
    await browser.closeWindow()
    await browser.tauri.switchWindow('main')

    const windows = await browser.tauri.listWindows()
    assert.ok(windows.includes('main'), 'main must survive closing the editor window')
    assert.ok(!windows.includes('editor-1'), 'editor-1 must be closed')

    // main is still responsive: identity still resolves and the sidebar toggle
    // (a live UI interaction) still works.
    assert.equal(await invokeIdentity('main'), 'main')
    const toggle = await $('[aria-label="Toggle sidebar"]')
    await toggle.click()
    await toggle.click()
    assert.equal(await invokeIdentity('main'), 'main')
  })
})
