// Startup geometry E2E (docs/E2E_TESTING.md §4, §8).
//
// This spec asserts ONLY the current product first-launch default window size.
// It is intentionally decoupled from ordinary E2E viewport normalization:
// if the product default changes later, only this expectation changes.

import assert from 'node:assert'
import { withExecuteOptions } from '@wdio/tauri-service'
import { STARTUP_VIEWPORT } from './viewport'

describe('Startup window geometry', () => {
  it('fresh main window automatically focuses its writing surface (before any interaction)', async () => {
    // Startup autofocus acceptance (docs/E2E_TESTING.md §6). This is the FIRST
    // assertion of the whole suite and the first test of this spec: the main
    // window has not been switched, resized, clicked or focused by any test.
    // Wait for the Milkdown/ProseMirror surface to mount, then assert it owns
    // document.activeElement. No switchWindow, no click, no focus(), no typing
    // helper.
    const surface = await $('.milkdown [contenteditable]')
    await surface.waitForExist({ timeout: 15000 })

    const focused = await browser.waitUntil(
      async () =>
        browser.execute(
          () =>
            document.activeElement ===
            document.querySelector('.milkdown [contenteditable]'),
        ),
      {
        timeout: 8000,
        timeoutMsg: 'fresh main window must autofocus its writing surface',
      },
    )
    assert.equal(focused, true, 'fresh main window must autofocus its writing surface')
  })

  it('launches at the current product first-launch default (1000x700 logical/CSS px)', async () => {
    await browser.tauri.switchWindow('main')
    const size = await browser.execute(
      () => ({ width: window.innerWidth, height: window.innerHeight }),
    )
    assert.equal(size.width, STARTUP_VIEWPORT.width, 'fresh launch width must be 1000')
    assert.equal(size.height, STARTUP_VIEWPORT.height, 'fresh launch height must be 700')
  })
})
