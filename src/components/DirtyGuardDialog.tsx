import { useRef } from 'react'
import { useLifecycleCopy } from '@/lifecycle/copy'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'

export type DirtyGuardDialogProps = {
  open: boolean
  displayPath: string | null
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
}

/**
 * Alizarin-owned dirty guard dialog (DESIGN_HANDOFF §23.1-23.2).
 *
 * UI Foundation: the interaction layer is the shadcn/ui Dialog primitive on
 * Base UI. This remains a pure presentation surface: it reports Save /
 * Discard / Cancel through explicit callbacks, owns no lifecycle state and
 * never calls a platform/Rust API.
 *
 * Keyboard/focus contract:
 * - initial focus is Save (official `initialFocus` API); Enter activates only
 *   the currently focused button through native Button semantics, so Discard
 *   is never implicit;
 * - Escape is Cancel;
 * - Tab / Shift+Tab stay contained by the primitive's modal focus trap.
 *
 * The backdrop is intentionally inert: `disablePointerDismissal` is set on
 * the official Base UI Dialog API, so pointer presses outside the dialog never
 * dismiss it or map to an action - only the explicit buttons or Escape act.
 * Escape reaches this surface through the primitive's `onOpenChange` close
 * reason (`escape-key`) and is mapped to Cancel. `finalFocus={false}` keeps
 * close-focus restoration owned by the lifecycle flow (which may open a
 * native Open/Save dialog next), so the primitive never restores focus on its
 * own. No custom focus/key handling is layered on top of the primitive.
 */
export function DirtyGuardDialog({
  open,
  displayPath,
  onSave,
  onDiscard,
  onCancel,
}: DirtyGuardDialogProps) {
  const lifecycleCopy = useLifecycleCopy()
  const saveRef = useRef<HTMLButtonElement>(null)

  if (!open) {
    return null
  }

  const fileName = displayPath?.trim()
    ? (displayPath.split(/[\\/]/).pop() ?? null)
    : null

  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(next, details) => {
        if (!next && details.reason === 'escape-key') {
          onCancel()
        }
      }}
    >
      <DialogContent
        className="lifecycle-dialog w-[320px] max-w-[calc(100vw_-_48px)] rounded-lg border border-border bg-background p-[18px_18px_16px] shadow-dialog"
        overlayClassName="lifecycle-backdrop fixed inset-0 grid place-items-center bg-scrim"
        initialFocus={saveRef}
        finalFocus={false}
      >
        <DialogTitle className="lifecycle-title mb-1 text-[12px] font-[620] tracking-[0.002em] text-foreground">
          {lifecycleCopy.dirtyGuard.title}
        </DialogTitle>
        {fileName != null && (
          <p className="lifecycle-doc-name mb-1.5 truncate text-[10px] text-muted-foreground">
            {fileName}
          </p>
        )}
        <DialogDescription className="lifecycle-body mb-4 text-[10.5px] leading-[1.55] text-muted-foreground">
          {lifecycleCopy.dirtyGuard.body}
        </DialogDescription>
        <div className="lifecycle-actions flex justify-end gap-2">
          <Button
            ref={saveRef}
            type="button"
            variant="primary"
            data-testid="dirty-guard-save"
            onClick={onSave}
          >
            {lifecycleCopy.dirtyGuard.save}
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-testid="dirty-guard-discard"
            onClick={onDiscard}
          >
            {lifecycleCopy.dirtyGuard.discard}
          </Button>
          <Button
            type="button"
            data-testid="dirty-guard-cancel"
            onClick={onCancel}
          >
            {lifecycleCopy.dirtyGuard.cancel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
