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
})
