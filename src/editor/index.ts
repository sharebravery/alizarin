/**
 * Editor layer public surface.
 *
 * The ONLY editor seam. Exports the `DocumentPort` boundary (for lifecycle/file
 * code), the `OutlinePort` boundary (for the Outline sidebar; R6C_OUTLINE.md
 * §2, §5) and {@link createEditor} (for the React mount).
 * Milkdown/ProseMirror imports stay inside this directory (ARCHITECTURE.md §7).
 *
 * R8 will add theme switching through the Alizarin token bridge established by
 * `editor-theme.css`; R7 will add a Source-Mode adapter behind the same
 * `DocumentPort` contract.
 */

export type {
  DocumentPort,
  EditorResult,
  EditorReadResult,
  FindReplacePort,
  FindReplaceResult,
  GenerationToken,
  OutlineItem,
  OutlinePort,
  Unsubscribe,
} from './types'
export { EditorDocumentHost } from './document-host'
export { createEditor } from './create-editor'
export type { EditorHandle, CreateEditorOptions } from './create-editor'
export { MilkdownDocumentPort } from './document-port'
export { CodeMirrorDocumentPort } from './codemirror-document-port'
export type { ExtensionsFactory } from './codemirror-document-port'
export { createSourceEditor, sourceTheme } from './create-source-editor'
export type { SourceEditorHandle, CreateSourceEditorOptions } from './create-source-editor'
export { MilkdownOutlinePort, UNTITLED_HEADING } from './outline-port'
export { CodeMirrorOutlinePort } from './codemirror-outline-port'
export { ProseMirrorFindReplacePort } from './prosemirror-find-replace-port'
export { CodeMirrorFindReplacePort } from './codemirror-find-replace-port'
export { R35_EDITOR_PLUGINS } from './editor-plugins'
export {
  selectionToolbarTooltip,
  configureSelectionToolbar,
  type ToolbarAction,
} from './selection-toolbar'
export { placeholderPlugin, PLACEHOLDER_TEXT } from './placeholder'
export { isSafeModeHandoff } from './safety-gate'
export { performModeHandoff } from './mode-handoff'
export type {
  ActiveEngine,
  ModeHandoffOutcome,
  PerformModeHandoffOptions,
} from './mode-handoff'
export { countWords } from './word-count'
