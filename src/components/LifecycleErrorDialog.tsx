import { useEffect, useRef } from 'react'
import { lifecycleCopy } from '@/lifecycle/copy'
import type { LifecycleErrorSurface } from '@/lifecycle/document-lifecycle-controller'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'

export type LifecycleErrorDialogProps = {
  open: boolean
  surface: LifecycleErrorSurface | null
  onSaveAs: () => void
  onKeepEditing: () => void
  onOk: () => void
}

/**
 * Compact Alizarin-owned recoverable error dialog (DESIGN_HANDOFF §23.3-23.4).
 *
 * R6: the interaction layer is the shadcn/ui Dialog primitive on Base UI,
 * restyled with the existing Alizarin `.lifecycle-*` classes. One dialog
 * language, three surfaces:
 * - conflict: Save As… (primary, initial focus) / Keep Editing; Escape keeps
 *   editing; no force-overwrite path;
 * - read-error: single OK (primary);
 * - write-error: Save As… (primary, initial focus) / OK; Escape/OK keeps
 *   editing with the current content intact.
 *
 * Choices are reported through explicit callbacks and the controller decides
 * what they mean. Copy lives in `src/lifecycle/copy.ts`; filenames stay data.
 * The backdrop is inert (`disablePointerDismissal` on the Base UI Dialog API),
 * Escape is mapped through the primitive's `escape-key` close reason, initial
 * focus uses the official `initialFocus` API (Save As…, or OK for read
 * errors), Tab/Shift+Tab stays contained in the action ring, and
 * `finalFocus={false}` leaves close-focus restoration to the lifecycle flow
 * so the primitive never interferes with a subsequent native Open/Save dialog.
 */
export function LifecycleErrorDialog({
  open,
  surface,
  onSaveAs,
  onKeepEditing,
  onOk,
}: LifecycleErrorDialogProps) {
  const saveAsRef = useRef<HTMLButtonElement>(null)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  const okRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (open && surface !== null) {
      if (surface.kind === 'read-error') {
        okRef.current?.focus()
      } else {
        saveAsRef.current?.focus()
      }
    }
  }, [open, surface])

  if (!open || surface === null) {
    return null
  }

  const isConflict = surface.kind === 'conflict'
  const isReadError = surface.kind === 'read-error'
  const fileName = surface.displayPath?.trim()
    ? (surface.displayPath.split(/[\\/]/).pop() ?? lifecycleCopy.untitled)
    : lifecycleCopy.untitled
  const title = isConflict
    ? lifecycleCopy.conflict.title
    : isReadError
      ? lifecycleCopy.readError.title
      : lifecycleCopy.writeError.titleFor(fileName)
  const body = isConflict
    ? lifecycleCopy.conflict.body
    : isReadError
      ? lifecycleCopy.readError.body
      : lifecycleCopy.writeError.body
  const saveAsLabel = isReadError ? null : isConflict
    ? lifecycleCopy.conflict.saveAs
    : lifecycleCopy.writeError.saveAs
  const keepEditingLabel = isConflict ? lifecycleCopy.conflict.keepEditing : null
  const okLabel = isReadError
    ? lifecycleCopy.readError.ok
    : lifecycleCopy.writeError.ok

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab') {
      return
    }

    const buttons = [saveAsRef.current, keepEditingRef.current, okRef.current].filter(
      (button): button is HTMLButtonElement => button != null,
    )
    const first = buttons[0]
    const last = buttons[buttons.length - 1]
    if (!first || !last) {
      return
    }
    const activeIndex = buttons.indexOf(
      document.activeElement instanceof HTMLElement
        ? (document.activeElement as HTMLButtonElement)
        : first,
    )
    event.preventDefault()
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
          if (isConflict) {
            onKeepEditing()
          } else {
            onOk()
          }
        }
      }}
    >
      <DialogContent
        className="lifecycle-dialog w-[320px] max-w-[calc(100vw_-_48px)] rounded-lg border border-border bg-background p-[18px_18px_16px] shadow-dialog"
        overlayClassName="lifecycle-backdrop fixed inset-0 z-[60] grid place-items-center bg-scrim"
        initialFocus={isReadError ? okRef : saveAsRef}
        finalFocus={false}
        onKeyDown={handleKeyDown}
      >
        <DialogTitle className="lifecycle-title mb-1 text-[12px] font-[620] tracking-[0.002em] text-foreground">
          {title}
        </DialogTitle>
        <DialogDescription className="lifecycle-body mb-4 text-[10.5px] leading-[1.55] text-muted-foreground">
          {body}
        </DialogDescription>
        <div className="lifecycle-actions flex justify-end gap-2">
          {!isReadError && (
            <Button
              ref={saveAsRef}
              type="button"
              variant="primary"
              data-testid="lifecycle-error-save-as"
              onClick={onSaveAs}
            >
              {saveAsLabel}
            </Button>
          )}
          {isConflict ? (
            <Button
              ref={keepEditingRef}
              type="button"
              data-testid="lifecycle-error-keep-editing"
              onClick={onKeepEditing}
            >
              {keepEditingLabel}
            </Button>
          ) : (
            <Button
              ref={okRef}
              type="button"
              variant={isReadError ? 'primary' : 'default'}
              data-testid="lifecycle-error-ok"
              onClick={onOk}
            >
              {okLabel}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
