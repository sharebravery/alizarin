import { app, BrowserWindow, shell, ipcMain } from 'electron'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import { update } from './update'
import { registerFileHandlers } from './files'
import { DESKTOP_APP_GET_PLATFORM } from '../shared/channels'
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

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

let win: BrowserWindow | null = null
const preload = path.join(__dirname, '../preload/index.mjs')
const indexHtml = path.join(RENDERER_DIST, 'index.html')

async function createWindow() {
  win = new BrowserWindow({
    title: 'Alizarin',
    width: 1260,
    height: 824,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: '#FFFFFF',
    // macOS: custom 42px titlebar with native inset traffic lights (v4 match).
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

  if (VITE_DEV_SERVER_URL) { // #298
    win.loadURL(VITE_DEV_SERVER_URL)
    // Open devTool if the app is not packaged
    win.webContents.openDevTools()
  } else {
    win.loadFile(indexHtml)
  }

  // Make all links open with the browser, not with the application
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) shell.openExternal(url)
    return { action: 'deny' }
  })

  // Auto update (inert until the app is packaged; the release channel is
  // wired in Phase 10).
  update(win)
}

// Typed IPC: the only non-destructive smoke capability exposed in Phase 1.
// Returns host platform metadata, proving Renderer -> Preload -> Main works.
// File capabilities (files.*) arrive in Phase 4.
ipcMain.handle(DESKTOP_APP_GET_PLATFORM, (): PlatformInfo => ({
  platform: process.platform as DesktopPlatform,
  arch: process.arch,
  electron: process.versions.electron,
  appVersion: app.getVersion(),
}))

app.whenReady().then(() => {
  registerFileHandlers(() => win)
  createWindow()
})

app.on('window-all-closed', () => {
  win = null
  if (process.platform !== 'darwin') app.quit()
})

app.on('second-instance', () => {
  if (win) {
    // Focus on the main window if the user tried to open another
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.on('activate', () => {
  const allWindows = BrowserWindow.getAllWindows()
  if (allWindows.length) {
    allWindows[0].focus()
  } else {
    createWindow()
  }
})
