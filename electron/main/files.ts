import { ipcMain, dialog } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  DESKTOP_FILES_OPEN_FILE,
  DESKTOP_FILES_SAVE_FILE,
  DESKTOP_FILES_SAVE_FILE_AS,
} from '../shared/channels'
import { createWriteQueue } from './write-queue'
import { atomicWrite, fingerprint } from './atomic-write'
import { WindowRegistry } from './window-registry'
import type {
  OpenedFile,
  SaveFileRequest,
  SaveFileAsRequest,
  SaveOutcome,
  OpenFileOutcome,
} from '../../src/shared/desktop-api'

const MARKDOWN_FILTERS = [
  { name: 'Markdown', extensions: ['md', 'markdown'] },
  { name: 'All Files', extensions: ['*'] },
]

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/**
 * Register the file IPC handlers. The renderer reaches these only through the
 * typed `window.desktop.files` bridge.
 *
 * - Sender validation: every handler resolves the trusted window from the IPC
 *   sender; an untrusted/non-window sender is rejected before any fs/OS work.
 * - Window-scoped authorization: `authorizedPaths` and `activeFile` live on the
 *   sender window's context. One renderer cannot reuse another window's
 *   authorization.
 * - Duplicate-open routing: opening a canonical path already active in another
 *   window focuses that window instead of creating a competing session.
 * - Each path is `resolve`d exactly once and used uniformly for authorization,
 *   the write-queue key, and the write.
 * - Write serialization: writes to the same path are queued in order (process
 *   global), so a racing older save cannot overwrite a newer save's content.
 * External-change detection arrives in Phase 5.
 */
export function registerFileHandlers(registry: WindowRegistry): void {
  const writeQueue = createWriteQueue()

  ipcMain.handle(DESKTOP_FILES_OPEN_FILE, async (event): Promise<OpenFileOutcome> => {
    const record = registry.resolveFromSender(event.sender)
    if (!record) {
      return { ok: false, error: 'read-failed', message: 'Untrusted IPC sender' }
    }
    const { window, context } = record

    const result = await dialog.showOpenDialog(window, {
      properties: ['openFile'],
      filters: MARKDOWN_FILTERS,
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, error: 'canceled' }
    }

    const path = resolve(result.filePaths[0])

    // Duplicate-open routing: focus the existing owner window instead of a
    // competing editor session for the same canonical file.
    const owner = registry.findByActiveFile(path, event.sender.id)
    if (owner) {
      if (owner.window.isMinimized()) owner.window.restore()
      owner.window.focus()
      return { ok: false, error: 'canceled' }
    }

    try {
      const content = await readFile(path, 'utf8')
      const st = await stat(path)
      context.authorizedPaths.add(path)
      context.activeFile = path
      const file: OpenedFile = {
        path,
        content,
        mtimeMs: st.mtimeMs,
        size: st.size,
        fingerprint: fingerprint(content),
      }
      return { ok: true, file }
    } catch (err) {
      return {
        ok: false,
        error: 'read-failed',
        message: err instanceof Error ? err.message : String(err),
      }
    }
  })

  ipcMain.handle(
    DESKTOP_FILES_SAVE_FILE,
    async (event, request: SaveFileRequest): Promise<SaveOutcome> => {
      const context = registry.resolveFromSender(event.sender)?.context
      if (!context) {
        return { ok: false, error: 'write-failed', message: 'Untrusted IPC sender' }
      }
      if (request == null || !isNonEmptyString(request.path) || typeof request.content !== 'string') {
        return { ok: false, error: 'write-failed', message: 'Invalid save request' }
      }
      const path = resolve(request.path)
      if (!context.authorizedPaths.has(path)) {
        return { ok: false, error: 'write-failed', message: 'Path not authorized' }
      }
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

  ipcMain.handle(
    DESKTOP_FILES_SAVE_FILE_AS,
    async (event, request: SaveFileAsRequest): Promise<SaveOutcome> => {
      const record = registry.resolveFromSender(event.sender)
      if (!record) {
        return { ok: false, error: 'write-failed', message: 'Untrusted IPC sender' }
      }
      if (request == null || typeof request.content !== 'string') {
        return { ok: false, error: 'write-failed', message: 'Invalid save request' }
      }
      const defaultPath = isNonEmptyString(request.defaultPath)
        ? request.defaultPath
        : 'Untitled.md'
      const result = await dialog.showSaveDialog(record.window, {
        defaultPath,
        filters: MARKDOWN_FILTERS,
      })
      if (result.canceled || !result.filePath) return { ok: false, error: 'canceled' }
      const path = resolve(result.filePath)
      record.context.authorizedPaths.add(path)
      record.context.activeFile = path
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
