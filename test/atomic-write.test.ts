import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { atomicWrite, fingerprint } from '../electron/main/atomic-write'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'alizarin-aw-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function tmpLeftovers(): string[] {
  return readdirSync(dir).filter((f) => f.startsWith('.alizarin-') && f.endsWith('.tmp'))
}

describe('atomicWrite', () => {
  it('writes content, returns read-back metadata, and leaves no temp file', async () => {
    const target = join(dir, 'a.md')
    const meta = await atomicWrite(target, '# Hello')

    expect(meta.fingerprint).toBe(fingerprint('# Hello'))
    expect(meta.size).toBe(Buffer.byteLength('# Hello', 'utf8'))
    expect(statSync(target).size).toBe(meta.size)
    expect(tmpLeftovers()).toEqual([])
  })

  it('cleans up the temp file when the write fails', async () => {
    // Target is a non-empty directory: the temp is created in `dir`, but
    // renaming a file over a non-empty directory fails.
    const target = join(dir, 'adir')
    mkdirSync(target)
    writeFileSync(join(target, 'child'), 'x')

    await expect(atomicWrite(target, 'x')).rejects.toThrow()

    expect(tmpLeftovers()).toEqual([])
    expect(readdirSync(dir)).toContain('adir')
  })

  it('parallel writes to different files in the same directory do not collide', async () => {
    const targets = [join(dir, 'a.md'), join(dir, 'b.md'), join(dir, 'c.md')]
    const contents = ['content-0', 'content-1', 'content-2']

    await Promise.all(targets.map((t, i) => atomicWrite(t, contents[i])))

    for (let i = 0; i < targets.length; i++) {
      expect(statSync(targets[i]).size).toBe(Buffer.byteLength(contents[i], 'utf8'))
    }
    expect(tmpLeftovers()).toEqual([])
  })

  it.skipIf(process.platform === 'win32')(
    'preserves the existing permission mode when overwriting a file',
    async () => {
      const target = join(dir, 'a.md')
      writeFileSync(target, 'old', { mode: 0o755 })

      await atomicWrite(target, 'new content')

      expect(statSync(target).mode & 0o777).toBe(0o755)
    },
  )
})
