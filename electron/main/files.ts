import { ipcMain, dialog } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  DESKTOP_FILES_PREPARE_OPEN,
  DESKTOP_FILES_COMMIT_OPEN,
  DESKTOP_FILES_ABORT_OPEN,
  DESKTOP_FILES_SAVE_FILE,
  DESKTOP_FILES_SAVE_FILE_AS,
  DESKTOP_FILES_CLEAR_ACTIVE_FILE,
  DESKTOP_FILES_CONFIRM_DISCARD,
} from '../shared/channels'
import { createWriteQueue } from './write-queue'
import { atomicWrite, fingerprint } from './atomic-write'
import { WindowRegistry } from './window-registry'
import type {
  OpenedFile,
  SaveFileRequest,
  SaveFileAsRequest,
  SaveOutcome,
  PrepareOpenOutcome,
  CommitOpenOutcome,
  DiscardChoice,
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
 * - Sender validation: every handler uses the registry's unified trusted-sender
 *   resolver (registered + non-destroyed window's main frame).
 * - Window-scoped authorization: `authorizedPaths` and `activeFile` live on the
 *   sender window's context. One renderer cannot reuse another window's
 *   authorization.
 * - Open is a two-phase handshake (STATE_AND_LIFECYCLE §13.4): `prepareOpen`
 *   dialogs/reserves/reads but does NOT change ownership; the renderer loads the
 *   file through its DocumentPort, then `commitOpen` attaches it (epoch-checked);
 *   a failed load calls `abortOpen` and leaves old ownership untouched.
 * - Save As reserves its target with a unique token, writes, then commits only
 *   if the window's `documentEpoch` is still current (Rule C).
 * - Duplicate-open routing: a canonical path already active in another live
 *   window focuses that window and returns `already-open`.
 * - Each path is `resolve`d exactly once and used uniformly.
 * - Write serialization: writes to the same path are queued in order (process
 *   global). External-change detection arrives in Phase 5.
 */
export function registerFileHandlers(registry: WindowRegistry): void {
  const writeQueue = createWriteQueue()

  ipcMain.handle(DESKTOP_FILES_PREPARE_OPEN, async (event): Promise<PrepareOpenOutcome> => {
    const record = registry.resolveTrustedInvoke(event)
    if (!record) {
      return { ok: false, error: 'read-failed', message: 'Untrusted IPC sender' }
    }
    // Cache the primitive sender id BEFORE the first await: after the dialog/read
    // the WebContents may be destroyed and reading event.sender.id would throw
    // "Object has been destroyed". All completion paths use senderId only.
    const senderId = event.sender.id

    const result = await dialog.showOpenDialog(record.window, {
      properties: ['openFile'],
      filters: MARKDOWN_FILTERS,
    })
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, error: 'canceled' }
    }

    const path = resolve(result.filePaths[0])

    // Operation-token reservation (old activeFile is untouched until commit).
    const reservation = registry.reserve(senderId, path, 'open')
    if (!reservation.ok) {
      if (reservation.error === 'already-open') {
        const owner = registry.findByActiveFile(path, senderId)
        if (owner && !owner.window.isDestroyed()) {
          if (owner.window.isMinimized()) owner.window.restore()
          owner.window.focus()
        }
      }
      return { ok: false, error: reservation.error }
    }

    try {
      const content = await readFile(path, 'utf8')
      const st = await stat(path)
      // Read finished. Advance to 'prepared' only if the window is still live and
      // its epoch is current; a destroyed/stale window releases the reservation
      // here (this operation's own completion path) and reports superseded.
      const finished = registry.finishPrepareOpen(senderId, reservation.reservationId)
      if (!finished.ok) {
        return { ok: false, error: 'superseded' }
      }
      const file: OpenedFile = {
        path,
        content,
        mtimeMs: st.mtimeMs,
        size: st.size,
        fingerprint: fingerprint(content),
      }
      return { ok: true, operationId: reservation.reservationId, file }
    } catch (err) {
      registry.failOpen(senderId, reservation.reservationId)
      return {
        ok: false,
        error: 'read-failed',
        message: err instanceof Error ? err.message : String(err),
      }
    }
  })

  ipcMain.handle(
    DESKTOP_FILES_COMMIT_OPEN,
    (event, operationId: unknown): CommitOpenOutcome => {
      const record = registry.resolveTrustedInvoke(event)
      if (!record) return { ok: false, error: 'superseded' }
      if (!isNonEmptyString(operationId)) return { ok: false, error: 'superseded' }
      const committed = registry.commitOpen(event.sender.id, operationId)
      if (!committed.ok) return committed
      record.context.authorizedPaths.add(committed.canonicalPath)
      return { ok: true }
    },
  )

  ipcMain.handle(DESKTOP_FILES_ABORT_OPEN, (event, operationId: unknown): void => {
    const record = registry.resolveTrustedInvoke(event)
    if (!record) {
      throw new Error('Untrusted IPC sender')
    }
    if (!isNonEmptyString(operationId)) {
      throw new Error('Invalid open operation')
    }
    registry.abortOpen(event.sender.id, operationId)
  })

  ipcMain.handle(
    DESKTOP_FILES_SAVE_FILE,
    async (event, request: SaveFileRequest): Promise<SaveOutcome> => {
      const context = registry.resolveTrustedInvoke(event)?.context
      if (!context) {
        return { ok: false, error: 'write-failed', message: 'Untrusted IPC sender' }
      }
      if (request == null || !isNonEmptyString(request.path) || typeof request.content !== 'string') {
        return { ok: false, error: 'write-failed', message: 'Invalid save request' }
      }
      const path = resolve(request.path)
      // Normal Save requires both authorization AND current active-file
      // ownership; a stale authorization (e.g. after New Document) must not
      // allow writing to a path now owned by another window.
      if (!context.authorizedPaths.has(path) || context.activeFile !== path) {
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
      const record = registry.resolveTrustedInvoke(event)
      if (!record) {
        return { ok: false, error: 'write-failed', message: 'Untrusted IPC sender' }
      }
      if (request == null || typeof request.content !== 'string') {
        return { ok: false, error: 'write-failed', message: 'Invalid save request' }
      }
      // Cache the primitive sender id BEFORE the first await (see prepareOpen).
      const senderId = event.sender.id
      const defaultPath = isNonEmptyString(request.defaultPath)
        ? request.defaultPath
        : 'Untitled.md'
      const result = await dialog.showSaveDialog(record.window, {
        defaultPath,
        filters: MARKDOWN_FILTERS,
      })
      if (result.canceled || !result.filePath) return { ok: false, error: 'canceled' }
      const path = resolve(result.filePath)

      // Operation-token reservation (old activeFile is untouched until commit).
      const reservation = registry.reserve(senderId, path, 'save-as')
      if (!reservation.ok) {
        if (reservation.error === 'already-open') {
          const owner = registry.findByActiveFile(path, senderId)
          if (owner && !owner.window.isDestroyed()) {
            if (owner.window.isMinimized()) owner.window.restore()
            owner.window.focus()
          }
        }
        return { ok: false, error: reservation.error }
      }

      try {
        const meta = await writeQueue.enqueue(path, () => atomicWrite(path, request.content))
        // Attach only if this operation still owns the window's document identity.
        const committed = registry.commitSaveAs(senderId, reservation.reservationId)
        if (!committed.ok) {
          return { ok: false, error: 'superseded' }
        }
        record.context.authorizedPaths.add(path)
        return { ok: true, path, ...meta }
      } catch (err) {
        registry.releaseSaveAs(senderId, reservation.reservationId)
        return {
          ok: false,
          error: 'write-failed',
          message: err instanceof Error ? err.message : String(err),
        }
      }
    },
  )

  // New Document releases the window's active-file ownership and bumps its
  // documentEpoch, so any older in-flight Open/Save As cannot reattach itself.
  ipcMain.handle(DESKTOP_FILES_CLEAR_ACTIVE_FILE, (event): void => {
    const record = registry.resolveTrustedInvoke(event)
    if (!record) {
      throw new Error('Untrusted IPC sender')
    }
    registry.clearActiveFile(event.sender.id)
  })

  // Dirty-guard prompt (STATE_AND_LIFECYCLE §12): Save / Discard / Cancel.
  ipcMain.handle(DESKTOP_FILES_CONFIRM_DISCARD, async (event): Promise<DiscardChoice> => {
    const record = registry.resolveTrustedInvoke(event)
    if (!record) {
      throw new Error('Untrusted IPC sender')
    }
    const result = await dialog.showMessageBox(record.window, {
      type: 'warning',
      message: 'Discard unsaved changes?',
      detail: 'The current document has unsaved changes.',
      buttons: ['Save', 'Discard', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    })
    if (result.response === 0) return 'save'
    if (result.response === 1) return 'discard'
    return 'cancel'
  })
}
