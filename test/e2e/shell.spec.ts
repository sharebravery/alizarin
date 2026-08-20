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

  it('proves core commands are registered in Tauri runtime and return typed domain outcomes', async () => {
    const probe = await browser.tauri.execute((tauri: {
      core: {
        invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
      }
    }) => {
      const p1 = tauri.core
        .invoke('prepare_routed_open', {
          opId: '00000000-0000-0000-0000-000000000000',
        })
        .then(
          (res) => ({ ok: true, res }),
          (err) => ({ ok: false, err }),
        )

      const p2 = tauri.core
        .invoke('save_document', {
          sessionId: '00000000-0000-0000-0000-000000000000',
          markdown: '# test\n',
        })
        .then(
          (res) => ({ ok: true, res }),
          (err) => ({ ok: false, err }),
        )

      const p3 = tauri.core
        .invoke('clear_recovery', {
          recoveryId: '00000000-0000-0000-0000-000000000000',
        })
        .then(
          (res) => ({ ok: true, res }),
          (err) => ({ ok: false, err }),
        )

      return Promise.all([p1, p2, p3])
    })

    const [routedRes, saveRes, clearRes] = probe

    // prepare_routed_open with unknown opId returns typed superseded error
    assert.strictEqual(routedRes.ok, false, 'nil opId must fail validation')
    assert.deepStrictEqual(routedRes.err, {
      kind: 'superseded',
      opId: '00000000-0000-0000-0000-000000000000',
    })

    // save_document with unknown sessionId returns typed invalid-session error
    assert.strictEqual(saveRes.ok, false, 'unknown session must fail validation')
    assert.deepStrictEqual(saveRes.err, {
      kind: 'invalid-session',
      sessionId: '00000000-0000-0000-0000-000000000000',
    })

    // clear_recovery with unknown recoveryId returns typed cleared result (non-mutating probe)
    assert.strictEqual(clearRes.ok, true, 'clear_recovery must succeed')
    assert.deepStrictEqual(clearRes.res, {
      kind: 'cleared',
    })
  })
})
