import { defineConfig } from 'vitest/config'
import path from 'node:path'

export default defineConfig({
  resolve: {
    alias: {
      '@': path.join(import.meta.dirname, 'src'),
    },
  },
  test: {
    root: import.meta.dirname,
    include: ['test/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
    exclude: ['test/e2e/**'],
    passWithNoTests: true,
    css: { include: [/neutral\.css\?raw$/] },
    testTimeout: 1000 * 29,
  },
})
