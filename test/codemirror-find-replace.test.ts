// @vitest-environment jsdom
/**
 * Targeted unit tests for CodeMirrorFindReplacePort and createSourceEditor Find/Replace integration.
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §12, §13.2.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { searchPanelOpen } from '@codemirror/search'
import {
  CodeMirrorFindReplacePort,
  createSourceEditor,
  type FindReplacePort,
  type SourceEditorHandle,
} from '../src/editor'

describe('CodeMirrorFindReplacePort', () => {
  let container: HTMLElement
  let handle: SourceEditorHandle | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    handle?.destroy()
    handle = null
    container.remove()
  })

  it('counts and highlights source matches in the shared bar without opening the native panel', () => {
    handle = createSourceEditor(container, { defaultValue: '# Target\n\n**target**' })
    const { view, port, findReplace } = handle
    const counts: number[] = []
    const stop = findReplace.onMatchCountChange(() => counts.push(findReplace.getMatchCount()))

    findReplace.setQuery('target', 'updated')
    expect(counts).toEqual([2])
    expect(searchPanelOpen(view.state)).toBe(false)
    expect(container.querySelectorAll('.cm-searchMatch')).toHaveLength(2)
    expect(findReplace.findNext()).toEqual({ ok: true, found: true })
    expect(container.querySelectorAll('.cm-searchMatch-selected')).toHaveLength(1)

    port.replaceMarkdown('Other target text and another TARGET.')
    expect(counts).toEqual([2])
    expect(container.querySelectorAll('.cm-searchMatch')).toHaveLength(2)

    view.dispatch({ changes: { from: view.state.doc.length, insert: ' More target.' } })
    expect(counts).toEqual([2, 3])
    expect(findReplace.replaceAll()).toEqual({ ok: true, found: true })
    expect(counts).toEqual([2, 3, 0])
    expect(container.querySelectorAll('.cm-searchMatch')).toHaveLength(0)
    stop()
  })

  it.each(['findNext', 'findPrevious'] as const)('%s wraps to a sole match containing the caret', (navigate) => {
    handle = createSourceEditor(container, { defaultValue: 'one target here' })
    const { view, findReplace } = handle
    view.dispatch({ selection: { anchor: 7 } })
    findReplace.setQuery('target', '')

    expect(findReplace[navigate]()).toEqual({ ok: true, found: true })
    expect(view.state.selection.main.from).toBe(4)
    expect(view.state.selection.main.to).toBe(10)
  })

  it('exposes findReplace on handle and fires onFindReplaceReady', () => {
    let readyPort: FindReplacePort | null = null
    handle = createSourceEditor(container, {
      defaultValue: '# Searchable Document\n\nSome text to search.',
      onFindReplaceReady: (port) => {
        readyPort = port
      },
    })

    expect(handle.findReplace).toBeDefined()
    expect(readyPort).toBe(handle.findReplace)
  })

  describe('setQuery and clear', () => {
    it('setQuery does not fire onUserEdit', () => {
      handle = createSourceEditor(container, {
        defaultValue: 'alpha beta gamma alpha',
      })
      const userEditSpy = vi.fn()
      handle.port.onUserEdit(userEditSpy)

      const result = handle.findReplace.setQuery('alpha', 'omega')
      expect(result).toEqual({ ok: true })
      expect(userEditSpy).not.toHaveBeenCalled()
    })

    it('clear clears active query and does not fire onUserEdit', () => {
      handle = createSourceEditor(container, {
        defaultValue: 'alpha beta gamma',
      })
      const userEditSpy = vi.fn()
      handle.port.onUserEdit(userEditSpy)

      handle.findReplace.setQuery('alpha', 'omega')
      const clearResult = handle.findReplace.clear()
      expect(clearResult).toEqual({ ok: true })
      expect(userEditSpy).not.toHaveBeenCalled()

      // Subsequent findNext returns found: false
      const findResult = handle.findReplace.findNext()
      expect(findResult).toEqual({ ok: true, found: false })
    })

    it('searches literal whitespace without trimming', () => {
      handle = createSourceEditor(container, {
        defaultValue: 'hello world   spaces',
      })
      handle.findReplace.setQuery('   ', '')
      const result = handle.findReplace.findNext()
      expect(result).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(11)
      expect(handle.view.state.selection.main.to).toBe(14)
    })
  })

  describe('findNext navigation with wrap', () => {
    it('finds next match and wraps around to start of document', () => {
      const doc = 'apple banana apple cherry apple'
      handle = createSourceEditor(container, { defaultValue: doc })
      const userEditSpy = vi.fn()
      handle.port.onUserEdit(userEditSpy)

      handle.findReplace.setQuery('apple', '')

      // First match at [0, 5]
      const find1 = handle.findReplace.findNext()
      expect(find1).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(0)
      expect(handle.view.state.selection.main.to).toBe(5)

      // Second match at [13, 18]
      const find2 = handle.findReplace.findNext()
      expect(find2).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(13)
      expect(handle.view.state.selection.main.to).toBe(18)

      // Third match at [26, 31]
      const find3 = handle.findReplace.findNext()
      expect(find3).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(26)
      expect(handle.view.state.selection.main.to).toBe(31)

      // Wrap around back to first match at [0, 5]
      const findWrap = handle.findReplace.findNext()
      expect(findWrap).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(0)
      expect(handle.view.state.selection.main.to).toBe(5)

      expect(userEditSpy).not.toHaveBeenCalled()
    })

    it('returns found: false when query has no matches', () => {
      handle = createSourceEditor(container, { defaultValue: 'hello world' })
      handle.findReplace.setQuery('nonexistent', '')

      const result = handle.findReplace.findNext()
      expect(result).toEqual({ ok: true, found: false })
    })

    it('is case-insensitive by default', () => {
      handle = createSourceEditor(container, { defaultValue: 'Alpha BETA alpha' })
      handle.findReplace.setQuery('beta', '')

      const result = handle.findReplace.findNext()
      expect(result).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(6)
      expect(handle.view.state.selection.main.to).toBe(10)
    })

    it('searches literal Markdown syntax', () => {
      handle = createSourceEditor(container, {
        defaultValue: '# Heading 1\n\n[link](https://example.com)\n\n*italic*',
      })

      // Search heading marker
      handle.findReplace.setQuery('# Heading', '')
      let result = handle.findReplace.findNext()
      expect(result).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(0)
      expect(handle.view.state.selection.main.to).toBe(9)

      // Search link syntax
      handle.findReplace.setQuery('[link](https://example.com)', '')
      result = handle.findReplace.findNext()
      expect(result).toEqual({ ok: true, found: true })
      expect(handle.view.state.sliceDoc(
        handle.view.state.selection.main.from,
        handle.view.state.selection.main.to,
      )).toBe('[link](https://example.com)')
    })
  })

  describe('findPrevious navigation with wrap', () => {
    it('finds previous match and wraps around to end of document', () => {
      const doc = 'apple banana apple cherry apple'
      handle = createSourceEditor(container, { defaultValue: doc })
      const userEditSpy = vi.fn()
      handle.port.onUserEdit(userEditSpy)

      handle.findReplace.setQuery('apple', '')

      // Start at position 20 (between match 2 [13, 18] and match 3 [26, 31])
      handle.view.dispatch({ selection: { anchor: 20 } })

      // Previous match is match 2 at [13, 18]
      const prev1 = handle.findReplace.findPrevious()
      expect(prev1).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(13)
      expect(handle.view.state.selection.main.to).toBe(18)

      // Previous match is match 1 at [0, 5]
      const prev2 = handle.findReplace.findPrevious()
      expect(prev2).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(0)
      expect(handle.view.state.selection.main.to).toBe(5)

      // Wrap around to end of document: match 3 at [26, 31]
      const prevWrap = handle.findReplace.findPrevious()
      expect(prevWrap).toEqual({ ok: true, found: true })
      expect(handle.view.state.selection.main.from).toBe(26)
      expect(handle.view.state.selection.main.to).toBe(31)

      expect(userEditSpy).not.toHaveBeenCalled()
    })

    it('returns found: false when query has no matches', () => {
      handle = createSourceEditor(container, { defaultValue: 'hello world' })
      handle.findReplace.setQuery('nonexistent', '')

      const result = handle.findReplace.findPrevious()
      expect(result).toEqual({ ok: true, found: false })
    })
  })

  describe('replaceCurrent', () => {
    it('replaces active match when selection matches query and triggers onUserEdit', () => {
      handle = createSourceEditor(container, {
        defaultValue: 'foo bar foo baz',
      })
      const userEditSpy = vi.fn()
      handle.port.onUserEdit(userEditSpy)

      handle.findReplace.setQuery('foo', 'qux')

      // Find first 'foo'
      handle.findReplace.findNext()
      expect(handle.view.state.selection.main.from).toBe(0)
      expect(handle.view.state.selection.main.to).toBe(3)
      expect(userEditSpy).not.toHaveBeenCalled()

      // Replace current selection
      const replaceResult = handle.findReplace.replaceCurrent()
      expect(replaceResult).toEqual({ ok: true, found: true })
      expect(userEditSpy).toHaveBeenCalledTimes(1)
      expect(handle.port.getMarkdown()).toEqual({
        ok: true,
        markdown: 'qux bar foo baz',
      })
      // Selection is placed at replacement
      expect(handle.view.state.selection.main.from).toBe(0)
      expect(handle.view.state.selection.main.to).toBe(3)
    })

    it('finds next match and replaces it if current selection is not matching', () => {
      handle = createSourceEditor(container, {
        defaultValue: 'intro foo remainder',
      })
      const userEditSpy = vi.fn()
      handle.port.onUserEdit(userEditSpy)

      handle.findReplace.setQuery('foo', 'bar')

      // Caret at start (selection is empty at 0)
      handle.view.dispatch({ selection: { anchor: 0 } })

      const replaceResult = handle.findReplace.replaceCurrent()
      expect(replaceResult).toEqual({ ok: true, found: true })
      expect(userEditSpy).toHaveBeenCalledTimes(1)
      expect(handle.port.getMarkdown()).toEqual({
        ok: true,
        markdown: 'intro bar remainder',
      })
    })

    it('returns found: false when query does not exist in document', () => {
      handle = createSourceEditor(container, { defaultValue: 'hello world' })
      const userEditSpy = vi.fn()
      handle.port.onUserEdit(userEditSpy)

      handle.findReplace.setQuery('missing', 'replacement')
      const result = handle.findReplace.replaceCurrent()
      expect(result).toEqual({ ok: true, found: false })
      expect(userEditSpy).not.toHaveBeenCalled()
    })

    it('replaces with empty string correctly (deletion)', () => {
      handle = createSourceEditor(container, { defaultValue: 'prefix delete-me suffix' })
      handle.findReplace.setQuery('delete-me ', '')

      const result = handle.findReplace.replaceCurrent()
      expect(result).toEqual({ ok: true, found: true })
      expect(handle.port.getMarkdown()).toEqual({
        ok: true,
        markdown: 'prefix suffix',
      })
    })

    it('replaces when selection is backwards (reversed anchor and head)', () => {
      handle = createSourceEditor(container, { defaultValue: 'target content' })
      handle.findReplace.setQuery('target', 'replaced')

      // Set backward selection (anchor: 6, head: 0)
      handle.view.dispatch({ selection: { anchor: 6, head: 0 } })

      const result = handle.findReplace.replaceCurrent()
      expect(result).toEqual({ ok: true, found: true })
      expect(handle.port.getMarkdown()).toEqual({
        ok: true,
        markdown: 'replaced content',
      })
    })
  })

  describe('replaceAll', () => {
    it('replaces all matches in a single transaction and fires onUserEdit once', () => {
      handle = createSourceEditor(container, {
        defaultValue: 'foo one foo two foo three',
      })
      const userEditSpy = vi.fn()
      handle.port.onUserEdit(userEditSpy)

      handle.findReplace.setQuery('foo', 'bar')

      const result = handle.findReplace.replaceAll()
      expect(result).toEqual({ ok: true, found: true })
      expect(userEditSpy).toHaveBeenCalledTimes(1)
      expect(handle.port.getMarkdown()).toEqual({
        ok: true,
        markdown: 'bar one bar two bar three',
      })
    })

    it('replaces all occurrences with empty string', () => {
      handle = createSourceEditor(container, {
        defaultValue: 'item, item, item',
      })
      handle.findReplace.setQuery('item, ', '')

      const result = handle.findReplace.replaceAll()
      expect(result).toEqual({ ok: true, found: true })
      expect(handle.port.getMarkdown()).toEqual({
        ok: true,
        markdown: 'item',
      })
    })

    it('replaces case-insensitively and handles different lengths', () => {
      handle = createSourceEditor(container, {
        defaultValue: 'cat CAT Cat',
      })
      handle.findReplace.setQuery('cat', 'elephant')

      const result = handle.findReplace.replaceAll()
      expect(result).toEqual({ ok: true, found: true })
      expect(handle.port.getMarkdown()).toEqual({
        ok: true,
        markdown: 'elephant elephant elephant',
      })
    })

    it('returns found: false and does not fire onUserEdit when no matches', () => {
      handle = createSourceEditor(container, { defaultValue: 'hello world' })
      const userEditSpy = vi.fn()
      handle.port.onUserEdit(userEditSpy)

      handle.findReplace.setQuery('missing', 'bar')
      const result = handle.findReplace.replaceAll()
      expect(result).toEqual({ ok: true, found: false })
      expect(userEditSpy).not.toHaveBeenCalled()
    })
  })

  describe('operations before setQuery', () => {
    it('returns found: false when calling findNext without setQuery', () => {
      handle = createSourceEditor(container, { defaultValue: 'hello world' })
      expect(handle.findReplace.findNext()).toEqual({ ok: true, found: false })
    })

    it('returns found: false when calling findPrevious without setQuery', () => {
      handle = createSourceEditor(container, { defaultValue: 'hello world' })
      expect(handle.findReplace.findPrevious()).toEqual({ ok: true, found: false })
    })

    it('returns found: false when calling replaceCurrent without setQuery', () => {
      handle = createSourceEditor(container, { defaultValue: 'hello world' })
      expect(handle.findReplace.replaceCurrent()).toEqual({ ok: true, found: false })
    })

    it('returns found: false when calling replaceAll without setQuery', () => {
      handle = createSourceEditor(container, { defaultValue: 'hello world' })
      expect(handle.findReplace.replaceAll()).toEqual({ ok: true, found: false })
    })
  })

  describe('destroyed and unattached port handling', () => {
    it('unattached port fails explicitly', () => {
      const port = new CodeMirrorFindReplacePort()
      expect(port.setQuery('a', 'b')).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(port.findNext()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(port.findPrevious()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(port.replaceCurrent()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(port.replaceAll()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(port.clear()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
    })

    it('destroyed port fails explicitly and destroy is idempotent', () => {
      handle = createSourceEditor(container, { defaultValue: 'test' })
      handle.findReplace.destroy()

      expect(handle.findReplace.setQuery('a', 'b')).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(handle.findReplace.findNext()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(handle.findReplace.findPrevious()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(handle.findReplace.replaceCurrent()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(handle.findReplace.replaceAll()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })
      expect(handle.findReplace.clear()).toEqual({
        ok: false,
        message: 'editor unavailable',
      })

      expect(() => handle!.findReplace.destroy()).not.toThrow()
    })
  })
})
