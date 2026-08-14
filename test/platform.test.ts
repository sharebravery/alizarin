import { describe, it, expect, vi, beforeEach } from 'vitest'
import { invoke } from '@tauri-apps/api/core'

// The platform boundary calls Tauri's `invoke`. A pure Vitest run has no Tauri
// runtime, so mock @tauri-apps/api/core. This validates both the test runner
// and that src/platform is the single, typed invoke boundary (ARCHITECTURE §4):
// every wrapper must call `invoke('<command>')` with a fixed command string.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

import {
  platform,
  smoke,
  newWindow,
  identity,
  toCommandError,
} from '../src/platform'

const mockedInvoke = vi.mocked(invoke)

// Default happy-path for the R0 smoke command. Per-call overrides
// (mockResolvedValueOnce) drive the window-command assertions below.
const smokeResult = { ok: true, app: 'alizarin', version: '0.1.0', platform: 'test' }

describe('platform boundary (R0 smoke)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve(smokeResult))
  })

  it('exposes a typed smoke entry on the platform client', () => {
    expect(typeof platform.smoke).toBe('function')
    expect(platform.smoke).toBe(smoke)
  })

  it('invokes the Rust smoke command and returns a typed result', async () => {
    const result = await platform.smoke()
    expect(mockedInvoke).toHaveBeenCalledWith('smoke')
    expect(result.ok).toBe(true)
    expect(result.app).toBe('alizarin')
    expect(result.platform).toBe('test')
  })
})

describe('platform.windows boundary (R1)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve(smokeResult))
  })

  it('exposes typed newWindow and identity wrappers on platform.windows', () => {
    expect(typeof platform.windows.newWindow).toBe('function')
    expect(typeof platform.windows.identity).toBe('function')
    expect(platform.windows.newWindow).toBe(newWindow)
    expect(platform.windows.identity).toBe(identity)
  })

  it('newWindow invokes the new_window command with no renderer-supplied label', async () => {
    mockedInvoke.mockResolvedValueOnce({ label: 'editor-1' })
    const result = await platform.windows.newWindow()
    expect(mockedInvoke).toHaveBeenCalledWith('new_window')
    expect(result).toEqual({ label: 'editor-1' })
  })

  it('identity invokes the identity command with no caller argument', async () => {
    mockedInvoke.mockResolvedValueOnce({ label: 'main' })
    const result = await platform.windows.identity()
    expect(mockedInvoke).toHaveBeenCalledWith('identity')
    expect(result).toEqual({ label: 'main' })
  })

  it('newWindow rejects with a typed CommandError when Rust cannot build the window', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'window-create', message: 'boom' })
    await expect(platform.windows.newWindow()).rejects.toEqual({
      kind: 'window-create',
      message: 'boom',
    })
  })

  it('toCommandError accepts only the known discriminant', () => {
    expect(toCommandError({ kind: 'window-create', message: 'x' })).toEqual({
      kind: 'window-create',
      message: 'x',
    })
    expect(toCommandError({ kind: 'future-error', message: 'future' })).toEqual({
      kind: 'window-create',
      message: 'future',
    })
    expect(toCommandError(new Error('nope'))).toEqual({
      kind: 'window-create',
      message: 'nope',
    })
  })
})
