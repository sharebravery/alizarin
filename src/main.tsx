import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'

import './index.css'

// Synchronous platform hint for chrome cosmetics (e.g., macOS traffic-light
// clearance on the custom titlebar). The authoritative platform source remains
// window.desktop.app.getPlatform(); this only avoids a flash before the bridge
// resolves.
const isMac = /Macintosh|MacIntel|MacPPC|Mac68K/.test(navigator.userAgent)
document.documentElement.dataset.platform = isMac ? 'darwin' : 'other'

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
