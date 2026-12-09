import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Vite configures only the renderer. `pnpm tauri dev` runs `pnpm dev` (Vite on
// a fixed port) and points the webview at it via `build.devUrl` in
// tauri.conf.json. The strict CSP is owned by Tauri (app.security.csp/devCsp),
// so no index.html CSP rewrite is needed here. `clearScreen: false` keeps
// Tauri's own output visible, and Rust files are excluded from the watcher.
//
// `__E2E__` is statically defined so the `@wdio/tauri-plugin` import in
// src/main.tsx is dead-code-eliminated from the normal production build (mode
// !== 'e2e'). This keeps WDIO out of the shipped frontend bundle.
export default defineConfig(({ mode }) => ({
  resolve: {
    alias: {
      '@': path.join(import.meta.dirname, 'src'),
    },
  },
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  build: {
    license: { fileName: 'renderer-licenses.md' },
  },
  define: {
    __E2E__: JSON.stringify(mode === 'e2e'),
  },
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
}))
