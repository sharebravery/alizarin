import * as React from 'react'
import { Tabs as TabsPrimitive } from '@base-ui/react/tabs'
import { cn } from '@/lib/utils'

/**
 * Alizarin tabs primitive (shadcn/ui source on Base UI, project-owned).
 *
 * Base UI owns the conventional tab interaction (roving keyboard focus,
 * `role="tab"` / `aria-selected`, active-tab state); this wrapper supplies the
 * Alizarin visual language: quiet 10px tabs, ink active state and the small
 * accent rule only on the active tab (DESIGN_HANDOFF §17-18). The active tab
 * is exposed through Base UI's `data-composite-item-active` state attribute.
 */
const Tabs = TabsPrimitive.Root

const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    data-slot="tabs-list"
    className={cn('inline-flex items-center gap-[14px]', className)}
    {...props}
  />
))
TabsList.displayName = 'TabsList'

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Tab>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Tab>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Tab
    ref={ref}
    data-slot="tabs-trigger"
    className={cn(
      'relative inline-flex h-[25px] items-center text-[10px] text-faint outline-none transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-transparent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-[composite-item-active]:font-[560] data-[composite-item-active]:text-foreground data-[composite-item-active]:after:bg-accent',
      className,
    )}
    {...props}
  />
))
TabsTrigger.displayName = 'TabsTrigger'

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Panel>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Panel>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Panel
    ref={ref}
    data-slot="tabs-content"
    className={cn('outline-none', className)}
    {...props}
  />
))
TabsContent.displayName = 'TabsContent'

export { Tabs, TabsContent, TabsList, TabsTrigger }
