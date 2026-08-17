import { describe, expect, it } from 'vitest'
import { isSafeModeHandoff } from '../src/editor/safety-gate'

describe('isSafeModeHandoff', () => {
  it('accepts identical markdown', () => {
    expect(isSafeModeHandoff('hello world', 'hello world')).toBe(true)
    expect(isSafeModeHandoff('# Title\n\nBody', '# Title\n\nBody')).toBe(true)
    expect(isSafeModeHandoff('', '')).toBe(true)
  })

  it('accepts CRLF to LF normalization', () => {
    expect(isSafeModeHandoff('hello\r\nworld\r\n', 'hello\nworld\n')).toBe(true)
    expect(isSafeModeHandoff('# Title\r\n\r\nParagraph\r\n', '# Title\n\nParagraph\n')).toBe(true)
  })

  it('accepts presence or absence of exactly one final LF', () => {
    // WYSIWYG has trailing LF, Source does not
    expect(isSafeModeHandoff('# Title', '# Title\n')).toBe(true)
    expect(isSafeModeHandoff('', '\n')).toBe(true)
    expect(isSafeModeHandoff('line1\nline2', 'line1\nline2\n')).toBe(true)
    expect(isSafeModeHandoff('line1\r\nline2', 'line1\nline2\n')).toBe(true)

    // Source has trailing LF, WYSIWYG does not
    expect(isSafeModeHandoff('# Title\n', '# Title')).toBe(true)
    expect(isSafeModeHandoff('\n', '')).toBe(true)
    expect(isSafeModeHandoff('line1\nline2\n', 'line1\nline2')).toBe(true)
    expect(isSafeModeHandoff('line1\r\nline2\r\n', 'line1\nline2')).toBe(true)
  })

  it('rejects multiple trailing newlines differences', () => {
    // Difference is 2 newlines (dropping an empty line)
    expect(isSafeModeHandoff('# Title\n\n', '# Title\n')).toBe(false)
    expect(isSafeModeHandoff('# Title\n\n\n', '# Title\n')).toBe(false)
    expect(isSafeModeHandoff('# Title', '# Title\n\n')).toBe(false)
  })

  it('rejects whitespace differences', () => {
    expect(isSafeModeHandoff('hello   ', 'hello')).toBe(false)
    expect(isSafeModeHandoff('hello\tworld', 'hello world')).toBe(false)
    expect(isSafeModeHandoff('  # Indented', '# Indented')).toBe(false)
  })

  it('rejects markdown syntax normalization differences', () => {
    // Bullet marker change
    expect(isSafeModeHandoff('* item', '- item\n')).toBe(false)
    expect(isSafeModeHandoff('+ item', '- item\n')).toBe(false)

    // Emphasis delimiter change
    expect(isSafeModeHandoff('__bold__', '**bold**\n')).toBe(false)
    expect(isSafeModeHandoff('_italic_', '*italic*\n')).toBe(false)

    // Table formatting change
    expect(isSafeModeHandoff('| a | b |', '| a   | b   |\n| --- | --- |\n')).toBe(false)

    // Reference link inlining
    expect(
      isSafeModeHandoff(
        '[link][1]\n\n[1]: https://example.com',
        '[link](https://example.com)\n',
      ),
    ).toBe(false)

    // Raw HTML differences
    expect(isSafeModeHandoff('<div class="test">content</div>', '<div class="test">content</div>\n')).toBe(true)
    expect(isSafeModeHandoff('<div  class="test">content</div>', '<div class="test">content</div>\n')).toBe(false)
  })
})
