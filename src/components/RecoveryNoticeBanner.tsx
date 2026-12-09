import { useLifecycleCopy } from '@/lifecycle/copy'
import { Button } from '@/components/ui/button'

export type RecoveryNoticeBannerProps = {
  open: boolean
  onReview: () => void
}

/**
 * Quiet, non-modal notice banner indicating recovery candidates are available (R6.5D1 §5).
 *
 * Rendered above the document area when recovery records exist on disk.
 * Clicking "Review" opens the compact RecoveryCandidatesDialog.
 */
export function RecoveryNoticeBanner({
  open,
  onReview,
}: RecoveryNoticeBannerProps) {
  const lifecycleCopy = useLifecycleCopy()
  if (!open) {
    return null
  }

  return (
    <div
      className="flex items-center justify-between gap-3 border-b border-border bg-paper-raised px-[14px] py-1.5 text-[11px] text-foreground"
      role="status"
      data-testid="recovery-notice-banner"
    >
      <span className="truncate text-muted-foreground">
        {lifecycleCopy.recoveryNotice.message}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 shrink-0 px-2 text-[10.5px] font-medium text-foreground hover:bg-accent hover:text-accent-strong"
        data-testid="recovery-notice-review"
        onClick={onReview}
      >
        {lifecycleCopy.recoveryNotice.review}
      </Button>
    </div>
  )
}
