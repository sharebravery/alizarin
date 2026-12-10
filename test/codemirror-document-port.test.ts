// @vitest-environment jsdom
/**
 * Targeted unit tests for CodeMirrorDocumentPort and createSourceEditor.
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §5, §16.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { redo, undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import {
  CodeMirrorDocumentPort,
  createSourceEditor,
  type SourceEditorHandle,
} from '../src/editor'

describe('CodeMirrorDocumentPort', () => {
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

  it('reports mode as source', () => {
    handle = createSourceEditor(container, { defaultValue: '# Hello' })
    expect(handle.port.getMode()).toBe('source')
  })

  it('reads initial document and initial construction emits NO onUserEdit', () => {
    const userEditSpy = vi.fn()
    handle = createSourceEditor(container, {
      defaultValue: '# Initial Doc',
      onReady: (port) => {
        port.onUserEdit(userEditSpy)
      },
    })

    expect(handle.port.getMarkdown()).toEqual({
      ok: true,
      markdown: '# Initial Doc',
    })
    expect(userEditSpy).not.toHaveBeenCalled()
  })

  it('emits onUserEdit synchronously on real docChanged transactions', () => {
    handle = createSourceEditor(container, { defaultValue: '# Header' })
    const userEditSpy = vi.fn()
    handle.port.onUserEdit(userEditSpy)

    // Real document change
    handle.view.dispatch({
      changes: { from: 0, to: 0, insert: 'Prefix ' },
    })

    expect(userEditSpy).toHaveBeenCalledTimes(1)
    expect(handle.port.getMarkdown()).toEqual({
      ok: true,
      markdown: 'Prefix # Header',
    })

    // Selection-only change must NOT emit onUserEdit
    handle.view.dispatch({
      selection: { anchor: 2 },
    })
    expect(userEditSpy).toHaveBeenCalledTimes(1)
  })

  it('unsubscribes onUserEdit listener cleanly', () => {
    handle = createSourceEditor(container, { defaultValue: 'Test' })
    const userEditSpy = vi.fn()
    const unsubscribe = handle.port.onUserEdit(userEditSpy)

    handle.view.dispatch({ changes: { from: 0, to: 0, insert: '1' } })
    expect(userEditSpy).toHaveBeenCalledTimes(1)

    unsubscribe()
    handle.view.dispatch({ changes: { from: 0, to: 0, insert: '2' } })
    expect(userEditSpy).toHaveBeenCalledTimes(1)
  })

  it('swallows errors in onUserEdit subscribers without breaking the edit pipeline', () => {
    handle = createSourceEditor(container, { defaultValue: 'Test' })
    const badSubscriber = vi.fn(() => {
      throw new Error('faulty listener')
    })
    const goodSubscriber = vi.fn()

    handle.port.onUserEdit(badSubscriber)
    handle.port.onUserEdit(goodSubscriber)

    handle.view.dispatch({ changes: { from: 0, to: 0, insert: 'A' } })
    expect(badSubscriber).toHaveBeenCalledTimes(1)
    expect(goodSubscriber).toHaveBeenCalledTimes(1)
    expect(handle.port.getMarkdown()).toEqual({ ok: true, markdown: 'ATest' })
  })

  it('replaceMarkdown() suppresses onUserEdit and updates markdown', () => {
    handle = createSourceEditor(container, { defaultValue: '# Initial' })
    const userEditSpy = vi.fn()
    handle.port.onUserEdit(userEditSpy)

    const result = handle.port.replaceMarkdown('# Replaced Content')
    expect(result).toEqual({ ok: true })
    expect(userEditSpy).not.toHaveBeenCalled()
    expect(handle.port.getMarkdown()).toEqual({
      ok: true,
      markdown: '# Replaced Content',
    })

    // Subsequent real user edit fires onUserEdit normally (suppression properly cleared)
    handle.view.dispatch({
      changes: { from: 0, to: 0, insert: 'More ' },
    })
    expect(userEditSpy).toHaveBeenCalledTimes(1)
    expect(handle.port.getMarkdown()).toEqual({
      ok: true,
      markdown: 'More # Replaced Content',
    })
  })

  it('updates the readonly image destination without leaving it in the old source undo stack', () => {
    const oldSource = 'assets/旧.png'
    const newSource = '../assets/旧.png'
    const markdown = '🙂 '
    handle = createSourceEditor(container, { defaultValue: markdown })
    const onUserEdit = vi.fn()
    handle.port.onUserEdit(onUserEdit)
    const image = `![Image](${oldSource}) tail`
    const current = markdown + image
    handle.view.dispatch({
      changes: { from: markdown.length, insert: image },
      selection: { anchor: current.length - 4, head: current.length },
    })
    const from = current.indexOf(oldSource)
    handle.port.setEditable(false)

    expect(handle.port.applyImageLinkEdits?.(current, [{
      fromUtf16: from, toUtf16: from + oldSource.length,
      insert: newSource, oldSource, newSource,
    }])).toEqual({ ok: true })
    const rewritten = current.replace(oldSource, newSource)
    expect(handle.view.state.doc.toString()).toBe(rewritten)
    expect(handle.view.state.selection.main).toMatchObject({ from: rewritten.length - 4, to: rewritten.length })
    expect(onUserEdit).toHaveBeenCalledTimes(1)

    handle.port.setEditable(true)
    expect(undo(handle.view)).toBe(false)
    expect(redo(handle.view)).toBe(false)
    handle.view.dispatch({ changes: { from: 0, insert: 'More ' } })
    expect(undo(handle.view)).toBe(true)
    expect(handle.view.state.doc.toString()).toBe(rewritten)
  })

  it('closes the old redo stack even when the relocated source has no remaining images', () => {
    const markdown = '# Draft'
    handle = createSourceEditor(container, { defaultValue: markdown })
    handle.view.dispatch({ changes: { from: markdown.length, insert: '\n\n![](assets/photo.png)' } })
    expect(undo(handle.view)).toBe(true)
    handle.port.setEditable(false)

    expect(handle.port.applyImageLinkEdits?.(markdown, [])).toEqual({ ok: true })
    handle.port.setEditable(true)

    expect(redo(handle.view)).toBe(false)
    expect(handle.view.state.doc.toString()).toBe(markdown)
  })

  it('maps a pending image through typing without moving the source caret back', () => {
    handle = createSourceEditor(container, { defaultValue: 'Original' })
    const { view, port } = handle
    const image = port.captureImageAnchor?.()
    expect(image?.current()).toBe(true)
    const typed = '继续 '
    view.dispatch({ changes: { from: 0, insert: typed }, selection: { anchor: typed.length } })

    const link = '![](assets/photo.png)'
    const focus = vi.spyOn(view, 'focus')
    expect(image?.insert(['assets/photo.png'])).toBe(true)
    expect(focus).not.toHaveBeenCalled()
    focus.mockRestore()
    expect(view.state.doc.toString()).toBe(link + typed + 'Original')
    expect(view.state.selection.main.head).toBe(link.length + typed.length)
    expect(image?.insert(['assets/other.png'])).toBe(false)

    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(typed + 'Original')
  })

  it('rejects a changed source selection and releases a canceled image anchor', () => {
    handle = createSourceEditor(container, { defaultValue: 'Original' })
    const { view, port } = handle
    view.dispatch({ selection: { anchor: 0, head: 4 } })
    const selected = port.captureImageAnchor?.()
    view.dispatch({ changes: { from: 1, to: 2, insert: 'x' } })
    expect(selected?.insert(['assets/photo.png'])).toBe(false)

    view.dispatch({ selection: { anchor: 3 } })
    const deleted = port.captureImageAnchor?.()
    view.dispatch({ changes: { from: 2, to: 4 } })
    expect(deleted?.insert(['assets/photo.png'])).toBe(false)

    const canceled = port.captureImageAnchor?.()
    expect(canceled?.current()).toBe(true)
    canceled?.release?.()
    expect(canceled?.insert(['assets/photo.png'])).toBe(false)
    expect(view.state.doc.toString()).toBe('Oxinal')
  })

  it('replaceMarkdown() resets history so undo cannot revert to pre-replacement content', () => {
    handle = createSourceEditor(container, { defaultValue: '# Initial Doc' })

    // User makes edits to doc 1
    handle.view.dispatch({
      changes: { from: 0, to: 0, insert: 'Edited ' },
    })
    expect(handle.view.state.doc.toString()).toBe('Edited # Initial Doc')

    // Verify undo works on doc 1
    undo(handle.view)
    expect(handle.view.state.doc.toString()).toBe('# Initial Doc')

    // Make another edit
    handle.view.dispatch({
      changes: { from: 0, to: 0, insert: 'Second edit ' },
    })
    expect(handle.view.state.doc.toString()).toBe('Second edit # Initial Doc')

    // Programmatic replacement to doc 2
    handle.port.replaceMarkdown('# Brand New Doc')
    expect(handle.view.state.doc.toString()).toBe('# Brand New Doc')

    // Undo must NOT be able to revert back into doc 1
    const undone = undo(handle.view)
    expect(undone).toBe(false)
    expect(handle.view.state.doc.toString()).toBe('# Brand New Doc')
    expect(handle.port.getMarkdown()).toEqual({
      ok: true,
      markdown: '# Brand New Doc',
    })
  })

  it('setEditable(false) blocks editing and setEditable(true) restores it', () => {
    handle = createSourceEditor(container, { defaultValue: 'Editable text' })
    expect(handle.port.isEditable()).toBe(true)
    expect(handle.view.contentDOM.getAttribute('contenteditable')).toBe('true')

    // Set editable false
    const setFalseResult = handle.port.setEditable(false)
    expect(setFalseResult).toEqual({ ok: true })
    expect(handle.port.isEditable()).toBe(false)
    expect(handle.view.contentDOM.getAttribute('contenteditable')).toBe('false')

    // Set editable true
    const setTrueResult = handle.port.setEditable(true)
    expect(setTrueResult).toEqual({ ok: true })
    expect(handle.port.isEditable()).toBe(true)
    expect(handle.view.contentDOM.getAttribute('contenteditable')).toBe('true')
  })

  it('honors initial editable: false option in createSourceEditor', () => {
    handle = createSourceEditor(container, {
      defaultValue: 'Readonly initially',
      editable: false,
    })
    expect(handle.port.isEditable()).toBe(false)
    expect(handle.view.contentDOM.getAttribute('contenteditable')).toBe('false')
  })

  it('focus() calls view.focus() and returns ok: true', () => {
    handle = createSourceEditor(container, { defaultValue: 'Text' })
    const focusSpy = vi.spyOn(handle.view, 'focus')
    const result = handle.port.focus()
    expect(result).toEqual({ ok: true })
    expect(focusSpy).toHaveBeenCalled()
  })

  it('handles isComposing() and onCompositionEnd()', () => {
    handle = createSourceEditor(container, { defaultValue: 'Composition text' })
    expect(handle.port.isComposing()).toBe(false)

    const compEndSpy = vi.fn()
    const unsubscribe = handle.port.onCompositionEnd(compEndSpy)

    // Simulate compositionend event on DOM
    const event = new CompositionEvent('compositionend', { bubbles: true })
    handle.view.contentDOM.dispatchEvent(event)

    expect(compEndSpy).toHaveBeenCalledTimes(1)

    // Unsubscribe stops notifications
    unsubscribe()
    handle.view.contentDOM.dispatchEvent(event)
    expect(compEndSpy).toHaveBeenCalledTimes(1)
  })

  it('destroy() drops subscribers and makes subsequent operations fail explicitly', () => {
    handle = createSourceEditor(container, { defaultValue: '# Teardown' })
    const userEditSpy = vi.fn()
    const compEndSpy = vi.fn()
    handle.port.onUserEdit(userEditSpy)
    handle.port.onCompositionEnd(compEndSpy)

    handle.port.destroy()

    // Subsequent operations fail explicitly
    expect(handle.port.getMarkdown()).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(handle.port.replaceMarkdown('New text')).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(handle.port.setEditable(false)).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(handle.port.focus()).toEqual({
      ok: false,
      message: 'editor unavailable',
    })
    expect(handle.port.isComposing()).toBe(false)

    // Destroy is idempotent
    expect(() => handle!.port.destroy()).not.toThrow()
  })
})
