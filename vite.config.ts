import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Vite configures only the renderer. `pnpm tauri dev` runs `pnpm dev` (Vite on
// a fixed port) and points the webview at it via `build.devUrl` in
// tauri.conf.json. The strict CSP is owned by Tauri (app.security.csp/devCsp),
// so no index.html CSP rewrite is needed here. `clearScreen: false` keeps
// Tauri's own output visible, and Rust files are excluded from the watcher.
export default defineConfig({
  resolve: {
    alias: {
      '@': path.join(import.meta.dirname, 'src'),
    },
  },
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
})
