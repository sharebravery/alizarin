/**
 * Source Mode DocumentPort adapter over CodeMirror 6.
 *
 * DOCUMENT_LIFECYCLE.md §2, ARCHITECTURE.md §6/§7, R7_SOURCE_MODE_FIND_REPLACE.md §5.
 *
 * CodeMirror 6 stays behind this class. Lifecycle/file/controller code depends
 * only on the {@link DocumentPort} interface.
 *
 * Semantic invariants (RFC §5, §10):
 * - `getMarkdown()`: reads live CodeMirror doc as string. Fails explicitly if
 *   destroyed or unattached (`{ ok: false, message: 'editor unavailable' }`).
 * - `replaceMarkdown(markdown)`: programmatic replacement. Suppresses
 *   `onUserEdit()` with try/finally. Resets history so undo cannot cross
 *   document identities.
 * - `setEditable(editable)`: controls editability using a Compartment with
 *   `EditorView.editable.of(editable)`. `setEditable(false)` really blocks input.
 * - `focus()`: calls `view.focus()`.
 * - `isComposing()`: returns `view.composing` (or false if unavailable).
 * - `onCompositionEnd(listener)`: notifies when IME composition finishes.
 * - `getMode()`: returns `'source'`.
 * - `onUserEdit(listener)`: synchronous notification on real `docChanged` updates
 *   (except during construction or programmatic `replaceMarkdown()`).
 * - `destroy()`: drops subscribers, cleans up view, subsequent operations fail
 *   explicitly.
 */

import { history, isolateHistory } from '@codemirror/commands'
import { getSearchQuery, setSearchQuery } from '@codemirror/search'
import { imageRangeTouched, type ImageAnchor, type ImageInsertionRange, type InsertionPoint } from './image-import'
import type { Extension } from '@codemirror/state'
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { DocumentPort, EditorReadResult, EditorResult, ImageLinkEdit, Unsubscribe } from './types'

export type ExtensionsFactory = (editable: boolean) => Extension[]

const updateImageTarget = StateEffect.define<{ id: symbol; range?: ImageInsertionRange } | null>()
const imageTargets = StateField.define<ReadonlyMap<symbol, ImageInsertionRange>>({
  create: () => new Map(),
  update(targets, transaction) {
    const effect = transaction.effects.find((item) => item.is(updateImageTarget))
    if (effect?.value === null) return new Map()
    if (!effect && (!transaction.docChanged || !targets.size)) return targets
    const next = new Map<symbol, ImageInsertionRange>()
    for (const [id, range] of targets) {
      if (id === effect?.value.id) continue
      let touched = false
      transaction.changes.iterChangedRanges((from, to) => { touched ||= imageRangeTouched(range, from, to) })
      if (!touched) {
        next.set(id, {
          from: transaction.changes.mapPos(range.from, range.from === range.to ? -1 : 1),
          to: transaction.changes.mapPos(range.to, -1),
        })
      }
    }
    if (effect?.value.range) next.set(effect.value.id, effect.value.range)
    return next
  },
})

export class CodeMirrorDocumentPort implements DocumentPort {
  private view: EditorView | null = null
  private readonly editableCompartment = new Compartment()
  private readonly historyCompartment = new Compartment()
  private extensionsFactory: ExtensionsFactory | null = null

  private readonly listeners = new Set<() => void>()
  private readonly compositionEndListeners = new Set<() => void>()

  captureImageAnchor(point?: InsertionPoint): ImageAnchor | null {
    const view = this.view
    if (!view || this.destroyed || view.state.readOnly || view.composing) return null
    const { doc, selection } = view.state
    let from = selection.main.from
    let to = selection.main.to
    if (point) {
      const box = view.dom.getBoundingClientRect()
      if (point.x < box.left || point.x >= box.right || point.y < box.top || point.y >= box.bottom) return null
      const position = view.posAtCoords({ x: point.x, y: point.y })
      if (position === null) return null
      from = to = position
    }
    const id = Symbol()
    const target = () => view.state.field(imageTargets).get(id)
    const remove = updateImageTarget.of({ id })
    view.dispatch({ effects: updateImageTarget.of({ id, range: { from, to } }) })
    const current = () => !this.destroyed && !view.state.readOnly && !view.composing && target() !== undefined

    return {
      current,
      insert(sources) {
        if (!current()) return false
        const destination = target()
        if (!destination || !sources.length) return false
        const insert = sources.map((source) => `![](${source})`).join(' ')
        const { state } = view
        const keepNormalCaret = view.hasFocus && state.doc === doc && state.selection === selection
        view.dispatch({
          changes: { ...destination, insert },
          selection: keepNormalCaret ? { anchor: destination.from + insert.length } : undefined,
          effects: remove,
          annotations: isolateHistory.of('full'),
          userEvent: 'input.paste',
          scrollIntoView: keepNormalCaret,
        })
        return target() === undefined && view.state.doc !== state.doc
      },
      release: () => {
        if (!this.destroyed && target()) view.dispatch({ effects: remove })
      },
    }
  }

  /** True only while a programmatic `replaceMarkdown()` dispatch is in flight. */
  private suppressing = false
  /** Current editability, kept in sync with `setEditable()`. */
  private editable = true
  private destroyed = false

  /** Live editability. */
  isEditable(): boolean {
    return this.editable
  }

  /**
   * Bind the adapter to its CodeMirror EditorView and state factory.
   * Called once during editor creation.
   */
  attach(view: EditorView, extensionsFactory: ExtensionsFactory): void {
    this.view = view
    this.extensionsFactory = extensionsFactory
  }

  /** The compartment used to toggle editable/readOnly dynamically. */
  getEditableCompartment(): Compartment {
    return this.editableCompartment
  }

  historyExtension(): Extension {
    return this.historyCompartment.of(history())
  }

  /**
   * Extension that listens for document changes and dispatches `onUserEdit()`
   * synchronously, while respecting suppression.
   */
  userEditExtension(): Extension {
    return [imageTargets, EditorView.updateListener.of((update) => {
      if (this.destroyed) return
      if (this.suppressing) return
      if (!update.docChanged) return
      this.fireUserEdit()
    })]
  }

  /**
   * Extension that intercepts `compositionend` events to notify composition
   * end listeners (for autosave recovery, RFC §14).
   */
  compositionExtension(): Extension {
    return EditorView.domEventHandlers({
      compositionend: () => {
        if (this.destroyed) return false
        this.fireCompositionEnd()
        return false
      },
    })
  }

  private fireUserEdit(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        /* a subscriber fault must not halt other subscribers */
      }
    }
  }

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
    if (!this.view || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      return { ok: true, markdown: this.view.state.doc.toString() }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  applyImageLinkEdits(expectedMarkdown: string, edits: ImageLinkEdit[]): EditorResult {
    const view = this.view
    if (!view || this.destroyed || view.composing || !view.state.readOnly ||
        view.state.doc.toString() !== expectedMarkdown) {
      return { ok: false, message: 'editor changed during document relocation' }
    }
    let previousEnd = 0
    for (const { fromUtf16, toUtf16 } of edits) {
      if (fromUtf16 < previousEnd || toUtf16 < fromUtf16 || toUtf16 > view.state.doc.length) {
        return { ok: false, message: 'image link edit is outside its expected range' }
      }
      previousEnd = toUtf16
    }

    this.suppressing = true
    try {
      const changes = view.state.changes(edits.map(({ fromUtf16, toUtf16, insert }) => ({
        from: fromUtf16, to: toUtf16, insert,
      })))
      // Undo ranges from the old parent can recreate broken image references.
      // Drop that history while letting CodeMirror map the current selection.
      const enabled = this.historyCompartment.get(view.state)
      if (!enabled) return { ok: false, message: 'source history extension unavailable' }
      const disabled: Extension = []
      const rewrite = view.state.update({
        changes,
        effects: this.historyCompartment.reconfigure(disabled),
      })
      const restoreHistory = rewrite.state.update({ effects: this.historyCompartment.reconfigure(enabled) })
      if (!rewrite.newDoc.eq(changes.apply(view.state.doc)) || restoreHistory.docChanged ||
          this.historyCompartment.get(rewrite.state) !== disabled ||
          this.historyCompartment.get(restoreHistory.state) !== enabled) {
        return { ok: false, message: 'source image link update was rejected' }
      }
      view.dispatch([rewrite, restoreHistory])
      return { ok: true }
    } catch {
      return { ok: false, message: 'could not update source image links' }
    } finally {
      this.suppressing = false
    }
  }

  replaceMarkdown(markdown: string): EditorResult {
    if (!this.view || this.destroyed || !this.extensionsFactory) {
      return { ok: false, message: 'editor unavailable' }
    }
    this.suppressing = true
    try {
      // Re-create the EditorState with a fresh history instance so undo
      // history cannot revert into a pre-replacement document (RFC §5, §10).
      const newState = EditorState.create({
        doc: markdown,
        extensions: this.extensionsFactory(this.editable),
      })
      const query = getSearchQuery(this.view.state)
      const stateWithQuery = query.valid
        ? newState.update({ effects: setSearchQuery.of(query) }).state
        : newState
      this.view.setState(stateWithQuery)
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    } finally {
      this.suppressing = false
    }
  }

  setEditable(editable: boolean): EditorResult {
    if (this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }
    this.editable = editable
    if (!this.view) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      const editability = this.editableCompartment.reconfigure([
        EditorView.editable.of(editable),
        EditorState.readOnly.of(!editable),
      ])
      this.view.dispatch({
        effects: !editable && this.view.state.field(imageTargets).size
          ? [editability, updateImageTarget.of(null)]
          : editability,
      })
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  focus(): EditorResult {
    if (!this.view || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      this.view.focus()
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  isComposing(): boolean {
    if (!this.view || this.destroyed) {
      return false
    }
    try {
      return Boolean(this.view.composing)
    } catch {
      return false
    }
  }

  getMode(): 'wysiwyg' | 'source' {
    return 'source'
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

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.listeners.clear()
    this.compositionEndListeners.clear()
    if (this.view) {
      this.view.destroy()
      this.view = null
    }
    this.extensionsFactory = null
  }
}
