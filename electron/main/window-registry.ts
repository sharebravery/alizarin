import type { BrowserWindow, WebContents, IpcMainInvokeEvent } from 'electron'

/**
 * Window-scoped state owned by the main process (ARCHITECTURE §2). `folderPath`
 * and folder-context fields are introduced in Phase 6, not here.
 */
export interface WindowContext {
  /** Paths this window's renderer is authorized to write (via Open/Save As). */
  authorizedPaths: Set<string>
  /** Canonical path of the window's active file, for duplicate-open routing. */
  activeFile: string | null
  /**
   * Monotonic generation counter. A successful document-identity replacement
   * (New/Open/Save As) bumps it; an in-flight identity-changing operation
   * captures it at start and may attach its result only while it is still
   * current (STATE_AND_LIFECYCLE §11 Rule C).
   */
  documentEpoch: number
}

export interface WindowRecord {
  window: BrowserWindow
  context: WindowContext
}

export type ReservationKind = 'open' | 'save-as'

/**
 * A pending path reservation owned by exactly one operation token, not merely a
 * window id (STATE_AND_LIFECYCLE §8). Only the holder of `id` may commit/release
 * it, so two same-window async operations cannot free each other's reservation.
 */
export interface PathReservation {
  id: string
  canonicalPath: string
  webContentsId: number
  /** The window's epoch captured at reserve time; commit rejects a stale one. */
  documentEpoch: number
  kind: ReservationKind
}

export type ReserveResult =
  | { ok: true; reservationId: string }
  | { ok: false; error: 'already-open' | 'busy' }

export type CommitResult = { ok: true } | { ok: false; error: 'superseded' }

let reservationCounter = 0

/**
 * Main-process registry of all BrowserWindows, replacing the temporary global
 * `win` singleton. Keyed by the window's `webContents.id`, which is how IPC
 * events identify their trusted sender. One renderer cannot read or reuse
 * another window's context.
 *
 * The registry never hands out destroyed windows: `all()` and
 * `findByActiveFile()` filter on `window.isDestroyed()`, and the trusted-sender
 * resolver rejects destroyed windows.
 */
export class WindowRegistry {
  private records = new Map<number, WindowRecord>()
  /** reservationId -> reservation (operation-token scoped). */
  private reservations = new Map<string, PathReservation>()
  /** canonicalPath -> reservationId (rejects a concurrent reservation of the same path). */
  private reservedPaths = new Map<string, string>()

  register(window: BrowserWindow): void {
    const id = window.webContents.id
    this.records.set(id, {
      window,
      context: {
        authorizedPaths: new Set(),
        activeFile: null,
        documentEpoch: 0,
      },
    })
  }

  /**
   * Drop the window record only. In-flight filesystem reservations are NOT
   * released here: the operation keeps its reservation until its own
   * completion/failure path (STATE_AND_LIFECYCLE §8 window-close rule). A
   * destroyed window simply cannot have a new session attached to it.
   */
  unregister(webContentsId: number): void {
    this.records.delete(webContentsId)
  }

  /** Lookup by webContents id (used internally and in unit tests). */
  resolveFromSender(sender: WebContents): WindowRecord | undefined {
    return this.records.get(sender.id)
  }

  /**
   * Unified trusted-sender resolver (ARCHITECTURE §4): the IPC must come from a
   * registered, non-destroyed Alizarin window's main frame. Used by `files.*`
   * and `app.newWindow()` alike - not a per-handler check.
   */
  resolveTrustedInvoke(event: IpcMainInvokeEvent): WindowRecord | undefined {
    const record = this.records.get(event.sender.id)
    if (!record || record.window.isDestroyed()) return undefined
    // `senderFrame` is null after the frame has navigated or been destroyed, so
    // a null frame must be rejected; only the window's actual main frame counts.
    const frame = event.senderFrame
    if (!frame || frame !== event.sender.mainFrame) return undefined
    return record
  }

  get count(): number {
    return this.records.size
  }

  /** Live windows only (never a destroyed window). */
  all(): BrowserWindow[] {
    return [...this.records.values()].map((r) => r.window).filter((w) => !w.isDestroyed())
  }

  /**
   * Find another live window (not `excludeWebContentsId`) whose active file
   * matches `canonicalPath`. Used to route a duplicate open to its owner.
   */
  findByActiveFile(canonicalPath: string, excludeWebContentsId: number): WindowRecord | undefined {
    for (const [id, record] of this.records) {
      if (id === excludeWebContentsId) continue
      if (record.window.isDestroyed()) continue
      if (record.context.activeFile === canonicalPath) return record
    }
    return undefined
  }

  /**
   * Reserve `canonicalPath` for an identity-changing operation and return a
   * unique token. Rejects with `already-open` when another live window holds the
   * path active, or `busy` when another pending reservation already targets it.
   * The window's `activeFile` is unchanged until `commitReservation` succeeds.
   */
  reserve(webContentsId: number, canonicalPath: string, kind: ReservationKind): ReserveResult {
    const record = this.records.get(webContentsId)
    if (!record || record.window.isDestroyed()) return { ok: false, error: 'busy' }
    // Held active by another live window.
    if (this.findByActiveFile(canonicalPath, webContentsId)) {
      return { ok: false, error: 'already-open' }
    }
    // Pending-reserved by another operation (any window).
    if (this.reservedPaths.has(canonicalPath)) {
      return { ok: false, error: 'busy' }
    }
    const id = `res-${++reservationCounter}`
    const reservation: PathReservation = {
      id,
      canonicalPath,
      webContentsId,
      documentEpoch: record.context.documentEpoch,
      kind,
    }
    this.reservations.set(id, reservation)
    this.reservedPaths.set(canonicalPath, id)
    return { ok: true, reservationId: id }
  }

  /**
   * Attach the reservation's path as the owner window's active file, then
   * release the reservation. Returns `superseded` (and does NOT attach) if the
   * window is gone/destroyed or its epoch has moved on since reserve time - a
   * stale operation must not overwrite the current document identity. The
   * reservation is released either way: this is the operation's completion path.
   */
  commitReservation(reservationId: string): CommitResult {
    const reservation = this.reservations.get(reservationId)
    if (!reservation) return { ok: false, error: 'superseded' }
    this.reservations.delete(reservationId)
    if (this.reservedPaths.get(reservation.canonicalPath) === reservationId) {
      this.reservedPaths.delete(reservation.canonicalPath)
    }

    const record = this.records.get(reservation.webContentsId)
    if (!record || record.window.isDestroyed()) return { ok: false, error: 'superseded' }
    if (record.context.documentEpoch !== reservation.documentEpoch) {
      return { ok: false, error: 'superseded' }
    }

    record.context.activeFile = reservation.canonicalPath
    record.context.documentEpoch += 1
    return { ok: true }
  }

  /**
   * Release a pending reservation without committing (read/write failed, or the
   * operation was superseded). Only the exact token holder may release it.
   */
  releaseReservation(reservationId: string): void {
    const reservation = this.reservations.get(reservationId)
    if (!reservation) return
    this.reservations.delete(reservationId)
    if (this.reservedPaths.get(reservation.canonicalPath) === reservationId) {
      this.reservedPaths.delete(reservation.canonicalPath)
    }
  }

  /**
   * Release the window's active-file ownership and bump its document epoch.
   * Used by New Document: any older in-flight Open/Save As is thereby
   * superseded and cannot reattach itself after the reset.
   */
  clearActiveFile(webContentsId: number): void {
    const record = this.records.get(webContentsId)
    if (!record || record.window.isDestroyed()) return
    record.context.activeFile = null
    record.context.documentEpoch += 1
  }
}
