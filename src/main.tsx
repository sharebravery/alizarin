import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'

import './index.css'

// Synchronous platform hint for chrome cosmetics (e.g., macOS traffic-light
// clearance on the titlebar). Tauri's webview exposes the platform via Rust;
// this only avoids a flash before that resolves.
const isMac = /Macintosh|MacIntel|MacPPC|Mac68K/.test(navigator.userAgent)
document.documentElement.dataset.platform = isMac ? 'darwin' : 'other'

// WebdriverIO test plugin (execute/mocking). Loaded only when running inside a
// Tauri webview so plain `pnpm dev` (browser, no Tauri runtime) is unaffected.
if (window.__TAURI_INTERNALS__ != null) {
  void import('@wdio/tauri-plugin')
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
