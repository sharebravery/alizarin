import { rmSync } from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { electronSimple } from 'vite-plugin-electron/multi-env'
import { notBundle } from 'vite-plugin-electron/plugin'
import pkg from './package.json' with { type: 'json' }

const external = Object.keys(
  'dependencies' in pkg ? (pkg.dependencies as Record<string, string>) : {},
)

// Dev-only CSP relaxation. Vite dev server + React Fast Refresh inject inline
// scripts, and HMR needs a localhost websocket. Production uses the strict
// policy baked into index.html (no 'unsafe-inline'); the plugin below only
// rewrites the CSP <meta> during `vite dev` / `pnpm dev`.
const DEV_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
  "connect-src 'self' ws://localhost:* wss://localhost:* http://localhost:*; " +
  "img-src 'self' data:; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'"

// Rewrites the Content-Security-Policy <meta> in index.html for dev mode.
// No-op in production builds, so the strict policy from index.html ships.
function alizarinCspPlugin(isDev: boolean) {
  return {
    name: 'alizarin-csp',
    transformIndexHtml(html: string) {
      if (!isDev) return html
      const meta = `<meta http-equiv="Content-Security-Policy" content="${DEV_CSP}" />`
      return html.replace(
        /<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>/i,
        meta,
      )
    },
  }
}

// https://vitejs.dev/config/
export default defineConfig(({ command }) => {
  rmSync('dist-electron', { recursive: true, force: true })

  const isServe = command === 'serve'
  const isBuild = command === 'build'
  const sourcemap = isServe || !!process.env.VSCODE_DEBUG

  return {
    resolve: {
      alias: {
        '@': path.join(import.meta.dirname, 'src'),
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      alizarinCspPlugin(isServe),
      electronSimple({
        main: {
          input: 'electron/main/index.ts',
          plugins: [notBundle()],
          options: {
            build: {
              sourcemap,
              minify: isBuild,
              outDir: 'dist-electron/main',
              rolldownOptions: {
                external,
              },
            },
          },
        },
        preload: {
          input: 'electron/preload/index.ts',
          plugins: [notBundle()],
          options: {
            build: {
              sourcemap: sourcemap ? 'inline' : undefined, // #332
              minify: isBuild,
              outDir: 'dist-electron/preload',
              rolldownOptions: {
                external,
              },
            },
          },
        },
        // Polyfill the Electron and Node.js API for Renderer process.
        // If you want use Node.js in Renderer process, the `nodeIntegration` needs to be enabled in the Main process.
        // See 👉 https://github.com/electron-vite/vite-plugin-electron-renderer
        // renderer: {},
      }),
    ],
    clearScreen: false,
  }
})
