import { describe, it, expect } from 'vitest'
import { runSuppressed } from '../src/editor/document-port'

describe('runSuppressed (dirty-listener suppression)', () => {
  it('raises the flag during fn and restores it on a normal return', () => {
    const flag = { current: false }
    let seenDuring: boolean | null = null

    const result = runSuppressed(flag, () => {
      seenDuring = flag.current
      return 42
    })

    expect(result).toBe(42)
    expect(seenDuring).toBe(true)
    expect(flag.current).toBe(false)
  })

  it('restores the flag even when fn throws (no stuck dirty-suppression)', () => {
    const flag = { current: false }

    expect(() =>
      runSuppressed(flag, () => {
        throw new Error('replace failed')
      }),
    ).toThrow('replace failed')

    expect(flag.current).toBe(false)
  })
})
