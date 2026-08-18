import { describe, it, expect } from 'vitest'
import { countWords } from '@/editor/word-count'

describe('countWords (R8_UIUX_DESIGN §10)', () => {
  it('returns 0 for empty or whitespace-only strings', () => {
    expect(countWords('')).toBe(0)
    expect(countWords('   ')).toBe(0)
    expect(countWords('\n\t\r  \n')).toBe(0)
  })

  it('counts standard Latin words', () => {
    expect(countWords('Hello world')).toBe(2)
    expect(countWords('The quick brown fox jumps over the lazy dog.')).toBe(9)
  })

  it('treats words with apostrophes and hyphens as single words', () => {
    expect(countWords("It's a state-of-the-art editor.")).toBe(4)
    expect(countWords("don't break well-known terms")).toBe(4)
  })

  it('counts CJK ideographic characters individually', () => {
    expect(countWords('你好世界')).toBe(4)
    expect(countWords('中文测试文档')).toBe(6)
  })

  it('correctly counts mixed Latin, numbers, and CJK text', () => {
    expect(countWords('Alizarin 编辑器 v1 发布')).toBe(7) // Alizarin (1) + 编 (1) + 辑 (1) + 器 (1) + v1 (1) + 发 (1) + 布 (1) = 7
    expect(countWords('Word count: 123 个')).toBe(4) // Word (1) + count (1) + 123 (1) + 个 (1) = 4
  })
})
