// Typed contract for the `window.desktop` preload bridge.
//
// This is the ONLY surface the renderer may use to reach the Electron main
// process. The renderer must never use `ipcRenderer` or arbitrary IPC channel
// names. Channel names live in `electron/shared/channels.ts` and are private
// to main/preload.
//
// Phase 1 exposed `app.getPlatform()`. Phase 4 added `files.openFile/saveFile/
// saveFileAs`. Phase 4.6 adds `app.newWindow()` and a typed `openFile` outcome.
// `openFolder`/`readFile` arrive in Phase 6.

export type DesktopPlatform = 'darwin' | 'win32' | 'linux'

export interface PlatformInfo {
  platform: DesktopPlatform
  arch: string
  electron: string
  appVersion: string
}

/** A file read from disk. Content is loaded into the editor; this is the read result. */
export interface OpenedFile {
  path: string
  content: string
  mtimeMs: number
  size: number
  /** SHA-256 of content; recorded for Phase 5 external-change detection. */
  fingerprint: string
}

/** Typed outcome of `files.openFile()`: success, user cancel, or a read failure. */
export type OpenFileOutcome =
  | { ok: true; file: OpenedFile }
  | { ok: false; error: 'canceled' }
  | { ok: false; error: 'read-failed'; message: string }

/** Save to a known path (from a prior open or Save As). */
export interface SaveFileRequest {
  path: string
  content: string
}

/** Save As: prompt for a destination, then write. */
export interface SaveFileAsRequest {
  content: string
  defaultPath?: string
}

export type SaveOutcome =
  | { ok: true; path: string; mtimeMs: number; size: number; fingerprint: string }
  | { ok: false; error: 'canceled' | 'write-failed'; message?: string }

/**
 * Narrow, typed surface exposed to the renderer as `window.desktop`.
 * Add a capability here only when its main-process IPC handler exists.
 */
export interface DesktopAPI {
  app: {
    /** Returns host platform metadata. Non-destructive smoke capability. */
    getPlatform(): Promise<PlatformInfo>
    /** Create an additional independent editor window. */
    newWindow(): Promise<void>
  }
  files: {
    /** Open the native Open File dialog and read the chosen Markdown file. */
    openFile(): Promise<OpenFileOutcome>
    /** Write to a known path. Metadata is returned only after a successful write. */
    saveFile(request: SaveFileRequest): Promise<SaveOutcome>
    /** Open the native Save As dialog and write to the chosen path. */
    saveFileAs(request: SaveFileAsRequest): Promise<SaveOutcome>
    /** Release the window's active-file ownership (New Document). */
    clearActiveFile(): Promise<void>
  }
}
