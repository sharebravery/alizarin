import { useEffect, useRef } from 'react'
import { lifecycleCopy } from '@/lifecycle/copy'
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
 * Alizarin-owned dirty guard dialog (R4E4A UI foundation, R6 UI Foundation).
 *
 * R6: the interaction layer is the shadcn/ui Dialog primitive on Base UI,
 * restyled with the existing Alizarin `.lifecycle-*` classes - no default
 * shadcn visuals. This remains a pure presentation surface: it reports
 * Save / Discard / Cancel through explicit callbacks, owns no lifecycle state
 * and never calls a platform/Rust API.
 *
 * Keyboard/focus contract (DESIGN_HANDOFF §23.1-23.2):
 * - initial focus is Save; Enter activates only the currently focused button
 *   (so Discard is never implicit);
 * - Escape is Cancel;
 * - Tab / Shift+Tab stay contained within the three-button ring.
 *
 * The backdrop is intentionally inert: `disablePointerDismissal` is set on
 * the official Base UI Dialog API, so pointer presses outside the dialog never
 * dismiss it or map to an action - only the explicit buttons or Escape act.
 * Escape reaches this surface through the primitive's `onOpenChange` close
 * reason (`escape-key`) and is mapped to Cancel. Initial focus uses the
 * official `initialFocus` API (Save); `finalFocus={false}` keeps close-focus
 * restoration owned by the lifecycle flow (which may open a native Open/Save
 * dialog next), so the primitive never restores focus on its own.
 */
export function DirtyGuardDialog({
  open,
  displayPath,
  onSave,
  onDiscard,
  onCancel,
}: DirtyGuardDialogProps) {
  const saveRef = useRef<HTMLButtonElement>(null)
  const discardRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (open) {
      saveRef.current?.focus()
    }
  }, [open])

  if (!open) {
    return null
  }

  const fileName = displayPath?.trim()
    ? (displayPath.split(/[\\/]/).pop() ?? null)
    : null

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Enter') {
      // Enter activates only the button that currently has focus. With the
      // initial Save focus this is the default safe action; Discard is never
      // reachable by Enter while Save or Cancel is focused. preventDefault
      // stops the native button activation so it never fires twice.
      const button = (event.target as HTMLElement).closest('button')
      if (button !== null) {
        event.preventDefault()
        button.click()
      }
      return
    }

    if (event.key !== 'Tab') {
      return
    }

    const buttons = [saveRef.current, discardRef.current, cancelRef.current].filter(
      (button): button is HTMLButtonElement => button != null,
    )
    const first = buttons[0]
    const last = buttons[buttons.length - 1]
    const active = document.activeElement
    const activeIndex =
      active instanceof HTMLElement ? buttons.indexOf(active as HTMLButtonElement) : -1
    event.preventDefault()
    if (activeIndex === -1) {
      // Defensive containment: focus should always live on one of the three
      // buttons; if it somehow does not, Tab/Shift+Tab re-enter the ring.
      ;(event.shiftKey ? last : first)?.focus()
      return
    }
    if (event.shiftKey) {
      buttons[(activeIndex - 1 + buttons.length) % buttons.length]?.focus()
    } else {
      buttons[(activeIndex + 1) % buttons.length]?.focus()
    }
  }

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
        overlayClassName="lifecycle-backdrop fixed inset-0 z-[60] grid place-items-center bg-scrim"
        initialFocus={saveRef}
        finalFocus={false}
        onKeyDown={handleKeyDown}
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
            ref={discardRef}
            type="button"
            variant="destructive"
            data-testid="dirty-guard-discard"
            onClick={onDiscard}
          >
            {lifecycleCopy.dirtyGuard.discard}
          </Button>
          <Button
            ref={cancelRef}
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
