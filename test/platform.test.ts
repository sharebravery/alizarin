import { describe, it, expect, vi } from 'vitest'

// The platform boundary calls Tauri's `invoke`. A pure Vitest run has no Tauri
// runtime, so mock @tauri-apps/api/core. This validates both the test runner
// and that src/platform is the single, typed invoke boundary (ARCHITECTURE §4).
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn((_cmd: string) =>
    Promise.resolve({ ok: true, app: 'alizarin', version: '0.1.0', platform: 'test' }),
  ),
}))

import { platform, smoke } from '../src/platform'

describe('platform boundary (R0 smoke)', () => {
  it('exposes a typed smoke entry on the platform client', () => {
    expect(typeof platform.smoke).toBe('function')
    expect(platform.smoke).toBe(smoke)
  })

  it('invokes the Rust smoke command and returns a typed result', async () => {
    const result = await platform.smoke()
    expect(result.ok).toBe(true)
    expect(result.app).toBe('alizarin')
    expect(result.platform).toBe('test')
  })
})
