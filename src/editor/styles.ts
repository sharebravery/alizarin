/**
 * Editor CSS entry. Imported once by the editor mount so the editor layer owns
 * its styles.
 *
 * - `@milkdown/crepe/theme/common/style.css`: theme-neutral Crepe component
 *   styles (ProseMirror base + block-edit/toolbar/link-tooltip/table/etc.).
 *   These consume `--crepe-*` variables but define none.
 * - `./editor-theme.css`: the Alizarin theme bridge that maps Alizarin semantic
 *   tokens onto `--crepe-*` and adds content typography. No stock Crepe theme
 *   (classic/nord/frame) is imported - those ship hard-coded non-Alizarin colors.
 */

import '@milkdown/crepe/theme/common/style.css'
import './editor-theme.css'
