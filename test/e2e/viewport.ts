// Shared desktop E2E viewport support (docs/E2E_TESTING.md).
//
// All sizes in this file are logical / CSS pixels - the same space as
// `window.innerWidth` / `window.innerHeight`. `devicePixelRatio` is not part
// of the Alizarin viewport contract.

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

export async function readViewport(): Promise<{ width: number; height: number }> {
  // Current WebDriver browsing context only - never hardcode a window label.
  return browser.execute(
    () => ({ width: window.innerWidth, height: window.innerHeight }),
  )
}

/**
 * Set the CURRENT WebDriver window to the requested logical/CSS viewport and
 * verify it was reached. There is no label parameter: this helper only adjusts
 * the window the WebDriver session is currently on; callers switch windows
 * explicitly when needed.
 *
 * Standard semantics first: `setWindowSize` uses logical/CSS px per the
 * WebDriver spec, then the CSS viewport is verified through
 * `window.innerWidth`/`innerHeight`. Only when the target is NOT reached on a
 * macOS host - the confirmed broken embedded-WebDriver path where Set Window
 * Rect is interpreted in physical pixels - does a driver-compatibility
 * fallback scale the request by `devicePixelRatio` and verify again.
 * Linux/WebKitGTK includes the native menubar in Set Window Rect, so adjust
 * by the measured viewport difference. Windows/WebView2 uses the request as is.
 */
export async function setLogicalViewport(
  width: number,
  height: number,
): Promise<void> {
  // 1) Standard WebDriver semantics: logical/CSS px.
  await browser.setWindowSize(width, height)
  const viewport = await readViewport()
  const reached = viewport.width === width && viewport.height === height

  // 2) macOS embedded WebDriver compatibility fallback (confirmed broken path):
  //    the driver applies the rect in physical pixels, so scale by DPR. This
  //    is a platform/driver compatibility detail, NOT Alizarin semantics.
  if (!reached && process.platform === 'darwin') {
    const dpr = await browser.execute(() => window.devicePixelRatio)
    await browser.setWindowSize(Math.round(width * dpr), Math.round(height * dpr))
  } else if (!reached && process.platform === 'linux') {
    await browser.setWindowSize(
      width + (width - viewport.width),
      height + (height - viewport.height),
    )
  }

  // 3) Verify the final CSS viewport; fail loudly if it cannot be reached.
  await browser.waitUntil(
    () => viewportMatches(width, height),
    {
      timeout: 10000,
      timeoutMsg: `window must reach ${width}x${height} logical/CSS px`,
    },
  )
  await browser.pause(200)
}

async function viewportMatches(
  width: number,
  height: number,
): Promise<boolean> {
  const viewport = await readViewport()
  return viewport.width === width && viewport.height === height
}
