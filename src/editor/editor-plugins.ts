/**
 * Centralized Milkdown Kit plugin policy (replaces the R2 Crepe feature policy).
 *
 * IMPLEMENTATION_PLAN.md §4.2: one approved set of kit plugins/components.
 * The R2 feature policy became a dependency decision: the v6 contract
 * (DESIGN_HANDOFF §16) removes Crepe's block-edit/slash surface entirely, so
 * the corresponding kit plugins are not used at all rather than configured off.
 *
 * Approved:
 *
 * - `commonmark` — core Markdown schema/parse/serialize + keymaps;
 * - `listener` — lifecycle hooks (`mounted` delivers the DocumentPort);
 * - `history` — undo/redo;
 * - `indent` — Tab/Shift-Tab indentation in lists/code;
 * - `trailing` — a clickable paragraph after block-ending content;
 * - `clipboard` — Markdown-aware paste;
 * - `gfm` — tables, task lists, strikethrough;
 * - `linkTooltipPlugin` — contextual link preview/edit (DESIGN_HANDOFF §11);
 * - `tableBlock` — contextual row/column table controls (DESIGN_HANDOFF §13);
 * - `listItemBlockComponent` — interactive task checkboxes without per-item
 *   drag handles (DESIGN_HANDOFF §12).
 * - `frontmatterRemark` + `frontmatterSchema` + `frontmatterGuard` — R5B
 *   document-head YAML frontmatter: raw YAML preserved as a read-only block
 *   node through the official `remark-frontmatter` + node parser/serializer
 *   path (docs/R5_FIDELITY_MATRIX.md).
 * - `htmlBreakToHardbreak` — R5B inline attribute-less `<br>` -> standard
 *   mdast break at the remark layer, reusing the existing hardbreak schema.
 *
 * Explicitly NOT used in the baseline (DESIGN_HANDOFF §16):
 *
 * - `block` / `slash` — no block handle, no `+`, no slash palette;
 * - `cursor` — the accent caret is plain CSS (`caret-color`), not a plugin;
 * - `upload` — no image upload UI until local-asset behavior is designed
 *   (DESIGN_HANDOFF §15); standard Markdown images still parse/render;
 * - everything else (`emoji`, `math`, `diff`, `streaming`, ...) stays out
 *   until a future phase explicitly approves it.
 *
 * This is the ONLY place kit plugins are chosen. React components mount the
 * editor through {@link createEditor} and never build a parallel plugin set.
 */

import type { MilkdownPlugin } from '@milkdown/kit/ctx'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { history } from '@milkdown/kit/plugin/history'
import { listener } from '@milkdown/kit/plugin/listener'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { indent } from '@milkdown/kit/plugin/indent'
import { trailing } from '@milkdown/kit/plugin/trailing'
import { linkTooltipPlugin } from '@milkdown/kit/component/link-tooltip'
import { tableBlock } from '@milkdown/kit/component/table-block'
import { listItemBlockComponent } from '@milkdown/kit/component/list-item-block'
import { search } from 'prosemirror-search'
import { $prose } from '@milkdown/kit/utils'
import { frontmatterGuard, frontmatterRemark, frontmatterSchema } from './frontmatter'
import { htmlBreakToHardbreak } from './html-break'

/**
 * ProseMirror find/replace match highlighting and state plugin (R7C).
 */
export const searchPlugin = $prose(() => search())

/**
 * The approved R3.5B kit plugin set. The first-party adapter/UI plugins
 * (user-edit observer, placeholder, selection toolbar, destroy wiring) are
 * added next to this set inside `createEditor`, which owns the single
 * construction path.
 *
 * `htmlBreakToHardbreak` is intentionally FIRST: Milkdown's commonmark
 * preset registers `remarkPreserveEmptyLinePlugin`, which otherwise splices
 * attribute-less `<br>` html nodes out of the mdast tree before they ever
 * reach a schema. The R5B remark-layer conversion must run before that
 * plugin so the node survives as a standard mdast `break`.
 */
export const R35_EDITOR_PLUGINS: MilkdownPlugin[] = [
  htmlBreakToHardbreak,
  commonmark,
  listener,
  history,
  indent,
  trailing,
  clipboard,
  gfm,
  linkTooltipPlugin,
  tableBlock,
  listItemBlockComponent,
  frontmatterRemark,
  frontmatterSchema,
  frontmatterGuard,
  searchPlugin,
].flat()
