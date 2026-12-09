// macOS native folder picker requires scoped System Events accessibility access.
import assert from 'node:assert'
import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { Key } from 'webdriverio'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'

const execFileAsync = promisify(execFile)

async function getTestAppPid(): Promise<number> {
  const app = resolve('src-tauri/target/debug/alizarin')
  const { stdout } = await execFileAsync('ps', ['-ax', '-o', 'pid=', '-o', 'comm='])
  const candidates = stdout.split('\n').map((line) => line.trim().match(/^(\d+)\s+(.+)$/))
    .filter((entry) => entry?.[2] === app)
  assert.equal(candidates.length, 1, 'expected exactly one process from the E2E binary')
  return Number(candidates[0]?.[1])
}

async function getNativeDialogCounts(pid: number) {
  const { stdout } = await execFileAsync('osascript', ['-e',
    `tell application "System Events" to tell (first application process whose unix id is ${pid}) to get {count of sheets of front window, count of windows}`,
  ])
  const [sheetCount, winCount] = stdout.trim().split(',').map((value) => Number(value.trim()))
  assert.ok(Number.isInteger(sheetCount) && Number.isInteger(winCount))
  return { sheetCount, winCount }
}

interface WorkspaceRuntimeSnapshot {
  configuredWorkspace: string | null
  effectiveRoot: string
  fallbackNotice: string | null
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

describe('R8A3 macOS Workspace picker', () => {
  before(async () => {
    await setLogicalViewport(E2E_VIEWPORT.width, E2E_VIEWPORT.height)
  })

  it('Workspace Change triggers native picker seam without modifying current effective root or FolderContext', async () => {
    // Read effective workspace root and FolderContext snapshot before
    const runtimeBefore = await invokeGetWorkspaceRuntime('main')
    assert.ok(runtimeBefore.effectiveRoot.length > 0)
    const snapshotBefore = await invokeFolderSnapshot('main')

    // Record baseline native sheet and window counts before clicking Change
    const pid = await getTestAppPid()
    const baseCounts = await getNativeDialogCounts(pid)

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
          const current = await getNativeDialogCounts(pid)
          return current.sheetCount > baseCounts.sheetCount || current.winCount > baseCounts.winCount
        } catch {
          return false
        }
      },
      { timeout: 5000, timeoutMsg: 'native folder picker sheet/window must be positively observed on macOS' },
    )

    const dismissNativePicker = async () => {
      await execFileAsync('osascript', ['-e', `tell application "System Events" to tell (first application process whose unix id is ${pid})
        if (count of sheets of front window) > 0 then
          click button "Cancel" of sheet 1 of front window
        else
          click button "Cancel" of front window
        end if
      end tell`])
    }
    await dismissNativePicker()

    // Poll until native folder picker is fully dismissed: sheet count and window count must both return to baseline
    await browser.waitUntil(
      async () => {
        try {
          const current = await getNativeDialogCounts(pid)
          if (current.sheetCount === baseCounts.sheetCount && current.winCount === baseCounts.winCount) {
            return true
          }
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

})
