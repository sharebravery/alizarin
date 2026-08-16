// Startup geometry E2E (docs/E2E_TESTING.md §4, §8).
//
// This spec asserts ONLY the current product first-launch default window size.
// It is intentionally decoupled from ordinary E2E viewport normalization:
// if the product default changes later, only this expectation changes.

import assert from 'node:assert'
import { withExecuteOptions } from '@wdio/tauri-service'
import { STARTUP_VIEWPORT } from './viewport'

describe('Startup window geometry', () => {
  it('launches at the current product first-launch default (1000x700 logical/CSS px)', async () => {
    await browser.tauri.switchWindow('main')
    const size = await browser.tauri.execute(
      (_tauri: unknown) => ({ width: window.innerWidth, height: window.innerHeight }),
      withExecuteOptions({ windowLabel: 'main' }),
    )
    assert.equal(size.width, STARTUP_VIEWPORT.width, 'fresh launch width must be 1000')
    assert.equal(size.height, STARTUP_VIEWPORT.height, 'fresh launch height must be 700')
  })

  it('fresh main window automatically focuses its writing surface', async () => {
    // Startup autofocus acceptance (docs/E2E_TESTING.md §6). This spec is the
    // first in the suite, so the main window is untouched: no switchWindow,
    // no click, no focus(), no typing helper. Wait for the Milkdown/ProseMirror
    // surface to mount, then assert it owns document.activeElement.
    const surface = await $('.milkdown [contenteditable]')
    await surface.waitForExist({ timeout: 15000 })

    const samples: string[] = []
    const focused = await browser.waitUntil(
      async () => {
        const state = await browser.tauri.execute(
          (_tauri: unknown) => {
            const s = document.querySelector('.milkdown [contenteditable]')
            return {
              focused: s != null && document.activeElement === s,
              hasFocus: document.hasFocus(),
              activeTag: document.activeElement?.tagName ?? null,
            }
          },
          withExecuteOptions({ windowLabel: 'main' }),
        )
        samples.push(JSON.stringify(state))
        return state.focused
      },
      {
        timeout: 8000,
        timeoutMsg: 'fresh main window must autofocus its writing surface',
      },
    )
    assert.equal(focused, true, 'fresh main window must autofocus its writing surface')
  })
})
