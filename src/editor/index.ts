/**
 * Editor layer public surface.
 *
 * The ONLY editor seam. Exports the `DocumentPort` boundary (for lifecycle/file
 * code) and {@link createEditor} (for the React mount). Crepe/Milkdown/ProseMirror
 * imports stay inside this directory (ARCHITECTURE.md §1, §9).
 *
 * R8 will add theme switching through the bridge established by `editor-theme.css`;
 * R7 will add a Source-Mode adapter behind the same `DocumentPort` contract.
 */

export type { DocumentPort, EditorResult, Unsubscribe } from './types'
export { createEditor } from './create-editor'
export type { EditorHandle, CreateEditorOptions } from './create-editor'
export { R2_FEATURES, buildCrepeFeatures, buildCrepeFeatureConfigs } from './crepe-config'
export { CrepeDocumentPort } from './document-port'
