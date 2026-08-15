// Shared desktop E2E viewport support (docs/E2E_TESTING.md).
//
// All sizes in this file are logical / CSS pixels - the same space as
// `window.innerWidth` / `window.innerHeight`. `devicePixelRatio` is not part
// of the Alizarin viewport contract.

import { withExecuteOptions } from '@wdio/tauri-service'

/** Canonical ordinary E2E viewport. Not the product first-launch default. */
export const E2E_VIEWPORT = {
  width: 1000,
  height: 700,
} as const

/** Responsive acceptance matrix - exactly these three sizes. */
export const RESPONSIVE_VIEWPORTS = [
  { width: 1260, height: 824 }, // large / design reference
  { width: 1000, height: 700 }, // canonical desktop
  { width: 720, height: 480 }, // minimum supported window
] as const

/** Current product first-launch default, asserted by startup-window E2E only. */
export const STARTUP_VIEWPORT = {
  width: 1000,
  height: 700,
} as const

export async function readViewport(
  label = 'main',
): Promise<{ width: number; height: number }> {
  return browser.tauri.execute(
    (_tauri: unknown) => ({ width: window.innerWidth, height: window.innerHeight }),
    withExecuteOptions({ windowLabel: label }),
  )
}

/**
 * Set a window to the requested logical/CSS viewport and verify it was
 * reached. This is the ONLY place that may adapt to driver/WebView quirks.
 *
 * macOS embedded WebDriver compatibility implementation detail: the driver
 * applies `setWindowSize` in physical pixels, so the request is scaled by
 * `devicePixelRatio` to obtain the target CSS viewport. This is NOT Alizarin
 * viewport semantics; do not assume Windows/WebView2 needs the same DPR
 * conversion.
 */
export async function setLogicalViewport(
  width: number,
  height: number,
  label = 'main',
): Promise<void> {
  const dpr = await browser.tauri.execute(
    (_tauri: unknown) => window.devicePixelRatio,
    withExecuteOptions({ windowLabel: label }),
  )
  await browser.setWindowSize(width * dpr, height * dpr)
  await browser.waitUntil(
    async () => {
      const viewport = await readViewport(label)
      return viewport.width === width && viewport.height === height
    },
    {
      timeout: 10000,
      timeoutMsg: `window must reach ${width}x${height} logical/CSS px`,
    },
  )
  await browser.pause(200)
}
