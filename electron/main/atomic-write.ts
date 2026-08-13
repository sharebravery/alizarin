import { writeFile, rename, stat, rm, chmod } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export function fingerprint(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

/**
 * Write atomically: write to a temp file in the same directory, then rename it
 * over the target. The temp name includes a UUID so parallel saves to different
 * files in the same directory cannot collide. If the write fails, the temp file
 * is removed. Returns metadata read back from the written file (never optimistic).
 *
 * On POSIX, the pre-existing target's permission mode is preserved on the
 * replacement so an atomic overwrite does not reset a file's permissions to the
 * process umask default.
 */
export async function atomicWrite(
  filePath: string,
  content: string,
): Promise<{ mtimeMs: number; size: number; fingerprint: string }> {
  const dir = dirname(filePath)
  const tmp = join(dir, `.alizarin-${process.pid}-${Date.now()}-${randomUUID()}.tmp`)

  // Preserve the existing file's permission mode (POSIX) when it already exists.
  let mode: number | undefined
  try {
    const existing = await stat(filePath)
    mode = existing.mode & 0o7777
  } catch {
    mode = undefined // target does not exist yet
  }

  try {
    await writeFile(tmp, content, 'utf8')
    if (mode !== undefined && process.platform !== 'win32') {
      await chmod(tmp, mode)
    }
    await rename(tmp, filePath)
    const st = await stat(filePath)
    return { mtimeMs: st.mtimeMs, size: st.size, fingerprint: fingerprint(content) }
  } catch (err) {
    // Remove the temp file if it was created but the write did not complete.
    await rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}
