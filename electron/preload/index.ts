import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopAPI, PlatformInfo } from '../../src/shared/desktop-api'
import { DESKTOP_APP_GET_PLATFORM } from '../shared/channels'

// Phase 1: narrow, typed `window.desktop` bridge.
//
// The renderer must NOT use `ipcRenderer` or arbitrary channel names. It only
// sees the `DesktopAPI` contract. IPC channel names live in
// `electron/shared/channels.ts` and are never accepted from the renderer.
//
// This preload runs under `sandbox: true` + `contextIsolation: true`, so it may
// only use the `electron` module's contextBridge / ipcRenderer APIs (no Node.js
// APIs are available in a sandboxed preload).

const api: DesktopAPI = {
  app: {
    // Non-destructive smoke capability: delegates to the main process via a
    // private, named IPC channel. Performs no file or system mutation.
    getPlatform: (): Promise<PlatformInfo> =>
      ipcRenderer.invoke(DESKTOP_APP_GET_PLATFORM) as Promise<PlatformInfo>,
  },
}

contextBridge.exposeInMainWorld('desktop', api)
