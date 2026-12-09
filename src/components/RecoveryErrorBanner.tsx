import { useLifecycleCopy } from '@/lifecycle/copy'
import { Button } from '@/components/ui/button'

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
  const lifecycleCopy = useLifecycleCopy()
  if (!open) {
    return null
  }

  return (
    <div
      className="flex items-center justify-between gap-3 border-b border-border bg-paper-raised px-[14px] py-2 text-[10.5px] text-foreground"
      role="alert"
      data-testid="recovery-banner"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <strong className="text-[11px] font-[620] text-foreground">
          {lifecycleCopy.recovery.title}
        </strong>
        <span className="leading-[1.5] text-muted-foreground">
          {lifecycleCopy.recovery.body}
        </span>
      </div>
      <Button
        type="button"
        variant="primary"
        className="shrink-0"
        data-testid="recovery-close-window"
        onClick={onCloseWindow}
      >
        {lifecycleCopy.recovery.closeWindow}
      </Button>
    </div>
  )
}
