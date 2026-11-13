// R8A3 Real-Tauri macOS WDIO Verification Spec.
//
// Verifies the frozen A3 invariants against the real compiled Tauri binary on macOS:
//   1. open Settings via Cmd+, verify focus is trapped inside dialog with full wrap-around traversal, and Escape closes
//   2. document shortcuts (Cmd+N) do not fire behind Settings dialog
//   3. live preferences updates (theme, editor size, word count value) sync across real windows without reload
//   4. Workspace Change triggers native picker seam, cancels cleanly, and leaves effectiveRoot and FolderContext unchanged

import assert from 'node:assert'
import { exec } from 'node:child_process'
import { promisify } from 'node:util'
import { Key } from 'webdriverio'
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

interface NativeDialogCounts {
  sheetCount: number
  winCount: number
}

/** Helper to query macOS System Events for sheet and window counts of Alizarin */
async function getNativeDialogCounts(): Promise<NativeDialogCounts> {
  const { stdout } = await execAsync(
    `osascript -e 'tell application "System Events" to tell (first process whose name is "alizarin") to get {count of sheets of front window, count of windows}'`,
  )
  const parts = stdout.trim().split(',').map((s) => parseInt(s.trim(), 10))
  return {
    sheetCount: isNaN(parts[0]) ? 0 : parts[0],
    winCount: isNaN(parts[1]) ? 1 : parts[1],
  }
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

/** Helper to read FolderContext snapshot */
async function invokeFolderSnapshot(windowLabel: string): Promise<unknown> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<unknown> } }) =>
      tauri.core.invoke('folder_snapshot'),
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

describe('R8A3 Settings + Live Appearance Acceptance', () => {
  before(async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
    const shell = await $('[data-testid="alizarin-shell"]')
    await shell.waitForExist({ timeout: 15000 })
  })

  it('1. opens Settings via Cmd+, traps focus with boundary wrap-around, and closes on Escape', async () => {
    // Open Settings via real WDIO Cmd+, shortcut
    await browser.keys([Key.Command, ','])

    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })
    assert.strictEqual(await dialog.isDisplayed(), true)

    // Enumerate focusable controls inside the dialog at runtime
    const focusableTestIds = await browser.execute(() => {
      const el = document.querySelector('[data-testid="settings-dialog"]')
      if (!el) return []
      const focusables = el.querySelectorAll<HTMLElement>(
        'button:not(:disabled):not([disabled]):not([data-floating-ui-focus-guard]), [tabindex]:not([tabindex="-1"]):not(:disabled):not([data-floating-ui-focus-guard]), [role="switch"]:not(:disabled):not([data-floating-ui-focus-guard])',
      )
      return Array.from(focusables)
        .filter(
          (node) =>
            !node.hasAttribute('disabled') &&
            !(node as HTMLButtonElement).disabled &&
            !node.hasAttribute('data-floating-ui-focus-guard'),
        )
        .map((node) => node.getAttribute('data-testid') || node.tagName.toLowerCase())
    })
    assert.ok(
      focusableTestIds.length >= 9,
      `expected at least 9 enabled focusable controls in settings dialog, found ${focusableTestIds.length}`,
    )

    // Initial activeElement is the close button inside the dialog
    const initialActiveTestId = await browser.execute(
      () => document.activeElement?.getAttribute('data-testid') || null,
    )
    assert.strictEqual(
      initialActiveTestId,
      focusableTestIds[0],
      'initial focus must be on first control (close button)',
    )

    // Step forward through all focusable controls using purely browser.keys([Key.Tab]);
    // the final step wraps back to the first control (close button)
    for (let i = 0; i < focusableTestIds.length; i += 1) {
      await browser.keys([Key.Tab])
      const expectedTarget = focusableTestIds[(i + 1) % focusableTestIds.length]
      await browser.waitUntil(
        async () => {
          const active = await browser.execute(
            () => document.activeElement?.getAttribute('data-testid') || null,
          )
          return active === expectedTarget
        },
        {
          timeout: 2000,
          timeoutMsg: `expected Tab step ${i + 1} to focus ${expectedTarget}`,
        },
      )
    }

    // Step backward with Shift+Tab from first control using WebDriver key action chord;
    // wraps back to the last control
    await browser.action('key').down(Key.Shift).down(Key.Tab).up(Key.Tab).up(Key.Shift).perform()
    await browser.waitUntil(
      async () => {
        const active = await browser.execute(
          () => document.activeElement?.getAttribute('data-testid') || null,
        )
        return active === focusableTestIds[focusableTestIds.length - 1]
      },
      {
        timeout: 2000,
        timeoutMsg: 'focus must wrap from first control to last control on Shift+Tab',
      },
    )

    // Escape closes dialog
    await browser.keys([Key.Escape])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })
    assert.strictEqual(await dialog.isDisplayed(), false)
  })

  it('2. document shortcuts do not fire behind open Settings dialog', async () => {
    // Record main's Documents epoch before opening Settings
    const epochBefore = await getWindowEpoch('main', 'main')

    // Open Settings via real WDIO Cmd+, shortcut
    await browser.keys([Key.Command, ','])

    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })

    // Dispatch Cmd+N via real WDIO keys while Settings dialog is open
    await browser.keys([Key.Command, 'n'])
    await browser.pause(300)

    // Dispatch Cmd+W via real WDIO keys while Settings dialog is open (§4.3, blockingDialogOpenRef)
    await browser.keys([Key.Command, 'w'])
    await browser.pause(300)
    const windowsDuringModal = await browser.tauri.listWindows()
    assert.ok(
      windowsDuringModal.includes('main'),
      'main window must not be closed by Cmd+W while Settings dialog is open',
    )

    // Prove Documents epoch has NOT incremented (no New transition took place behind modal)
    const epochDuring = await getWindowEpoch('main', 'main')
    assert.strictEqual(
      epochDuring,
      epochBefore,
      'Documents epoch must not increment while Settings dialog is open',
    )
    assert.strictEqual(await dialog.isDisplayed(), true)

    // Close Settings dialog via Escape
    await browser.keys([Key.Escape])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })

    // Dispatch Cmd+N now that Settings is closed
    await browser.keys([Key.Command, 'n'])

    // Prove New Document transition executes normally and epoch increments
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
    await browser.keys([Key.Command, ','])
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

    // Verify second window DOM immediately projects same theme, editor-size, and exact word-count value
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
        const secondWordCountText = await browser.tauri.execute(
          () => document.querySelector('[data-testid="titlebar-word-count"]')?.textContent?.trim() ?? null,
          withExecuteOptions({ windowLabel: secondLabel }),
        )
        const wordCountMatches = targetWordCount
          ? secondWordCountText === '0 words'
          : secondWordCountText === null

        return (
          secondTheme === targetTheme &&
          secondEditorSize === expectedSizeStr &&
          wordCountMatches
        )
      },
      {
        timeout: 5000,
        timeoutMsg: 'second window DOM must immediately project updated theme, editor size, and word count value',
      },
    )

    // Verify Rust preferences match
    const prefs = await invokeGetPreferences('main')
    assert.strictEqual(prefs.theme, targetTheme)
    assert.strictEqual(prefs.editorTextSize, targetEditorSize)
    assert.strictEqual(prefs.showWordCount, targetWordCount)

    // Close Settings
    await browser.keys([Key.Escape])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })

    // Clean up second window
    await destroyEditorWindow(secondLabel, 'main')
  })

  it('4. Workspace Change triggers native picker seam without modifying current effective root or FolderContext', async () => {
    // Read effective workspace root and FolderContext snapshot before
    const runtimeBefore = await invokeGetWorkspaceRuntime('main')
    assert.ok(runtimeBefore.effectiveRoot.length > 0)
    const snapshotBefore = await invokeFolderSnapshot('main')

    // Record baseline native sheet and window counts before clicking Change
    const baseCounts = await getNativeDialogCounts()

    // Open Settings
    await browser.keys([Key.Command, ','])
    const dialog = await $('[data-testid="settings-dialog"]')
    await dialog.waitForDisplayed({ timeout: 5000 })

    // Click Workspace Change… button (invokes native folder picker)
    await browser.execute(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="settings-change-workspace-button"]')
      btn?.click()
    })

    // Poll macOS System Events until the native folder panel/sheet is positively observed
    await browser.waitUntil(
      async () => {
        try {
          const current = await getNativeDialogCounts()
          return current.sheetCount > baseCounts.sheetCount || current.winCount > baseCounts.winCount
        } catch {
          return false
        }
      },
      { timeout: 5000, timeoutMsg: 'native folder picker sheet/window must be positively observed on macOS' },
    )

    // Send Cancel/Escape to dismiss native folder picker
    const dismissNativePicker = async () => {
      try {
        await execAsync(
          `osascript -e 'tell application "System Events" to tell (first process whose name is "alizarin")
            set frontmost to true
            try
              click button "Cancel" of sheet 1 of front window
            on error
              key code 53
            end try
          end tell'`,
        )
      } catch {
        try {
          await execAsync(`osascript -e 'tell application "System Events" to key code 53'`)
        } catch {}
      }
    }
    await dismissNativePicker()

    // Poll until native folder picker is fully dismissed: sheet count and window count must both return to baseline
    await browser.waitUntil(
      async () => {
        try {
          const current = await getNativeDialogCounts()
          if (current.sheetCount === baseCounts.sheetCount && current.winCount === baseCounts.winCount) {
            return true
          }
          await dismissNativePicker()
          return false
        } catch {
          return false
        }
      },
      { timeout: 10000, timeoutMsg: 'native folder picker sheet/window must return to baseline after Cancel' },
    )

    // Verify effective root is completely unchanged
    const runtimeAfter = await invokeGetWorkspaceRuntime('main')
    assert.strictEqual(
      runtimeAfter.effectiveRoot,
      runtimeBefore.effectiveRoot,
      'effectiveRoot must remain unchanged when canceling workspace change',
    )

    // Verify FolderContext snapshot is completely unchanged
    const snapshotAfter = await invokeFolderSnapshot('main')
    assert.deepStrictEqual(
      snapshotAfter,
      snapshotBefore,
      'FolderContext snapshot must remain unchanged when canceling workspace change',
    )

    // Close Settings
    await browser.keys([Key.Escape])
    await dialog.waitForDisplayed({ reverse: true, timeout: 3000 })
  })

  after(async () => {
    // Restore canonical default preferences
    await browser.tauri.execute(
      (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }) =>
        tauri.core.invoke('update_preferences', {
          update: {
            theme: 'pure',
            editorTextSize: 16,
            showWordCount: false,
            rememberSidebarState: false,
          },
        }),
      withExecuteOptions({ windowLabel: 'main' }),
    )
    await browser.waitUntil(
      async () => {
        const theme = await browser.execute(() => document.documentElement.dataset.theme)
        return theme === 'pure'
      },
      { timeout: 5000, timeoutMsg: 'theme must restore to pure' },
    )
  })
})
