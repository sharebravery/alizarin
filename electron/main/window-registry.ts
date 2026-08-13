import type { BrowserWindow, WebContents, IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'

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
 * A pending path reservation owned by exactly one operation token (a UUID), not
 * merely a window id (STATE_AND_LIFECYCLE §8). Only the exact token's owning
 * window may advance it through its own protocol. `kind` scopes the token to
 * exactly one protocol, so an Open token can never be committed/released as a
 * Save As and vice versa.
 *
 * `phase` distinguishes a reservation whose filesystem work is still running
 * (`in-flight`) from one whose work finished and is awaiting a renderer
 * commit/abort (`prepared`). A window close must not release an in-flight
 * reservation, but must release a prepared one (its renderer is gone).
 */
export interface PathReservation {
  id: string
  canonicalPath: string
  webContentsId: number
  /** The window's epoch captured at reserve time; commit rejects a stale one. */
  documentEpoch: number
  kind: ReservationKind
  phase: 'in-flight' | 'prepared'
}

export type ReserveResult =
  | { ok: true; reservationId: string }
  | { ok: false; error: 'already-open' | 'busy' }

export type FinishResult = { ok: true } | { ok: false; error: 'superseded' }

export type CommitResult =
  | { ok: true; canonicalPath: string }
  | { ok: false; error: 'superseded' }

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
   * Drop the window record. In-flight filesystem reservations are NOT released
   * here (their operation keeps its reservation until its own completion/failure
   * path), but prepared reservations are released: their renderer is gone and
   * would otherwise never commit/abort, permanently occupying the path.
   */
  unregister(webContentsId: number): void {
    this.records.delete(webContentsId)
    const prepared: string[] = []
    for (const reservation of this.reservations.values()) {
      if (reservation.webContentsId === webContentsId && reservation.phase === 'prepared') {
        prepared.push(reservation.id)
      }
    }
    for (const id of prepared) this.releaseInternal(id)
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
   * unique (UUID) token. Rejects with `already-open` when another live window
   * holds the path active, or `busy` when another pending reservation targets
   * it. The window's `activeFile` is unchanged until the operation commits.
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
    const id = randomUUID()
    const reservation: PathReservation = {
      id,
      canonicalPath,
      webContentsId,
      documentEpoch: record.context.documentEpoch,
      kind,
      phase: 'in-flight',
    }
    this.reservations.set(id, reservation)
    this.reservedPaths.set(canonicalPath, id)
    return { ok: true, reservationId: id }
  }

  /**
   * Finish an Open read: advance an in-flight `open` reservation to `prepared`,
   * but only if the window still owns the token, is live, and its epoch is
   * current. If the window was destroyed or superseded during the read, the
   * reservation is released by this operation's own completion path and
   * `superseded` is returned (no leak, no attach).
   */
  finishPrepareOpen(webContentsId: number, reservationId: string): FinishResult {
    const reservation = this.reservations.get(reservationId)
    if (
      !reservation ||
      reservation.webContentsId !== webContentsId ||
      reservation.kind !== 'open' ||
      reservation.phase !== 'in-flight'
    ) {
      return { ok: false, error: 'superseded' }
    }
    const record = this.records.get(webContentsId)
    if (
      !record ||
      record.window.isDestroyed() ||
      record.context.documentEpoch !== reservation.documentEpoch
    ) {
      this.releaseInternal(reservation.id)
      return { ok: false, error: 'superseded' }
    }
    reservation.phase = 'prepared'
    return { ok: true }
  }

  /**
   * Release an in-flight Open reservation after its read failed (Main-side
   * cleanup on the read path). Only the owning window's in-flight `open` token.
   */
  failOpen(webContentsId: number, reservationId: string): void {
    const reservation = this.reservations.get(reservationId)
    if (
      !reservation ||
      reservation.webContentsId !== webContentsId ||
      reservation.kind !== 'open' ||
      reservation.phase !== 'in-flight'
    ) {
      return
    }
    this.releaseInternal(reservation.id)
  }

  /**
   * Commit a prepared Open (kind=open, phase=prepared): attach the path as the
   * owner window's active file and release the reservation. `superseded` (no
   * attach) if the token is invalid for this protocol, the window is gone, or
   * its epoch has moved on.
   */
  commitOpen(webContentsId: number, reservationId: string): CommitResult {
    const reservation = this.reservations.get(reservationId)
    if (
      !reservation ||
      reservation.webContentsId !== webContentsId ||
      reservation.kind !== 'open' ||
      reservation.phase !== 'prepared'
    ) {
      return { ok: false, error: 'superseded' }
    }
    return this.attachAndRelease(webContentsId, reservation)
  }

  /**
   * Abort a prepared Open: release it without attaching. Only the owning window
   * may release its own prepared `open` token; a Save As token is never touched.
   */
  abortOpen(webContentsId: number, reservationId: string): void {
    const reservation = this.reservations.get(reservationId)
    if (
      !reservation ||
      reservation.webContentsId !== webContentsId ||
      reservation.kind !== 'open' ||
      reservation.phase !== 'prepared'
    ) {
      return
    }
    this.releaseInternal(reservation.id)
  }

  /**
   * Commit an in-flight Save As (kind=save-as): attach the written path as the
   * owner window's active file and release the reservation. `superseded` (no
   * attach) if the token is invalid for this protocol, the window is gone, or
   * its epoch has moved on.
   */
  commitSaveAs(webContentsId: number, reservationId: string): CommitResult {
    const reservation = this.reservations.get(reservationId)
    if (
      !reservation ||
      reservation.webContentsId !== webContentsId ||
      reservation.kind !== 'save-as' ||
      reservation.phase !== 'in-flight'
    ) {
      return { ok: false, error: 'superseded' }
    }
    return this.attachAndRelease(webContentsId, reservation)
  }

  /**
   * Release an in-flight Save As reservation without attaching (write failed).
   * Only the owning window may release its own `save-as` token.
   */
  releaseSaveAs(webContentsId: number, reservationId: string): void {
    const reservation = this.reservations.get(reservationId)
    if (
      !reservation ||
      reservation.webContentsId !== webContentsId ||
      reservation.kind !== 'save-as'
    ) {
      return
    }
    this.releaseInternal(reservation.id)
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

  /** Attach the reservation's path (epoch-checked) and always release it. */
  private attachAndRelease(webContentsId: number, reservation: PathReservation): CommitResult {
    this.releaseInternal(reservation.id)
    const record = this.records.get(webContentsId)
    if (!record || record.window.isDestroyed()) return { ok: false, error: 'superseded' }
    if (record.context.documentEpoch !== reservation.documentEpoch) {
      return { ok: false, error: 'superseded' }
    }
    record.context.activeFile = reservation.canonicalPath
    record.context.documentEpoch += 1
    return { ok: true, canonicalPath: reservation.canonicalPath }
  }

  /** Remove a reservation and its path entry (internal, assumes validated). */
  private releaseInternal(reservationId: string): void {
    const reservation = this.reservations.get(reservationId)
    if (!reservation) return
    this.reservations.delete(reservationId)
    if (this.reservedPaths.get(reservation.canonicalPath) === reservationId) {
      this.reservedPaths.delete(reservation.canonicalPath)
    }
  }
}
