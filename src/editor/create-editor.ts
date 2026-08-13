import { Editor, rootCtx, defaultValueCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { history } from '@milkdown/kit/plugin/history'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { indent } from '@milkdown/kit/plugin/indent'
import { trailing } from '@milkdown/kit/plugin/trailing'
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener'
import './theme.css'

export interface CreateEditorOptions {
  root: HTMLElement
  initialValue?: string
  /** Fired on user edits (not programmatic loads). Used to mark the file dirty. */
  onChange?: () => void
}

/**
 * Build a Milkdown (Core) + ProseMirror editor for the Alizarin v0.1 scope.
 *
 * Schema: commonmark + gfm. Plugins: history (undo/redo), clipboard, indent,
 * trailing, listener (doc-change notifications for dirty state). Editor
 * document/selection/history/composition state is owned by ProseMirror/Milkdown
 * and is never mirrored into Zustand (ARCHITECTURE §7.4).
 */
export function createEditor({ root, initialValue = '', onChange }: CreateEditorOptions): Editor {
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
    .use(listener)
    .config((ctx) => {
      if (!onChange) return
      ctx.get(listenerCtx).updated(() => onChange())
    })
}
