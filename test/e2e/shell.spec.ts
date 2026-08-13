// R0 WebdriverIO Tauri smoke.
//
// Launches the real Tauri app binary and verifies the Alizarin shell renders,
// then verifies the renderer -> Rust smoke round-trip is visible in the
// placeholder editor area. File lifecycle E2E arrives in later phases.

import assert from 'node:assert'

describe('Alizarin R0 shell', () => {
  it('shows the Alizarin shell and sidebar toggle', async () => {
    const shell = await $('[data-testid="alizarin-shell"]')
    await shell.waitForExist({ timeout: 15000 })
    assert.ok(await shell.isExisting(), 'alizarin shell must render')

    const toggle = await $('[aria-label="Toggle sidebar"]')
    assert.ok(await toggle.isExisting(), 'sidebar toggle must render')
  })

  it('proves the renderer -> Rust smoke round-trip', async () => {
    const smoke = await $('[data-testid="smoke-result"]')
    await smoke.waitForExist({ timeout: 15000 })
    const text = await smoke.getText()
    assert.ok(
      text.includes('alizarin'),
      `smoke result must come from Rust (app=alizarin), got: ${text}`,
    )
    assert.ok(
      text.includes('macos'),
      `smoke result must report the host platform, got: ${text}`,
    )
  })
})
