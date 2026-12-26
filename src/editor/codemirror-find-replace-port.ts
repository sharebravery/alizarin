/**
 * Source Mode FindReplacePort adapter over CodeMirror 6.
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §12, §13.2.
 *
 * Implements FindReplacePort for CodeMirror 6 source mode:
 * - Literal text search, case-insensitive, with wrapping.
 * - setQuery() / findNext() / findPrevious() / clear() do NOT fire onUserEdit.
 * - replaceCurrent() / replaceAll() perform real document changes and fire onUserEdit.
 * - Search operations operate on literal Markdown source.
 * - Fails explicitly when editor is unavailable or destroyed.
 */

import { matchesContext, type LiteralMatchContext } from './match-context'
import { getSearchQuery, SearchQuery, setSearchQuery } from '@codemirror/search'
import type { EditorState } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { EditorResult, FindReplacePort, FindReplaceResult, Unsubscribe } from './types'

const matchMark = Decoration.mark({ class: 'cm-searchMatch' })
const activeMatchMark = Decoration.mark({ class: 'cm-searchMatch cm-searchMatch-selected' })

function visibleMatches(view: EditorView, query: SearchQuery) {
  if (!query.valid) return Decoration.none
  const { state } = view
  const matches = []
  let lastEnd = 0
  for (const { from, to } of view.visibleRanges) {
    const start = Math.max(lastEnd, from - query.search.length)
    const end = Math.min(state.doc.length, to + query.search.length)
    if (start >= end) continue

    const cursor = query.getCursor(state, start, end)
    for (let step = cursor.next(); !step.done; step = cursor.next()) {
      const match = step.value
      if (match.to <= from || match.from >= to) continue
      const active = state.selection.ranges.some((range) =>
        range.from === match.from && range.to === match.to)
      matches.push((active ? activeMatchMark : matchMark).range(match.from, match.to))
      lastEnd = match.to
    }
  }
  return Decoration.set(matches)
}

export class CodeMirrorFindReplacePort implements FindReplacePort {
  private view: EditorView | null = null
  private destroyed = false
  private matchCount = 0
  private readonly matchCountListeners = new Set<() => void>()

  /**
   * Bind the adapter to its CodeMirror EditorView.
   * Called once during editor creation.
   */
  attach(view: EditorView): void {
    this.view = view
  }

  getMatchCount(): number {
    return this.matchCount
  }

  onMatchCountChange(listener: () => void): Unsubscribe {
    this.matchCountListeners.add(listener)
    return () => { this.matchCountListeners.delete(listener) }
  }

  /** CodeMirror's built-in marks are tied to its panel. Render marks for our bar. */
  searchPresentation() {
    const port = this
    return ViewPlugin.fromClass(class {
      decorations

      constructor(view: EditorView) {
        const query = getSearchQuery(view.state)
        port.updateMatchCount(view.state, query)
        this.decorations = visibleMatches(view, query)
      }

      update(update: ViewUpdate) {
        const query = getSearchQuery(update.state)
        const changed = update.docChanged || query.search !== getSearchQuery(update.startState).search
        if (changed) port.updateMatchCount(update.state, query)
        if (changed || update.viewportChanged || update.selectionSet) {
          this.decorations = visibleMatches(update.view, query)
        }
      }
    }, { decorations: (plugin) => plugin.decorations })
  }

  private updateMatchCount(state: EditorState, query: SearchQuery): void {
    if (this.destroyed) return
    let count = 0
    if (query.valid) {
      const cursor = query.getCursor(state)
      while (!cursor.next().done) count += 1
    }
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

  /**
   * Set search query and replacement text.
   * Empty query clears highlights and search state.
   */
  setQuery(query: string, replacement: string): EditorResult {
    if (!this.view || this.destroyed) {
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

      this.view.dispatch({
        effects: setSearchQuery.of(searchQuery),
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
    const view = this.view
    if (!view || this.destroyed) return false
    const state = view.state
    const query = new SearchQuery({ search: hint.query, literal: true })
    const cursor = query.getCursor(state)
    let unique: { from: number; to: number } | null = null
    for (let step = cursor.next(); !step.done; step = cursor.next()) {
      const { from, to } = step.value
      const line = state.doc.lineAt(from)
      if (!matchesContext(line.text.slice(0, from - line.from), line.text.slice(to - line.from), hint)) continue
      if (unique) return false
      unique = step.value
    }
    if (!unique || view.state !== state) return false
    view.dispatch({
      selection: { anchor: unique.from, head: unique.to },
      effects: EditorView.scrollIntoView(unique.from),
    })
    return true
  }

  /**
   * Find next match with wrap.
   */
  findNext(): FindReplaceResult {
    if (!this.view || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }

    const query = getSearchQuery(this.view.state)
    if (!query.valid) {
      return { ok: true, found: false }
    }

    try {
      const state = this.view.state
      const head = state.selection.main.head
      const docLength = state.doc.length

      // Search from selection head to end of document
      let cursor = query.getCursor(state, head, docLength)
      let match = cursor.next()

      // Wrap around from start to head if not found
      if (match.done) {
        cursor = query.getCursor(state, 0, head)
        match = cursor.next()
      }

      // The caret can split the only match across the two ranges.
      if (match.done) {
        match = query.getCursor(state).next()
      }

      if (match.done) {
        return { ok: true, found: false }
      }

      const { from, to } = match.value
      this.view.dispatch({
        selection: { anchor: from, head: to },
        effects: EditorView.scrollIntoView(from),
        scrollIntoView: true,
      })

      return { ok: true, found: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Find previous match with wrap.
   */
  findPrevious(): FindReplaceResult {
    if (!this.view || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }

    const query = getSearchQuery(this.view.state)
    if (!query.valid) {
      return { ok: true, found: false }
    }

    try {
      const state = this.view.state
      const from = state.selection.main.from

      let lastMatch: { from: number; to: number } | null = null
      // Search backward to the start, then wrap to the end. The final range
      // also covers a match split by the caret.
      for (const [start, end] of [[0, from], [from, state.doc.length], [0, state.doc.length]]) {
        const cursor = query.getCursor(state, start, end)
        for (let step = cursor.next(); !step.done; step = cursor.next()) {
          lastMatch = { from: step.value.from, to: step.value.to }
        }
        if (lastMatch) break
      }

      if (!lastMatch) {
        return { ok: true, found: false }
      }

      this.view.dispatch({
        selection: { anchor: lastMatch.from, head: lastMatch.to },
        effects: EditorView.scrollIntoView(lastMatch.from),
        scrollIntoView: true,
      })

      return { ok: true, found: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Replace current active match.
   * If current selection matches query, replace selection.
   * If not matching, find next match and replace.
   * Triggers onUserEdit via real document change transaction.
   */
  replaceCurrent(): FindReplaceResult {
    if (!this.view || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }

    const query = getSearchQuery(this.view.state)
    if (!query.valid) {
      return { ok: true, found: false }
    }

    try {
      const state = this.view.state
      const { from, to } = state.selection.main
      const replacement = query.replace

      // Check if current selection matches query
      let isCurrentMatch = false
      if (from < to) {
        const selectedText = state.sliceDoc(from, to)
        if (selectedText.toLowerCase() === query.search.toLowerCase()) {
          isCurrentMatch = true
        }
      }

      if (isCurrentMatch) {
        this.view.dispatch({
          changes: { from, to, insert: replacement },
          selection: { anchor: from, head: from + replacement.length },
          effects: EditorView.scrollIntoView(from),
          scrollIntoView: true,
          userEvent: 'input.replace',
        })
        return { ok: true, found: true }
      }

      // If not matching current selection, find next match and replace
      const head = state.selection.main.head
      const docLength = state.doc.length

      let cursor = query.getCursor(state, head, docLength)
      let match = cursor.next()

      if (match.done) {
        cursor = query.getCursor(state, 0, head)
        match = cursor.next()
      }

      if (match.done) {
        return { ok: true, found: false }
      }

      const matchFrom = match.value.from
      const matchTo = match.value.to

      this.view.dispatch({
        changes: { from: matchFrom, to: matchTo, insert: replacement },
        selection: { anchor: matchFrom, head: matchFrom + replacement.length },
        effects: EditorView.scrollIntoView(matchFrom),
        scrollIntoView: true,
        userEvent: 'input.replace',
      })

      return { ok: true, found: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Replace all matches in document in a single transaction.
   * Triggers onUserEdit via real document change transaction.
   */
  replaceAll(): FindReplaceResult {
    if (!this.view || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }

    const query = getSearchQuery(this.view.state)
    if (!query.valid) {
      return { ok: true, found: false }
    }

    try {
      const state = this.view.state
      const cursor = query.getCursor(state, 0, state.doc.length)
      const changes: Array<{ from: number; to: number; insert: string }> = []
      const replacement = query.replace

      while (true) {
        const step = cursor.next()
        if (step.done) break
        changes.push({
          from: step.value.from,
          to: step.value.to,
          insert: replacement,
        })
      }

      if (changes.length === 0) {
        return { ok: true, found: false }
      }

      this.view.dispatch({
        changes,
        userEvent: 'input.replace.all',
      })

      return { ok: true, found: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Clear active query and match highlights.
   */
  clear(): EditorResult {
    return this.setQuery('', '')
  }

  /**
   * Destroy the adapter.
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.matchCount = 0
    this.matchCountListeners.clear()
    this.view = null
  }
}
