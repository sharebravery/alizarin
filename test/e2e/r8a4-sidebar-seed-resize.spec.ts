// R8A4 Real-Tauri macOS WDIO Verification Spec.
//
// Verifies the frozen A4 invariants against the real compiled Tauri binary on macOS:
//   1. Real mouse pointer drag on sidebar divider changes rendered width
//   2. Clamping to 200px (min) and 360px (max)
//   3. Pointer release persists updated seed to Rust preferences
//   4. Responsive effective width:
//      - preferred=200 is NOT widened on narrow viewport (<1024px)
//      - preferred=300 is clamped to 205px on narrow viewport, and restores to 300px on wide viewport
//      - persisted seed in Rust preferences is never overwritten by responsive compact clamp
//   5. Complete sidebarSeed verification:
//      - Remember OFF fresh window: collapsed / 232px / Files
//      - Remember OFF -> ON atomically captures main window state (open, non-default width, Outline)
//      - Remember ON fresh window: open / non-default width / Outline verified in second renderer

import assert from 'node:assert'
import { execFileSync, execSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { withExecuteOptions } from '@wdio/tauri-service'
import { setLogicalViewport } from './viewport'
import { normalizeMainWindow } from './state'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const NATIVE_DRAG_BIN = path.resolve(__dirname, 'native-drag')

// Compile native-drag Swift helper if not already compiled
try {
  execSync(`swiftc -O ${path.resolve(__dirname, 'native-drag.swift')} -o ${NATIVE_DRAG_BIN}`)
} catch (e) {
  console.warn('Failed to compile native-drag helper:', e)
}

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

async function dragResizeHandleTo(targetX: number): Promise<void> {
  const handle = await $('[data-testid="sidebar-resize-handle"]')
  await handle.waitForExist({ timeout: 5000 })
  const loc = await handle.getLocation()
  const size = await handle.getSize()
  const currentWidth = await getSidebarRenderedWidth('main')
  const deltaX = Math.round(targetX - currentWidth)

  const relStartX = Math.round(loc.x + size.width / 2)
  const relStartY = Math.round(loc.y + size.height / 2)
  const relEndX = relStartX + deltaX

  execFileSync(NATIVE_DRAG_BIN, [
    String(relStartX),
    String(relStartY),
    String(relEndX),
    String(relStartY),
    '15',
    '10',
  ])
  await browser.pause(400)
}

describe('R8A4 Real-Tauri Sidebar Seed + Resize (macOS)', () => {
  before(async () => {
    await browser.tauri.switchWindow('main')
    await setLogicalViewport(1200, 800)
    await normalizeMainWindow()
  })

  it('diagnoses harness limitation: W3C actions emit synthetic untrusted MouseEvents without PointerEvents', async () => {
    // 1. Reset diagnostic event log in window
    await browser.execute(() => {
      const w = window as unknown as Record<string, unknown>
      w.__DIAG_EVENTS__ = []
      const log = (e: Event) => {
        ;(w.__DIAG_EVENTS__ as string[]).push(`${e.type}:isTrusted=${e.isTrusted}`)
      }
      window.addEventListener('mousedown', log, { capture: true, once: true })
      window.addEventListener('pointerdown', log, { capture: true, once: true })
    })

    // 2. Perform W3C pointer action via driver
    await browser.performActions([
      {
        type: 'pointer',
        id: 'diag-mouse',
        parameters: { pointerType: 'mouse' },
        actions: [
          { type: 'pointerMove', duration: 0, origin: 'viewport', x: 231, y: 400 },
          { type: 'pointerDown', button: 0 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ])
    await browser.releaseActions()
    await browser.pause(100)

    const w3cEvents = await browser.execute(() => {
      return (window as unknown as Record<string, unknown>).__DIAG_EVENTS__ as string[]
    })
    // W3C performActions through tauri-plugin-wdio-webdriver produces mousedown (isTrusted=false) but NOT pointerdown:
    assert.ok(
      w3cEvents.some((ev) => ev.startsWith('mousedown:isTrusted=false')),
      'Harness limitation confirmed: W3C actions emit synthetic mousedown(isTrusted=false)',
    )
    assert.ok(
      !w3cEvents.some((ev) => ev.startsWith('pointerdown')),
      'Harness limitation confirmed: W3C actions do not emit PointerEvent in WKWebView',
    )
  })

  it('diagnoses native macOS CGEvent input: posts system-level events that produce trusted PointerEvents (isTrusted=true) in WKWebView', async () => {
    // 1. Listen for trusted pointer events on window
    await browser.execute(() => {
      const w = window as unknown as Record<string, unknown>
      w.__NATIVE_DIAG_EVENTS__ = []
      const log = (e: Event) => {
        ;(w.__NATIVE_DIAG_EVENTS__ as string[]).push(`${e.type}:isTrusted=${e.isTrusted}`)
      }
      window.addEventListener('pointerdown', log, { capture: true, once: true })
      window.addEventListener('pointermove', log, { capture: true, once: true })
      window.addEventListener('pointerup', log, { capture: true, once: true })
    })

    // 2. Perform a tiny native drag on workspace area
    execFileSync(NATIVE_DRAG_BIN, ['500', '400', '510', '400', '5', '10'])
    await browser.pause(200)

    const nativeEvents = await browser.execute(() => {
      return (window as unknown as Record<string, unknown>).__NATIVE_DIAG_EVENTS__ as string[]
    })
    // Real CGEvent input under Accessibility permission emits trusted PointerEvents into WKWebView:
    assert.ok(
      nativeEvents.some((ev) => ev === 'pointerdown:isTrusted=true'),
      'Native CGEvent emits trusted pointerdown (isTrusted=true)',
    )
    assert.ok(
      nativeEvents.some((ev) => ev === 'pointermove:isTrusted=true'),
      'Native CGEvent emits trusted pointermove (isTrusted=true)',
    )
    assert.ok(
      nativeEvents.some((ev) => ev === 'pointerup:isTrusted=true'),
      'Native CGEvent emits trusted pointerup (isTrusted=true)',
    )
  })

  it('verifies real divider pointer drag, 200..360 clamping, responsive clamp, and full sidebarSeed propagation', async () => {
    // Reset preferences to known baseline before test
    await browser.tauri.execute(
      (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }) =>
        tauri.core.invoke('update_preferences', {
          update: {
            rememberSidebarState: true,
            sidebarSeed: { open: false, preferredWidth: 232, view: 'files' },
          },
        }),
      withExecuteOptions({ windowLabel: 'main' }),
    )
    await browser.pause(200)

    // 1. Open Sidebar
    const toggle = await $('[data-testid="sidebar-toggle"]')
    const sidebar = await $('[data-testid="sidebar"]')
    const isExpanded = (await sidebar.getAttribute('data-state')) === 'expanded'
    if (!isExpanded) {
      await toggle.click()
      await browser.pause(300)
    }

    const handle = await $('[data-testid="sidebar-resize-handle"]')
    await handle.waitForExist({ timeout: 5000 })
    const loc = await handle.getLocation()
    const size = await handle.getSize()
    const startX = Math.round(loc.x + size.width / 2)
    const startY = Math.round(loc.y + size.height / 2)

    await dragResizeHandleTo(290)
    let renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 290, 'Sidebar width should resize to 290px via real mouse drag')

    let prefs = await invokeGetPreferences('main')
    assert.equal(prefs.sidebarSeed.preferredWidth, 290, 'Persisted seed preferredWidth should be 290')
    assert.equal(prefs.sidebarSeed.open, true, 'Persisted seed open should be true')

    // 3. Real mouse drag to 120px -> clamped to 200px
    await dragResizeHandleTo(120)
    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 200, 'Sidebar width should clamp to minimum 200px')

    prefs = await invokeGetPreferences('main')
    assert.equal(prefs.sidebarSeed.preferredWidth, 200, 'Persisted seed preferredWidth should clamp to 200')

    // 4. Real mouse drag to 450px -> clamped to 360px
    await dragResizeHandleTo(450)
    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 360, 'Sidebar width should clamp to maximum 360px')

    prefs = await invokeGetPreferences('main')
    assert.equal(prefs.sidebarSeed.preferredWidth, 360, 'Persisted seed preferredWidth should clamp to 360')

    // 5. Responsive effective width:
    // Case A: preferred=200 on narrow viewport is NOT widened to 205
    await dragResizeHandleTo(200)
    await setLogicalViewport(800, 600)
    await browser.pause(300)

    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 200, 'Preferred width 200px must not be widened on narrow viewport')

    // Case B: preferred=300 on narrow viewport clamps to 205, and restores to 300 on wide viewport
    await setLogicalViewport(1200, 800)
    await browser.pause(300)
    await dragResizeHandleTo(300)

    await setLogicalViewport(800, 600)
    await browser.pause(300)

    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 205, 'Narrow viewport should clamp rendered width to compact 205px when preferred is 300px')

    prefs = await invokeGetPreferences('main')
    assert.equal(prefs.sidebarSeed.preferredWidth, 300, 'Persisted seed must NOT be overwritten by responsive compact clamp')

    // Restore viewport to 1200x800
    await setLogicalViewport(1200, 800)
    await browser.pause(300)

    renderedWidth = await getSidebarRenderedWidth('main')
    assert.equal(renderedWidth, 300, 'Rendered width must restore to preferred 300px when window widens')

    // 6. Complete sidebarSeed verification:
    // Turn Remember OFF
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

    // Create fresh secondary window with Remember OFF
    const secondLabel = await createEditorWindow('main')
    await browser.pause(600)

    // Second window must start with baseline collapsed / 232px / Files
    const secondSidebarState = await browser.tauri.execute(
      () => {
        const sidebar = document.querySelector('[data-testid="sidebar"]') as HTMLElement | null
        const shell = document.querySelector('[data-testid="alizarin-shell"]') as HTMLElement | null
        const filesTab = document.querySelector('[data-testid="sidebar-tab-files"]') as HTMLElement | null
        const outlineTab = document.querySelector('[data-testid="sidebar-tab-outline"]') as HTMLElement | null
        const isFilesActive =
          filesTab?.getAttribute('aria-selected') === 'true' ||
          filesTab?.hasAttribute('data-composite-item-active') ||
          filesTab?.hasAttribute('data-selected')
        const isOutlineActive =
          outlineTab?.getAttribute('aria-selected') === 'true' ||
          outlineTab?.hasAttribute('data-composite-item-active') ||
          outlineTab?.hasAttribute('data-selected')
        return {
          isExpanded: sidebar?.getAttribute('data-state') === 'expanded',
          styleWidth: shell?.style.getPropertyValue('--sidebar-width') ?? '',
          activeTab: isFilesActive ? 'files' : (isOutlineActive ? 'outline' : 'unknown'),
        }
      },
      withExecuteOptions({ windowLabel: secondLabel }),
    )
    assert.equal(secondSidebarState.isExpanded, false, 'Fresh window with Remember OFF must start collapsed')
    assert.equal(secondSidebarState.styleWidth, '232px', 'Fresh window with Remember OFF must start at 232px')
    assert.equal(secondSidebarState.activeTab, 'files', 'Fresh window with Remember OFF must start on Files tab')

    await destroyEditorWindow(secondLabel, 'main')
    await browser.pause(300)

    // In Main: set to open, adjust to 290px, switch to Outline
    await dragResizeHandleTo(290)
    const outlineTab = await $('[data-testid="sidebar-tab-outline"]')
    await outlineTab.click()
    await browser.pause(200)

    // Now turn Remember OFF -> ON in Settings (atomically seeds main window state)
    await browser.keys(['Meta', ','])
    await settingsDialog.waitForExist({ timeout: 5000 })
    await rememberSwitch.click()
    await browser.pause(200)
    await closeBtn.click()
    await browser.pause(200)

    prefs = await invokeGetPreferences('main')
    assert.equal(prefs.rememberSidebarState, true, 'Remember should now be ON')
    assert.equal(prefs.sidebarSeed.open, true, 'Seed open should be true')
    assert.equal(prefs.sidebarSeed.preferredWidth, 290, 'Seed preferredWidth should be 290')
    assert.equal(prefs.sidebarSeed.view, 'outline', 'Seed view should be outline')

    // Create fresh secondary window with Remember ON
    const thirdLabel = await createEditorWindow('main')
    await browser.pause(600)

    // Second renderer must directly show: open: true, 290px, Outline tab!
    const thirdSidebarState = await browser.tauri.execute(
      () => {
        const sidebar = document.querySelector('[data-testid="sidebar"]') as HTMLElement | null
        const shell = document.querySelector('[data-testid="alizarin-shell"]') as HTMLElement | null
        const filesTab = document.querySelector('[data-testid="sidebar-tab-files"]') as HTMLElement | null
        const outlineTab = document.querySelector('[data-testid="sidebar-tab-outline"]') as HTMLElement | null
        const isOutlineActive =
          outlineTab?.getAttribute('aria-selected') === 'true' ||
          outlineTab?.hasAttribute('data-composite-item-active') ||
          outlineTab?.hasAttribute('data-selected')
        const isFilesActive =
          filesTab?.getAttribute('aria-selected') === 'true' ||
          filesTab?.hasAttribute('data-composite-item-active') ||
          filesTab?.hasAttribute('data-selected')
        return {
          isExpanded: sidebar?.getAttribute('data-state') === 'expanded',
          styleWidth: shell?.style.getPropertyValue('--sidebar-width') ?? '',
          activeTab: isOutlineActive ? 'outline' : (isFilesActive ? 'files' : 'unknown'),
        }
      },
      withExecuteOptions({ windowLabel: thirdLabel }),
    )
    assert.equal(thirdSidebarState.isExpanded, true, 'Fresh window with Remember ON must start open')
    assert.equal(thirdSidebarState.styleWidth, '290px', 'Fresh window with Remember ON must start at 290px')
    assert.equal(thirdSidebarState.activeTab, 'outline', 'Fresh window with Remember ON must start on Outline tab')

    await destroyEditorWindow(thirdLabel, 'main')
  })

  after(async () => {
    // Restore default sidebar state and preferences
    await browser.tauri.execute(
      (tauri: { core: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }) =>
        tauri.core.invoke('update_preferences', {
          update: {
            rememberSidebarState: false,
            sidebarSeed: {
              open: false,
              preferredWidth: 232,
              view: 'files',
            },
          },
        }),
      withExecuteOptions({ windowLabel: 'main' }),
    )
    await normalizeMainWindow()
  })
})
