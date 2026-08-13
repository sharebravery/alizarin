// Typed contract for the `window.desktop` preload bridge.
//
// This is the ONLY surface the renderer may use to reach the Electron main
// process. The renderer must never use `ipcRenderer` or arbitrary IPC channel
// names. Channel names live in `electron/shared/channels.ts` and are private
// to main/preload.
//
// Phase 1 exposed `app.getPlatform()`. Phase 4 added `files.openFile/saveFile/
// saveFileAs`. Phase 4.6 adds `app.newWindow()` and a typed `openFile` outcome.
// Phase 4.7 distinguishes lifecycle-relevant non-success cases (`already-open`,
// `busy`, `superseded`) and adds the dirty-guard `confirmDiscard()`.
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

/**
 * Typed outcome of `files.openFile()`. Control-flow-distinct cases are NOT
 * collapsed into `canceled` (STATE_AND_LIFECYCLE §14):
 * - `canceled`: user dismissed the native dialog.
 * - `already-open`: the chosen file is active in another window (owner focused).
 * - `busy`: the path has a competing pending reservation.
 * - `superseded`: the window's document identity changed while reading.
 * - `read-failed`: dialog succeeded but the read failed.
 */
export type OpenFileOutcome =
  | { ok: true; file: OpenedFile }
  | { ok: false; error: 'canceled' }
  | { ok: false; error: 'already-open' }
  | { ok: false; error: 'busy' }
  | { ok: false; error: 'superseded' }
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
  | {
      ok: false
      error: 'canceled' | 'already-open' | 'busy' | 'superseded' | 'write-failed'
      message?: string
    }

/** The three-way choice of the dirty-document guard. */
export type DiscardChoice = 'save' | 'discard' | 'cancel'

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
    /** Release the window's active-file ownership + bump documentEpoch (New Document). */
    clearActiveFile(): Promise<void>
    /** Native dirty-guard prompt: Save / Discard / Cancel. */
    confirmDiscard(): Promise<DiscardChoice>
  }
}
