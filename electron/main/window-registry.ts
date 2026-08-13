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
}

export interface WindowRecord {
  window: BrowserWindow
  context: WindowContext
}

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

  register(window: BrowserWindow): void {
    const id = window.webContents.id
    this.records.set(id, {
      window,
      context: {
        authorizedPaths: new Set(),
        activeFile: null,
      },
    })
  }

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
   * Atomically claim `canonicalPath` for the given window: returns true only if
   * no other live window currently owns the path, and sets the window's
   * `activeFile` to it. Synchronous (no await), so the check and the claim
   * cannot interleave with another window's claim. The caller must restore the
   * previous `activeFile` if its subsequent read/write fails.
   */
  claimActiveFile(webContentsId: number, canonicalPath: string): boolean {
    const record = this.records.get(webContentsId)
    if (!record || record.window.isDestroyed()) return false
    if (this.findByActiveFile(canonicalPath, webContentsId)) return false
    record.context.activeFile = canonicalPath
    return true
  }
}
