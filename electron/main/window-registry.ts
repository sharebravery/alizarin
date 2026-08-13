import type { BrowserWindow, WebContents } from 'electron'

/**
 * Window-scoped state owned by the main process (ARCHITECTURE §2).
 * `folderPath` / `folderIsExplicit` arrive in Phase 6 (folder context); they are
 * placeholders now so the context shape is defined up front.
 */
export interface WindowContext {
  /** Paths this window's renderer is authorized to write (via Open/Save As). */
  authorizedPaths: Set<string>
  /** Canonical path of the window's active file, for duplicate-open routing. */
  activeFile: string | null
  folderPath: string | null
  folderIsExplicit: boolean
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
        folderPath: null,
        folderIsExplicit: false,
      },
    })
  }

  unregister(webContentsId: number): void {
    this.records.delete(webContentsId)
  }

  /** Resolve a trusted window + context from an IPC sender's WebContents. */
  resolveFromSender(sender: WebContents): WindowRecord | undefined {
    return this.records.get(sender.id)
  }

  get count(): number {
    return this.records.size
  }

  all(): BrowserWindow[] {
    return [...this.records.values()].map((r) => r.window)
  }

  /**
   * Find another window (not `excludeWebContentsId`) whose active file matches
   * `canonicalPath`. Used to route a duplicate open to the existing owner.
   */
  findByActiveFile(canonicalPath: string, excludeWebContentsId: number): WindowRecord | undefined {
    for (const [id, record] of this.records) {
      if (id !== excludeWebContentsId && record.context.activeFile === canonicalPath) {
        return record
      }
    }
    return undefined
  }
}
