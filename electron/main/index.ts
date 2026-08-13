import { app, BrowserWindow, shell, ipcMain } from 'electron'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { registerFileHandlers } from './files'
import { WindowRegistry } from './window-registry'
import { DESKTOP_APP_GET_PLATFORM, DESKTOP_APP_NEW_WINDOW } from '../shared/channels'
import type { PlatformInfo, DesktopPlatform } from '../../src/shared/desktop-api'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// The built directory structure
//
// ├─┬ dist-electron
// │ ├─┬ main
// │ │ └── index.js    > Electron-Main
// │ └─┬ preload
// │   └── index.mjs   > Preload-Scripts
// ├─┬ dist
// │ └── index.html    > Electron-Renderer
//
process.env.APP_ROOT = path.join(__dirname, '../..')

export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')
export const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST

// Disable GPU Acceleration for Windows 7
if (process.platform === 'win32' && os.release().startsWith('6.1')) app.disableHardwareAcceleration()

// Set application name for Windows 10+ notifications
if (process.platform === 'win32') app.setAppUserModelId(app.getName())

// Single application instance (process-level only, never a single-window rule).
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

const registry = new WindowRegistry()
const preload = path.join(__dirname, '../preload/index.mjs')
const indexHtml = path.join(RENDERER_DIST, 'index.html')

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    title: 'Alizarin',
    width: 1260,
    height: 824,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: '#FFFFFF',
    // macOS: custom 42px titlebar with native inset traffic lights (v5 match).
    // Other platforms fall back to the default OS frame (refined in Phase 10).
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload,
      // Frozen security posture (Phase 1 of docs/IMPLEMENTATION_PLAN.md):
      //   sandbox: true          -> renderer + preload run in the Chromium
      //                             sandbox; no Node.js APIs reachable from the
      //                             renderer.
      //   contextIsolation: true -> preload context is isolated from the page,
      //                             so only `window.desktop` (exposed via
      //                             contextBridge) crosses the boundary.
      //   nodeIntegration: false -> the page has no require/process/global.
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  // Cache the id now: `win.webContents` is destroyed by the time 'closed'
  // fires, so reading it there would throw "Object has been destroyed".
  const webContentsId = win.webContents.id
  registry.register(win)

  win.on('closed', () => {
    registry.unregister(webContentsId)
  })

  // Navigation policy: an Alizarin renderer window is for Alizarin content only.
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })

  // External links open in the system browser; deny arbitrary in-app windows.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) shell.openExternal(url)
    return { action: 'deny' }
  })

  if (VITE_DEV_SERVER_URL) { // #298
    win.loadURL(VITE_DEV_SERVER_URL)
    // Open devTool if the app is not packaged
    win.webContents.openDevTools()
  } else {
    win.loadFile(indexHtml)
  }

  return win
}

// Non-destructive smoke capability (Phase 1). Not privileged: no fs/OS work.
ipcMain.handle(DESKTOP_APP_GET_PLATFORM, (): PlatformInfo => ({
  platform: process.platform as DesktopPlatform,
  arch: process.arch,
  electron: process.versions.electron,
  appVersion: app.getVersion(),
}))

// New Window: create an additional independent editor window.
ipcMain.handle(DESKTOP_APP_NEW_WINDOW, (event): void => {
  if (!registry.resolveTrustedInvoke(event)) {
    throw new Error('Untrusted IPC sender')
  }
  createWindow()
})

app.whenReady().then(() => {
  registerFileHandlers(registry)
  createWindow()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('second-instance', () => {
  const win = registry.all()[0]
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.on('activate', () => {
  const win = registry.all()[0]
  if (!win || win.isDestroyed()) {
    createWindow()
  } else {
    win.focus()
  }
})
