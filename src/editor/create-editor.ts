/**
 * The single Milkdown Kit construction / configuration path.
 *
 * ARCHITECTURE.md §7 ("Editor extension seam"): React components mount the
 * editor through this factory; settings/lifecycle/file code never call
 * `editor.use(...)` or instantiate an editor ad hoc. First-party plugins
 * (user-edit observer, placeholder, selection toolbar) enter here too.
 *
 * Each Alizarin window gets its own editor instance. The `DocumentPort` is NOT
 * part of the returned handle: it is delivered through `onReady`, which fires
 * from Milkdown's own `mounted` lifecycle hook (ListenerManager.mounted, raised
 * once the EditorView is ready during `editor.create()`). Before that, lifecycle
 * code has no way to reach the port, so it can never act on an un-created
 * editor. The adapter's cleanup is tied to the Milkdown Editor's destroy via a
 * plugin cleanup (see below), so unmounting destroys the editor and the
 * adapter's subscriptions together, and a destroyed port is explicitly
 * unusable.
 */

import { Editor, rootCtx, defaultValueCtx, editorViewOptionsCtx, editorViewCtx } from '@milkdown/kit/core'
import { indentConfig } from '@milkdown/kit/plugin/indent'
import { listenerCtx } from '@milkdown/kit/plugin/listener'
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state'
import { $prose } from '@milkdown/kit/utils'
import {
  configureLinkTooltip,
  linkTooltipConfig,
} from '@milkdown/kit/component/link-tooltip'
import { MilkdownDocumentPort } from './document-port'
import { R35_EDITOR_PLUGINS } from './editor-plugins'
import { selectionToolbarTooltip, configureSelectionToolbar } from './selection-toolbar'
import { placeholderPlugin } from './placeholder'
import type { DocumentPort } from './types'

export interface EditorHandle {
  /** The Milkdown Editor. The React integration calls `.create()`/`.destroy()`. */
  readonly editor: Editor
}

/**
 * Narrowest blank-surface click fallback (v6 document-surface contract).
 *
 * The contenteditable is laid out (CSS) to cover the visible writing area, so
 * the large white space below the last block IS ProseMirror's root element.
 * ProseMirror's own click handling covers every click on document content
 * (paragraphs, links, tables, images, lists, task checkboxes) untouched.
 *
 * The ONLY case handled here: a plain left-click whose event target is the
 * contenteditable root itself - the blank area below the content, which maps
 * to the document end. WKWebView's synthesized (WebDriver) events skip the
 * browser's native caret placement there, leaving the editor unfocused; real
 * pointer input produces the same caret/focus outcome natively, so this hook
 * is behavior-neutral for physical users.
 *
 * Inner nodes always return false and keep ProseMirror's native handling.
 */
const rootBlankKey = new PluginKey('alizarin-root-blank-click')

const rootBlankClickPlugin = $prose(
  () =>
    new Plugin({
      key: rootBlankKey,
      props: {
        handleDOMEvents: {
          mousedown: (view, event) => {
            // Root element only - never hijack clicks on document content.
            if (event.button !== 0 || event.shiftKey) return false
            if (event.target !== view.dom) return false
            if (!view.editable) return false
            // Blank surface -> document-end caret (safe, no content mapping).
            event.preventDefault()
            view.focus()
            const end = view.state.doc.content.size
            view.dispatch(
              view.state.tr.setSelection(TextSelection.create(view.state.doc, end, end)),
            )
            return true
          },
        },
      },
    }),
)

export interface CreateEditorOptions {
  /** Initial document content. Defaults to an empty document. */
  defaultValue?: string
  /**
   * Called exactly once, after the editor is Created/mounted, with the only
   * externally-usable `DocumentPort` for this instance. This is the single
   * exposure point - lifecycle code receives the port from here, never from the
   * handle. A StrictMode create -> destroy -> create remount yields one call
   * per created instance, and the earlier port is destroyed with its editor.
   */
  onReady?: (port: DocumentPort) => void
}

/**
 * Build a Milkdown Kit editor for the given root element.
 *
 * Does NOT call `editor.create()` - the `@milkdown/react` integration calls it
 * after the factory returns. The first-party plugins and ready/destroy wiring
 * are installed now so they are in place before creation.
 */
export function createEditor(
  root: HTMLElement,
  options: CreateEditorOptions = {},
): EditorHandle {
  const port = new MilkdownDocumentPort()
  const editor = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root)
      ctx.set(defaultValueCtx, options.defaultValue ?? '')
      ctx.set(editorViewOptionsCtx, {
        // Real readonly behavior, set through the formal editor options.
        editable: () => port.isEditable(),
        // Formal EditorProps attributes on the contenteditable: keep the
        // native WKWebView text assistants (spellcheck/autocorrect/
        // autocapitalize/autocomplete suggestions) from surfacing as floating
        // candidate popups while typing (macOS/WKWebView).
        attributes: {
          spellcheck: 'false',
          autocorrect: 'off',
          autocapitalize: 'off',
          autocomplete: 'off',
        },
      })
      // Tab indentation matches the accepted R2 runtime.
      ctx.update(indentConfig.key, (value) => ({ ...value, size: 4 }))

      // First-party v6 contextual UI: quiet at rest, appears only in context.
      configureSelectionToolbar(ctx)

      // Official link-tooltip component: the configure step wires its preview/
      // edit tooltip views (the component must be configured, then used).
      // Alizarin owns the visible labels (DESIGN_HANDOFF §11).
      configureLinkTooltip(ctx)
      ctx.update(linkTooltipConfig.key, (prev) => ({
        ...prev,
        linkIcon: '↗',
        editButton: 'Edit',
        removeButton: 'Remove',
        confirmButton: 'Done',
        inputPlaceholder: 'Paste link…',
      }))

      // `mounted` fires when the Milkdown EditorView is ready (during
      // `create()`) - the earliest point at which the port is genuinely
      // usable. This is Milkdown's own lifecycle signal; no polling, timers or
      // DOM probing.
      const listener = ctx.get(listenerCtx)
      listener.mounted((readyCtx) => {
        options.onReady?.(port)
        // v6 "open -> caret ready" (DESIGN_HANDOFF §6): the editor takes focus
        // as soon as it mounts so the first keystroke lands in the document
        // without a click.
        readyCtx.get(editorViewCtx).focus()
      })
    })
    .use(R35_EDITOR_PLUGINS)
    .use(selectionToolbarTooltip)
    .use(placeholderPlugin(() => port.isEditable()))
    .use(rootBlankClickPlugin)

  // First-party observer -> onUserEdit(). Must be added before `create()`.
  editor.use(port.userEditPlugin())

  // Editor-level teardown: a Milkdown plugin whose CLEANUP (the function the
  // handler returns) runs only when the Editor itself is destroyed - Milkdown
  // calls user-plugin cleanups in `editor.destroy()`. This deliberately does
  // NOT use the listener plugin's view-destroy hook: `replaceMarkdown()`
  // (flush=true) rebuilds the EditorState, and ProseMirror destroys+recreates
  // ALL plugin views on that path, which would fire the view-destroy callback
  // spuriously and kill the port mid-session.
  editor.use(() => () => () => port.destroy())
  port.attach(editor)

  return { editor }
}
