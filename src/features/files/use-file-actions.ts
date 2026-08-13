import { documentLifecycle } from './document-lifecycle'

/**
 * Thin hook over the `DocumentLifecycleController`. New / Open / Save / Save As
 * all route through the controller so their lifecycle coordination (identity
 * transitions, in-flight writes, dirty guard) is centralized rather than spread
 * across titlebar/menu callers.
 *
 * The controller is a singleton with stable method references, so returning its
 * bound methods here does not churn React effect dependencies.
 */
export function useFileActions() {
  return {
    newDocument: documentLifecycle.newDocument,
    openFile: documentLifecycle.openFile,
    save: documentLifecycle.save,
    saveAs: documentLifecycle.saveAs,
  }
}
