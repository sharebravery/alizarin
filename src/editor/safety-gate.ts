/**
 * Strict safety comparator for Source -> WYSIWYG mode handoff.
 *
 * R7_SOURCE_MODE_FIND_REPLACE.md §9.2.
 *
 * `isSafeModeHandoff` permits only:
 * 1. Defensive `CRLF -> LF` normalization.
 * 2. Presence/absence of exactly one final LF.
 *
 * No other textual differences are accepted.
 */
export function isSafeModeHandoff(
  sourceMarkdown: string,
  wysiwygMarkdown: string,
): boolean {
  const normSource = sourceMarkdown.replace(/\r\n/g, '\n')
  const normWysiwyg = wysiwygMarkdown.replace(/\r\n/g, '\n')

  if (normSource === normWysiwyg) {
    return true
  }

  // Exactly one final LF difference:
  // Case A: Source has final LF, WYSIWYG does not
  if (normSource.endsWith('\n') && !normWysiwyg.endsWith('\n')) {
    return normSource.slice(0, -1) === normWysiwyg
  }

  // Case B: WYSIWYG has final LF, Source does not
  if (!normSource.endsWith('\n') && normWysiwyg.endsWith('\n')) {
    return normSource === normWysiwyg.slice(0, -1)
  }

  return false
}
