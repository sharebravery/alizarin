/**
 * WYSIWYG OutlinePort adapter over Milkdown/ProseMirror.
 *
 * R6C_OUTLINE.md §2-4, R6_FOLDER_SIDEBAR.md §8.
 *
 * The outline is a pure projection of the live ProseMirror document: one
 * first-party ProseMirror plugin reads `view.state.doc` directly and publishes
 * heading items in document order. There is no Markdown re-parse, no second
 * document mirror, no DOM heading query, no MutationObserver and no timer.
 *
 * Update semantics (R6C_OUTLINE.md §3):
 *
 * - the plugin view constructor publishes the initial projection when the
 *   EditorView is created;
 * - `view.update` republishes only when `prevState.doc` differs, so
 *   selection/focus/stored-mark-only transactions never emit an outline;
 * - programmatic `replaceMarkdown()` (flush=true) rebuilds the EditorState,
 *   which destroys and recreates ALL ProseMirror plugin views; the recreated
 *   view constructor then publishes the fresh projection. The adapter/subscriber
 *   state itself is NOT tied to a plugin view - it is destroyed only with the
 *   Editor instance through the teardown plugin wired in `createEditor`.
 *
 * Navigation stays inside the editor layer through supported ProseMirror APIs
 * only: resolve/validate the position, build a text selection at/inside the
 * heading, dispatch the transaction with `scrollIntoView()`, then focus the
 * EditorView. A stale/invalid position returns an explicit `EditorResult`
 * failure and never throws into React.
 */

import type { Editor } from '@milkdown/kit/core'
import { EditorStatus, editorViewCtx } from '@milkdown/kit/core'
import { $prose } from '@milkdown/kit/utils'
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state'
import type { Node } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'
import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import type { EditorResult, OutlineItem, OutlinePort, Unsubscribe } from './types'

const outlineKey = new PluginKey('alizarin-outline')

/** Quiet presentation label for a structurally present but empty heading. */
export const UNTITLED_HEADING = 'Untitled heading'

/** Project H1-H6 from the live ProseMirror document, in document order. */
function projectHeadings(doc: Node): readonly OutlineItem[] {
  const items: OutlineItem[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      const level = Number(node.attrs.level)
      if (level >= 1 && level <= 6) {
        const text = node.textContent.trim()
        items.push({
          level: level as OutlineItem['level'],
          text: text === '' ? UNTITLED_HEADING : text,
          position: pos,
        })
      }
    }
    return true
  })
  return items
}

/** Validate the stored position and move the caret to that heading. */
function navigateInView(view: EditorView, position: number): EditorResult {
  const { doc } = view.state
  if (!Number.isInteger(position) || position < 0 || position > doc.content.size) {
    return { ok: false, message: 'invalid position' }
  }
  const $pos = doc.resolve(position)
  const node = $pos.nodeAfter
  // The projection stores the heading node's start position; after the
  // document changed, a stale position no longer starts a heading and must
  // fail explicitly instead of guessing.
  if (!node || node.type.name !== 'heading') {
    return { ok: false, message: 'invalid position' }
  }
  const tr = view.state.tr
    .setSelection(TextSelection.near($pos))
    .scrollIntoView()
  // Focus BEFORE dispatching: for an editable view ProseMirror only syncs the
  // DOM selection (`selectionToDOM`) while the editor owns focus, and the
  // transaction's `scrollIntoView()` resolves through that DOM selection.
  // Focusing after dispatch would leave `scrollToSelection` a no-op when the
  // click that triggered navigation still owns focus.
  view.focus()
  view.dispatch(tr)
  return { ok: true }
}

export class MilkdownOutlinePort implements OutlinePort {
  private editor: Editor | null = null
  private destroyed = false
  private items: readonly OutlineItem[] = []
  private readonly listeners = new Set<(items: readonly OutlineItem[]) => void>()

  /** Bind the adapter to its Milkdown Editor. Called once during construction. */
  attach(editor: Editor): void {
    this.editor = editor
  }

  /**
   * The first-party ProseMirror projection plugin. Added through the
   * centralized `createEditor` path before `editor.create()`.
   */
  outlinePlugin(): MilkdownPlugin {
    const port = this
    return $prose(
      () =>
        new Plugin({
          key: outlineKey,
          view: (view) => {
            // Initial publication: fires when the EditorView is created
            // (including the view recreation after a flush `replaceMarkdown`).
            port.publish(view.state.doc)
            return {
              update(view, prevState) {
                if (port.destroyed) return
                // selection / stored-marks / metadata-only transactions leave
                // the doc equal -> no new outline.
                if (prevState.doc.eq(view.state.doc)) return
                port.publish(view.state.doc)
              },
            }
          },
        }),
    )
  }

  /** Recompute the projection, cache it and notify every subscriber. */
  private publish(doc: Node): void {
    if (this.destroyed) return
    const items = projectHeadings(doc)
    this.items = items
    for (const listener of this.listeners) {
      try {
        listener(items)
      } catch {
        /* a subscriber fault must not break the editor's change pipeline */
      }
    }
  }

  getItems(): readonly OutlineItem[] {
    return this.items
  }

  onChange(listener: (items: readonly OutlineItem[]) => void): Unsubscribe {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  navigateTo(position: number): EditorResult {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      let result: EditorResult = { ok: false, message: 'invalid position' }
      this.editor.action((ctx) => {
        result = navigateInView(ctx.get(editorViewCtx), position)
      })
      return result
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Mark the adapter destroyed and drop subscribers. Invoked from the Milkdown
   * teardown plugin wired in {@link createEditor}, which runs only when the
   * Editor itself is destroyed - never when ProseMirror recreates plugin views
   * during a flush replacement.
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.listeners.clear()
    this.items = []
    this.editor = null
  }
}
