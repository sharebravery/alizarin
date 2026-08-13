import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'

import './index.css'

// Synchronous platform hint for chrome cosmetics (e.g., macOS traffic-light
// clearance on the titlebar). Tauri's webview exposes the platform via Rust;
// this only avoids a flash before that resolves.
const isMac = /Macintosh|MacIntel|MacPPC|Mac68K/.test(navigator.userAgent)
document.documentElement.dataset.platform = isMac ? 'darwin' : 'other'

// WebdriverIO test plugin (execute/mocking) - E2E build only. `__E2E__` is
// statically `false` in the normal production build (see vite.config.ts), so
// this branch - and the `@wdio/tauri-plugin` import - are tree-shaken away;
// WDIO never reaches the shipped frontend. Loaded only inside the E2E binary.
if (__E2E__ && window.__TAURI_INTERNALS__ != null) {
  void import('@wdio/tauri-plugin')
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
