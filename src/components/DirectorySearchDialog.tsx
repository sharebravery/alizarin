import { Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Combobox } from '@/components/ui/combobox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useText } from '@/lib/locale'
import { platform } from '@/platform'
import type { SearchMode, SearchPage, SearchRow } from '@/platform/directory-search'

interface Scan {
  query: string
  scopeRevision: number
  page: SearchPage | null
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
  const [query, setQuery] = useState('')
  const [scan, setScan] = useState<Scan | null>(null)
  const [scopeRevision, setScopeRevision] = useState(0)
  const current = scan?.query === query && scan.scopeRevision === scopeRevision ? scan : null
  const page = current?.page ?? null
  const rows = page?.rows ?? []
  const title = text(mode === 'files' ? 'Quick Open' : 'Search in Folder')
  const placeholder = text(mode === 'files' ? 'Search by name or path' : 'Search Markdown text')
  const hasQuery = query.trim().length > 0
  let status = ''
  if (current === null) {
    status = text('Searching…')
  } else if (!page) {
    status = text('The folder changed or could not be searched.')
  } else if (hasQuery && page.limited) {
    status = text(mode === 'files'
      ? 'Search results may be incomplete. Try a smaller folder or a more specific name or path.'
      : 'Search results may be incomplete. Try a smaller folder or use Find in the document.')
  } else if (rows.length === 0) {
    status = text(hasQuery ? 'No results' : mode === 'files' ? 'No recent files in this folder' : 'Enter text to search this folder')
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

  useEffect(() => {
    const sequence = nextSequence()
    let active = true
    void platform.search.query(sequence, mode, query).then(
      (page) => { if (active) setScan({ query, scopeRevision, page }) },
      () => { if (active) setScan({ query, scopeRevision, page: null }) },
    )
    return () => { active = false }
  }, [mode, nextSequence, query, scopeRevision])

  function select(id: string) {
    if (!page || selectedRef.current) return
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
        className="top-[min(16vh,104px)] flex max-h-[76vh] w-[min(530px,calc(100vw-48px))] translate-y-0 flex-col overflow-hidden rounded-[var(--radius-dialog)] border border-border shadow-[var(--dialog-shadow)]"
      >
        <div className="flex items-start justify-between gap-2 px-4 pt-3 pb-2">
          <div className="min-w-0">
            <DialogTitle className="text-[13px] leading-5">{title}</DialogTitle>
            <DialogDescription className="truncate text-[11px]">{page?.scopeName ?? text('Current folder')}</DialogDescription>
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
          inputValue={query}
          itemToStringLabel={(row) => row.name}
          onInputValueChange={(value, details) => {
            if (details.reason === 'input-change') setQuery(value)
          }}
          onValueChange={(row) => { if (row) select(row.id) }}
        >
          <div className="relative mx-4 mb-2">
            <Search aria-hidden="true" className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground" />
            <Combobox.Input
              ref={inputRef}
              aria-label={placeholder}
              placeholder={placeholder}
              data-testid="directory-search-input"
              render={<Input className="pl-8 text-sm" />}
              maxLength={160}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
              onKeyDown={(event) => {
                if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
                  if (event.key === 'Escape' || event.key === 'Enter') event.stopPropagation()
                  return
                }
                if (event.key === 'Enter' && !event.currentTarget.getAttribute('aria-activedescendant') && rows[0]) {
                  event.preventDefault()
                  select(rows[0].id)
                }
              }}
            />
          </div>
          <Combobox.List aria-label={title} className="min-h-0 overflow-y-auto px-2 pb-2">
            {(row: SearchRow) => (
              <Combobox.Item
                key={row.id}
                value={row}
                data-testid="directory-search-result"
                className="grid min-h-8 min-w-0 cursor-default gap-0.5 rounded-[var(--radius-control)] px-2 py-1.5 text-xs text-foreground outline-none data-highlighted:bg-accent"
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
          <Combobox.Status className="px-4 text-[11px] text-muted-foreground not-empty:pb-3" data-testid="directory-search-status">
            {status}
          </Combobox.Status>
        </Combobox.Root>
      </DialogContent>
    </Dialog>
  )
}
