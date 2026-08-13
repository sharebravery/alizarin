import { Editor, rootCtx, defaultValueCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { history } from '@milkdown/kit/plugin/history'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { indent } from '@milkdown/kit/plugin/indent'
import { trailing } from '@milkdown/kit/plugin/trailing'
import './theme.css'

export interface CreateEditorOptions {
  root: HTMLElement
  initialValue?: string
}

/**
 * Build a Milkdown (Core) + ProseMirror editor for the Alizarin v0.1 scope.
 *
 * Uses @milkdown/react (not Crepe) so the renderer stays React-only - no Vue,
 * CodeMirror, or kaTeX is pulled into the bundle. ARCHITECTURE §1 sanctions
 * descending from Crepe to Milkdown Core when the high-level layer cannot be
 * achieved cleanly; Crepe eagerly bundles those unused frameworks.
 *
 * Schema: commonmark + gfm (headings, bold/italic/strikethrough, inline code,
 * fenced code, links, images, blockquotes, ordered/bullet lists, task lists,
 * tables, horizontal rules). Plugins: history (undo/redo), clipboard, indent,
 * trailing. No slash menu, block drag, link tooltip, selection toolbar,
 * code-mirror, or latex - all out of v0.1 scope.
 *
 * Editor document state is owned by ProseMirror/Milkdown. It is NOT mirrored
 * into Zustand (ARCHITECTURE §7.4) - a second source of truth would corrupt
 * composition and undo/redo.
 */
export function createEditor({ root, initialValue = '' }: CreateEditorOptions): Editor {
  return Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root)
      ctx.set(defaultValueCtx, initialValue)
    })
    .use(commonmark)
    .use(gfm)
    .use(history)
    .use(clipboard)
    .use(indent)
    .use(trailing)
}
