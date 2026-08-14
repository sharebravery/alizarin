/**
 * WYSIWYG DocumentPort adapter over Crepe/Milkdown/ProseMirror.
 *
 * STATE_AND_LIFECYCLE.md §5 (R2 WYSIWYG adapter), ARCHITECTURE.md §9/§10.
 *
 * Crepe/Milkdown/ProseMirror stay behind this class. Lifecycle/file/controller
 * code depends only on the {@link DocumentPort} interface.
 *
 * # Why a synchronous observer instead of Crepe's `markdownUpdated`
 *
 * Crepe's built-in listener (`crepe.on(mgr => mgr.markdownUpdated(...))`) is
 * debounced ~200ms by `@milkdown/plugin-listener`. That debounce makes the
 * doc-state-mandated `try/finally` suppression impossible: the listener fires
 * long after `finally` has restored the suppression flag, so a programmatic
 * `replaceMarkdown()` would wrongly look like a user edit.
 *
 * Instead the adapter installs one first-party ProseMirror observer plugin
 * (the sanctioned extension seam, ARCHITECTURE.md §1 "future first-party
 * Milkdown plugins") whose `view.update` fires *synchronously* during
 * `view.dispatch` inside `replaceAll`. That makes `try/finally` suppression
 * work exactly as specified: the flag is set before the dispatch, seen by the
 * synchronous `update`, and cleared in `finally`. The observer also fires only
 * when `prevState.doc` differs from the new doc, so selection/metadata-only
 * transactions (and focus/blur DOM events, which are not transactions) do not
 * count as user edits.
 */

import { Crepe } from '@milkdown/crepe'
import { $prose, replaceAll } from '@milkdown/kit/utils'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import type { DocumentPort, EditorResult, Unsubscribe } from './types'

const userEditKey = new PluginKey('alizarin-user-edit')

export class CrepeDocumentPort implements DocumentPort {
  private crepe: Crepe | null = null
  private readonly listeners = new Set<() => void>()
  /** True only while a programmatic `replaceMarkdown()` dispatch is in flight. */
  private suppressing = false
  private destroyed = false

  /** Bind the adapter to its Crepe instance. Called once during construction. */
  attach(crepe: Crepe): void {
    this.crepe = crepe
  }

  /**
   * The first-party ProseMirror observer that turns real document changes into
   * `onUserEdit()` signals. Added through the centralized `createEditor` path
   * before `crepe.create()`.
   */
  userEditPlugin(): MilkdownPlugin {
    const port = this
    return $prose(
      () =>
        new Plugin({
          key: userEditKey,
          view: () => ({
            update(view, prevState) {
              if (port.destroyed) return
              if (port.suppressing) return
              // selection / stored-marks / metadata-only transactions leave the
              // doc equal -> not a user edit.
              if (prevState.doc.eq(view.state.doc)) return
              port.fireUserEdit()
            },
          }),
        }),
    )
  }

  /** Notify every subscriber. Listener errors are swallowed so one bad listener
   * cannot break the editor's change pipeline. */
  private fireUserEdit(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        /* a subscriber fault must not halt other subscribers */
      }
    }
  }

  getMarkdown(): string {
    if (!this.crepe) return ''
    return this.crepe.getMarkdown()
  }

  replaceMarkdown(markdown: string): EditorResult {
    if (!this.crepe || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }
    this.suppressing = true
    try {
      // flush=true replaces the whole EditorState instead of dispatching a
      // transaction, so the previous document's history is NOT kept: undo can
      // never restore the pre-replacement document. `replaceMarkdown()` serves
      // New/Open/Switch/rollback identity transitions, and a user must not be
      // able to undo back into a different document (PRD §6). The Crepe instance
      // itself is not recreated. `view.updateState` still runs the observer's
      // `update` synchronously inside this call, so the suppression flag below
      // covers it exactly like the transaction path.
      this.crepe.editor.action(replaceAll(markdown, true))
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    } finally {
      // Restored on both success and failure (STATE_AND_LIFECYCLE.md §5).
      this.suppressing = false
    }
  }

  setEditable(editable: boolean): EditorResult {
    if (!this.crepe || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      // Crepe's `setReadonly(true)` sets `view.setProps({ editable: () => false })`,
      // which actually blocks input (not just a visual hint).
      this.crepe.setReadonly(!editable)
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  getMode(): 'wysiwyg' | 'source' {
    return 'wysiwyg'
  }

  onUserEdit(listener: () => void): Unsubscribe {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Mark the adapter destroyed and drop subscribers. Invoked from a Milkdown
   * plugin cleanup wired in {@link createEditor}, which runs only when the
   * Editor itself is destroyed (not when ProseMirror re-initializes plugin
   * views during flush replacement). Unmounting therefore cleans up
   * deterministically without leaking subscriptions or firing stale signals on
   * a torn-down view.
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.listeners.clear()
    this.crepe = null
  }
}
