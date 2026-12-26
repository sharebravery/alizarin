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

import type { Ctx } from '@milkdown/kit/ctx'
import { currentUiLanguage, textFor } from '@/lib/locale'
import { Editor, rootCtx, defaultValueCtx, editorViewOptionsCtx, editorViewCtx } from '@milkdown/kit/core'
import { indentConfig } from '@milkdown/kit/plugin/indent'
import { listenerCtx } from '@milkdown/kit/plugin/listener'
import {
  configureLinkTooltip,
  linkTooltipConfig,
} from '@milkdown/kit/component/link-tooltip'
import { MilkdownDocumentPort } from './document-port'
import { MilkdownOutlinePort } from './outline-port'
import { ProseMirrorFindReplacePort } from './prosemirror-find-replace-port'
import { R35_EDITOR_PLUGINS } from './editor-plugins'
import { selectionToolbarTooltip, configureSelectionToolbar } from './selection-toolbar'
import { placeholderPlugin } from './placeholder'
import { createImagePreviews, type ReadLocalImage } from './image-preview'
import { withoutTransientPastedImages } from './image-import'
import type { DocumentPort, FindReplacePort, OutlinePort } from './types'

function updateLinkTooltipLanguage(ctx: Ctx) {
  if (!ctx.isInjected(linkTooltipConfig.key)) return

  const text = textFor(currentUiLanguage())
  ctx.update(linkTooltipConfig.key, (previous) => ({
    ...previous,
    linkIcon: '↗',
    editButton: text('Edit'),
    removeButton: text('Remove'),
    confirmButton: text('Done'),
    inputPlaceholder: text('Paste link…'),
  }))
}

export interface EditorHandle {
  /** The Milkdown Editor. The React integration calls `.create()`/`.destroy()`. */
  readonly editor: Editor
  /** The FindReplacePort for WYSIWYG search/replace operations (R7C). */
  readonly findReplace?: FindReplacePort
  setImageReader: (read: ReadLocalImage | undefined, pause?: boolean) => void
  updateLinkTooltipLanguage: () => void
}

export interface CreateEditorOptions {
  /** Initial document content. Defaults to an empty document. */
  defaultValue?: string
  /** Initial editability. Defaults to true. */
  editable?: boolean
  /** Whether to focus on mount. Defaults to true. */
  autoFocus?: boolean
  getScrollContainer?: () => HTMLElement | null
  onDiscardTransientImage?: () => void
  /**
   * Called exactly once, after the editor is Created/mounted, with the only
   * externally-usable `DocumentPort` for this instance. This is the single
   * exposure point - lifecycle code receives the port from here, never from the
   * handle. A StrictMode create -> destroy -> create remount yields one call
   * per created instance, and the earlier port is destroyed with its editor.
   */
  onReady?: (port: DocumentPort) => void
  /**
   * Called exactly once, after the editor is Created/mounted, with the only
   * externally-usable `OutlinePort` for this instance (R6C_OUTLINE.md §2, §5).
   * Delivered alongside - but separate from - `DocumentPort`; lifecycle/file
   * code never sees it. The initial heading projection is already published
   * by the time this fires.
   */
  onOutlineReady?: (port: OutlinePort) => void
  /**
   * Called exactly once, after the editor is Created/mounted, with the only
   * externally-usable `FindReplacePort` for this instance (R7_SOURCE_MODE_FIND_REPLACE.md §13.1).
   */
  onFindReplaceReady?: (port: FindReplacePort) => void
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
  const imagePreviews = createImagePreviews(options.getScrollContainer)
  const port = new MilkdownDocumentPort(imagePreviews.reset)
  const outlinePort = new MilkdownOutlinePort()
  const findReplacePort = new ProseMirrorFindReplacePort(options.getScrollContainer)
  const initialEditable = options.editable ?? true
  const autoFocus = options.autoFocus ?? true

  const editor = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root)
      ctx.set(defaultValueCtx, options.defaultValue ?? '')
      ctx.set(editorViewOptionsCtx, {
        // Real readonly behavior, set through the formal editor options.
        editable: () => port.isEditable(),
        handlePaste: (view, _event, slice) => {
          const retained = withoutTransientPastedImages(slice)
          if (!retained) return false
          if (view.isDestroyed || !view.editable) return true
          if (retained.size > 0) {
            view.dispatch(view.state.tr.replaceSelection(retained).scrollIntoView()
              .setMeta('paste', true).setMeta('uiEvent', 'paste'))
          }
          // For an image-only paste, leave the document and selection untouched.
          options.onDiscardTransientImage?.()
          return true
        },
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
      updateLinkTooltipLanguage(ctx)

      // `mounted` fires when the Milkdown EditorView is ready (during
      // `create()`) - the earliest point at which the port is genuinely
      // usable. This is Milkdown's own lifecycle signal; no polling, timers or
      // DOM probing.
      const listener = ctx.get(listenerCtx)
      listener.mounted((readyCtx) => {
        updateLinkTooltipLanguage(readyCtx)
        options.onReady?.(port)
        options.onOutlineReady?.(outlinePort)
        options.onFindReplaceReady?.(findReplacePort)
        // v6 "open -> caret ready" (DESIGN_HANDOFF §6): the editor takes focus
        // as soon as it mounts only when autoFocus is enabled and the editor is editable.
        if (autoFocus && port.isEditable()) {
          readyCtx.get(editorViewCtx).focus()
        }
      })
    })
    .use(R35_EDITOR_PLUGINS)
    .use(imagePreviews.plugin)
    .use(selectionToolbarTooltip)
    .use(placeholderPlugin(() => port.isEditable()))

  // First-party observer -> onUserEdit(). Must be added before `create()`.
  editor.use(port.userEditPlugin())
  editor.use(findReplacePort.matchCountPlugin())
  // First-party heading projection -> OutlinePort. Must be added before
  // `create()` so the initial EditorView carries the plugin.
  editor.use(outlinePort.outlinePlugin())

  // Editor-level teardown: a Milkdown plugin whose CLEANUP (the function the
  // handler returns) runs only when the Editor itself is destroyed - Milkdown
  // calls user-plugin cleanups in `editor.destroy()`. This deliberately does
  // NOT use the listener plugin's view-destroy hook: `replaceMarkdown()`
  // (flush=true) rebuilds the EditorState, and ProseMirror destroys+recreates
  // ALL plugin views on that path, which would fire the view-destroy callback
  // spuriously and kill the port mid-session.
  editor.use(() => () => () => port.destroy())
  editor.use(() => () => () => outlinePort.destroy())
  editor.use(() => () => () => findReplacePort.destroy())
  port.attach(editor)
  outlinePort.attach(editor)
  findReplacePort.attach(editor)

  if (!initialEditable) {
    port.setEditable(false)
  }

  return {
    editor,
    findReplace: findReplacePort,
    setImageReader: imagePreviews.setReader,
    updateLinkTooltipLanguage: () => editor.action(updateLinkTooltipLanguage),
  }
}
