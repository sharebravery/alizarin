/**
 * Source Mode CodeMirror 6 construction and configuration factory.
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §5, §6.
 *
 * Factory function to mount CodeMirror 6 on a container HTMLElement.
 * Configures:
 * - Markdown language parsing (@codemirror/lang-markdown)
 * - Syntax highlighting with default highlight style
 * - History and history keymaps (@codemirror/commands)
 * - Line wrapping
 * - Monospace source theme matching Alizarin semantic tokens
 * - Editable compartment
 * - Synchronous user edit and composition end observers
 */

import { defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { search } from '@codemirror/search'
import type { Extension } from '@codemirror/state'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { CodeMirrorDocumentPort, type ExtensionsFactory } from './codemirror-document-port'
import { CodeMirrorFindReplacePort } from './codemirror-find-replace-port'
import { CodeMirrorOutlinePort } from './codemirror-outline-port'
import type { FindReplacePort, OutlinePort } from './types'

export interface SourceEditorHandle {
  /** The CodeMirror EditorView instance. */
  readonly view: EditorView
  /** The DocumentPort adapter for this editor instance. */
  readonly port: CodeMirrorDocumentPort
  /** The OutlinePort adapter for this editor instance. */
  readonly outline: CodeMirrorOutlinePort
  /** The FindReplacePort adapter for this editor instance. */
  readonly findReplace: CodeMirrorFindReplacePort
  /** Destroy the editor and ports. */
  destroy(): void
}

export interface CreateSourceEditorOptions {
  /** Initial document content. Defaults to an empty document. */
  defaultValue?: string
  /** Initial editability. Defaults to true. */
  editable?: boolean
  /**
   * Called once when the editor is created with the CodeMirrorDocumentPort.
   */
  onReady?: (port: CodeMirrorDocumentPort) => void
  /**
   * Called once when the editor is created with the CodeMirrorOutlinePort.
   */
  onOutlineReady?: (port: OutlinePort) => void
  /**
   * Called once when the editor is created with the CodeMirrorFindReplacePort.
   */
  onFindReplaceReady?: (port: FindReplacePort) => void
}

/**
 * Restrained monospace source theme matching Alizarin semantic CSS tokens
 * (styles/theme.css).
 */
export const sourceTheme = EditorView.theme({
  '&': {
    height: '100%',
    backgroundColor: 'var(--paper, #ffffff)',
    color: 'var(--ink-2, #323235)',
    fontFamily: 'var(--mono-font, ui-monospace, monospace)',
    fontSize: 'var(--editor-size, 16px)',
    lineHeight: '1.7',
  },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: 'inherit',
  },
  '.cm-content': {
    fontFamily: 'inherit',
    caretColor: 'var(--accent, #e32636)',
    padding: '16px 0',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--accent, #e32636)',
    borderLeftWidth: '2px',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--selection, rgba(227, 38, 54, 0.105)) !important',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-line': {
    padding: '0',
  },
})

/**
 * Build a CodeMirror 6 Source editor on the given root HTMLElement.
 */
export function createSourceEditor(
  root: HTMLElement,
  options: CreateSourceEditorOptions = {},
): SourceEditorHandle {
  const port = new CodeMirrorDocumentPort()
  const outline = new CodeMirrorOutlinePort()
  const findReplace = new CodeMirrorFindReplacePort()
  const searchPresentation = findReplace.searchPresentation()
  const initialEditable = options.editable ?? true

  const extensionsFactory: ExtensionsFactory = (editable: boolean): Extension[] => [
    markdown(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    port.historyExtension(),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    EditorView.lineWrapping,
    sourceTheme,
    search(),
    searchPresentation,
    port.getEditableCompartment().of([
      EditorView.editable.of(editable),
      EditorState.readOnly.of(!editable),
    ]),
    port.userEditExtension(),
    port.compositionExtension(),
    outline.outlineExtension(),
  ]

  const state = EditorState.create({
    doc: options.defaultValue ?? '',
    extensions: extensionsFactory(initialEditable),
  })

  const view = new EditorView({
    state,
    parent: root,
  })

  port.attach(view, extensionsFactory)
  outline.attach(view)
  findReplace.attach(view)

  if (!initialEditable) {
    port.setEditable(false)
  }

  options.onReady?.(port)
  options.onOutlineReady?.(outline)
  options.onFindReplaceReady?.(findReplace)

  return {
    view,
    port,
    outline,
    findReplace,
    destroy() {
      findReplace.destroy()
      outline.destroy()
      port.destroy()
    },
  }
}
