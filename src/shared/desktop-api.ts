// Typed contract for the `window.desktop` preload bridge.
//
// This is the ONLY surface the renderer may use to reach the Electron main
// process. The renderer must never use `ipcRenderer` or arbitrary IPC channel
// names. Channel names live in `electron/shared/channels.ts` and are private
// to main/preload.
//
// Phase 1 exposes `app.getPlatform()` as a non-destructive smoke capability
// proving Renderer -> Preload -> Main. File capabilities (files.*) are added
// in Phase 4 and are intentionally NOT part of this interface yet.

export type DesktopPlatform = 'darwin' | 'win32' | 'linux'

export interface PlatformInfo {
  /** Host operating system. */
  platform: DesktopPlatform
  /** CPU architecture, e.g. 'arm64', 'x64'. */
  arch: string
  /** Electron runtime version, e.g. '42.9.0'. */
  electron: string
  /** Application version from package.json. */
  appVersion: string
}

/**
 * Narrow, typed surface exposed to the renderer as `window.desktop`.
 * Add a capability here only when its main-process IPC handler exists.
 */
export interface DesktopAPI {
  app: {
    /**
     * Returns host platform metadata. Non-destructive smoke capability that
     * proves the renderer can reach the main process through the typed bridge.
     */
    getPlatform(): Promise<PlatformInfo>
  }
}
