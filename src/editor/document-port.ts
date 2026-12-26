/**
 * WYSIWYG DocumentPort adapter over Milkdown/ProseMirror.
 *
 * DOCUMENT_LIFECYCLE.md §2 (editor boundary), ARCHITECTURE.md §6/§7.
 *
 * Milkdown/ProseMirror stay behind this class. Lifecycle/file/controller code
 * depends only on the {@link DocumentPort} interface. R3.5B replaces the Crepe
 * adapter with a direct Milkdown Kit `Editor` adapter - same contract, no Crepe
 * runtime.
 *
 * # Why a synchronous observer instead of the listener plugin's `markdownUpdated`
 *
 * `@milkdown/plugin-listener`'s markdown hook is debounced ~200ms. That debounce
 * makes the doc-state-mandated `try/finally` suppression impossible: the
 * listener fires long after `finally` has restored the suppression flag, so a
 * programmatic `replaceMarkdown()` would wrongly look like a user edit.
 *
 * Instead the adapter installs one first-party ProseMirror observer plugin
 * (the sanctioned extension seam, ARCHITECTURE.md §7 "future first-party
 * Milkdown plugins") whose `view.update` fires *synchronously* during
 * the editor state update. That makes `try/finally` suppression
 * work exactly as specified: the flag is set before the dispatch, seen by the
 * synchronous `update`, and cleared in `finally`. The observer also fires only
 * when `prevState.doc` differs from the new doc, so selection/metadata-only
 * transactions (and focus/blur DOM events, which are not transactions) do not
 * count as user edits.
 */

import type { Editor } from '@milkdown/kit/core'
import { EditorStatus, editorStateOptionsCtx, editorViewCtx, parserCtx, prosePluginsCtx, schemaCtx } from '@milkdown/kit/core'
import { $prose, getMarkdown } from '@milkdown/kit/utils'
import { Fragment, Slice } from '@milkdown/kit/prose/model'
import { historyProviderPlugin } from '@milkdown/kit/plugin/history'
import { EditorState, Plugin, PluginKey, Selection } from '@milkdown/kit/prose/state'
import { closeHistory } from '@milkdown/kit/prose/history'
import { getSearchState, setSearchState } from 'prosemirror-search'
import { imageRangeTouched, type ImageAnchor, type ImageInsertionRange, type InsertionPoint } from './image-import'
import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import type { DocumentPort, EditorReadResult, EditorResult, ImageLinkEdit, Unsubscribe } from './types'

type ImageTargets = ReadonlyMap<symbol, ImageInsertionRange>
type ImageTargetUpdate = { id: symbol; range?: ImageInsertionRange }
const userEditKey = new PluginKey<ImageTargets>('alizarin-user-edit')

export class MilkdownDocumentPort implements DocumentPort {
  private editor: Editor | null = null
  private readonly listeners = new Set<() => void>()
  private readonly compositionEndListeners = new Set<() => void>()
  /** True only while a programmatic `replaceMarkdown()` dispatch is in flight. */
  private suppressing = false
  /** Current editability, kept in sync with `setEditable()` and read by the
   *  first-party placeholder decoration (quiet at-rest surface). */
  private editable = true
  private destroyed = false

  constructor(private readonly resetImagePreviews?: () => void) {}

  /** Bind the adapter to its Milkdown Editor. Called once during construction. */
  attach(editor: Editor): void {
    this.editor = editor
  }

  /** Live editability, for editor-layer plugins that must stay quiet when readonly. */
  isEditable(): boolean {
    return this.editable
  }

  captureImageAnchor(point?: InsertionPoint): ImageAnchor | null {
    if (!this.editor || this.destroyed || !this.editable || this.editor.status !== EditorStatus.Created) return null
    return this.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      if (view.composing) return null
      const { doc, selection } = view.state
      const unchangedSelection = () => view.state.doc === doc && view.state.selection === selection
      const requiresOriginalSelection = !point && selection.ranges.length > 1
      let range: ImageInsertionRange = { from: selection.from, to: selection.to }
      if (point) {
        const box = view.dom.getBoundingClientRect()
        if (point.x < box.left || point.x >= box.right || point.y < box.top || point.y >= box.bottom) return null
        const position = view.posAtCoords({ left: point.x, top: point.y })?.pos
        if (position === undefined) return null
        const drop = Selection.near(doc.resolve(position))
        range = { from: drop.from, to: drop.to }
      }

      const id = Symbol()
      const target = () => userEditKey.getState(view.state)?.get(id)
      const remove: ImageTargetUpdate = { id }
      view.dispatch(view.state.tr.setMeta(userEditKey, { id, range } satisfies ImageTargetUpdate))
      const current = () => !this.destroyed && this.editable && !view.composing &&
        target() !== undefined && (!requiresOriginalSelection || unchangedSelection())
      return {
        current,
        insert(sources) {
          if (!current()) return false
          const { state } = view
          const destination = target()
          const image = state.schema.nodes.image
          if (!image || !destination || !sources.length) return false
          const content = Fragment.fromArray(sources.map((src) => image.create({ src, alt: '', title: '' })))
          const inserted = new Slice(content, 0, 0)
          const keepNormalCaret = unchangedSelection() && view.hasFocus()
          const tr = closeHistory(state.tr).setMeta(userEditKey, remove)
          if (!point && unchangedSelection()) {
            tr.replaceSelection(inserted)
          } else {
            tr.replaceRange(destination.from, destination.to, inserted)
            if (keepNormalCaret) {
              tr.setSelection(Selection.near(tr.doc.resolve(tr.mapping.map(destination.to, 1))))
            }
          }
          if (!tr.docChanged) return false
          if (keepNormalCaret) tr.scrollIntoView()
          view.dispatch(tr)
          return target() === undefined && view.state.doc !== state.doc
        },
        release: () => {
          if (!this.destroyed && target()) view.dispatch(view.state.tr.setMeta(userEditKey, remove))
        },
      }
    })
  }

  /**
   * The first-party ProseMirror observer that turns real document changes into
   * `onUserEdit()` signals and intercepts `compositionend` for autosave recovery.
   * Added through the centralized `createEditor` path before `editor.create()`.
   */
  userEditPlugin(): MilkdownPlugin {
    const port = this
    return $prose(
      () =>
        new Plugin<ImageTargets>({
          key: userEditKey,
          state: {
            init: () => new Map(),
            apply(transaction, targets) {
              const update = transaction.getMeta(userEditKey) as ImageTargetUpdate | null | undefined
              if (update === null) return new Map()
              if (!update && (!transaction.docChanged || !targets.size)) return targets
              const next = new Map<symbol, ImageInsertionRange>()
              for (const [id, captured] of targets) {
                if (id === update?.id) continue
                let range = captured
                let touched = false
                for (const step of transaction.mapping.maps) {
                  step.forEach((from, to) => { touched ||= imageRangeTouched(range, from, to) })
                  if (touched) break
                  range = {
                    from: step.map(range.from, range.from === range.to ? -1 : 1),
                    to: step.map(range.to, -1),
                  }
                }
                // Mark and attribute edits can change the selection without
                // changing any positions in the transaction mapping.
                if (!touched && transaction.docChanged && captured.from !== captured.to) {
                  touched = !transaction.before.slice(captured.from, captured.to)
                    .eq(transaction.doc.slice(range.from, range.to))
                }
                if (!touched) next.set(id, range)
              }
              if (update?.range) next.set(update.id, update.range)
              return next
            },
          },
          props: {
            handleDOMEvents: {
              compositionend(_view, _event) {
                if (port.destroyed) return false
                port.fireCompositionEnd()
                return false
              },
            },
          },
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

  /** Notify composition end subscribers. */
  private fireCompositionEnd(): void {
    for (const listener of this.compositionEndListeners) {
      try {
        listener()
      } catch {
        /* a subscriber fault must not halt other subscribers */
      }
    }
  }

  getMarkdown(): EditorReadResult {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) {
      // Explicit failure - an unavailable editor is never an empty document
      // (DOCUMENT_LIFECYCLE.md §2).
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      return { ok: true, markdown: this.editor.action(getMarkdown()) }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  getImageLinkSources(): string[] | null {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) return null
    const view = this.editor.action((ctx) => ctx.get(editorViewCtx))
    if (view.composing) return null
    const sources = new Set<string>()
    view.state.doc.descendants((node) => {
      if (node.type.name === 'image') sources.add(node.attrs.src)
    })
    return [...sources]
  }

  applyImageLinkEdits(expectedMarkdown: string, edits: ImageLinkEdit[]): EditorResult {
    if (!this.editor || this.destroyed || this.editable || this.editor.status !== EditorStatus.Created) {
      return { ok: false, message: 'editor unavailable for the image link update' }
    }
    const read = this.getMarkdown()
    if (!read.ok || read.markdown !== expectedMarkdown) {
      return { ok: false, message: 'editor changed during document relocation' }
    }

    this.suppressing = true
    try {
      return this.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        if (view.composing) return { ok: false, message: 'composition changed during document relocation' }
        const destinations = new Map(edits.map(({ oldSource, newSource }) => [oldSource, newSource]))
        const seen = new Set<string>()
        const tr = view.state.tr
        tr.doc.descendants((node, position) => {
          if (node.type.name !== 'image') return
          const source = node.attrs.src
          const destination = destinations.get(source)
          if (destination === undefined) return
          seen.add(source)
          tr.setNodeAttribute(position, 'src', destination)
        })
        if (seen.size !== destinations.size) {
          return { ok: false, message: 'image link changed during document relocation' }
        }
        if (tr.docChanged) {
          view.dispatch(tr.setMeta('addToHistory', false))
          if (!view.state.doc.eq(tr.doc)) {
            return { ok: false, message: 'visual image link update was rejected' }
          }
        }
        // Older undo steps can contain removed image nodes with the old base.
        // Reset history separately from the content change so the view keeps
        // its current selection and does not reset its scroll position.
        const state = view.state
        const history = historyProviderPlugin.key()?.get(state)
        if (history) {
          const withoutHistory = state.reconfigure({ plugins: state.plugins.filter((plugin) => plugin !== history) })
          view.updateState(withoutHistory.reconfigure({ plugins: state.plugins }))
        }
        return { ok: true }
      })
    } catch {
      return { ok: false, message: 'could not update visual image links' }
    } finally {
      this.suppressing = false
    }
  }

  replaceMarkdown(markdown: string): EditorResult {
    if (!this.editor || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }
    this.suppressing = true
    try {
      // Build fresh history and restore the query before publishing either
      // to the live view. Undo cannot reach the previous document (PRD §6).
      const replaced = this.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const doc = ctx.get(parserCtx)(markdown)
        if (!doc) return false
        const query = getSearchState(view.state)?.query
        const options = ctx.get(editorStateOptionsCtx)({
          schema: ctx.get(schemaCtx),
          doc,
          plugins: ctx.get(prosePluginsCtx),
        })
        const state = EditorState.create(options)
        view.updateState(query?.valid ? state.apply(setSearchState(state.tr, query)) : state)
        return true
      })
      if (!replaced) return { ok: false, message: 'could not parse Markdown' }
      this.resetImagePreviews?.()
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    } finally {
      // Restored on both success and failure (DOCUMENT_LIFECYCLE.md §2).
      this.suppressing = false
    }
  }

  setEditable(editable: boolean): EditorResult {
    if (!this.editor || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      this.editable = editable
      if (this.editor.status === EditorStatus.Created) {
        // `view.setProps({ editable })` actually blocks input, not just
        // presentation (same mechanism the Crepe builder used).
        this.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx)
          if (!editable && userEditKey.getState(view.state)?.size) {
            view.dispatch(view.state.tr.setMeta(userEditKey, null))
          }
          view.setProps({ editable: () => editable })
        })
      }
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  focus(): EditorResult {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      this.editor.action((ctx) => {
        ctx.get(editorViewCtx).focus()
      })
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  isComposing(): boolean {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) {
      return false
    }
    try {
      let composing = false
      this.editor.action((ctx) => {
        composing = ctx.get(editorViewCtx).composing
      })
      return composing
    } catch {
      return false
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

  onCompositionEnd(listener: () => void): Unsubscribe {
    this.compositionEndListeners.add(listener)
    return () => {
      this.compositionEndListeners.delete(listener)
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
    this.compositionEndListeners.clear()
    this.editor = null
  }
}
