import { useText } from '@/lib/locale'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type KeyboardEvent } from 'react'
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
  className,
}: FindReplaceBarProps) {
  const text = useText()
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const queryInputRef = useRef<HTMLInputElement>(null)
  const composingInputRef = useRef<EventTarget | null>(null)
  const prevOpenRef = useRef(open)
  const portRef = useRef(port)
  portRef.current = port
  const subscribeToMatchCount = useCallback((notify: () => void) => {
    if (open && port) return port.onMatchCountChange(notify)
    return () => {}
  }, [open, port])
  const matchCount = useSyncExternalStore(
    subscribeToMatchCount,
    () => open && port ? port.getMatchCount() : 0,
  )
  const matchStatus = query && port
    ? text(matchCount === 1 ? '{count} match' : '{count} matches').replace('{count}', String(matchCount))
    : ''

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
    if (e.key === 'Enter') {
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
    if (e.key === 'Enter') {
      e.preventDefault()
      e.stopPropagation()
      port?.replaceCurrent()
    }
  }

  return (
    <div
      role="search"
      aria-label={text('Find and Replace')}
      data-testid="find-replace-bar"
      className={cn(
        'absolute top-1 right-4 z-20 grid w-max max-w-[calc(100%_-_2rem)] grid-cols-[minmax(0,12rem)_auto_auto] gap-1 rounded-[var(--radius-menu)] border border-border bg-background/95 p-1 shadow-menu backdrop-blur-xs',
        className,
      )}
      onCompositionStart={(event) => { composingInputRef.current = event.target }}
      onCompositionEnd={(event) => {
        if (composingInputRef.current === event.target) composingInputRef.current = null
      }}
      onKeyDownCapture={(event) => {
        if ((event.key === 'Enter' || event.key === 'Escape') &&
          (composingInputRef.current === event.target || event.nativeEvent.isComposing || event.keyCode === 229)) {
          event.stopPropagation()
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="col-span-3 grid grid-cols-subgrid items-center gap-1">
        <Input
          ref={queryInputRef}
          type="text"
          name="find"
          aria-label={text('Find')}
          placeholder={text('Find…')}
          autoComplete="off"
          spellCheck={false}
          data-testid="find-query-input"
          value={query}
          onChange={handleQueryChange}
          onKeyDown={handleQueryKeyDown}
          className="h-7 min-w-0 rounded-sm px-2 text-xs"
        />
        <span role="status" className="whitespace-nowrap px-1 text-xs tabular-nums text-muted-foreground" data-testid="find-match-count">
          {matchStatus}
        </span>
        <div className="flex items-center justify-end gap-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={text('Previous (Shift+Enter)')}
                  data-testid="find-prev-button"
                  onClick={() => port?.findPrevious()}
                >
                  <ChevronUp aria-hidden="true" className="size-3.5" />
                </Button>
              }
            />
            <TooltipContent>{text('Previous (Shift+Enter)')}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={text('Next (Enter)')}
                  data-testid="find-next-button"
                  onClick={() => port?.findNext()}
                >
                  <ChevronDown aria-hidden="true" className="size-3.5" />
                </Button>
              }
            />
            <TooltipContent>{text('Next (Enter)')}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={text('Close (Escape)')}
                  data-testid="find-close-button"
                  onClick={onClose}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </Button>
              }
            />
            <TooltipContent>{text('Close (Escape)')}</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {replaceExpanded && (
        <div className="col-span-3 grid grid-cols-subgrid items-center gap-1">
          <Input
            type="text"
            name="replace"
            aria-label={text('Replace with')}
            placeholder={text('Replace with…')}
            autoComplete="off"
            spellCheck={false}
            data-testid="replace-input"
            value={replacement}
            onChange={handleReplacementChange}
            onKeyDown={handleReplaceKeyDown}
            className="col-span-2 h-7 min-w-0 rounded-sm px-2 text-xs"
          />
          <div className="flex items-center justify-end gap-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="replace-button"
              onClick={() => port?.replaceCurrent()}
              className="h-7 px-2 text-[10px]"
            >
              {text('Replace')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="replace-all-button"
              onClick={() => port?.replaceAll()}
              className="h-7 px-2 text-[10px]"
            >
              {text('Replace All')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
