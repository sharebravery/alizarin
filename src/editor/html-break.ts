/**
 * R5B — inline attribute-less `<br>` support (docs/R5_FIDELITY_MATRIX.md).
 *
 * R5A found that an inline `<br/>` is silently deleted: the Milkdown `html`
 * schema keeps the raw tag as an atom, and serialization of a void element
 * loses it. The fix stays in the remark layer, exactly where the loss
 * happens:
 *
 * - On Markdown parse, a standalone `html` mdast node whose value is an
 *   attribute-less break (`<br>`, `<br/>`, `<br />`, case-insensitive) is
 *   converted into a standard mdast `break` node.
 * - The existing Milkdown hardbreak schema already parses/serializes mdast
 *   `break`, so the PM document uses the normal hardbreak node and save
 *   canonicalizes to the standard Markdown hard break (`\\`).
 *
 * Deliberately NOT handled here:
 *
 * - `html` nodes with attributes (`<br class="x">`) stay raw HTML.
 * - No HTML parser, no broad HTML rewrite, no `dangerouslySetInnerHTML`,
 *   no DOM/contenteditable hacks.
 */

import { $remark } from '@milkdown/kit/utils'

/** Minimal mdast shape used by the parse-layer transform. */
interface MdastNode {
  type: string
  value?: unknown
  children?: MdastNode[]
}

/**
 * Attribute-less HTML break in any case form: `<br>`, `<br/>`, `<br />`
 * (whitespace between `br` and the closing `>` / `/>` is allowed, so
 * `<br\n/>` also matches). Anything with attributes or a different tag does
 * not match.
 */
const ATTRIBUTE_LESS_BR = /^<br\s*\/?>$/i

function isAttributeLessBr(node: MdastNode): boolean {
  return (
    node.type === 'html' &&
    typeof node.value === 'string' &&
    ATTRIBUTE_LESS_BR.test(node.value)
  )
}

/** Recursively replace attribute-less `<br>` html nodes with mdast breaks. */
function convertAttributeLessBr(node: MdastNode): void {
  if (!Array.isArray(node.children)) return
  node.children = node.children.flatMap((child) => {
    if (isAttributeLessBr(child)) return [{ type: 'break' }]
    convertAttributeLessBr(child)
    return [child]
  })
}

/** Register the parse-layer `<br>` normalization in the remark pipeline. */
export const htmlBreakToHardbreak = $remark(
  'alizarinHtmlBreak',
  () => () => (tree: MdastNode) => {
    convertAttributeLessBr(tree)
  },
)
