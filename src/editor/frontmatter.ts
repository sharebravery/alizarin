/**
 * R5B — document-head YAML frontmatter (docs/R5_FIDELITY_MATRIX.md).
 *
 * Policy (WYSIWYG only; editing frontmatter is deferred to R7 Source Mode):
 *
 * - Only document-head YAML frontmatter is supported:
 *   `---` / `key: value` / `---`.
 * - It is fully preserved, visible, and read-only in WYSIWYG.
 * - The raw YAML is NOT parsed here; there is no metadata store and no
 *   React/Rust/Zustand copy. The frontmatter stays inside the ProseMirror
 *   document as a first-class block node, so Markdown -> mdast -> PM ->
 *   mdast -> Markdown keeps one authority.
 *
 * Implementation uses the official Milkdown extension API:
 *
 * - `$remark` registers `remark-frontmatter` in the remark pipeline so
 *   Markdown frontmatter parses into an mdast `yaml` node and a `yaml` node
 *   serializes back to `---`-delimited frontmatter.
 * - `frontmatterSchema` maps mdast `yaml` <-> PM `frontmatter` through the
 *   node parser/serializer, storing the raw YAML in a `value` attribute.
 * - `frontmatterGuard` is a first-party ProseMirror plugin that enforces the
 *   read-only policy: no user transaction may delete or alter the block.
 *
 * No regex-based Markdown prefix stripping, no HTML parser, no DOM hacks.
 */

import type { Node } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { $nodeSchema, $prose, $remark } from '@milkdown/kit/utils'
import remarkFrontmatter from 'remark-frontmatter'

/** The only supported frontmatter dialect: `---` YAML fences. */
const FRONTMATTER_OPTIONS = { type: 'yaml', marker: '-' } as const

/**
 * mdast `yaml` node <-> ProseMirror `frontmatter` block node.
 *
 * The node is an atom (no inline content, nothing to type into), is not
 * selectable (no grab/deletion affordance), and renders with
 * `contenteditable="false"` plus an accessibility label that describes the
 * read-only block. The raw YAML text lives only in the `value` attribute.
 */
export const frontmatterSchema = $nodeSchema('frontmatter', () => ({
  atom: true,
  group: 'block',
  attrs: {
    value: {
      default: '',
      validate: 'string',
    },
  },
  selectable: false,
  parseDOM: [
    {
      tag: '[data-type="frontmatter"]',
      getAttrs: (dom) => ({ value: dom.getAttribute('data-value') ?? '' }),
    },
  ],
  toDOM: (node) => [
    'div',
    {
      'data-type': 'frontmatter',
      'data-value': node.attrs.value as string,
      class: 'alizarin-frontmatter',
      role: 'note',
      'aria-label': 'Read-only YAML frontmatter',
      contenteditable: 'false',
    },
    ['pre', {}, node.attrs.value as string],
  ],
  parseMarkdown: {
    match: ({ type }) => type === 'yaml',
    runner: (state, node, type) => {
      state.addNode(type, {
        value: typeof node.value === 'string' ? node.value : '',
      })
    },
  },
  toMarkdown: {
    match: (node) => node.type.name === 'frontmatter',
    runner: (state, node) => {
      state.addNode('yaml', undefined, node.attrs.value as string)
    },
  },
}))

/** Register `remark-frontmatter` in the Milkdown remark pipeline. */
export const frontmatterRemark = $remark(
  'alizarinFrontmatter',
  () => remarkFrontmatter,
  FRONTMATTER_OPTIONS,
)

const frontmatterGuardKey = new PluginKey('alizarin-frontmatter-guard')

/** Structural fingerprint of the frontmatter block(s) in a document. */
function frontmatterFingerprint(doc: Node): {
  count: number
  firstValue: string
  isFirstChild: boolean
} {
  let count = 0
  let firstValue = ''
  doc.descendants((node) => {
    if (node.type.name === 'frontmatter') {
      if (count === 0) firstValue = node.attrs.value as string
      count += 1
    }
  })
  return {
    count,
    firstValue,
    isFirstChild: doc.firstChild?.type.name === 'frontmatter',
  }
}

/**
 * The frontmatter invariants enforced for user transactions:
 *
 * - When the current document has frontmatter, the next document must keep
 *   exactly one frontmatter node, it must remain `doc.firstChild`, and its
 *   raw value must be unchanged. This rejects inserting a block before it,
 *   deleting it, modifying it, and duplicating it.
 * - When the current document has no frontmatter, no user transaction may
 *   create one (frontmatter only enters the document through the
 *   programmatic `replaceMarkdown` parse path).
 */
function frontmatterInvariantsHold(
  before: ReturnType<typeof frontmatterFingerprint>,
  after: ReturnType<typeof frontmatterFingerprint>,
): boolean {
  if (before.count === 0) return after.count === 0
  return after.count === 1 && after.isFirstChild && after.firstValue === before.firstValue
}

/**
 * Enforce the read-only policy for the WYSIWYG surface: user transactions
 * that delete, alter, duplicate or displace the frontmatter block are
 * rejected by ProseMirror, and no user transaction may create a frontmatter
 * block. The invariants are the R5B document-head policy:
 * exactly one frontmatter, always `doc.firstChild`, raw value unchanged.
 * Programmatic document replacement (`replaceMarkdown`, flush=true) rebuilds
 * the EditorState and never passes through `filterTransaction`, so New/Open/
 * rollback identity transitions are unaffected.
 */
export const frontmatterGuard = $prose(
  () =>
    new Plugin({
      key: frontmatterGuardKey,
      filterTransaction: (tr, state) =>
        frontmatterInvariantsHold(
          frontmatterFingerprint(state.doc),
          frontmatterFingerprint(tr.doc),
        ),
    }),
)
