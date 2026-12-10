/**
 * Stable EditorDocumentHost adapter over the active editor engine.
 *
 * DOCUMENT_LIFECYCLE.md §2, ARCHITECTURE.md §4/§5, R7_SOURCE_MODE_FIND_REPLACE.md §4/§7.
 *
 * Represents one stable `DocumentPort` per window bound once to
 * `DocumentLifecycleController`. Lifecycle code never knows about engine swaps,
 * CodeMirror, Milkdown, or mode switches.
 *
 * Authority invariants (R7 RFC §3, §4):
 * - Exactly one engine is active/writable at a time.
 * - Host delegates editor operations directly to the active engine.
 * - External subscribers (controller) subscribe to the host; internal engine
 *   subscriptions are rewired on delegate swap without re-binding external subscribers.
 * - `externalEditable` tracks the lifecycle-requested editability. External
 *   `setEditable(false)` invalidates the handoff generation token to preempt
 *   in-flight handoffs (RFC §7.2).
 * - Host stores NO Markdown mirror, NO Zustand document state, and NO separate
 *   queue/service.
 */

import type {
  DocumentPort,
  EditorReadResult,
  EditorResult,
  GenerationToken,
  ImageLinkEdit,
  Unsubscribe,
} from './types'

export class EditorDocumentHost implements DocumentPort {
  private activeDelegate: DocumentPort | null = null
  private externalEditable = true
  private destroyed = false
  private currentGeneration: GenerationToken = 1
  private currentAbortController: AbortController | null = null

  private readonly userEditListeners = new Set<() => void>()
  private readonly compositionEndListeners = new Set<() => void>()
  private unlistenUserEdit: Unsubscribe | null = null
  private unlistenCompositionEnd: Unsubscribe | null = null

  /** Current requested editability from the public lifecycle boundary.
   * RFC §7.2: mode handoff may begin only when `externalEditable === true`.
   */
  getExternalEditable(): boolean {
    return this.externalEditable
  }

  /** Whether the host is destroyed. */
  isDestroyed(): boolean {
    return this.destroyed
  }

  /** Current active editor engine delegate, if attached. */
  getActiveDelegate(): DocumentPort | null {
    return this.activeDelegate
  }

  /**
   * Set or swap the active editor engine delegate.
   *
   * Rewires internal change/composition listeners to forward to stable host
   * subscribers. Applies current `externalEditable` to the new delegate.
   */
  setActiveDelegate(delegate: DocumentPort | null): void {
    if (this.destroyed) {
      return
    }

    // Teardown internal subscriptions to previous delegate
    this.unlistenUserEdit?.()
    this.unlistenUserEdit = null
    this.unlistenCompositionEnd?.()
    this.unlistenCompositionEnd = null

    this.activeDelegate = delegate

    if (delegate !== null) {
      // Sync current external editability to new delegate
      delegate.setEditable(this.externalEditable)

      // Wire internal listener forwarding
      this.unlistenUserEdit = delegate.onUserEdit(() => {
        this.fireUserEdit()
      })
      this.unlistenCompositionEnd = delegate.onCompositionEnd(() => {
        this.fireCompositionEnd()
      })
    }
  }

  /**
   * Allocate a fresh generation token for a new handoff attempt.
   * Cancels any prior in-flight handoff's AbortSignal.
   * RFC §7.3: every handoff has one token; every step verifies it.
   */
  nextGeneration(): GenerationToken {
    this.currentAbortController?.abort()
    this.currentGeneration += 1
    this.currentAbortController = new AbortController()
    return this.currentGeneration
  }

  /**
   * Current generation's cancellation signal, or null if invalidated / inactive.
   */
  getAbortSignal(): AbortSignal | null {
    return this.currentAbortController?.signal ?? null
  }

  /**
   * Check if a generation token is still valid and current.
   * Returns false if invalidated, aborted, superseded, or if the host is destroyed.
   */
  isCurrentGeneration(token: GenerationToken): boolean {
    if (this.destroyed) {
      return false
    }
    if (this.currentAbortController?.signal.aborted) {
      return false
    }
    return token === this.currentGeneration
  }

  /**
   * Invalidate the current generation token and abort its signal.
   * Preempts any in-flight handoff candidate (RFC §7.2, §7.3).
   */
  invalidateGeneration(): void {
    this.currentAbortController?.abort()
    this.currentAbortController = null
    this.currentGeneration += 1
  }

  // --- DocumentPort implementation ---

  getMarkdown(): EditorReadResult {
    if (this.destroyed || this.activeDelegate === null) {
      return { ok: false, message: 'editor unavailable' }
    }
    return this.activeDelegate.getMarkdown()
  }

  getImageLinkSources(): string[] | null {
    if (this.destroyed) return null
    return this.activeDelegate?.getImageLinkSources?.() ?? null
  }

  applyImageLinkEdits(expectedMarkdown: string, edits: ImageLinkEdit[]): EditorResult {
    if (this.destroyed) return { ok: false, message: 'editor unavailable' }
    return this.activeDelegate?.applyImageLinkEdits?.(expectedMarkdown, edits) ??
      { ok: false, message: 'editor unavailable for the image link update' }
  }

  replaceMarkdown(markdown: string): EditorResult {
    if (this.destroyed || this.activeDelegate === null) {
      return { ok: false, message: 'editor unavailable' }
    }
    return this.activeDelegate.replaceMarkdown(markdown)
  }

  setEditable(editable: boolean): EditorResult {
    if (this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }

    this.externalEditable = editable

    // RFC §7.2: external setEditable(false) preempts in-flight handoff
    if (!editable) {
      this.invalidateGeneration()
    }

    if (this.activeDelegate !== null) {
      return this.activeDelegate.setEditable(editable)
    }

    return { ok: true }
  }

  focus(): EditorResult {
    if (this.destroyed || this.activeDelegate === null) {
      return { ok: false, message: 'editor unavailable' }
    }
    return this.activeDelegate.focus()
  }

  isComposing(): boolean {
    if (this.destroyed || this.activeDelegate === null) {
      return false
    }
    return this.activeDelegate.isComposing()
  }

  onCompositionEnd(listener: () => void): Unsubscribe {
    this.compositionEndListeners.add(listener)
    return () => {
      this.compositionEndListeners.delete(listener)
    }
  }

  getMode(): 'wysiwyg' | 'source' {
    if (this.activeDelegate !== null) {
      return this.activeDelegate.getMode()
    }
    return 'wysiwyg'
  }

  onUserEdit(listener: () => void): Unsubscribe {
    this.userEditListeners.add(listener)
    return () => {
      this.userEditListeners.delete(listener)
    }
  }

  private fireUserEdit(): void {
    if (this.destroyed) {
      return
    }
    for (const listener of this.userEditListeners) {
      try {
        listener()
      } catch {
        /* a subscriber fault must not halt other subscribers */
      }
    }
  }

  private fireCompositionEnd(): void {
    if (this.destroyed) {
      return
    }
    for (const listener of this.compositionEndListeners) {
      try {
        listener()
      } catch {
        /* a subscriber fault must not halt other subscribers */
      }
    }
  }

  /**
   * Destroy the host, drop all subscribers, and invalidate generation tokens.
   */
  destroy(): void {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    this.invalidateGeneration()
    this.unlistenUserEdit?.()
    this.unlistenUserEdit = null
    this.unlistenCompositionEnd?.()
    this.unlistenCompositionEnd = null
    this.userEditListeners.clear()
    this.compositionEndListeners.clear()
    this.activeDelegate = null
  }
}
