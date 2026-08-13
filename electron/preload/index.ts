import { contextBridge, ipcRenderer } from 'electron'
import type {
  DesktopAPI,
  PlatformInfo,
  PrepareOpenOutcome,
  CommitOpenOutcome,
  SaveFileRequest,
  SaveFileAsRequest,
  SaveOutcome,
  DiscardChoice,
} from '../../src/shared/desktop-api'
import {
  DESKTOP_APP_GET_PLATFORM,
  DESKTOP_APP_NEW_WINDOW,
  DESKTOP_FILES_PREPARE_OPEN,
  DESKTOP_FILES_COMMIT_OPEN,
  DESKTOP_FILES_ABORT_OPEN,
  DESKTOP_FILES_SAVE_FILE,
  DESKTOP_FILES_SAVE_FILE_AS,
  DESKTOP_FILES_CLEAR_ACTIVE_FILE,
  DESKTOP_FILES_CONFIRM_DISCARD,
} from '../shared/channels'

// Phase 1/4/4.6/4.7: narrow, typed `window.desktop` bridge.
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
    getPlatform: (): Promise<PlatformInfo> =>
      ipcRenderer.invoke(DESKTOP_APP_GET_PLATFORM) as Promise<PlatformInfo>,
    newWindow: (): Promise<void> =>
      ipcRenderer.invoke(DESKTOP_APP_NEW_WINDOW) as Promise<void>,
  },
  files: {
    prepareOpen: (): Promise<PrepareOpenOutcome> =>
      ipcRenderer.invoke(DESKTOP_FILES_PREPARE_OPEN) as Promise<PrepareOpenOutcome>,
    commitOpen: (operationId: string): Promise<CommitOpenOutcome> =>
      ipcRenderer.invoke(DESKTOP_FILES_COMMIT_OPEN, operationId) as Promise<CommitOpenOutcome>,
    abortOpen: (operationId: string): Promise<void> =>
      ipcRenderer.invoke(DESKTOP_FILES_ABORT_OPEN, operationId) as Promise<void>,
    saveFile: (request: SaveFileRequest): Promise<SaveOutcome> =>
      ipcRenderer.invoke(DESKTOP_FILES_SAVE_FILE, request) as Promise<SaveOutcome>,
    saveFileAs: (request: SaveFileAsRequest): Promise<SaveOutcome> =>
      ipcRenderer.invoke(DESKTOP_FILES_SAVE_FILE_AS, request) as Promise<SaveOutcome>,
    clearActiveFile: (): Promise<void> =>
      ipcRenderer.invoke(DESKTOP_FILES_CLEAR_ACTIVE_FILE) as Promise<void>,
    confirmDiscard: (): Promise<DiscardChoice> =>
      ipcRenderer.invoke(DESKTOP_FILES_CONFIRM_DISCARD) as Promise<DiscardChoice>,
  },
}

contextBridge.exposeInMainWorld('desktop', api)
