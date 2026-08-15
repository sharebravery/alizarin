// R0/R2 WebdriverIO Tauri shell smoke.
//
// Verifies the Alizarin shell renders (titlebar + sidebar toggle) and that the
// renderer -> Rust `smoke` round-trip still resolves. The R1 placeholder used to
// surface the smoke result inside the editor area; R2 replaces that area with
// the real editor, so the smoke round-trip is now verified by invoking the
// command directly through the Tauri execute API (the window-identity proof stays
// in windows.spec.ts, which already uses execute).

import assert from 'node:assert'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

describe('Alizarin shell', () => {
  it('shows the shell and sidebar toggle', async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    const shell = await $('[data-testid="alizarin-shell"]')
    await shell.waitForExist({ timeout: 15000 })
    assert.ok(await shell.isExisting(), 'alizarin shell must render')

    const toggle = await $('[aria-label="Toggle sidebar"]')
    assert.ok(await toggle.isExisting(), 'sidebar toggle must render')
  })

  it('proves the renderer -> Rust smoke round-trip', async () => {
    const result = await browser.tauri.execute((tauri: {
      core: { invoke: (cmd: string) => Promise<{
        ok: boolean
        app: string
        version: string
        platform: string
      }> }
    }) => tauri.core.invoke('smoke'))

    assert.ok(result.ok, 'smoke must report ok')
    assert.equal(result.app, 'alizarin', `app must be alizarin, got ${result.app}`)
    assert.equal(
      result.platform,
      'macos',
      `platform must be the host, got ${result.platform}`,
    )
  })
})
