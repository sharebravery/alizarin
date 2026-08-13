import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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
let tmpDir: string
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

/** Stub the native Open File dialog to return a fixed path (or canceled). */
async function stubOpenDialog(filePath: string | null): Promise<void> {
  await electronApp.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = () =>
      Promise.resolve(
        p == null
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [p] },
      )
  }, filePath)
}

/** Stub the native Save As dialog to return a fixed path (or canceled). */
async function stubSaveDialog(filePath: string | null): Promise<void> {
  await electronApp.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = () =>
      Promise.resolve(
        p == null
          ? { canceled: true, filePath: undefined }
          : { canceled: false, filePath: p },
      )
  }, filePath)
}

/** Stub the dirty-guard prompt to return a fixed Save/Discard/Cancel choice. */
async function stubDiscardChoice(choice: 'save' | 'discard' | 'cancel'): Promise<void> {
  const response = choice === 'save' ? 0 : choice === 'discard' ? 1 : 2
  await electronApp.evaluate(({ dialog }, r) => {
    dialog.showMessageBox = () => Promise.resolve({ response: r, checkboxChecked: false })
  }, response)
}

test.beforeAll(async () => {
  test.setTimeout(30000)
  await startXvfbOnLinux()
  tmpDir = mkdtempSync(path.join(tmpdir(), 'alizarin-e2e-'))

  electronApp = await electron.launch({
    // No --no-sandbox: the app must boot under the Phase 1 security posture
    // (sandbox: true). Linux CI gets a display via Xvfb above.
    args: ['.'],
    cwd: root,
    env: { ...process.env, NODE_ENV: 'development' },
  })
  page = await electronApp.firstWindow()
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  // Default dirty-guard resolution: silently discard. This preserves the pre-4.7
  // behavior for existing tests that press New/Open while a document is dirty;
  // the dedicated Phase 4.7 tests override this per-test via stubDiscardChoice.
  await electronApp.evaluate(({ dialog }) => {
    dialog.showMessageBox = () => Promise.resolve({ response: 1, checkboxChecked: false })
  })

  await page.locator('.titlebar').waitFor()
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
  if (tmpDir) {
    rmSync(tmpDir, { recursive: true, force: true })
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
    await page.screenshot({ path: 'test/screenshots/sidebar.png' })
    await toggle.click()
    expect(await page.locator('.shell').getAttribute('data-sidebar')).toBe('closed')
  })

  test('Cmd/Ctrl+Shift+L toggles the sidebar', async () => {
    await page.keyboard.press(`${MOD}+Shift+L`)
    expect(await page.locator('.shell').getAttribute('data-sidebar')).toBe('open')
    await page.keyboard.press(`${MOD}+Shift+L`)
    expect(await page.locator('.shell').getAttribute('data-sidebar')).toBe('closed')
  })

  test('overflow menu shows file commands + Toggle Sidebar (no Source/Settings yet)', async () => {
    await page.locator('[aria-label="More"]').click()
    const menuText = (await page.locator('.menu').textContent()) || ''
    expect(menuText).toContain('New Document')
    expect(menuText).toContain('Open File')
    expect(menuText).toContain('Save')
    expect(menuText).toContain('Save As')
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
    await page.waitForTimeout(500)
    const csp = consoleErrors.filter((e) => /Content Security Policy|Refused to/i.test(e))
    expect(csp).toEqual([])
  })
})

test.describe('[Alizarin] Phase 4 - file lifecycle', () => {
  test('new document, edit, Save As writes the file and clears dirty', async () => {
    const docPath = path.join(tmpDir, 'a.md')
    await stubSaveDialog(docPath)

    await page.keyboard.press(`${MOD}+n`)
    await page.locator('.ProseMirror').click()
    await page.keyboard.type('# Hello Alizarin')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Some content.')

    // Untitled + dirty before save
    await expect(page.locator('.doc-title .doc-name')).toHaveText('Untitled')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(1)

    // Save (untitled -> Save As via the mocked dialog)
    await page.keyboard.press(`${MOD}+s`)
    await expect(page.locator('.doc-title .doc-name')).toHaveText('a.md')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(0)

    // File on disk has the content (write was real, not optimistic)
    expect(existsSync(docPath)).toBe(true)
    const onDisk = readFileSync(docPath, 'utf8')
    expect(onDisk).toContain('Hello Alizarin')
    expect(onDisk).toContain('Some content.')
  })

  test('open loads the file content into the editor', async () => {
    await stubOpenDialog(path.join(tmpDir, 'a.md'))
    await page.keyboard.press(`${MOD}+n`)
    await page.keyboard.press(`${MOD}+o`)
    await expect(page.locator('.ProseMirror')).toContainText('Hello Alizarin')
    await expect(page.locator('.doc-title .doc-name')).toHaveText('a.md')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(0)
  })

  test('edit, save, reopen preserves content', async () => {
    // a.md is open from the previous test.
    await page.locator('.ProseMirror').click()
    await page.keyboard.type(' MARKER_EDIT')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(1)
    await page.keyboard.press(`${MOD}+s`)
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(0)

    await page.keyboard.press(`${MOD}+n`)
    await page.keyboard.press(`${MOD}+o`)
    await expect(page.locator('.ProseMirror')).toContainText('MARKER_EDIT')
  })

  test('a failed write is reported as an error, never as success', async () => {
    const badPath = path.join(tmpDir, 'no-such-dir', 'b.md')
    await stubSaveDialog(badPath)
    await page.keyboard.press(`${MOD}+n`)
    await page.locator('.ProseMirror').click()
    await page.keyboard.type('fail test')
    await page.keyboard.press(`${MOD}+s`)

    await expect(page.locator('.toast-error')).toBeVisible()
    await expect(page.locator('.toast-error')).toContainText('Save failed')
    // Not shown as saved: still Untitled, file not created
    await expect(page.locator('.doc-title .doc-name')).toHaveText('Untitled')
    expect(existsSync(badPath)).toBe(false)
  })

  test('saveFile refuses a path not authorized via Open/Save As', async () => {
    const unauthorized = path.join(tmpDir, 'unauthorized.md')
    const result = await page.evaluate(
      (p) => (window as any).desktop.files.saveFile({ path: p, content: 'nope' }),
      unauthorized,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toBe('write-failed')
    expect(existsSync(unauthorized)).toBe(false)
  })

  test('saveFile accepts a non-canonical path that resolves to an authorized one', async () => {
    const docPath = path.join(tmpDir, 'canonical.md')
    await stubSaveDialog(docPath)
    await page.keyboard.press(`${MOD}+n`)
    await page.locator('.ProseMirror').click()
    await page.keyboard.type('canonical test')
    await page.keyboard.press(`${MOD}+s`) // Save As -> authorizes canonical.md
    await expect(page.locator('.doc-title .doc-name')).toHaveText('canonical.md')

    // A non-canonical path (with ./) resolves to the authorized canonical.md.
    const nonCanonical = `${tmpDir}/./canonical.md`
    const result = await page.evaluate(
      (p) => (window as any).desktop.files.saveFile({ path: p, content: 'via non-canonical' }),
      nonCanonical,
    )
    expect(result.ok).toBe(true)
    expect(readFileSync(docPath, 'utf8')).toBe('via non-canonical')
  })
})

test.describe('[Alizarin] Phase 4.6 - multi-window', () => {
  test('New Window creates a second window with an independent editor', async () => {
    await page.evaluate(() => (window as any).desktop.app.newWindow())
    await expect.poll(() => electronApp.windows().length).toBe(2)

    const page2 = electronApp.windows()[1]
    await page2.locator('.ProseMirror').waitFor()

    await page.locator('.ProseMirror').click()
    await page.keyboard.press(`${MOD}+a`)
    await page.keyboard.press('Backspace')
    await page.keyboard.type('window one content')
    await expect(page.locator('.ProseMirror')).toContainText('window one content')

    await page2.locator('.ProseMirror').click()
    await page2.keyboard.type('window two content')
    await expect(page2.locator('.ProseMirror')).toContainText('window two content')
    await expect(page.locator('.ProseMirror')).not.toContainText('window two content')

    await page2.close()
    await expect.poll(() => electronApp.windows().length).toBe(1)
  })

  test('closing one window leaves the other usable, and recreation is safe', async () => {
    // Regression: create window 2, close it (registry cleanup), window 1 stays
    // usable, then recreate a window without an uncaught "destroyed" exception.
    await page.evaluate(() => (window as any).desktop.app.newWindow())
    await expect.poll(() => electronApp.windows().length).toBe(2)
    const page2 = electronApp.windows()[1]
    await page2.locator('.ProseMirror').waitFor()
    await page2.close()
    await expect.poll(() => electronApp.windows().length).toBe(1)

    await page.locator('.ProseMirror').click()
    await page.keyboard.type(' still usable')
    await expect(page.locator('.ProseMirror')).toContainText('still usable')

    // Recreate + close again: no "Object has been destroyed" crash.
    await page.evaluate(() => (window as any).desktop.app.newWindow())
    await expect.poll(() => electronApp.windows().length).toBe(2)
    await electronApp.windows()[1].locator('.ProseMirror').waitFor()
    await electronApp.windows()[1].close()
    await expect.poll(() => electronApp.windows().length).toBe(1)
  })

  test('window-scoped authorization: one window cannot save another window\'s file', async () => {
    const ownerPath = path.join(tmpDir, 'owner.md')
    writeFileSync(ownerPath, '# owner')
    await stubOpenDialog(ownerPath)
    await page.keyboard.press(`${MOD}+o`)
    await expect(page.locator('.doc-title .doc-name')).toHaveText('owner.md')

    await page.evaluate(() => (window as any).desktop.app.newWindow())
    await expect.poll(() => electronApp.windows().length).toBe(2)
    const page2 = electronApp.windows()[1]
    await page2.locator('.ProseMirror').waitFor()

    const result = await page2.evaluate(
      (p) => (window as any).desktop.files.saveFile({ path: p, content: 'sneaky' }),
      ownerPath,
    )
    expect(result.ok).toBe(false)
    expect(readFileSync(ownerPath, 'utf8')).toBe('# owner')

    await page2.close()
    await expect.poll(() => electronApp.windows().length).toBe(1)
  })

  test('duplicate open of an active file routes to its existing owner window', async () => {
    // Self-contained setup: create + open owner.md in window 1.
    const ownerPath = path.join(tmpDir, 'owner.md')
    writeFileSync(ownerPath, '# owner')
    await stubOpenDialog(ownerPath)
    await page.keyboard.press(`${MOD}+o`)
    await expect(page.locator('.doc-title .doc-name')).toHaveText('owner.md')

    await page.evaluate(() => (window as any).desktop.app.newWindow())
    await expect.poll(() => electronApp.windows().length).toBe(2)
    const page2 = electronApp.windows()[1]
    await page2.locator('.ProseMirror').waitFor()
    await page2.locator('.ProseMirror').click()
    await page2.keyboard.type('window two stays')

    await stubOpenDialog(ownerPath)
    await page2.keyboard.press(`${MOD}+o`)

    await expect(page2.locator('.ProseMirror')).toContainText('window two stays')
    await expect(page2.locator('.ProseMirror')).not.toContainText('owner')

    await page2.close()
    await expect.poll(() => electronApp.windows().length).toBe(1)
  })

  test('New Document releases the old active file so another window can open it', async () => {
    // Self-contained setup: open owner.md in window 1.
    const ownerPath = path.join(tmpDir, 'owner.md')
    writeFileSync(ownerPath, '# owner')
    await stubOpenDialog(ownerPath)
    await page.keyboard.press(`${MOD}+o`)
    await expect(page.locator('.doc-title .doc-name')).toHaveText('owner.md')

    // New Document releases the active-file ownership.
    await page.keyboard.press(`${MOD}+n`)
    await expect(page.locator('.doc-title .doc-name')).toHaveText('Untitled')
    await page.waitForTimeout(300) // let the clearActiveFile IPC complete

    // Window 2 opens owner.md normally (not routed back to window 1).
    await page.evaluate(() => (window as any).desktop.app.newWindow())
    await expect.poll(() => electronApp.windows().length).toBe(2)
    const page2 = electronApp.windows()[1]
    await page2.locator('.ProseMirror').waitFor()
    await stubOpenDialog(ownerPath)
    await page2.keyboard.press(`${MOD}+o`)
    await expect(page2.locator('.doc-title .doc-name')).toHaveText('owner.md')
    await expect(page2.locator('.ProseMirror')).toContainText('owner')

    await page2.close()
    await expect.poll(() => electronApp.windows().length).toBe(1)
  })

  test('Save As to an already-active file is blocked and keeps the owner', async () => {
    // Self-contained: window 1 opens owner.md.
    const ownerPath = path.join(tmpDir, 'owner.md')
    writeFileSync(ownerPath, '# owner')
    await stubOpenDialog(ownerPath)
    await page.keyboard.press(`${MOD}+o`)
    await expect(page.locator('.doc-title .doc-name')).toHaveText('owner.md')

    // Window 2 tries Save As to the same owner.md.
    await page.evaluate(() => (window as any).desktop.app.newWindow())
    await expect.poll(() => electronApp.windows().length).toBe(2)
    const page2 = electronApp.windows()[1]
    await page2.locator('.ProseMirror').waitFor()
    await page2.locator('.ProseMirror').click()
    await page2.keyboard.type('B content')

    await stubSaveDialog(ownerPath)
    await page2.keyboard.press(`${MOD}+Shift+s`)

    // Disk unchanged; window 2 stays Untitled (does not gain ownership).
    await expect(page2.locator('.doc-title .doc-name')).toHaveText('Untitled')
    expect(readFileSync(ownerPath, 'utf8')).toBe('# owner')

    await page2.close()
    await expect.poll(() => electronApp.windows().length).toBe(1)
  })

  test('stale authorization does not allow saving a file released to another window', async () => {
    // A (window 1) opens owner.md, then New Document (releases activeFile).
    const ownerPath = path.join(tmpDir, 'owner.md')
    writeFileSync(ownerPath, '# owner')
    await stubOpenDialog(ownerPath)
    await page.keyboard.press(`${MOD}+o`)
    await expect(page.locator('.doc-title .doc-name')).toHaveText('owner.md')

    await page.keyboard.press(`${MOD}+n`)
    await expect(page.locator('.doc-title .doc-name')).toHaveText('Untitled')
    await page.waitForTimeout(300) // clearActiveFile IPC completes

    // B (window 2) opens owner.md, becoming its owner.
    await page.evaluate(() => (window as any).desktop.app.newWindow())
    await expect.poll(() => electronApp.windows().length).toBe(2)
    const page2 = electronApp.windows()[1]
    await page2.locator('.ProseMirror').waitFor()
    await stubOpenDialog(ownerPath)
    await page2.keyboard.press(`${MOD}+o`)
    await expect(page2.locator('.doc-title .doc-name')).toHaveText('owner.md')

    // A (window 1) directly saves to owner.md with a stale authorization.
    const result = await page.evaluate(
      (p) => (window as any).desktop.files.saveFile({ path: p, content: 'stale sneaky' }),
      ownerPath,
    )
    expect(result.ok).toBe(false)
    expect(readFileSync(ownerPath, 'utf8')).toBe('# owner') // disk unchanged

    await page2.close()
    await expect.poll(() => electronApp.windows().length).toBe(1)
  })

  test('prepareOpen returns typed canceled / read-failed outcomes', async () => {
    await electronApp.evaluate(({ dialog }) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: true, filePaths: [] })
    })
    const canceled = await page.evaluate(() => (window as any).desktop.files.prepareOpen())
    expect(canceled.ok).toBe(false)
    if (!canceled.ok) expect(canceled.error).toBe('canceled')

    await stubOpenDialog(path.join(tmpDir, 'missing.md'))
    const failed = await page.evaluate(() => (window as any).desktop.files.prepareOpen())
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error).toBe('read-failed')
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
    const info = await page.evaluate(() => (window as any).desktop.app.getPlatform())
    expect(info).toBeTruthy()
    expect(info.platform).toBe(process.platform)
    expect(typeof info.arch).toBe('string')
    expect(typeof info.electron).toBe('string')
    expect(typeof info.appVersion).toBe('string')
  })

  test('window.desktop is a narrow typed bridge (no generic invoke, no raw fs)', async () => {
    // Check types inside the renderer (functions do not survive serialization
    // back to the test runner, so inspect them in-page and return strings).
    const info = await page.evaluate(() => {
      const d = (window as any).desktop
      return {
        invoke: typeof d.invoke,
        files: typeof d.files,
        newWindow: typeof d.app?.newWindow,
        prepareOpen: typeof d.files?.prepareOpen,
        commitOpen: typeof d.files?.commitOpen,
        abortOpen: typeof d.files?.abortOpen,
        saveFile: typeof d.files?.saveFile,
        saveFileAs: typeof d.files?.saveFileAs,
        confirmDiscard: typeof d.files?.confirmDiscard,
        readFile: typeof d.files?.readFile,
        openFolder: typeof d.files?.openFolder,
      }
    })
    expect(info.invoke).toBe('undefined')
    expect(info.files).toBe('object')
    expect(info.newWindow).toBe('function')
    expect(info.prepareOpen).toBe('function')
    expect(info.commitOpen).toBe('function')
    expect(info.abortOpen).toBe('function')
    expect(info.saveFile).toBe('function')
    expect(info.saveFileAs).toBe('function')
    expect(info.confirmDiscard).toBe('function')
    // readFile/openFolder arrive in Phase 6; no raw filesystem on the renderer.
    expect(info.readFile).toBe('undefined')
    expect(info.openFolder).toBe('undefined')
  })
})

test.describe('[Alizarin] Phase 4.7 - document lifecycle', () => {
  test('dirty New with Cancel keeps the document unchanged', async () => {
    await stubDiscardChoice('discard')
    await page.keyboard.press(`${MOD}+n`)
    await page.locator('.ProseMirror').click()
    await page.keyboard.type('dirty content')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(1)

    await stubDiscardChoice('cancel')
    await page.keyboard.press(`${MOD}+n`)
    await page.waitForTimeout(200)

    await expect(page.locator('.doc-title .doc-name')).toHaveText('Untitled')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(1)
    await expect(page.locator('.ProseMirror')).toContainText('dirty content')
  })

  test('dirty New with Discard switches to a fresh untitled document', async () => {
    await stubDiscardChoice('discard')
    await page.keyboard.press(`${MOD}+n`)
    await page.locator('.ProseMirror').click()
    await page.keyboard.type('to be discarded')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(1)

    await stubDiscardChoice('discard')
    await page.keyboard.press(`${MOD}+n`)

    await expect(page.locator('.doc-title .doc-name')).toHaveText('Untitled')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(0)
    await expect(page.locator('.ProseMirror')).not.toContainText('to be discarded')
  })

  test('dirty New with Save writes the document before switching', async () => {
    await stubDiscardChoice('discard')
    await page.keyboard.press(`${MOD}+n`)
    await page.locator('.ProseMirror').click()
    await page.keyboard.type('saved content')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(1)

    const docPath = path.join(tmpDir, 'guard-save.md')
    await stubDiscardChoice('save')
    await stubSaveDialog(docPath)
    await page.keyboard.press(`${MOD}+n`)

    await expect(page.locator('.doc-title .doc-name')).toHaveText('Untitled')
    expect(existsSync(docPath)).toBe(true)
    expect(readFileSync(docPath, 'utf8')).toContain('saved content')
  })

  test('dirty Open with Cancel keeps the current document', async () => {
    await stubDiscardChoice('discard')
    await page.keyboard.press(`${MOD}+n`)
    await page.locator('.ProseMirror').click()
    await page.keyboard.type('keep me')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(1)

    await stubDiscardChoice('cancel')
    await page.keyboard.press(`${MOD}+o`)
    await page.waitForTimeout(200)

    await expect(page.locator('.doc-title .doc-name')).toHaveText('Untitled')
    await expect(page.locator('.ProseMirror')).toContainText('keep me')
  })

  test('dirty Open with a failed save does not switch documents', async () => {
    await stubDiscardChoice('discard')
    await page.keyboard.press(`${MOD}+n`)
    await page.locator('.ProseMirror').click()
    await page.keyboard.type('unsaved content')
    await expect(page.locator('.doc-title .dirty-dot')).toHaveCount(1)

    const targetPath = path.join(tmpDir, 'guard-target.md')
    writeFileSync(targetPath, '# target')
    await stubDiscardChoice('save')
    await stubSaveDialog(path.join(tmpDir, 'no-such-dir', 'x.md')) // write fails
    await stubOpenDialog(targetPath)
    await page.keyboard.press(`${MOD}+o`)

    await expect(page.locator('.doc-title .doc-name')).toHaveText('Untitled')
    await expect(page.locator('.ProseMirror')).toContainText('unsaved content')
    await expect(page.locator('.ProseMirror')).not.toContainText('target')
  })
})
