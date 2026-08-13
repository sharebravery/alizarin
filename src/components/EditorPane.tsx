import type { SmokeResult } from '@/platform'

/**
 * R0 placeholder editor area.
 *
 * The real WYSIWYG editor (Milkdown/ProseMirror) lands in Phase R2. This keeps
 * the Alizarin editor frame - the centered page column with focus gutter - and
 * surfaces the `smoke` round-trip so the renderer -> Rust boundary is visibly
 * proven. No editing happens here yet.
 */
export function EditorPane({ smoke }: { smoke: SmokeResult | null }) {
  return (
    <main className="editor-pane" aria-label="Editor" data-testid="editor-pane">
      <div className="editor-scroll">
        <div className="page">
          <h1 className="placeholder-heading">Alizarin</h1>
          {smoke?.ok ? (
            <p className="placeholder-sub" data-testid="smoke-result">
              {smoke.app} v{smoke.version} · {smoke.platform}
            </p>
          ) : (
            <p className="placeholder-sub">A quiet place to write.</p>
          )}
        </div>
      </div>
    </main>
  )
}
