/// <reference types="vite/client" />

declare global {
  interface Window {
    /** Present when running inside a Tauri webview (gates test-only imports). */
    __TAURI_INTERNALS__?: unknown
  }
}

export {}
