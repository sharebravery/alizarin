import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import {
  type ElectronApplication,
  type Page,
  type JSHandle,
  expect,
  test,
  _electron as electron,
} from '@playwright/test'
import type { BrowserWindow } from 'electron'

const root = path.resolve(import.meta.dirname, '..', '..')
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'
let electronApp: ElectronApplication
let page: Page
let xvfbProcess: ChildProcess | undefined
const consoleErrors: string[] = []

function startXvfbOnLinux(): Promise<void> {
  if (process.platform !== 'linux' || process.env.DISPLAY) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    xvfbProcess = spawn('Xvfb', [':99', '-screen', '0', '1280x720x24', '-ac'], {
      stdio: 'ignore',
      detached: true,
    })

    xvfbProcess.once('error', reject)

    setTimeout(() => {
      process.env.DISPLAY = ':99'
      resolve()
    }, 500)
  })
}

test.beforeAll(async () => {
  test.setTimeout(30000)
  await startXvfbOnLinux()

  electronApp = await electron.launch({
    // No --no-sandbox: the app must boot under the Phase 1 security posture
    // (sandbox: true). Linux CI gets a display via Xvfb above.
    args: ['.'],
    cwd: root,
    env: { ...process.env, NODE_ENV: 'development' },
  })
  page = await electronApp.firstWindow()
  // Capture console errors / page errors so the editor can be checked for CSP
  // violations under the strict Phase 1 production CSP.
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.locator('.titlebar').waitFor()
  // Visual baseline: the approved v4 default state (sidebar collapsed, empty editor).
  await page.screenshot({ path: 'test/screenshots/default.png' })

  const mainWin: JSHandle<BrowserWindow> = await electronApp.browserWindow(page)
  await mainWin.evaluate(async (win) => {
    win.webContents.executeJavaScript('console.log("Execute JavaScript with e2e testing.")')
  })
})

test.afterAll(async () => {
  if (page) {
    await page.screenshot({ path: 'test/screenshots/e2e.png' })
    await page.close()
  }

  if (electronApp) {
    await electronApp.close()
  }

  if (xvfbProcess?.pid) {
    process.kill(-xvfbProcess.pid)
    xvfbProcess = undefined
  }
})

test.describe('[Alizarin] e2e smoke', () => {
  test('window title is Alizarin', async () => {
    expect(await page.title()).toBe('Alizarin')
  })

  test('application shell renders with no prototype-only UI', async () => {
    expect(await page.locator('.titlebar').count()).toBe(1)
    expect(await page.locator('.editor-pane').count()).toBe(1)
    await expect(page.locator('.ProseMirror')).toBeVisible()
    const bodyText = await page.evaluate(() => document.body.textContent || '')
    expect(bodyText).not.toContain('PROTOTYPE ONLY')
  })
})

test.describe('[Alizarin] Phase 2 - application shell', () => {
  test('sidebar is collapsed by default', async () => {
    const state = await page.locator('.shell').getAttribute('data-sidebar')
    expect(state).toBe('closed')
  })

  test('sidebar toggle expands then collapses the sidebar', async () => {
    const toggle = page.locator('[aria-label="Toggle sidebar"]')
    await toggle.click()
    expect(await page.locator('.shell').getAttribute('data-sidebar')).toBe('open')
    await toggle.click()
    expect(await page.locator('.shell').getAttribute('data-sidebar')).toBe('closed')
  })

  test('Cmd/Ctrl+Shift+L toggles the sidebar', async () => {
    await page.keyboard.press(`${MOD}+Shift+L`)
    expect(await page.locator('.shell').getAttribute('data-sidebar')).toBe('open')
    await page.keyboard.press(`${MOD}+Shift+L`)
    expect(await page.locator('.shell').getAttribute('data-sidebar')).toBe('closed')
  })

  test('overflow menu shows Toggle Sidebar only (Source Mode / Settings hidden until implemented)', async () => {
    await page.locator('[aria-label="More"]').click()
    const menuText = (await page.locator('.menu').textContent()) || ''
    expect(menuText).toContain('Toggle Sidebar')
    expect(menuText).not.toContain('Source Mode')
    expect(menuText).not.toContain('Settings')
    await page.keyboard.press('Escape')
    expect(await page.locator('.menu').count()).toBe(0)
  })

  test('sidebar Files/Outline tabs switch views', async () => {
    await page.locator('[aria-label="Toggle sidebar"]').click()
    const tabs = page.getByRole('tab')
    await tabs.nth(1).click() // Outline
    await expect(page.locator('.sidebar-empty-text')).toContainText('No document open')
    await tabs.nth(0).click() // Files
    await expect(page.locator('.sidebar-empty-text')).toContainText('No folder open')
    // Leave the sidebar closed for subsequent editor tests.
    await page.locator('[aria-label="Toggle sidebar"]').click()
  })
})

test.describe('[Alizarin] Phase 3 - editor', () => {
  test('editor mounts as a contenteditable ProseMirror surface', async () => {
    const pm = page.locator('.ProseMirror')
    await expect(pm).toBeVisible()
    await expect(pm).toHaveAttribute('contenteditable', 'true')
  })

  test('typing renders text', async () => {
    const pm = page.locator('.ProseMirror')
    await pm.click()
    await page.keyboard.press(`${MOD}+a`)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('Hello Alizarin')
    await expect(pm).toContainText('Hello Alizarin')
  })

  test('heading input rule renders an h1, and undo/redo restores it', async () => {
    const pm = page.locator('.ProseMirror')
    await pm.click()
    await page.keyboard.press(`${MOD}+a`)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('# A clean writing surface')
    await expect(pm.locator('h1')).toHaveText('A clean writing surface')

    await page.keyboard.press(`${MOD}+z`)
    await expect(pm.locator('h1')).toHaveCount(0)
    await page.keyboard.press(`${MOD}+Shift+z`)
    await expect(pm.locator('h1')).toHaveCount(1)
  })

  test('Chinese characters render without corruption', async () => {
    const pm = page.locator('.ProseMirror')
    await pm.click()
    await page.keyboard.press(`${MOD}+a`)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('中文输入测试')
    await expect(pm).toContainText('中文输入测试')
  })

  test('representative document renders styled Markdown elements', async () => {
    const pm = page.locator('.ProseMirror')
    await pm.click()
    await page.keyboard.press(`${MOD}+a`)
    await page.keyboard.press('Backspace')

    await page.keyboard.type('# A clean writing surface')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Markdown stays the source of truth. **Bold** and `code`.')
    await page.keyboard.press('Enter')
    await page.keyboard.type('- One item')
    await page.keyboard.press('Enter')
    await page.keyboard.type('- Another item')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('> Pure white is the default.')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('中文与 English 自然共存。')
    await page.screenshot({ path: 'test/screenshots/editor.png' })

    await expect(pm.locator('h1')).toHaveCount(1)
    await expect(pm.locator('strong')).toHaveCount(1)
    await expect(pm.locator('code')).toHaveCount(1)
    await expect(pm.locator('blockquote')).toHaveCount(1)
    await expect(pm).toContainText('中文')
  })

  test('fenced code block input rule renders a pre', async () => {
    const pm = page.locator('.ProseMirror')
    await pm.click()
    await page.keyboard.press(`${MOD}+a`)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('```ts')
    await page.keyboard.press('Enter')
    await page.keyboard.type('const x = 1')
    await expect(pm.locator('pre')).toHaveCount(1)
  })

  test('no CSP violations from the editor', async () => {
    // Give deferred console errors a moment to surface.
    await page.waitForTimeout(500)
    const csp = consoleErrors.filter((e) => /Content Security Policy|Refused to/i.test(e))
    expect(csp).toEqual([])
  })
})

test.describe('[Alizarin] Phase 1 - security baseline and typed bridge', () => {
  test('window.desktop is exposed as an object', async () => {
    const type = await page.evaluate(() => typeof (window as any).desktop)
    expect(type).toBe('object')
  })

  test('generic window.ipcRenderer is not exposed to the renderer', async () => {
    const type = await page.evaluate(() => typeof (window as any).ipcRenderer)
    expect(type).toBe('undefined')
  })

  test('renderer has no Node.js require (nodeIntegration false + sandbox)', async () => {
    const type = await page.evaluate(() => typeof (window as any).require)
    expect(type).toBe('undefined')
  })

  test('app.getPlatform() reaches main and returns platform metadata', async () => {
    const info = await page.evaluate(() =>
      (window as any).desktop.app.getPlatform(),
    )
    expect(info).toBeTruthy()
    expect(info.platform).toBe(process.platform)
    expect(typeof info.arch).toBe('string')
    expect(typeof info.electron).toBe('string')
    expect(typeof info.appVersion).toBe('string')
  })

  test('window.desktop exposes no generic invoke(channel) escape hatch', async () => {
    const desktop = await page.evaluate(() => (window as any).desktop)
    expect(desktop.invoke).toBeUndefined()
    expect(desktop.files).toBeUndefined() // files.* arrive in Phase 4
  })
})
