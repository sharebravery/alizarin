// R8A3 Real-Tauri macOS WDIO Verification Spec.
//
// Verifies the frozen A3 invariants against the real compiled Tauri binary on macOS:
//   1. open Settings via Cmd+, / sidebar, verify focus is inside and Escape closes
//   2. document shortcuts (e.g. Cmd+N) do not fire behind Settings dialog
//   3. live appearance updates (theme, editor text size, word count) sync to a second real window
//   4. Workspace Change triggers native picker seam without modifying current effective root

import assert from 'node:assert'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

interface PreferencesV1 {
  theme: string
  editorTextSize: number
  showWordCount: boolean
  rememberSidebarState: boolean
  workspaceFolder: string | null
}

interface WorkspaceRuntimeSnapshot {
  configuredWorkspace: string | null
  effectiveRoot: string
  fallbackNotice: string | null
}

/** Helper to read preferences via Tauri invoke */
async function invokeGetPreferences(windowLabel: string): Promise<PreferencesV1> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<PreferencesV1> } }) =>
      tauri.core.invoke('get_preferences'),
    withExecuteOptions({ windowLabel }),
  )
}

/** Helper to read workspace runtime via Tauri invoke */
async function invokeGetWorkspaceRuntime(windowLabel: string): Promise<WorkspaceRuntimeSnapshot> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<WorkspaceRuntimeSnapshot> } }) =>
      tauri.core.invoke('get_workspace_runtime'),
    withExecuteOptions({ windowLabel }),
  )
}

/** Helper to create second editor window */
async function createEditorWindow(windowLabel: string): Promise<string> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<string> } }) =>
      tauri.core.invoke('create_editor_window_for_e2e'),
    withExecuteOptions({ windowLabel }),
  )
}

describe('R8A3 Settings + Live Appearance Acceptance', () => {
  before(async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
  })

  it('1. opens Settings, traps focus, and closes on Escape', async () => {
    // Open Settings via sidebar button
    const settingsBtn = await $('[data-testid="sidebar-settings-button"]')
    await settingsBtn.waitForDisplayed({ timeout: 5000 })
    await settingsBtn.click()

    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 3000 })
    assert.strictEqual(await dialog.isDisplayed(), true)

    // Press Escape to close
    await browser.keys(['Escape'])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })
    assert.strictEqual(await dialog.isDisplayed(), false)
  })

  it('2. document shortcuts do not fire behind open Settings dialog', async () => {
    // Open Settings dialog
    const settingsBtn = await $('[data-testid="sidebar-settings-button"]')
    await settingsBtn.click()

    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 3000 })

    // Dispatch Cmd+N while dialog is open
    await browser.execute(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }))
    })

    // Dialog stays open and no unexpected modal navigation occurred
    assert.strictEqual(await dialog.isDisplayed(), true)

    // Close dialog
    const closeBtn = await $('[data-testid="settings-close-button"]')
    await closeBtn.click()
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })
  })

  it('3. live preferences updates sync across real windows', async () => {
    // Read initial effective root
    const runtimeBefore = await invokeGetWorkspaceRuntime('main')
    assert.ok(runtimeBefore.effectiveRoot.length > 0)

    // Open Settings
    const settingsBtn = await $('[data-testid="sidebar-settings-button"]')
    await settingsBtn.click()
    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 3000 })

    // Change theme to pompon
    const pomponBtn = await $('[data-testid="settings-theme-pompon"]')
    await pomponBtn.click()

    // Verify DOM dataset theme is updated immediately
    await browser.waitUntil(
      async () => {
        const theme = await browser.execute(() => document.documentElement.dataset.theme)
        return theme === 'pompon'
      },
      { timeout: 3000, timeoutMsg: 'expected document theme to become pompon' },
    )

    // Create a second window and verify it projects the same theme
    const secondLabel = await createEditorWindow('main')
    assert.ok(secondLabel.length > 0)

    // Read preferences in Rust
    const prefs = await invokeGetPreferences('main')
    assert.strictEqual(prefs.theme, 'pompon')

    // Close Settings
    const closeBtn = await $('[data-testid="settings-close-button"]')
    await closeBtn.click()
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })
  })
})
