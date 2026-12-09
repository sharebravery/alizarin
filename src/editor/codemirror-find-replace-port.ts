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
import { SearchQuery, setSearchQuery } from '@codemirror/search'
import { EditorView } from '@codemirror/view'
import type { EditorResult, FindReplacePort, FindReplaceResult } from './types'

export class CodeMirrorFindReplacePort implements FindReplacePort {
  private view: EditorView | null = null
  private destroyed = false
  private currentQuery: SearchQuery | null = null

  /**
   * Bind the adapter to its CodeMirror EditorView.
   * Called once during editor creation.
   */
  attach(view: EditorView): void {
    this.view = view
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

      this.currentQuery = searchQuery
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

    if (!this.currentQuery || !this.currentQuery.valid || !this.currentQuery.search) {
      return { ok: true, found: false }
    }

    try {
      const state = this.view.state
      const head = state.selection.main.head
      const docLength = state.doc.length

      // Search from selection head to end of document
      let cursor = this.currentQuery.getCursor(state, head, docLength)
      let match = cursor.next()

      // Wrap around from start to head if not found
      if (match.done) {
        cursor = this.currentQuery.getCursor(state, 0, head)
        match = cursor.next()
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

    if (!this.currentQuery || !this.currentQuery.valid || !this.currentQuery.search) {
      return { ok: true, found: false }
    }

    try {
      const state = this.view.state
      const from = state.selection.main.from

      // Search backward before current selection `from`
      let cursor = this.currentQuery.getCursor(state, 0, from)
      let lastMatch: { from: number; to: number } | null = null

      while (true) {
        const step = cursor.next()
        if (step.done) break
        lastMatch = { from: step.value.from, to: step.value.to }
      }

      // Wrap around to end of document if no match before `from`
      if (!lastMatch) {
        cursor = this.currentQuery.getCursor(state, from, state.doc.length)
        while (true) {
          const step = cursor.next()
          if (step.done) break
          lastMatch = { from: step.value.from, to: step.value.to }
        }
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

    if (!this.currentQuery || !this.currentQuery.valid || !this.currentQuery.search) {
      return { ok: true, found: false }
    }

    try {
      const state = this.view.state
      const { from, to } = state.selection.main
      const replacement = this.currentQuery.replace

      // Check if current selection matches query
      let isCurrentMatch = false
      if (from < to) {
        const selectedText = state.sliceDoc(from, to)
        if (selectedText.toLowerCase() === this.currentQuery.search.toLowerCase()) {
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

      let cursor = this.currentQuery.getCursor(state, head, docLength)
      let match = cursor.next()

      if (match.done) {
        cursor = this.currentQuery.getCursor(state, 0, head)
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

    if (!this.currentQuery || !this.currentQuery.valid || !this.currentQuery.search) {
      return { ok: true, found: false }
    }

    try {
      const state = this.view.state
      const cursor = this.currentQuery.getCursor(state, 0, state.doc.length)
      const changes: Array<{ from: number; to: number; insert: string }> = []
      const replacement = this.currentQuery.replace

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
    if (!this.view || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }

    try {
      const emptyQuery = new SearchQuery({
        search: '',
        replace: '',
        caseSensitive: false,
        literal: true,
        regexp: false,
        wholeWord: false,
      })

      this.currentQuery = null
      this.view.dispatch({
        effects: setSearchQuery.of(emptyQuery),
      })
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /**
   * Destroy the adapter.
   */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.currentQuery = null
    this.view = null
  }
}
