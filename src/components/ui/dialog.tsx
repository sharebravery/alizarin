import * as React from 'react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { cn } from '@/lib/utils'

/**
 * Alizarin dialog primitive (shadcn/ui source on Base UI, project-owned).
 *
 * UI Foundation adaptations:
 * - the canonical Portal/Backdrop/Popup structure is kept (Base UI requires
 *   the Portal context); dialogs render into `document.body` like the rest of
 *   the Base UI stack;
 * - no default close button: lifecycle surfaces decide their own actions and
 *   never expose a hidden X that maps to an implicit action;
 * - the same short fade on the backdrop and surface, without repositioning;
 *   reduced-motion preference disables the fade.
 *
 * Visuals come from the usage site's Alizarin classes (`.lifecycle-dialog`,
 * `.lifecycle-backdrop`); the primitive only supplies Base UI interaction,
 * aria wiring and viewport centering. Modal dialogs get the explicit
 * `aria-modal="true"` required by the lifecycle dialog contract.
 */
const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogPortal = DialogPrimitive.Portal
const DialogClose = DialogPrimitive.Close

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Backdrop>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Backdrop>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Backdrop
    ref={ref}
    data-slot="dialog-overlay"
    className={cn(
      'fixed inset-0 z-50 motion-safe:transition-opacity motion-safe:duration-100 motion-safe:ease-out motion-safe:data-starting-style:opacity-0 motion-safe:data-ending-style:opacity-0',
      className,
    )}
    {...props}
  />
))
DialogOverlay.displayName = 'DialogOverlay'

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Popup>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Popup> & {
    overlayClassName?: string
  }
>(({ className, overlayClassName, children, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay className={overlayClassName} />
    <DialogPrimitive.Popup
      ref={ref}
      data-slot="dialog-content"
      aria-modal="true"
      className={cn(
        'fixed left-1/2 top-1/2 z-60 -translate-x-1/2 -translate-y-1/2 bg-background motion-safe:transition-opacity motion-safe:duration-100 motion-safe:ease-out motion-safe:data-starting-style:opacity-0 motion-safe:data-ending-style:opacity-0',
        className,
      )}
      {...props}
    >
      {children}
    </DialogPrimitive.Popup>
  </DialogPortal>
))
DialogContent.displayName = 'DialogContent'

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    data-slot="dialog-title"
    className={cn('text-lg font-semibold leading-none tracking-tight', className)}
    {...props}
  />
))
DialogTitle.displayName = 'DialogTitle'

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    data-slot="dialog-description"
    className={cn('text-sm text-muted-foreground', className)}
    {...props}
  />
))
DialogDescription.displayName = 'DialogDescription'

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
