/**
 * The single Crepe construction / configuration path.
 *
 * ARCHITECTURE.md §1 ("Editor construction and extension seam"): React
 * components mount the editor through this factory; settings/lifecycle/file code
 * never call `crepe.editor.use(...)` or instantiate Crepe ad hoc. Future
 * first-party Milkdown plugins enter here too.
 *
 * Each Alizarin window gets its own editor instance. The `DocumentPort` is NOT
 * part of the returned handle: it is delivered through `onReady`, which fires
 * from Milkdown's own `mounted` lifecycle hook (ListenerManager.mounted, raised
 * once the EditorView is ready during `crepe.create()`). Before that, lifecycle
 * code has no way to reach the port, so it can never act on an un-created
 * editor. The adapter's cleanup is tied to the Milkdown Editor's destroy via a
 * plugin cleanup (see below), so unmounting destroys the Crepe instance and the
 * adapter's subscriptions together, and a destroyed port is explicitly
 * unusable.
 */

import { Crepe, type CrepeFeature } from '@milkdown/crepe'
import { CrepeDocumentPort } from './document-port'
import { buildCrepeFeatureConfigs, buildCrepeFeatures } from './crepe-config'
import type { DocumentPort } from './types'

export interface EditorHandle {
  /** The Crepe instance. The React integration calls `.create()`/`.destroy()`. */
  readonly crepe: Crepe
}

export interface CreateEditorOptions {
  /** Initial document content. Defaults to an empty document. */
  defaultValue?: string
  /**
   * Feature overrides. Production always uses the R2 policy; exposed so the
   * factory's "approved feature set" can be exercised without UI-heavy features
   * in tests. Overrides merge over the R2 defaults, never replace them.
   */
  features?: Partial<Record<CrepeFeature, boolean>>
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
 * Build a Crepe editor for the given root element.
 *
 * Does NOT call `crepe.create()` - the `@milkdown/react` integration calls it
 * after the factory returns. The observer plugin and the ready/destroy wiring
 * are installed now so they are in place before creation.
 */
export function createEditor(
  root: HTMLElement,
  options: CreateEditorOptions = {},
): EditorHandle {
  const port = new CrepeDocumentPort()
  const crepe = new Crepe({
    root,
    defaultValue: options.defaultValue ?? '',
    features: buildCrepeFeatures(options.features),
    featureConfigs: buildCrepeFeatureConfigs(),
  })

  // First-party observer -> onUserEdit(). Must be added before `create()`.
  crepe.editor.use(port.userEditPlugin())

  // Editor-level teardown: a Milkdown plugin whose CLEANUP (the function the
  // handler returns) runs only when the Editor itself is destroyed - Milkdown
  // calls user-plugin cleanups in `editor.destroy()`. This deliberately does
  // NOT use the listener plugin's view-destroy hook: `replaceMarkdown()`
  // (flush=true) rebuilds the EditorState, and ProseMirror destroys+recreates
  // ALL plugin views on that path, which would fire the view-destroy callback
  // spuriously and kill the port mid-session.
  crepe.editor.use(() => () => () => port.destroy())
  port.attach(crepe)

  crepe.on((manager) => {
    // Mounted fires when the Milkdown EditorView is ready (during `create()`)
    // - the earliest point at which the port is genuinely usable. This is
    // Milkdown's own lifecycle signal; no polling, timers or DOM probing.
    manager.mounted(() => options.onReady?.(port))
  })

  return { crepe }
}
