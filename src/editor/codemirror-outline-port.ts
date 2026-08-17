/**
 * Source Mode OutlinePort adapter over CodeMirror 6.
 *
 * R6C_OUTLINE.md §2-4, R7_SOURCE_MODE_FIND_REPLACE.md §5, §6.
 *
 * The outline is a pure projection of the live CodeMirror document syntax tree:
 * `@codemirror/language`'s `syntaxTree` provides the Markdown syntax tree, from
 * which H1-H6 headings are projected in document order. There is no second
 * document mirror, no DOM heading query, no MutationObserver and no timer.
 *
 * Update semantics:
 * - The ViewPlugin constructor publishes the initial projection when the
 *   EditorView is created;
 * - `update` republishes only when `update.docChanged` is true, so selection-
 *   or focus-only transactions never emit an outline;
 * - Programmatic `replaceMarkdown()` rebuilds the EditorState, which destroys
 *   and recreates the ViewPlugin; the recreated constructor then publishes the
 *   fresh projection.
 *
 * Navigation stays inside the editor layer through supported CodeMirror APIs:
 * validate the position, dispatch a transaction moving the selection to the
 * heading offset with `scrollIntoView: true`, and focus the EditorView.
 * A stale or invalid position returns an explicit `EditorResult` failure and
 * never throws into React.
 */

import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState, Extension } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { UNTITLED_HEADING } from './outline-port'
import type { EditorResult, OutlineItem, OutlinePort, Unsubscribe } from './types'

const HEADING_LEVELS: Record<string, OutlineItem['level']> = {
  ATXHeading1: 1,
  ATXHeading2: 2,
  ATXHeading3: 3,
  ATXHeading4: 4,
  ATXHeading5: 5,
  ATXHeading6: 6,
  SetextHeading1: 1,
  SetextHeading2: 2,
}

/**
 * Strip Markdown heading markers and trailing hashes, trim whitespace.
 * If the resulting title is empty, return UNTITLED_HEADING.
 */
function extractHeadingText(raw: string, isSetext: boolean): string {
  let text = raw
  if (isSetext) {
    const lines = text.split(/\r?\n/)
    if (lines.length > 1) {
      lines.pop()
      text = lines.join('\n')
    }
  }
  text = text.trim()
  text = text.replace(/^#+/, '')
  text = text.trim()
  text = text.replace(/#+$/, '')
  text = text.trim()
  return text === '' ? UNTITLED_HEADING : text
}

/** Project H1-H6 from the CodeMirror Markdown syntax tree in document order. */
function projectHeadings(state: EditorState): readonly OutlineItem[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state)
  const items: OutlineItem[] = []
  tree.iterate({
    enter(node) {
      const level = HEADING_LEVELS[node.name]
      if (level !== undefined) {
        const raw = state.doc.sliceString(node.from, node.to)
        const isSetext = node.name.startsWith('Setext')
        items.push({
          level,
          text: extractHeadingText(raw, isSetext),
          position: node.from,
        })
      }
    },
  })
  return items
}

/** Validate whether a given offset starts a heading node in the syntax tree. */
function isHeadingAtPosition(state: EditorState, position: number): boolean {
  if (!Number.isInteger(position) || position < 0 || position >= state.doc.length) {
    return false
  }
  const tree = ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state)
  type ResolvedNode = ReturnType<typeof tree.resolveInner>
  let node: ResolvedNode | null = tree.resolveInner(position, 1)
  while (node) {
    if (HEADING_LEVELS[node.name] !== undefined) {
      return node.from === position
    }
    node = node.parent
  }
  return false
}

export class CodeMirrorOutlinePort implements OutlinePort {
  private view: EditorView | null = null
  private destroyed = false
  private items: readonly OutlineItem[] = []
  private readonly listeners = new Set<(items: readonly OutlineItem[]) => void>()

  /** Bind the adapter to its CodeMirror EditorView. Called once during construction. */
  attach(view: EditorView): void {
    this.view = view
    this.publish(view.state)
  }

  /**
   * CodeMirror ViewPlugin extension that publishes headings on view creation,
   * document changes, and state resets.
   */
  outlineExtension(): Extension {
    const port = this
    return ViewPlugin.fromClass(
      class {
        constructor(view: EditorView) {
          port.publish(view.state)
        }
        update(update: ViewUpdate) {
          if (port.destroyed) return
          if (!update.docChanged) return
          port.publish(update.state)
        }
      },
    )
  }

  /** Recompute the projection, cache it and notify every subscriber. */
  private publish(state: EditorState): void {
    if (this.destroyed) return
    const items = projectHeadings(state)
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
    if (!this.view || this.destroyed) {
      return { ok: false, message: 'editor unavailable' }
    }
    if (!Number.isInteger(position) || position < 0 || position > this.view.state.doc.length) {
      return { ok: false, message: 'invalid position' }
    }
    if (!isHeadingAtPosition(this.view.state, position)) {
      return { ok: false, message: 'invalid position' }
    }
    try {
      this.view.dispatch({
        selection: { anchor: position },
        scrollIntoView: true,
      })
      this.view.focus()
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /** Mark the adapter destroyed and drop subscribers. */
  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.listeners.clear()
    this.items = []
    this.view = null
  }
}
