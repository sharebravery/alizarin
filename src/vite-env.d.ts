/// <reference types="vite/client" />

declare global {
  /** Statically defined by Vite (vite.config.ts): `true` only for the E2E build. */
  const __E2E__: boolean

  interface Window {
    /** Present when running inside a Tauri webview (gates test-only imports). */
    __TAURI_INTERNALS__?: unknown
  }
}

export {}
