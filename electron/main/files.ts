import { ipcMain, dialog, BrowserWindow } from 'electron'
import { readFile, writeFile, rename, stat } from 'node:fs/promises'
import { join, dirname, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import {
  DESKTOP_FILES_OPEN_FILE,
  DESKTOP_FILES_SAVE_FILE,
  DESKTOP_FILES_SAVE_FILE_AS,
} from '../shared/channels'
import { createWriteQueue } from './write-queue'
import type {
  OpenedFile,
  SaveFileRequest,
  SaveFileAsRequest,
  SaveOutcome,
} from '../../src/shared/desktop-api'

const MARKDOWN_FILTERS = [
  { name: 'Markdown', extensions: ['md', 'markdown'] },
  { name: 'All Files', extensions: ['*'] },
]

function fingerprint(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

/**
 * Write atomically: write to a temp file in the same directory, then rename it
 * over the target. Avoids a half-written file if the write is interrupted.
 * Returns metadata read back from the written file (never optimistic).
 */
async function atomicWrite(
  filePath: string,
  content: string,
): Promise<{ mtimeMs: number; size: number; fingerprint: string }> {
  const dir = dirname(filePath)
  const tmp = join(dir, `.alizarin-${process.pid}-${Date.now()}.tmp`)
  await writeFile(tmp, content, 'utf8')
  await rename(tmp, filePath)
  const st = await stat(filePath)
  return { mtimeMs: st.mtimeMs, size: st.size, fingerprint: fingerprint(content) }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/**
 * Register the file IPC handlers. The renderer reaches these only through the
 * typed `window.desktop.files` bridge.
 *
 * - Authorized paths: a path is authorized only when the user picks it via a
 *   native Open or Save As dialog. Regular `saveFile` may only write to an
 *   authorized path - the renderer cannot save to an arbitrary path it never
 *   chose through a dialog.
 * - Write serialization: writes to the same path are queued in order, so a
 *   racing older save cannot overwrite a newer save's content on disk.
 * External-change detection arrives in Phase 5.
 */
export function registerFileHandlers(getWin: () => BrowserWindow | null): void {
  const authorizedPaths = new Set<string>()
  const writeQueue = createWriteQueue()

  const authorize = (p: string): void => {
    authorizedPaths.add(resolve(p))
  }
  const isAuthorized = (p: string): boolean => authorizedPaths.has(resolve(p))

  ipcMain.handle(DESKTOP_FILES_OPEN_FILE, async (): Promise<OpenedFile | null> => {
    const win = getWin()
    const result =
      win != null
        ? await dialog.showOpenDialog(win, {
            properties: ['openFile'],
            filters: MARKDOWN_FILTERS,
          })
        : await dialog.showOpenDialog({
            properties: ['openFile'],
            filters: MARKDOWN_FILTERS,
          })
    if (result.canceled || result.filePaths.length === 0) return null
    const path = result.filePaths[0]
    const content = await readFile(path, 'utf8')
    const st = await stat(path)
    authorize(path)
    return { path, content, mtimeMs: st.mtimeMs, size: st.size, fingerprint: fingerprint(content) }
  })

  ipcMain.handle(
    DESKTOP_FILES_SAVE_FILE,
    async (_e, request: SaveFileRequest): Promise<SaveOutcome> => {
      if (request == null || !isNonEmptyString(request.path) || typeof request.content !== 'string') {
        return { ok: false, error: 'write-failed', message: 'Invalid save request' }
      }
      if (!isAuthorized(request.path)) {
        return { ok: false, error: 'write-failed', message: 'Path not authorized' }
      }
      try {
        const meta = await writeQueue.enqueue(request.path, () =>
          atomicWrite(request.path, request.content),
        )
        return { ok: true, path: request.path, ...meta }
      } catch (err) {
        return {
          ok: false,
          error: 'write-failed',
          message: err instanceof Error ? err.message : String(err),
        }
      }
    },
  )

  ipcMain.handle(
    DESKTOP_FILES_SAVE_FILE_AS,
    async (_e, request: SaveFileAsRequest): Promise<SaveOutcome> => {
      if (request == null || typeof request.content !== 'string') {
        return { ok: false, error: 'write-failed', message: 'Invalid save request' }
      }
      const win = getWin()
      const defaultPath = isNonEmptyString(request.defaultPath)
        ? request.defaultPath
        : 'Untitled.md'
      const result =
        win != null
          ? await dialog.showSaveDialog(win, { defaultPath, filters: MARKDOWN_FILTERS })
          : await dialog.showSaveDialog({ defaultPath, filters: MARKDOWN_FILTERS })
      if (result.canceled || !result.filePath) return { ok: false, error: 'canceled' }
      const path = result.filePath
      authorize(path)
      try {
        const meta = await writeQueue.enqueue(path, () => atomicWrite(path, request.content))
        return { ok: true, path, ...meta }
      } catch (err) {
        return {
          ok: false,
          error: 'write-failed',
          message: err instanceof Error ? err.message : String(err),
        }
      }
    },
  )
}
