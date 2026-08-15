import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

/**
 * Alizarin button primitive (shadcn/ui source on Base UI, project-owned).
 *
 * R6 UI Foundation: the canonical shadcn button is restyled through Alizarin
 * semantic tokens - ink primary, paper surface, accent-only destructive,
 * 7px radius / 28px height / 10px type per DESIGN_HANDOFF §23.1. Default
 * shadcn visuals are not used. Lifecycle surfaces may still pass their own
 * Alizarin classes (e.g. `.lifecycle-action`), which override these utilities
 * because they are unlayered CSS.
 */
const buttonVariants = cva(
  'inline-flex items-center justify-center whitespace-nowrap rounded-sm text-[10px] transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'border border-border bg-background text-foreground hover:bg-muted',
        primary:
          'border border-primary bg-primary font-[560] text-primary-foreground hover:border-[var(--ink-2)] hover:bg-[var(--ink-2)]',
        destructive:
          'border border-border bg-background text-destructive-foreground hover:border-[color-mix(in_srgb,var(--accent)_30%,transparent)] hover:bg-accent',
        outline: 'border border-border bg-transparent text-foreground hover:bg-muted',
        secondary:
          'border border-border bg-secondary text-foreground hover:bg-background',
        ghost: 'border border-transparent bg-transparent text-foreground hover:bg-muted',
        link: 'border border-transparent bg-transparent text-accent-strong underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-7 px-3',
        sm: 'h-6 rounded-[6px] px-2 text-[9px]',
        lg: 'h-9 rounded-[8px] px-4 text-[11px]',
        icon: 'size-7',
        'icon-sm': 'size-[18px] rounded-[5px]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
