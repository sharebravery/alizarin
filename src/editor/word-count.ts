/**
 * Alizarin word count calculation (R8_UIUX_DESIGN.md §10).
 *
 * Counts:
 * 1. Latin and alphanumeric words (including words with apostrophes and hyphens).
 * 2. CJK (Chinese, Japanese, Korean) ideographic characters.
 */
export function countWords(text: string): number {
  const trimmed = text.trim()
  if (!trimmed) {
    return 0
  }
  const latinWords = (trimmed.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g) || []).length
  const cjkChars = (trimmed.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length
  return latinWords + cjkChars
}
