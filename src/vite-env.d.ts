/// <reference types="vite/client" />

import type { DesktopAPI } from '@/shared/desktop-api'

declare global {
  interface Window {
    /**
     * Typed preload bridge, exposed via contextBridge in electron/preload.
     * The renderer must never reach for `ipcRenderer` or arbitrary channels.
     * See `src/shared/desktop-api.ts` for the contract.
     */
    desktop: DesktopAPI
  }
}
