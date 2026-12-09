import { useText } from '@/lib/locale'
import { useEffect, useState } from 'react'
import {
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
} from '@/components/ui/sidebar'
import type { OutlineItem, OutlinePort } from '@/editor'
import { cn } from '@/lib/utils'

/**
 * Alizarin Outline tab (R6C_OUTLINE.md §5-6, R6_FOLDER_SIDEBAR.md §8).
 *
 * Pure presentation over the editor-owned {@link OutlinePort}: it keeps one
 * local snapshot of the heading projection and delegates every click to
 * `OutlinePort.navigateTo(position)`. No headings/positions/subscription
 * state enters Zustand - the shared UI store keeps owning only shell state
 * such as `sidebarOpen` / `sidebarView`.
 *
 * H1-H6 hierarchy is expressed with restrained indentation and typography
 * only: no connector lines, badges, drag handles, context menus, collapsible
 * sections, search or active-heading tracking.
 */

type LevelStyle = { indent: string; typography: string }

/** Quiet level hierarchy: deeper levels indent further and step down in
 *  weight/size. All values use Alizarin semantic tokens/typography. */
const LEVEL_STYLES: Record<OutlineItem['level'], LevelStyle> = {
  1: { indent: 'pl-1', typography: 'text-[11px] font-[640] text-foreground' },
  2: { indent: 'pl-2.5', typography: 'text-[10.5px] font-[560] text-foreground' },
  3: { indent: 'pl-4', typography: 'text-[10.5px] font-[520] text-foreground' },
  4: { indent: 'pl-[22px]', typography: 'text-[10px] font-[500] text-muted' },
  5: { indent: 'pl-[28px]', typography: 'text-[10px] font-[500] text-muted' },
  6: { indent: 'pl-[34px]', typography: 'text-[10px] font-[480] text-faint' },
}

export function OutlineSidebar({
  outlinePort,
}: {
  outlinePort: OutlinePort | null
}) {
  const text = useText()
  const [items, setItems] = useState<readonly OutlineItem[]>([])

  // Subscribe to the editor-owned projection. Re-subscribes when the port
  // changes (e.g. an editor remount delivers a fresh port) and drops the
  // subscription on unmount/port change - no global store, no editor remount
  // involved.
  useEffect(() => {
    if (outlinePort === null) {
      setItems([])
      return
    }
    let active = true
    setItems(outlinePort.getItems())
    const unsubscribe = outlinePort.onChange((next) => {
      if (active) {
        setItems(next)
      }
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [outlinePort])

  if (items.length === 0) {
    return (
      <p
        className="m-0 text-[10.5px] leading-[1.5] text-faint"
        data-testid="outline-empty"
      >
        {text('No headings')}
      </p>
    )
  }

  return (
    <SidebarMenu>
      {items.map((item) => {
        const style = LEVEL_STYLES[item.level]
        return (
          <SidebarMenuItem key={item.position}>
            <SidebarMenuButton
              data-testid="outline-row"
              data-level={item.level}
              data-position={item.position}
              onClick={() => outlinePort?.navigateTo(item.position)}
              className={cn(style.indent, style.typography)}
            >
              <span className="truncate">{item.text}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )
      })}
    </SidebarMenu>
  )
}
