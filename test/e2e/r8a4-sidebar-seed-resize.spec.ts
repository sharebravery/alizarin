// R8A4 Real-Tauri macOS WDIO Verification Spec.
//
// Verifies the frozen A4 invariants against the real compiled Tauri binary on macOS:
//   1. open Sidebar via toggle
//   2. drag direct divider resize handle with pointer actions and verify clamping (200–360px)
//   3. verify pointer-up persists updated sidebarSeed to Rust preferences
//   4. verify responsive clamp (<1024px) temporarily clamps rendered width without overwriting preferred width or seed
//   5. verify Remember OFF keeps current window as is, while fresh window uses baseline collapsed/232/Files
//   6. verify Remember ON applies latest seed to fresh window

import assert from 'node:assert'
import { withExecuteOptions } from '@wdio/tauri-service'
import { E2E_VIEWPORT, setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

interface SidebarSeed {
  open: boolean
  preferredWidth: number
  view: string
}

interface PreferencesV1 {
  theme: string
  editorTextSize: number
  showWordCount: boolean
  rememberSidebarState: boolean
  sidebarSeed: SidebarSeed
  workspaceFolder: string | null
}

async function invokeGetPreferences(windowLabel: string): Promise<PreferencesV1> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<PreferencesV1> } }) =>
      tauri.core.invoke('get_preferences'),
    withExecuteOptions({ windowLabel }),
  )
}

async function createEditorWindow(windowLabel: string): Promise<string> {
  return browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string) => Promise<string> } }) =>
      tauri.core.invoke('create_editor_window_for_e2e'),
    withExecuteOptions({ windowLabel }),
  )
}

async function destroyEditorWindow(targetLabel: string, callerLabel = 'main'): Promise<void> {
  await browser.tauri.execute(
    (tauri: { core: { invoke: (cmd: string, args: { label: string }) => Promise<void> } }, args: { label: string }) =>
      tauri.core.invoke('destroy_window_for_e2e', args),
    withExecuteOptions({ windowLabel: callerLabel }),
    { label: targetLabel },
  )
}

async function getSidebarRenderedWidth(windowLabel = 'main'): Promise<number> {
  return browser.tauri.execute(
    () => {
      const container = document.querySelector('[data-slot="sidebar-container"]') as HTMLElement | null
      return container ? Math.round(container.getBoundingClientRect().width) : 0
    },
    withExecuteOptions({ windowLabel }),
  )
}

async function dragResizeHandleTo(targetX: number, windowLabel = 'main'): Promise<void> {
  await browser.tauri.execute(
    (_tauri: unknown, x: number) => {
      const handle = document.querySelector('[data-testid="sidebar-resize-handle"]') as HTMLElement | null
      if (!handle) return
      handle.dispatchEvent(new PointerEvent('pointerdown', { clientX: handle.getBoundingClientRect().right, button: 0, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointermove', { clientX: x, button: 0, bubbles: true }))
      handle.dispatchEvent(new PointerEvent('pointerup', { clientX: x, button: 0, bubbles: true }))
    },
    withExecuteOptions({ windowLabel }),
    targetX,
  )
  await browser.pause(400)
}

describe('R8A4 Real-Tauri Sidebar Seed + Resize (macOS)', () => {
  before(async () => {
    await setLogicalViewport(1200, 800)
    await normalizeMainWindow()
  })

  it('verifies divider drag resize, clamping (200–360), responsive clamp isolation, and fresh window seed', async () => {
    // 1. Open Sidebar
    const toggle = await $('[data-testid="sidebar-toggle"]')
    const sidebar = await $('[data-testid="sidebar"]')
    const isExpanded = await sidebar.getAttribute('data-state') === 'expanded'
    if (!isExpanded) {
      await toggle.click()
      await browser.pause(300)
    }

    const handle = await $('[data-testid="sidebar-resize-handle"]')
    await handle.waitForExist({ timeout: 5000 })

    // 2. Drag to 290px
    await dragResizeHandleTo(290)
    let renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 290, 'Sidebar width should resize to 290px')

    let prefs = await invokeGetPreferences('main')
    assert.equal(prefs.sidebarSeed.preferredWidth, 290, 'Persisted seed preferredWidth should be 290')
    assert.equal(prefs.sidebarSeed.open, true, 'Persisted seed open should be true')

    // 3. Drag to 120px -> clamped to 200px
    await dragResizeHandleTo(120)
    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 200, 'Sidebar width should clamp to minimum 200px')

    prefs = await invokeGetPreferences('main')
    assert.equal(prefs.sidebarSeed.preferredWidth, 200, 'Persisted seed preferredWidth should clamp to 200')

    // 4. Drag to 450px -> clamped to 360px
    await dragResizeHandleTo(450)
    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 360, 'Sidebar width should clamp to maximum 360px')

    prefs = await invokeGetPreferences('main')
    assert.equal(prefs.sidebarSeed.preferredWidth, 360, 'Persisted seed preferredWidth should clamp to 360')

    // Set to 300px for remaining tests
    await dragResizeHandleTo(300)

    // 5. Responsive clamp: resize viewport below 1024px (e.g. 800x600)
    await setLogicalViewport(800, 600)
    await browser.pause(300)

    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 205, 'Narrow viewport should clamp rendered width to compact 205px')

    // Preferred width and persisted seed must NOT be overwritten by responsive clamp
    prefs = await invokeGetPreferences('main')
    assert.equal(prefs.sidebarSeed.preferredWidth, 300, 'persisted seed must NOT be overwritten by responsive clamp')

    // Restore viewport to 1200x800
    await setLogicalViewport(1200, 800)
    await browser.pause(300)

    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 300, 'Rendered width must restore to preferred 300px when window widens')

    // 6. Remember OFF: open Settings, toggle OFF, verify current window kept, fresh window uses baseline
    await browser.keys(['Meta', ','])
    const settingsDialog = await $('[data-testid="settings-dialog"]')
    await settingsDialog.waitForExist({ timeout: 5000 })

    const rememberSwitch = await $('[data-testid="settings-remember-sidebar-switch"]')
    const isChecked = (await rememberSwitch.getAttribute('aria-checked')) === 'true'
    if (isChecked) {
      await rememberSwitch.click()
      await browser.pause(200)
    }

    const closeBtn = await $('[data-testid="settings-close-button"]')
    await closeBtn.click()
    await browser.pause(200)

    // Main window still open at 300px
    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 300, 'Main window must remain open at 300px after Remember is turned OFF')

    // Create fresh secondary window
    const secondLabel = await createEditorWindow('main')
    await browser.pause(600)

    // Second window must start with baseline collapsed / 232px / files
    const secondSidebarState = await browser.tauri.execute(
      () => {
        const sidebar = document.querySelector('[data-testid="sidebar"]') as HTMLElement | null
        const shell = document.querySelector('[data-testid="alizarin-shell"]') as HTMLElement | null
        return {
          isExpanded: sidebar?.getAttribute('data-state') === 'expanded',
          styleWidth: shell?.style.getPropertyValue('--sidebar-width') ?? '',
        }
      },
      withExecuteOptions({ windowLabel: secondLabel }),
    )
    assert.equal(secondSidebarState.isExpanded, false, 'Fresh window with Remember OFF must start collapsed')
    assert.equal(secondSidebarState.styleWidth, '232px', 'Fresh window with Remember OFF must start at 232px')

    await destroyEditorWindow(secondLabel, 'main')
    await browser.pause(300)

    // 7. Remember ON: open Settings in main window, toggle ON -> atomically captures main window's current state (open, 300px)
    await browser.keys(['Meta', ','])
    await settingsDialog.waitForExist({ timeout: 5000 })
    await rememberSwitch.click()
    await browser.pause(200)
    await closeBtn.click()
    await browser.pause(200)

    prefs = await invokeGetPreferences('main')
    assert.equal(prefs.rememberSidebarState, true, 'Remember should now be ON')
    assert.equal(prefs.sidebarSeed.open, true, 'Seed open should be true')
    assert.equal(prefs.sidebarSeed.preferredWidth, 300, 'Seed preferredWidth should be 300')

    // Create fresh secondary window with Remember ON
    const thirdLabel = await createEditorWindow('main')
    await browser.pause(600)

    const thirdSidebarState = await browser.tauri.execute(
      () => {
        const sidebar = document.querySelector('[data-testid="sidebar"]') as HTMLElement | null
        const shell = document.querySelector('[data-testid="alizarin-shell"]') as HTMLElement | null
        return {
          isExpanded: sidebar?.getAttribute('data-state') === 'expanded',
          styleWidth: shell?.style.getPropertyValue('--sidebar-width') ?? '',
        }
      },
      withExecuteOptions({ windowLabel: thirdLabel }),
    )
    assert.equal(thirdSidebarState.isExpanded, true, 'Fresh window with Remember ON must start open')
    assert.equal(thirdSidebarState.styleWidth, '300px', 'Fresh window with Remember ON must start at 300px')

    await destroyEditorWindow(thirdLabel, 'main')
  })
})
