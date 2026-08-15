/**
 * Editor CSS entry. Imported once by the editor mount so the editor layer owns
 * its styles.
 *
 * - `@milkdown/kit/prose/view/style/prosemirror.css`: ProseMirror base styles
 *   (positioning, cursor, selection painting). Theme-neutral.
 * - `@milkdown/kit/prose/tables/style/tables.css`: prosemirror-tables base
 *   styles (column resizing, cell selection).
 * - `./editor-theme.css`: the Alizarin theme bridge + all component styling.
 *   No Crepe theme or component CSS is imported - every visible editor
 *   component is styled from Alizarin semantic tokens (DESIGN_HANDOFF §3/§22).
 */

import '@milkdown/kit/prose/view/style/prosemirror.css'
import '@milkdown/kit/prose/tables/style/tables.css'
import './editor-theme.css'
