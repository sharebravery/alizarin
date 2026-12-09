import { Switch as SwitchPrimitive } from '@base-ui/react/switch'
import { cn } from '@/lib/utils'

/** shadcn's Base UI switch with Alizarin's compact geometry and tokens. */
export function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'relative inline-flex h-6 w-9 shrink-0 cursor-pointer items-center rounded-full bg-hairline-strong px-1 outline-none transition-colors focus-visible:ring-1 focus-visible:ring-signal data-checked:bg-signal motion-reduce:transition-none',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-4 rounded-full bg-paper shadow-[0_1px_3px_rgba(0,0,0,0.16)] transition-transform data-checked:translate-x-[12px] motion-reduce:transition-none"
      />
    </SwitchPrimitive.Root>
  )
}
