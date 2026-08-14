import { useRef } from 'react'
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react'
import { createEditor, type EditorHandle, type DocumentPort } from '@/editor'
import '@/editor/styles'

/**
 * The R2 WYSIWYG editor surface.
 *
 * Mounts one Crepe instance per window through the centralized `createEditor`
 * factory (ARCHITECTURE.md §1). `@milkdown/react`'s `useEditor` owns the Crepe
 * lifecycle: it calls `.create()` after the factory returns and `.destroy()` on
 * unmount; the adapter's `destroy` is wired to Crepe's destroy in
 * `createEditor`, so subscriptions clean up with the instance. React StrictMode
 * double-mounts create -> destroy -> create; each create yields a fresh port and
 * the prior port is destroyed deterministically.
 *
 * The `DocumentPort` is surfaced through `onDocumentPort` (for the R4 lifecycle
 * controller) and, in the E2E build only, through `window.__alizarinEditor` so
 * WebdriverIO can drive programmatic replacement / read markdown per window.
 */
export function EditorPane({
  onDocumentPort,
}: {
  onDocumentPort?: (port: DocumentPort) => void
}) {
  return (
    <main className="editor-pane" aria-label="Editor" data-testid="editor-pane">
      <div className="editor-scroll">
        <div className="page alizarin-editor" data-testid="editor-root">
          <MilkdownProvider>
            <CrepeMount onDocumentPort={onDocumentPort} />
          </MilkdownProvider>
        </div>
      </div>
    </main>
  )
}

function CrepeMount({
  onDocumentPort,
}: {
  onDocumentPort?: (port: DocumentPort) => void
}) {
  // Hold the latest callback in a ref so the `useEditor` factory stays stable
  // (deps=[]); changing the callback must not recreate the editor.
  const cbRef = useRef(onDocumentPort)
  cbRef.current = onDocumentPort
  const handleRef = useRef<EditorHandle | null>(null)

  useEditor((root) => {
    const handle = createEditor(root as HTMLElement)
    handleRef.current = handle
    cbRef.current?.(handle.documentPort)

    if (__E2E__) {
      // E2E-only handle so WebdriverIO can exercise DocumentPort per window.
      ;(window as Window & {
        __alizarinEditor?: { getDocumentPort: () => DocumentPort | null }
      }).__alizarinEditor = {
        getDocumentPort: () => handleRef.current?.documentPort ?? null,
      }
    }

    return handle.crepe
  }, [])

  return <Milkdown />
}
