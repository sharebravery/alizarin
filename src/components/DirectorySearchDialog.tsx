import { Search } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useText } from '@/lib/locale'
import { platform } from '@/platform'
import type { SearchMode, SearchPage, SearchRow } from '@/platform/directory-search'

interface SearchInput {
  value: string
}

interface Scan {
  input: SearchInput
  mode: SearchMode
  scopeRevision: number
  page: SearchPage | null
  displayedPage: SearchPage | null
}

interface Props {
  mode: SearchMode
  returnFocus: HTMLElement | null
  nextSequence: () => number
  onDismiss: () => void
  onSelect: (generation: string, id: string) => void
}

export function DirectorySearchDialog({ mode, returnFocus, nextSequence, onDismiss, onSelect }: Props) {
  const text = useText()
  const inputRef = useRef<HTMLInputElement>(null)
  const selectedRef = useRef(false)
  const composingRef = useRef(false)
  const [composing, setComposing] = useState(false)
  const [input, setInput] = useState<SearchInput>({ value: '' })
  const [scan, setScan] = useState<Scan | null>(null)
  const [scopeRevision, setScopeRevision] = useState(0)
  const sameScope = scan?.mode === mode && scan.scopeRevision === scopeRevision ? scan : null
  const current = !composing && sameScope?.input === input ? sameScope : null
  const page = current?.page ?? null
  const rows = sameScope?.displayedPage?.rows ?? []
  const title = text(mode === 'files' ? 'Quick Open' : 'Search in Folder')
  const placeholder = text(mode === 'files' ? 'Search by name or path' : 'Search Markdown text')
  const hasQuery = input.value.trim().length > 0
  let status = ''
  if (composing) {
    status = ''
  } else if (current === null) {
    status = text('Searching…')
  } else if (!page) {
    status = text('The folder changed or could not be searched.')
  } else if (hasQuery && page.limited) {
    const count = page.rows.length
    const shown = text(count === 1 ? 'Showing {count} result. {hint}' : 'Showing {count} results. {hint}')
    const hint = text(mode === 'files'
      ? 'Search results may be incomplete. Try a smaller folder or a more specific name or path.'
      : 'Search results may be incomplete. Try a smaller folder or use Find in the document.')
    status = shown.replace('{count}', String(count)).replace('{hint}', hint)
  } else if (page.rows.length === 0) {
    status = text(hasQuery ? 'No results' : mode === 'files' ? 'No recent files in this folder' : 'Enter text to search this folder')
  } else if (hasQuery) {
    const count = page.rows.length
    const countLabel = mode === 'files'
      ? count === 1 ? '{count} file' : '{count} files'
      : count === 1 ? '{count} match' : '{count} matches'
    status = text(countLabel).replace('{count}', String(count))
  }

  useEffect(() => {
    let active = true
    let unlisten: (() => void) | undefined
    void platform.search.onScopeChanged(() => {
      if (active) setScopeRevision((revision) => revision + 1)
    }).then((cleanup) => {
      if (active) unlisten = cleanup
      else cleanup()
    }).catch(() => {})
    return () => {
      active = false
      unlisten?.()
    }
  }, [])

  const hasCurrentPage = useEffectEvent(() => page !== null)
  useEffect(() => {
    if (composing || hasCurrentPage()) return
    let active = true
    function finish(page: SearchPage | null) {
      if (!active) return
      setScan((previous) => ({
        input,
        mode,
        scopeRevision,
        page,
        displayedPage: page ?? (
          previous?.mode === mode && previous.scopeRevision === scopeRevision
            ? previous.displayedPage
            : null
        ),
      }))
    }
    function search() {
      if (!active || composingRef.current) return
      void platform.search.query(nextSequence(), mode, input.value).then(finish, () => finish(null))
    }
    const timer = input.value ? window.setTimeout(search, 90) : undefined
    if (timer === undefined) search()
    return () => {
      active = false
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [composing, input, mode, nextSequence, scopeRevision])

  function changeInput(value: string) {
    setInput((previous) => previous.value === value ? previous : { value })
  }

  function select(id: string) {
    if (!page || selectedRef.current || composingRef.current) return
    selectedRef.current = true
    onSelect(page.generation, id)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onDismiss() }}>
      <DialogContent
        data-testid="directory-search"
        initialFocus={inputRef}
        finalFocus={() => selectedRef.current ? false : returnFocus?.isConnected ? returnFocus : true}
        overlayClassName="bg-[var(--scrim)]"
        className="top-[min(16vh,104px)] flex h-[min(19rem,76vh)] w-[min(530px,calc(100vw-48px))] translate-y-0 flex-col overflow-hidden rounded-[var(--radius-dialog)] border border-border shadow-[var(--dialog-shadow)]"
      >
        <div className="flex items-start justify-between gap-2 px-4 pt-3 pb-2">
          <div className="min-w-0">
            <DialogTitle className="text-[13px] leading-5">{title}</DialogTitle>
            <DialogDescription className="truncate text-[11px]">{sameScope?.displayedPage?.scopeName ?? text('Current folder')}</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="sm" className="min-w-10 text-muted-foreground" aria-label={text('Close (Escape)')} onClick={onDismiss}>Esc</Button>
        </div>
        <Combobox.Root<SearchRow>
          inline
          open
          filter={null}
          autoHighlight
          items={rows}
          value={null}
          inputValue={input.value}
          itemToStringLabel={(row) => row.name}
          onInputValueChange={(value, details) => {
            if (details.reason === 'input-change') changeInput(value)
          }}
          onValueChange={(row) => { if (row) select(row.id) }}
        >
          <div className="relative mx-4 mb-2 shrink-0">
            <Search aria-hidden="true" className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
            <Combobox.Input
              ref={inputRef}
              aria-label={placeholder}
              placeholder={placeholder}
              data-testid="directory-search-input"
              render={<Input className="pl-8 text-sm" />}
              maxLength={160}
              onCompositionStart={() => {
                composingRef.current = true
                setComposing(true)
              }}
              onCompositionEnd={(event) => {
                composingRef.current = false
                changeInput(event.currentTarget.value)
                setComposing(false)
              }}
              onKeyDown={(event) => {
                if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
                  if (event.key === 'Escape' || event.key === 'Enter') event.stopPropagation()
                  return
                }
                if (event.key === 'Enter' && !page) {
                  event.preventDefault()
                  event.stopPropagation()
                  return
                }
                if (event.key === 'Enter' && !event.currentTarget.getAttribute('aria-activedescendant') && rows[0]) {
                  event.preventDefault()
                  select(rows[0].id)
                }
              }}
            />
          </div>
          <Combobox.List
            aria-label={title}
            aria-busy={current === null}
            className={`min-h-0 overflow-y-auto overscroll-contain px-2 [scrollbar-gutter:stable] ${rows.length ? 'flex-1 pb-2' : ''}`}
          >
            {(row: SearchRow) => (
              <Combobox.Item
                key={row.id}
                value={row}
                disabled={!page}
                data-testid="directory-search-result"
                className="grid min-h-8 min-w-0 cursor-default gap-0.5 rounded-[var(--radius-control)] px-2 py-1.5 text-xs text-foreground outline-none data-disabled:opacity-55 data-highlighted:bg-accent data-disabled:data-highlighted:bg-transparent"
              >
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 truncate font-medium">{row.name}</span>
                  {row.parent && <span className="min-w-0 truncate text-[11px] text-muted-foreground">{row.parent}</span>}
                  {row.match && <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">{row.match.line}:{row.match.column}</span>}
                </span>
                {row.match && <span className="truncate text-[11px] text-muted-foreground">{row.match.preview}</span>}
              </Combobox.Item>
            )}
          </Combobox.List>
          <Combobox.Status
            className={`min-h-9 px-4 pb-2 text-[11px] text-muted-foreground ${rows.length ? 'shrink-0' : 'grid flex-1 place-content-center text-center'}`}
            data-testid="directory-search-status"
          >
            {status}
          </Combobox.Status>
        </Combobox.Root>
      </DialogContent>
    </Dialog>
  )
}
