/**
 * The single Crepe construction / configuration path.
 *
 * ARCHITECTURE.md §1 ("Editor construction and extension seam"): React
 * components mount the editor through this factory; settings/lifecycle/file code
 * never call `crepe.editor.use(...)` or instantiate Crepe ad hoc. Future
 * first-party Milkdown plugins enter here too.
 *
 * Each Alizarin window gets its own editor instance. The adapter's cleanup is
 * tied to Crepe's lifecycle (the `destroy` listener), so unmounting destroys
 * the Crepe instance and the adapter's subscriptions together.
 */

import { Crepe, type CrepeFeature } from '@milkdown/crepe'
import { CrepeDocumentPort } from './document-port'
import { buildCrepeFeatureConfigs, buildCrepeFeatures } from './crepe-config'
import type { DocumentPort } from './types'

export interface EditorHandle {
  /** The Crepe instance. The React integration calls `.create()`/`.destroy()`. */
  readonly crepe: Crepe
  /** The lifecycle-facing boundary over this editor instance. */
  readonly documentPort: DocumentPort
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
}

/**
 * Build a Crepe editor + DocumentPort for the given root element.
 *
 * Does NOT call `crepe.create()` - the `@milkdown/react` integration calls it
 * after the factory returns. The observer plugin and destroy wiring are
 * installed now so they are in place before creation.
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
  port.attach(crepe)

  // Tie adapter cleanup to Crepe's destroy so unmount is deterministic: when the
  // integration calls `crepe.destroy()`, the listener plugin's view tears down
  // and fires this destroy hook, which drops subscribers and marks the port
  // destroyed. No separate React effect is needed.
  crepe.on((manager) => {
    manager.destroy(() => port.destroy())
  })

  return { crepe, documentPort: port }
}
