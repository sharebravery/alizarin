// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DirectorySearchDialog } from '@/components/DirectorySearchDialog'
import { UiLanguageContext } from '@/lib/locale'
import { platform } from '@/platform'
import type { SearchMode, SearchPage, SearchRow } from '@/platform/directory-search'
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
    vi.useFakeTimers()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    mockedQuery.mockReset()
    mockedOnScopeChanged.mockResolvedValue(() => {})
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.useRealTimers()
    container.remove()
  })

  async function mount(mode: SearchMode, language: UiLanguage) {
    const onSelect = vi.fn()
    let sequence = 0

    await act(async () => {
      root.render(
        <UiLanguageContext.Provider value={language}>
          <DirectorySearchDialog
            mode={mode}
            returnFocus={null}
            nextSequence={() => ++sequence}
            onDismiss={vi.fn()}
            onSelect={onSelect}
          />
        </UiLanguageContext.Provider>,
      )
    })
    return {
      onSelect,
      input: document.querySelector<HTMLInputElement>('[data-testid="directory-search-input"]')!,
      status: document.querySelector('[data-testid="directory-search-status"]')!,
    }
  }

  async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  async function search(mode: SearchMode, language: UiLanguage, limited: boolean, rows: SearchRow[] = []) {
    mockedQuery.mockImplementation(async (_sequence, _mode, query) => ({
      generation: 'generation',
      scopeName: 'Workspace',
      limited: query !== '' && limited,
      rows: query === '' ? [] : rows,
    }))
    const dialog = await mount(mode, language)
    await type(dialog.input, 'atlas')
    await act(async () => vi.advanceTimersByTimeAsync(100))
    expect(mockedQuery).toHaveBeenCalledWith(2, mode, 'atlas')
    return dialog
  }

  it.each([
    ['en', 'Showing 0 results. Search results may be incomplete. Try a smaller folder or use Find in the document.'],
    ['zh-CN', '已显示 0 条结果。搜索结果可能不完整。请缩小目录范围，或打开文档后使用“查找”。'],
  ] as const)('announces a limited scan with no matches in %s', async (language, expected) => {
    const { status } = await search('contents', language, true)

    expect(status.textContent).toBe(expected)
    expect(status.getAttribute('aria-live')).toBe('polite')
  })

  it('keeps found documents selectable when only part of the folder was searched', async () => {
    const { onSelect, status } = await search('files', 'en', true, [
      { id: 'one', name: 'Atlas.md', parent: '', match: null },
    ])

    expect(status.textContent).toBe('Showing 1 result. Search results may be incomplete. Try a smaller folder or a more specific name or path.')
    const result = document.querySelector<HTMLElement>('[data-testid="directory-search-result"]')!
    expect(result.textContent).toBe('Atlas.md')
    await act(async () => result.click())
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('generation', 'one')
  })

  it.each([
    ['files', 'en', 1, '1 file'],
    ['files', 'en', 2, '2 files'],
    ['files', 'zh-CN', 2, '2 个文件'],
    ['contents', 'en', 1, '1 match'],
    ['contents', 'en', 2, '2 matches'],
    ['contents', 'zh-CN', 2, '2 处匹配'],
  ] as const)('announces completed %s results in %s at count %d', async (mode, language, count, expected) => {
    const rows = Array.from({ length: count }, (_, index) => ({
      id: String(index),
      name: mode === 'files' ? `Atlas-${index}.md` : 'Atlas.md',
      parent: '',
      match: mode === 'contents'
        ? { query: 'atlas', prefix: '', suffix: '', line: index + 1, column: 1, preview: 'atlas' }
        : null,
    }))
    const { status } = await search(mode, language, false, rows)

    expect(status.textContent).toBe(expected)
    expect(status.getAttribute('aria-live')).toBe('polite')
  })

  it('shows No results after a complete scan with no matches', async () => {
    const { status } = await search('contents', 'en', false)

    expect(status.textContent).toBe('No results')
  })

  it('preserves the previous rows but blocks clicks and Enter until the latest result resolves', async () => {
    mockedQuery.mockResolvedValueOnce({
      generation: 'old',
      scopeName: 'Workspace',
      limited: false,
      rows: [{ id: 'old', name: 'Atlas.md', parent: '', match: null }],
    })
    let resolveSearch!: (page: SearchPage) => void
    mockedQuery.mockReturnValueOnce(new Promise((resolve) => { resolveSearch = resolve }))
    const { input, onSelect, status } = await mount('files', 'en')
    const old = document.querySelector<HTMLElement>('[data-testid="directory-search-result"]')!
    expect(status.textContent).toBe('')

    await type(input, 'a')
    await type(input, 'arc')
    expect(status.textContent).toBe('Searching…')
    expect(document.querySelector('[data-testid="directory-search-result"]')).toBe(old)
    expect(old.getAttribute('aria-disabled')).toBe('true')
    expect(document.querySelector('[data-testid="directory-search"]')?.textContent).toContain('Workspace')
    await act(async () => {
      old.click()
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(mockedQuery.mock.calls).toEqual([[1, 'files', ''], [2, 'files', 'arc']])
    expect(onSelect).not.toHaveBeenCalled()

    await act(async () => resolveSearch({
      generation: 'new',
      scopeName: 'Workspace',
      limited: false,
      rows: [{ id: 'new', name: 'Archive.md', parent: '', match: null }],
    }))
    const latest = document.querySelector<HTMLElement>('[data-testid="directory-search-result"]')!
    expect(latest.textContent).toBe('Archive.md')
    expect(status.textContent).toBe('1 file')
    await act(async () => latest.click())
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('new', 'new')
  })

  it('does not search or act on Enter during IME composition', async () => {
    mockedQuery.mockResolvedValue({ generation: 'g', scopeName: 'Workspace', limited: false, rows: [] })
    const { input, onSelect, status } = await mount('contents', 'zh-CN')
    await act(async () => input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
    await type(input, 'zhong')
    await act(async () => vi.advanceTimersByTimeAsync(100))
    expect(mockedQuery).toHaveBeenCalledTimes(1)
    expect(status.textContent).toBe('')

    await type(input, '中文')
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '中文' }))
    })
    await act(async () => vi.advanceTimersByTimeAsync(100))
    expect(mockedQuery.mock.calls).toEqual([[1, 'contents', ''], [2, 'contents', '中文']])
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('removes previous folder names and ignores a delayed result after the scope changes', async () => {
    let changeScope!: () => void
    mockedOnScopeChanged.mockImplementationOnce(async (callback) => {
      changeScope = callback
      return () => {}
    })
    const old = {
      generation: 'old',
      scopeName: 'Original folder',
      limited: false,
      rows: [{ id: 'old', name: 'Original.md', parent: '', match: null }],
    }
    let resolveOld!: (page: SearchPage) => void
    mockedQuery
      .mockResolvedValueOnce(old)
      .mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValueOnce({
        generation: 'new',
        scopeName: 'New folder',
        limited: false,
        rows: [{ id: 'new', name: 'New.md', parent: '', match: null }],
      })
    const { input } = await mount('files', 'en')
    await type(input, 'notes')
    await act(async () => vi.advanceTimersByTimeAsync(100))
    await act(async () => changeScope())
    await act(async () => resolveOld(old))
    const dialog = document.querySelector('[data-testid="directory-search"]')!
    expect(dialog.textContent).not.toContain('Original')
    await act(async () => vi.advanceTimersByTimeAsync(100))
    expect(dialog.textContent).toContain('New folder')
    expect(dialog.textContent).toContain('New.md')
  })
})
