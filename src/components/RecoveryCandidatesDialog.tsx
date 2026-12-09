import { useRef } from 'react'
import { useUiLanguage } from '@/lib/locale'
import type { UiLanguage } from '@/platform/preferences'
import type { RecoveryCandidate } from '@/platform'
import { useLifecycleCopy } from '@/lifecycle/copy'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'

export type RecoveryCandidatesDialogProps = {
  open: boolean
  candidates: RecoveryCandidate[]
  onOpenCandidate: (recoveryId: string) => void
  onClose: () => void
}

function formatTimestamp(unixMs: number, language: UiLanguage): string {
  try {
    const date = new Date(unixMs)
    return date.toLocaleString(language, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  } catch {
    return new Date(unixMs).toISOString()
  }
}

/**
 * Compact dialog listing available recovery journal candidates (R6.5D1 §5).
 *
 * Ordered newest-first by Rust.
 * Ready candidate: displayName + time + "Open"
 * Unreadable candidate: displayName + time + disabled "Unavailable"
 * Dismissing the dialog means "Later" (no discard in D1).
 */
export function RecoveryCandidatesDialog({
  open,
  candidates,
  onOpenCandidate,
  onClose,
}: RecoveryCandidatesDialogProps) {
  const lifecycleCopy = useLifecycleCopy()
  const language = useUiLanguage()
  const laterRef = useRef<HTMLButtonElement>(null)

  if (!open) {
    return null
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose()
        }
      }}
    >
      <DialogContent
        className="lifecycle-dialog w-[380px] max-w-[calc(100vw_-_48px)] rounded-lg border border-border bg-background p-4 shadow-dialog"
        overlayClassName="lifecycle-backdrop fixed inset-0 grid place-items-center bg-scrim"
        initialFocus={laterRef}
        finalFocus={false}
        data-testid="recovery-candidates-dialog"
      >
        <DialogTitle className="lifecycle-title mb-1 text-[12px] font-[620] tracking-[0.002em] text-foreground">
          {lifecycleCopy.recoveryDialog.title}
        </DialogTitle>
        <DialogDescription className="lifecycle-body mb-3 text-[10.5px] leading-[1.55] text-muted-foreground">
          {lifecycleCopy.recoveryDialog.description}
        </DialogDescription>

        <div
          className="mb-4 flex max-h-[240px] flex-col divide-y divide-hairline overflow-y-auto rounded border border-border"
          data-testid="recovery-candidates-list"
        >
          {candidates.map((c) => {
            const isReady = c.status === 'ready'
            return (
              <div
                key={c.recoveryId}
                className="flex items-center justify-between gap-2 p-2 text-[11px]"
                data-testid="recovery-candidate-row"
                data-recovery-id={c.recoveryId}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-[520] text-foreground">
                    {c.displayName}
                  </span>
                  <span className="text-[9.5px] text-muted-foreground">
                    {formatTimestamp(c.updatedAtUnixMs, language)}
                  </span>
                </div>
                {isReady ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    className="h-6 shrink-0 px-2.5 text-[10.5px]"
                    data-testid="recovery-candidate-open"
                    onClick={() => {
                      onOpenCandidate(c.recoveryId)
                      onClose()
                    }}
                  >
                    {lifecycleCopy.recoveryDialog.open}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled
                    className="h-6 shrink-0 px-2.5 text-[10.5px] opacity-50"
                    data-testid="recovery-candidate-unavailable"
                  >
                    {lifecycleCopy.recoveryDialog.unavailable}
                  </Button>
                )}
              </div>
            )
          })}
        </div>

        <div className="lifecycle-actions flex justify-end">
          <Button
            ref={laterRef}
            type="button"
            data-testid="recovery-dialog-later"
            onClick={onClose}
          >
            {lifecycleCopy.recoveryDialog.later}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
