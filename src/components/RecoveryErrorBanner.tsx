import { lifecycleCopy } from '@/lifecycle/copy'

export type RecoveryErrorBannerProps = {
  open: boolean
  /**
   * Close Window action. R4E4C ships the button UI only; the real Close
   * command lands in the next step, so callers may omit the handler.
   */
  onCloseWindow?: () => void
}

/**
 * Persistent, non-modal recovery-error banner (DESIGN_HANDOFF §23.5).
 *
 * Rendered above the document area instead of an opaque modal: the editor
 * stays readonly but its content remains visible and selectable/copyable.
 * The banner cannot be dismissed back into normal editing - the only action
 * is Close Window (UI-only in R4E4C).
 */
export function RecoveryErrorBanner({
  open,
  onCloseWindow,
}: RecoveryErrorBannerProps) {
  if (!open) {
    return null
  }

  return (
    <div className="recovery-banner" role="alert" data-testid="recovery-banner">
      <div className="recovery-banner-copy">
        <strong className="recovery-banner-title">
          {lifecycleCopy.recovery.title}
        </strong>
        <span className="recovery-banner-body">
          {lifecycleCopy.recovery.body}
        </span>
      </div>
      <button
        type="button"
        className="lifecycle-action lifecycle-primary recovery-banner-close"
        data-testid="recovery-close-window"
        onClick={onCloseWindow}
      >
        {lifecycleCopy.recovery.closeWindow}
      </button>
    </div>
  )
}
