/**
 * WYSIWYG FindReplacePort adapter over ProseMirror using prosemirror-search.
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §12, §13.1.
 *
 * Provides current-document find and replace for the WYSIWYG editor.
 * Search configuration is fixed:
 * - caseSensitive: false
 * - literal: true
 * - regexp: false
 * - wholeWord: false
 *
 * Search/navigation operations (setQuery, findNext, findPrevious, clear) do NOT
 * modify the document and therefore do NOT fire `onUserEdit`.
 * Replacement operations (replaceCurrent, replaceAll) perform real document
 * changes through ProseMirror transactions, triggering existing `onUserEdit`.
 */

import { Plugin, TextSelection } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { matchesContext, type LiteralMatchContext } from './match-context'
import type { Editor } from '@milkdown/kit/core'
import { EditorStatus, editorViewCtx } from '@milkdown/kit/core'
import { $prose } from '@milkdown/kit/utils'
import {
  findNext as pmFindNext,
  findPrev as pmFindPrev,
  getMatchHighlights,
  getSearchState,
  replaceAll as pmReplaceAll,
  replaceCurrent as pmReplaceCurrent,
  SearchQuery,
  setSearchState,
} from 'prosemirror-search'
import type { EditorResult, FindReplacePort, FindReplaceResult, Unsubscribe } from './types'

export class ProseMirrorFindReplacePort implements FindReplacePort {
  private editor: Editor | null = null
  private destroyed = false
  private matchCount = 0
  private readonly matchCountListeners = new Set<() => void>()

  constructor(private readonly getScrollContainer?: () => HTMLElement | null) {}

  /** Bind the adapter to its Milkdown Editor. Called once during construction. */
  attach(editor: Editor): void {
    this.editor = editor
  }

  getMatchCount(): number {
    return this.matchCount
  }

  onMatchCountChange(listener: () => void): Unsubscribe {
    this.matchCountListeners.add(listener)
    return () => { this.matchCountListeners.delete(listener) }
  }

  matchCountPlugin() {
    return $prose(() => new Plugin({
      view: (view) => {
        this.updateMatchCount(view)
        return {
          update: (view, previous) => {
            if (previous.doc !== view.state.doc ||
                getSearchState(previous)?.query.search !== getSearchState(view.state)?.query.search) {
              this.updateMatchCount(view)
            }
          },
        }
      },
    }))
  }

  private updateMatchCount(view: EditorView): void {
    if (this.destroyed) return
    const count = getMatchHighlights(view.state).find().length
    if (count === this.matchCount) return
    this.matchCount = count
    for (const listener of this.matchCountListeners) {
      try {
        listener()
      } catch {
        /* A subscriber fault must leave the editor usable. */
      }
    }
  }

  setQuery(query: string, replacement: string): EditorResult {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      const searchQuery = new SearchQuery({
        search: query,
        replace: replacement,
        caseSensitive: false,
        literal: true,
        regexp: false,
        wholeWord: false,
      })

      this.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const tr = setSearchState(view.state.tr, searchQuery)
        view.dispatch(tr)
      })
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  locate(hint: LiteralMatchContext): boolean {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) return false
    return this.editor.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const state = view.state
      const query = new SearchQuery({ search: hint.query, literal: true })
      let unique: { from: number; to: number } | null = null
      let start = 0
      while (start < state.doc.content.size) {
        const match = query.findNext(state, start)
        if (!match) break
        start = match.to
        const from = state.doc.resolve(match.from)
        const to = state.doc.resolve(match.to)
        if (!from.sameParent(to)) continue
        const parent = from.parent
        const before = parent.textBetween(Math.max(0, from.parentOffset - 96), from.parentOffset)
        const after = parent.textBetween(to.parentOffset, Math.min(parent.content.size, to.parentOffset + 96))
        if (!matchesContext(before, after, hint)) continue
        if (unique) return false
        unique = match
      }
      if (!unique || view.state !== state) return false
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, unique.from, unique.to)).scrollIntoView())
      this.revealUnfocusedSelection(view)
      return true
    })
  }

  findNext(): FindReplaceResult {
    return this.find('next')
  }

  findPrevious(): FindReplaceResult {
    return this.find('previous')
  }

  private find(direction: 'next' | 'previous'): FindReplaceResult {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      const found = this.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const command = direction === 'next' ? pmFindNext : pmFindPrev
        if (!command(view.state, view.dispatch, view)) {
          // Native wrapping searches either side of the selection, so a
          // match crossing the caret can be absent from both ranges.
          const { state } = view
          const search = getSearchState(state)
          if (!search?.query.valid) return false
          const range = search.range ?? { from: 0, to: state.doc.content.size }
          const match = direction === 'next'
            ? search.query.findNext(state, range.from, range.to)
            : search.query.findPrev(state, range.to, range.from)
          if (!match) return false
          const selection = TextSelection.create(state.doc, match.from, match.to)
          if (!selection.eq(state.selection)) {
            view.dispatch(state.tr.setSelection(selection).scrollIntoView())
          }
        }
        this.revealUnfocusedSelection(view)
        return true
      })
      return { ok: true, found }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  private revealUnfocusedSelection(view: EditorView): void {
    // The native search command scrolls its DOM selection only when that
    // selection belongs to the editor. The Find input keeps keyboard focus.
    if (view.hasFocus()) return
    const container = this.getScrollContainer?.()
    if (!container) return
    const { top, bottom } = container.getBoundingClientRect()
    const match = view.coordsAtPos(view.state.selection.from)
    if (match.top < top || match.bottom > bottom) {
      container.scrollTop += (match.top + match.bottom - top - bottom) / 2
    }
  }

  replaceCurrent(): FindReplaceResult {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      let found = false
      this.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        // If current selection is already on a match, replace it directly
        found = pmReplaceCurrent(view.state, view.dispatch, view)
        if (!found) {
          // Otherwise advance to the next match and replace it
          const hasNext = pmFindNext(view.state, view.dispatch, view)
          if (hasNext) {
            found = pmReplaceCurrent(view.state, view.dispatch, view)
          }
        }
      })
      return { ok: true, found }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  replaceAll(): FindReplaceResult {
    if (!this.editor || this.destroyed || this.editor.status !== EditorStatus.Created) {
      return { ok: false, message: 'editor unavailable' }
    }
    try {
      let found = false
      this.editor.action((ctx) => {
        const view = ctx.get(editorViewCtx)
        const searchState = getSearchState(view.state)
        if (!searchState || !searchState.query.valid) {
          found = false
          return
        }
        const range = searchState.range || { from: 0, to: view.state.doc.content.size }
        const firstMatch = searchState.query.findNext(view.state, range.from, range.to)
        if (!firstMatch) {
          found = false
          return
        }
        pmReplaceAll(view.state, view.dispatch, view)
        found = true
      })
      return { ok: true, found }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  clear(): EditorResult {
    return this.setQuery('', '')
  }

  /**
   * Mark the adapter destroyed and release references.
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.editor = null
    this.matchCount = 0
    this.matchCountListeners.clear()
  }
}
