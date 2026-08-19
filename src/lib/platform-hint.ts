export type PlatformHint = 'darwin' | 'windows' | 'other'

/**
 * Classifies navigator.userAgent to provide a synchronous platform hint for
 * chrome cosmetics (e.g. macOS traffic lights) and initial platform-specific UI copy
 * (e.g. 'Show in Finder' vs 'Show in File Explorer').
 */
export function resolvePlatformHint(userAgent: string): PlatformHint {
  if (/Macintosh|MacIntel|MacPPC|Mac68K/.test(userAgent)) {
    return 'darwin'
  }
  if (/Windows|Win32|Win64|WOW64/.test(userAgent)) {
    return 'windows'
  }
  return 'other'
}

/**
 * Synchronously applies the detected platform hint to the root documentElement dataset.
 */
export function applyPlatformHint(
  target: { dataset: DOMStringMap } = document.documentElement,
  userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : '',
): PlatformHint {
  const hint = resolvePlatformHint(userAgent)
  target.dataset.platform = hint
  return hint
}
