import { lifecycleCopy } from '@/lifecycle/copy'

export type RecoveryErrorBannerProps = {
  open: boolean
  /**
   * Close Window action. R4E4D wires this to the same
   * `DocumentLifecycleController.closeWindow()` path as the native close
   * button - under recovery-error that path destroys the window directly
   * without a Save attempt or Dirty Guard.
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
