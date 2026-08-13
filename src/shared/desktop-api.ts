// Typed contract for the `window.desktop` preload bridge.
//
// This is the ONLY surface the renderer may use to reach the Electron main
// process. The renderer must never use `ipcRenderer` or arbitrary IPC channel
// names. Channel names live in `electron/shared/channels.ts` and are private
// to main/preload.
//
// Phase 1 exposed `app.getPlatform()`. Phase 4 added `files.saveFile/saveFileAs`.
// Phase 4.6 adds `app.newWindow()` and a typed `openFile` outcome. Phase 4.7
// replaces one-shot open with the `prepareOpen/commitOpen/abortOpen` two-phase
// handshake, distinguishes `already-open`/`busy`/`superseded`, and adds the
// dirty-guard `confirmDiscard()`. `openFolder`/`readFile` arrive in Phase 6.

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
 * Phase 4.7 two-phase Open: `prepareOpen()` dialogs + reserves + reads the file
 * but does NOT change Main ownership; `commitOpen()` attaches it only after the
 * renderer has loaded it through the DocumentPort; `abortOpen()` releases the
 * reservation without attaching. The operation token is opaque and window-bound.
 *
 * Control-flow-distinct cases are NOT collapsed into `canceled`
 * (STATE_AND_LIFECYCLE §14):
 * - `canceled`: user dismissed the native dialog.
 * - `already-open`: the chosen file is active in another window (owner focused).
 * - `busy`: the path has a competing pending reservation.
 * - `read-failed`: dialog succeeded but the read failed.
 */
export type PrepareOpenOutcome =
  | { ok: true; operationId: string; file: OpenedFile }
  | {
      ok: false
      error: 'canceled' | 'already-open' | 'busy' | 'superseded' | 'read-failed'
      message?: string
    }

/** Attach a prepared open. `superseded` means the window's identity moved on. */
export type CommitOpenOutcome = { ok: true } | { ok: false; error: 'superseded' }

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
    /** Phase 4.7 two-phase Open: dialog + reserve + read (no ownership change). */
    prepareOpen(): Promise<PrepareOpenOutcome>
    /** Attach a prepared open after the renderer has loaded it. */
    commitOpen(operationId: string): Promise<CommitOpenOutcome>
    /** Release a prepared open without attaching. */
    abortOpen(operationId: string): Promise<void>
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
