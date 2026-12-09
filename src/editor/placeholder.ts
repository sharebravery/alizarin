/**
 * First-party empty-document placeholder.
 *
 * R3.5B v6 contract (DESIGN_HANDOFF §6/§7): at rest, the writing surface shows
 * only page + text + caret. On an empty document the caret sits in an empty
 * paragraph, so a faint one-line hint marks the writing surface without adding
 * any control chrome.
 *
 * This is a $prose decoration plugin (same mechanism the Crepe placeholder
 * feature used, now as Alizarin-owned code - no Crepe runtime). `doc` mode:
 * one hint only while the whole document is empty, never per-block noise.
 * The hint never appears inside code blocks, lists, or tables, and disappears
 * when the editor is readonly.
 */

import { findParent } from '@milkdown/kit/prose'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import type { EditorState } from '@milkdown/kit/prose/state'
import type { MilkdownPlugin } from '@milkdown/kit/ctx'

const placeholderKey = new PluginKey('ALIZARIN_PLACEHOLDER')

/** The approved empty-document hint (Prototype v6 empty state). */
export const PLACEHOLDER_TEXT = 'Start writing…'

function isDocEmpty(doc: EditorState['doc']): boolean {
  return doc.childCount <= 1 && !doc.firstChild?.content.size
}

function isInCodeBlock(state: EditorState): boolean {
  return state.selection.$from.parent.type.name === 'code_block'
}

function isInList(state: EditorState): boolean {
  const parent = state.selection.$from.node(state.selection.$from.depth - 1)
  return parent?.type.name === 'list_item'
}

function createPlaceholderDecoration(state: EditorState): Decoration | null {
  const { selection } = state
  if (!selection.empty) return null
  const $pos = selection.$anchor
  const node = $pos.parent
  if (node.content.size > 0) return null
  if (findParent((n) => n.type.name === 'table')($pos)) return null
  const before = $pos.before()
  return Decoration.node(before, before + node.nodeSize, {
    class: 'alizarin-placeholder',
    'data-placeholder': PLACEHOLDER_TEXT,
    'data-placeholder-zh': '开始写吧…',
  })
}

/**
 * Build the placeholder plugin. `isEditable` lets the decoration stay quiet
 * when the editor is readonly (the readonly flag has no transaction to hook).
 */
export function placeholderPlugin(isEditable: () => boolean): MilkdownPlugin {
  return $prose(
    () =>
      new Plugin({
        key: placeholderKey,
        props: {
          decorations: (state) => {
            if (!isEditable()) return null
            if (!isDocEmpty(state.doc)) return null
            if (isInCodeBlock(state) || isInList(state)) return null
            const deco = createPlaceholderDecoration(state)
            if (!deco) return null
            return DecorationSet.create(state.doc, [deco])
          },
        },
      }),
  )
}
