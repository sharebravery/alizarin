// R8A3 Real-Tauri macOS WDIO Verification Spec.
//
// Verifies the frozen A3 invariants against the real compiled Tauri binary on macOS:
//   1. open Settings via Cmd+, verify focus is trapped inside dialog, and Escape closes
//   2. document shortcuts (Cmd+N) do not fire behind Settings dialog
//   3. live preferences updates (theme, editor size, word count) sync across real windows without reload
//   4. Workspace Change triggers native picker seam without modifying current effective root

import assert from 'node:assert'
import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

const execAsync = promisify(exec)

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

/** Helper to destroy window */
async function destroyEditorWindow(targetLabel: string, callerLabel = 'main'): Promise<void> {
  await browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: { label: string }) => Promise<void> } }, args: { label: string }) =>
      tauri.core.invoke('destroy_window_for_e2e', args),
    withExecuteOptions({ windowLabel: callerLabel }),
    { label: targetLabel },
  )
}

/** Helper to read WindowState.epoch */
async function getWindowEpoch(callerLabel: string, targetLabel: string): Promise<number> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: { label: string }) => Promise<number> } }, args: { label: string }) =>
      tauri.core.invoke('get_window_epoch_for_e2e', args),
    withExecuteOptions({ windowLabel: callerLabel }),
    { label: targetLabel },
  )
}

/** Helper to dispatch Cmd+, to open Settings */
async function openSettingsViaCmdComma(windowLabel = 'main'): Promise<void> {
  await browser.tauri.execute(
    () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: ',',
          code: 'Comma',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    },
    withExecuteOptions({ windowLabel }),
  )
}

describe('R8A3 Settings + Live Appearance Acceptance', () => {
  before(async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    const shell = await $('[data-testid="alizarin-shell"]')
    await shell.waitForExist({ timeout: 15000 })
  })

  it('1. opens Settings via Cmd+, traps focus, and closes on Escape', async () => {
    // Open Settings via Cmd+, shortcut
    await openSettingsViaCmdComma('main')

    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })
    assert.strictEqual(await dialog.isDisplayed(), true)

    // Assert initial activeElement is inside Settings dialog
    const initialActiveInside = await browser.execute(() => {
      const el = document.querySelector('[data-testid="settings-dialog"]')
      const active = document.activeElement
      return el !== null && active !== null && el.contains(active)
    })
    assert.strictEqual(initialActiveInside, true, 'activeElement must be inside settings dialog on open')

    // Tab through elements and verify focus cannot escape to editor/sidebar/titlebar
    for (let i = 0; i < 8; i += 1) {
      await browser.keys(['Tab'])
      const trapped = await browser.execute(() => {
        const el = document.querySelector('[data-testid="settings-dialog"]')
        const active = document.activeElement
        return el !== null && active !== null && el.contains(active)
      })
      assert.strictEqual(trapped, true, `focus escaped settings dialog on Tab step ${i}`)
    }

    // Shift+Tab back through elements and verify focus remains trapped
    for (let i = 0; i < 8; i += 1) {
      await browser.keys(['Shift', 'Tab', 'Shift'])
      const trapped = await browser.execute(() => {
        const el = document.querySelector('[data-testid="settings-dialog"]')
        const active = document.activeElement
        return el !== null && active !== null && el.contains(active)
      })
      assert.strictEqual(trapped, true, `focus escaped settings dialog on Shift+Tab step ${i}`)
    }

    // Escape closes dialog
    await browser.keys(['Escape'])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })
    assert.strictEqual(await dialog.isDisplayed(), false)
  })

  it('2. document shortcuts do not fire behind open Settings dialog', async () => {
    // Record main's Documents epoch before opening Settings
    const epochBefore = await getWindowEpoch('main', 'main')

    // Open Settings via Cmd+,
    await openSettingsViaCmdComma('main')

    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })

    // Dispatch Cmd+N while Settings dialog is open
    await browser.execute(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', metaKey: true, bubbles: true, cancelable: true }),
      )
    })
    await browser.pause(300)

    // Prove Documents epoch has NOT incremented (no New transition took place)
    const epochDuring = await getWindowEpoch('main', 'main')
    assert.strictEqual(epochDuring, epochBefore, 'Documents epoch must not increment while Settings is open')
    assert.strictEqual(await dialog.isDisplayed(), true)

    // Close Settings dialog
    await browser.keys(['Escape'])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })

    // Dispatch Cmd+N now that Settings is closed
    await browser.execute(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', metaKey: true, bubbles: true, cancelable: true }),
      )
    })

    // Prove New Document transition executes normally
    await browser.waitUntil(
      async () => {
        const epochAfter = await getWindowEpoch('main', 'main')
        return epochAfter > epochBefore
      },
      { timeout: 5000, timeoutMsg: 'expected epoch to increment after closing Settings and pressing Cmd+N' },
    )
  })

  it('3. live preferences updates sync across real windows without reload', async () => {
    // Read starting preferences
    const prefsBefore = await invokeGetPreferences('main')
    const targetTheme = prefsBefore.theme === 'pompon' ? 'paper' : 'pompon'
    const targetEditorSize =
      prefsBefore.editorTextSize >= 24
        ? prefsBefore.editorTextSize - 1
        : prefsBefore.editorTextSize + 1
    const sizeBtnTestId =
      prefsBefore.editorTextSize >= 24
        ? 'settings-text-size-decrease'
        : 'settings-text-size-increase'
    const targetWordCount = !prefsBefore.showWordCount

    // Create second real editor window
    const secondLabel = await createEditorWindow('main')
    assert.ok(secondLabel.length > 0)

    // Wait for second window to be ready
    await browser.waitUntil(
      async () => {
        const label = await browser.tauri.execute(
          (tauri: { core: { invoke: (cmd: string) => Promise<{ label: string }> } }) =>
            tauri.core.invoke('identity'),
          withExecuteOptions({ windowLabel: secondLabel }),
        )
        return label?.label === secondLabel
      },
      { timeout: 5000, timeoutMsg: 'second window must report ready' },
    )

    // Open Settings in main
    await openSettingsViaCmdComma('main')
    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })

    // 1. Change Theme -> targetTheme
    const themeBtn = await $(`[data-testid="settings-theme-${targetTheme}"]`)
    await themeBtn.click()

    // 2. Change Editor text size
    const sizeBtn = await $(`[data-testid="${sizeBtnTestId}"]`)
    await sizeBtn.click()

    // 3. Change Show word count -> toggle
    const wordCountSwitch = await $('[data-testid="settings-word-count-switch"]')
    await wordCountSwitch.click()

    const expectedSizeStr = `${targetEditorSize}px`

    // Verify main DOM updated immediately
    await browser.waitUntil(
      async () => {
        const mainTheme = await browser.execute(() => document.documentElement.dataset.theme)
        const mainEditorSize = await browser.execute(
          () => document.documentElement.style.getPropertyValue('--editor-size'),
        )
        return mainTheme === targetTheme && mainEditorSize === expectedSizeStr
      },
      { timeout: 3000, timeoutMsg: 'main window must update theme and text size' },
    )

    // Verify second window DOM immediately projects same theme, editor-size, and word-count
    await browser.waitUntil(
      async () => {
        const secondTheme = await browser.tauri.execute(
          () => document.documentElement.dataset.theme,
          withExecuteOptions({ windowLabel: secondLabel }),
        )
        const secondEditorSize = await browser.tauri.execute(
          () => document.documentElement.style.getPropertyValue('--editor-size'),
          withExecuteOptions({ windowLabel: secondLabel }),
        )
        const secondWordCountPresent = await browser.tauri.execute(
          () => document.querySelector('[data-testid="titlebar-word-count"]') !== null,
          withExecuteOptions({ windowLabel: secondLabel }),
        )
        return (
          secondTheme === targetTheme &&
          secondEditorSize === expectedSizeStr &&
          secondWordCountPresent === targetWordCount
        )
      },
      {
        timeout: 5000,
        timeoutMsg: 'second window DOM must immediately project updated theme, editor size, and word count',
      },
    )

    // Verify Rust preferences match
    const prefs = await invokeGetPreferences('main')
    assert.strictEqual(prefs.theme, targetTheme)
    assert.strictEqual(prefs.editorTextSize, targetEditorSize)
    assert.strictEqual(prefs.showWordCount, targetWordCount)

    // Close Settings
    await browser.keys(['Escape'])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })

    // Clean up second window
    await destroyEditorWindow(secondLabel, 'main')
  })

  it('4. Workspace Change triggers native picker seam without modifying current effective root', async () => {
    // Read effective workspace root before
    const runtimeBefore = await invokeGetWorkspaceRuntime('main')
    assert.ok(runtimeBefore.effectiveRoot.length > 0)

    // Open Settings
    await openSettingsViaCmdComma('main')
    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })

    // Schedule dismiss of native NSOpenPanel with Cancel (Escape)
    setTimeout(() => {
      void execAsync(`osascript -e 'tell application "System Events" to key code 53'`).catch(() => {})
    }, 400)

    // Click Workspace Change… button (invokes native folder picker)
    const changeBtn = await $('[data-testid="settings-change-workspace-button"]')
    await changeBtn.click()

    // Wait for picker round-trip
    await browser.pause(800)

    // Verify effective root is completely unchanged
    const runtimeAfter = await invokeGetWorkspaceRuntime('main')
    assert.strictEqual(
      runtimeAfter.effectiveRoot,
      runtimeBefore.effectiveRoot,
      'effectiveRoot must remain unchanged when canceling workspace change',
    )

    // Close Settings
    await browser.keys(['Escape'])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })
  })
})
