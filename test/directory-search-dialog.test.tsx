// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectorySearchDialog } from '@/components/DirectorySearchDialog'
import { UiLanguageContext } from '@/lib/locale'
import { platform } from '@/platform'
import type { SearchMode, SearchRow } from '@/platform/directory-search'
import type { UiLanguage } from '@/platform/preferences'

vi.mock('@/platform', () => ({
  platform: { search: { query: vi.fn(), onScopeChanged: vi.fn() } },
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mockedQuery = vi.mocked(platform.search.query)
const mockedOnScopeChanged = vi.mocked(platform.search.onScopeChanged)

describe('DirectorySearchDialog', () => {
  let container: HTMLElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    mockedQuery.mockReset()
    mockedOnScopeChanged.mockResolvedValue(() => {})
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  async function search(mode: SearchMode, language: UiLanguage, limited: boolean, rows: SearchRow[] = []) {
    mockedQuery.mockImplementation(async (_sequence, _mode, query) => ({
      generation: 'generation',
      scopeName: 'Workspace',
      limited: query !== '' && limited,
      rows: query === '' ? [] : rows,
    }))
    const onSelect = vi.fn()
    const nextSequence = vi.fn().mockReturnValueOnce(1).mockReturnValue(2)

    await act(async () => {
      root.render(
        <UiLanguageContext.Provider value={language}>
          <DirectorySearchDialog
            mode={mode}
            returnFocus={null}
            nextSequence={nextSequence}
            onDismiss={vi.fn()}
            onSelect={onSelect}
          />
        </UiLanguageContext.Provider>,
      )
    })

    const input = document.querySelector<HTMLInputElement>('[data-testid="directory-search-input"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'atlas')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const status = document.querySelector('[data-testid="directory-search-status"]')!
    expect(mockedQuery).toHaveBeenCalledWith(2, mode, 'atlas')
    return { onSelect, status }
  }

  it.each([
    ['en', 'Search results may be incomplete. Try a smaller folder or use Find in the document.'],
    ['zh-CN', '搜索结果可能不完整。请缩小目录范围，或打开文档后使用“查找”。'],
  ] as const)('announces a limited scan with no matches in %s', async (language, expected) => {
    const { status } = await search('contents', language, true)

    expect(status.textContent).toBe(expected)
    expect(status.getAttribute('aria-live')).toBe('polite')
  })

  it('keeps found documents selectable when only part of the folder was searched', async () => {
    const { onSelect, status } = await search('files', 'en', true, [
      { id: 'one', name: 'Atlas.md', parent: '', match: null },
    ])

    expect(status.textContent).toBe('Search results may be incomplete. Try a smaller folder or a more specific name or path.')
    const result = document.querySelector<HTMLElement>('[data-testid="directory-search-result"]')!
    expect(result.textContent).toBe('Atlas.md')
    await act(async () => result.click())
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('generation', 'one')
  })

  it('shows No results after a complete scan with no matches', async () => {
    const { status } = await search('contents', 'en', false)

    expect(status.textContent).toBe('No results')
  })
})
