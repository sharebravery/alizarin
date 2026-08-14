import type { SmokeResult, WindowIdentity } from '@/platform'

/**
 * R1 placeholder editor area.
 *
 * The real WYSIWYG editor (Milkdown/ProseMirror) lands in Phase R2. This keeps
 * the Alizarin editor frame - the centered page column with focus gutter - and
 * surfaces two boundary round-trips so they are visibly proven per window:
 *
 * - the `smoke` result (R0 renderer -> Rust path);
 * - the calling window's real label from `identity` (R1 caller-identity proof).
 *
 * The window label is the R1 identity surface. It is replaced by document
 * identity in R4 and is NOT the titlebar document-identity model. No editing
 * happens here yet.
 */
export function EditorPane({
  smoke,
  identity,
}: {
  smoke: SmokeResult | null
  identity: WindowIdentity | null
}) {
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
          {identity ? (
            <p className="placeholder-sub" data-testid="window-label">
              window · {identity.label}
            </p>
          ) : null}
        </div>
      </div>
    </main>
  )
}
