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
  saveDocument,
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

describe('platform.documents saveDocument boundary (R4B)', () => {
  beforeEach(() => {
    mockedInvoke.mockReset()
    mockedInvoke.mockImplementation(() => Promise.resolve({ kind: 'saved' }))
  })

  it('exposes a typed saveDocument entry on platform.documents', () => {
    expect(typeof platform.documents.saveDocument).toBe('function')
    expect(platform.documents.saveDocument).toBe(saveDocument)
  })

  it('invokes save_document with exactly sessionId + markdown - never a path or baseline', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'saved' })

    const result = await platform.documents.saveDocument(
      '1f0f0f0f-0000-4000-8000-000000000000',
      '# title\n\nbody\n',
    )

    expect(mockedInvoke).toHaveBeenCalledTimes(1)
    const [command, args] = mockedInvoke.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ]
    expect(command).toBe('save_document')
    expect(Object.keys(args).sort()).toEqual(['markdown', 'sessionId'])
    expect(args.sessionId).toBe('1f0f0f0f-0000-4000-8000-000000000000')
    expect(args.markdown).toBe('# title\n\nbody\n')
    expect(result).toEqual({ kind: 'saved' })
  })

  it('resolves conflict as a typed result', async () => {
    mockedInvoke.mockResolvedValueOnce({ kind: 'conflict' })
    await expect(platform.documents.saveDocument('s', 'x')).resolves.toEqual({
      kind: 'conflict',
    })
  })

  it('rejects with the stable semantic save error kinds', async () => {
    mockedInvoke.mockRejectedValueOnce({ kind: 'invalid-session', sessionId: 's' })
    await expect(platform.documents.saveDocument('s', 'x')).rejects.toEqual({
      kind: 'invalid-session',
      sessionId: 's',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'read-failed', message: 'boom' })
    await expect(platform.documents.saveDocument('s', 'x')).rejects.toEqual({
      kind: 'read-failed',
      message: 'boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'write-failed', message: 'boom' })
    await expect(platform.documents.saveDocument('s', 'x')).rejects.toEqual({
      kind: 'write-failed',
      message: 'boom',
    })

    mockedInvoke.mockRejectedValueOnce({ kind: 'recovery-error', message: 'boom' })
    await expect(platform.documents.saveDocument('s', 'x')).rejects.toEqual({
      kind: 'recovery-error',
      message: 'boom',
    })
  })

  it('exposes no writable path or baseline parameter on the wrapper', () => {
    // The public API is exactly (sessionId, markdown); a renderer cannot
    // supply a path or baseline through it (FILE_SAFETY.md §9).
    expect(saveDocument.length).toBe(2)
  })
})
