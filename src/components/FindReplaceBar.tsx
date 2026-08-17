import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import type { FindReplacePort } from '@/editor'
import { cn } from '@/lib/utils'

export interface FindReplaceBarProps {
  port: FindReplacePort | null
  open: boolean
  replaceExpanded: boolean
  focusSignal?: number
  onClose: () => void
  onOpenReplace?: () => void
  className?: string
}

/**
 * Compact floating find and replace bar in editor surface (RFC R7 §12, §13).
 *
 * Hidden at rest. When open, appears as a quiet floating overlay in the top-right
 * of the editor surface. Does not push document layout or store document markdown.
 */
export function FindReplaceBar({
  port,
  open,
  replaceExpanded,
  focusSignal,
  onClose,
  onOpenReplace: _onOpenReplace,
  className,
}: FindReplaceBarProps) {
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const queryInputRef = useRef<HTMLInputElement>(null)
  const prevOpenRef = useRef(open)
  const portRef = useRef(port)
  portRef.current = port

  useEffect(() => {
    if (open) {
      queryInputRef.current?.focus()
    }
  }, [open, focusSignal])

  useEffect(() => {
    if (open && query !== '') {
      port?.setQuery(query, replacement)
    }
  }, [open, port])

  useEffect(() => {
    if (!open && prevOpenRef.current) {
      portRef.current?.clear()
    }
    prevOpenRef.current = open
  }, [open])

  useEffect(() => {
    return () => {
      if (prevOpenRef.current) {
        portRef.current?.clear()
      }
    }
  }, [])

  if (!open) {
    return null
  }

  const handleQueryChange = (e: ChangeEvent<HTMLInputElement>) => {
    const nextQuery = e.target.value
    setQuery(nextQuery)
    port?.setQuery(nextQuery, replacement)
  }

  const handleReplacementChange = (e: ChangeEvent<HTMLInputElement>) => {
    const nextReplacement = e.target.value
    setReplacement(nextReplacement)
    port?.setQuery(query, nextReplacement)
  }

  const handleQueryKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      if (e.shiftKey) {
        port?.findPrevious()
      } else {
        port?.findNext()
      }
    }
  }

  const handleReplaceKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      port?.replaceCurrent()
    }
  }

  return (
    <div
      role="search"
      aria-label="Find and Replace"
      data-testid="find-replace-bar"
      className={cn(
        'absolute top-3 right-4 z-20 flex flex-col gap-1 rounded-[var(--radius-menu,9px)] border border-border bg-background/95 p-1.5 shadow-[var(--menu-shadow,0_12px_32px_rgba(0,0,0,0.11))] backdrop-blur-xs',
        className,
      )}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
        }
      }}
    >
      <div className="flex items-center gap-1">
        <Input
          ref={queryInputRef}
          type="text"
          placeholder="Find"
          autoComplete="off"
          spellCheck={false}
          data-testid="find-query-input"
          value={query}
          onChange={handleQueryChange}
          onKeyDown={handleQueryKeyDown}
          className="h-7 w-48 rounded-[var(--radius-control,7px)] px-2 text-xs"
        />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Previous (Shift+Enter)"
                data-testid="find-prev-button"
                onClick={() => port?.findPrevious()}
              >
                <ChevronUp aria-hidden="true" className="size-3.5" />
              </Button>
            }
          />
          <TooltipContent>Previous (Shift+Enter)</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Next (Enter)"
                data-testid="find-next-button"
                onClick={() => port?.findNext()}
              >
                <ChevronDown aria-hidden="true" className="size-3.5" />
              </Button>
            }
          />
          <TooltipContent>Next (Enter)</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close (Escape)"
                data-testid="find-close-button"
                onClick={onClose}
              >
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            }
          />
          <TooltipContent>Close (Escape)</TooltipContent>
        </Tooltip>
      </div>

      {replaceExpanded && (
        <div className="flex items-center gap-1">
          <Input
            type="text"
            placeholder="Replace"
            autoComplete="off"
            spellCheck={false}
            data-testid="replace-input"
            value={replacement}
            onChange={handleReplacementChange}
            onKeyDown={handleReplaceKeyDown}
            className="h-7 w-48 rounded-[var(--radius-control,7px)] px-2 text-xs"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="replace-button"
            onClick={() => port?.replaceCurrent()}
            className="h-7 px-2 text-[10px]"
          >
            Replace
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="replace-all-button"
            onClick={() => port?.replaceAll()}
            className="h-7 px-2 text-[10px]"
          >
            Replace All
          </Button>
        </div>
      )}
    </div>
  )
}
