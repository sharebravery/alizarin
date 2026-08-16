import { useRef } from 'react'
import { Milkdown, MilkdownProvider, useEditor } from '@milkdown/react'
import { createEditor, type DocumentPort, type OutlinePort } from '@/editor'
import '@/editor/styles'

/**
 * The R3.5B WYSIWYG editor surface.
 *
 * Mounts one Milkdown Kit editor per window through the centralized
 * `createEditor` factory (ARCHITECTURE.md §7). `@milkdown/react`'s `useEditor`
 * owns the editor lifecycle: it calls `.create()` after the factory returns and
 * `.destroy()` on unmount. The `DocumentPort` is only surfaced after Milkdown
 * reports the editor mounted (`onReady` inside the factory), so the lifecycle
 * layer can never act on an un-created editor. React StrictMode double-mounts
 * create -> destroy -> create; each mount delivers its own ready port and the
 * prior port is destroyed with its editor, so no stale port leaks.
 *
 * The port is surfaced through `onDocumentPort` (for the R4 lifecycle
 * controller) and, in the E2E build only, through `window.__alizarinEditor` so
 * WebdriverIO can drive programmatic replacement / read markdown per window.
 */
export function EditorPane({
  onDocumentPort,
  onOutlineReady,
}: {
  onDocumentPort?: (port: DocumentPort) => void
  onOutlineReady?: (port: OutlinePort) => void
}) {
  return (
    <main
      className="relative min-w-0 flex-1 overflow-hidden bg-background"
      aria-label="Editor"
      data-testid="editor-pane"
    >
      <div className="h-full overflow-auto px-[50px] pb-[118px] pt-[68px] [scrollbar-width:thin] max-lg:px-6">
        <div
          className="page alizarin-editor relative mx-auto flex min-h-full max-w-[calc(var(--content-width)_+_var(--focus-gutter))] flex-col pl-[var(--focus-gutter)] max-lg:pl-[30px]"
          data-testid="editor-root"
        >
          <MilkdownProvider>
            <EditorMount
              onDocumentPort={onDocumentPort}
              onOutlineReady={onOutlineReady}
            />
          </MilkdownProvider>
        </div>
      </div>
    </main>
  )
}

function EditorMount({
  onDocumentPort,
  onOutlineReady,
}: {
  onDocumentPort?: (port: DocumentPort) => void
  onOutlineReady?: (port: OutlinePort) => void
}) {
  // Hold the latest callbacks in refs so the `useEditor` factory stays stable
  // (deps=[]); changing them must not recreate the editor.
  const cbRef = useRef(onDocumentPort)
  cbRef.current = onDocumentPort
  const outlineCbRef = useRef(onOutlineReady)
  outlineCbRef.current = onOutlineReady
  const portRef = useRef<DocumentPort | null>(null)

  useEditor((root) => {
    const handle = createEditor(root as HTMLElement, {
      onReady: (port) => {
        portRef.current = port
        cbRef.current?.(port)

        if (__E2E__) {
          // E2E-only handle so WebdriverIO can exercise DocumentPort per
          // window. Returns null before the editor is ready; after unmount it
          // returns the destroyed port, whose operations fail explicitly.
          ;(window as Window & {
            __alizarinEditor?: { getDocumentPort: () => DocumentPort | null }
          }).__alizarinEditor = {
            getDocumentPort: () => portRef.current,
          }
        }
      },
      onOutlineReady: (outlinePort) => {
        outlineCbRef.current?.(outlinePort)
      },
    })

    // The integration calls `editor.destroy()` on unmount; the adapter's destroy
    // (which drops its subscribers and fails all further operations explicitly)
    // is wired to that inside `createEditor`.
    return handle.editor
  }, [])

  return <Milkdown />
}
