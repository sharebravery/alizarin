// @vitest-environment jsdom

import { describe, it, expect, afterEach } from 'vitest'
import { resolvePlatformHint, applyPlatformHint } from '@/lib/platform-hint'

describe('platform-hint resolver and applier', () => {
  const originalDataset = document.documentElement.dataset.platform

  afterEach(() => {
    if (originalDataset === undefined) {
      delete document.documentElement.dataset.platform
    } else {
      document.documentElement.dataset.platform = originalDataset
    }
  })

  it('detects macOS user agents as darwin', () => {
    const macUas = [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4_1) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
      'Mozilla/5.0 (MacIntel; U; Mac OS X 10_6_8; en-US)',
    ]
    for (const ua of macUas) {
      expect(resolvePlatformHint(ua)).toBe('darwin')
    }
  })

  it('detects Windows user agents as windows', () => {
    const winUas = [
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Windows NT 10.0; WOW64; Trident/7.0; rv:11.0) like Gecko',
      'Mozilla/5.0 (Windows NT 6.1; Win64; x64) AppleWebKit/537.36',
      'Mozilla/5.0 (Windows NT 10.0; Win32; x86)',
    ]
    for (const ua of winUas) {
      expect(resolvePlatformHint(ua)).toBe('windows')
    }
  })

  it('falls back to other for Linux and unknown user agents', () => {
    const otherUas = [
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/119.0',
      '',
    ]
    for (const ua of otherUas) {
      expect(resolvePlatformHint(ua)).toBe('other')
    }
  })

  it('applies the resolved platform hint to documentElement dataset', () => {
    const winUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    const result = applyPlatformHint(document.documentElement, winUa)
    expect(result).toBe('windows')
    expect(document.documentElement.dataset.platform).toBe('windows')

    const macUa =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'
    const macResult = applyPlatformHint(document.documentElement, macUa)
    expect(macResult).toBe('darwin')
    expect(document.documentElement.dataset.platform).toBe('darwin')
  })
})
