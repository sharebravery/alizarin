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
let electronApp: ElectronApplication
let page: Page
let xvfbProcess: ChildProcess | undefined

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
    const title = await page.title()
    expect(title).toBe('Alizarin')
  })

  test('cleaned shell loads without template demo UI', async () => {
    const h1 = await page.$('h1')
    const text = await h1?.textContent()
    expect(text).toBe('Alizarin')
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
