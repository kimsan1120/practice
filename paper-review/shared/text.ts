/** Lowercase letters and digits only, so that printed text and source text can be compared. */
export const condense = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[\p{M}\p{Script=Greek}]/gu, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')

const NUMBERING = /^\s*(?:\d+|[IVXLC]+|[A-Z])(?:\.\d+)*\.?\s+/

/** Whether a printed line is (part of) the given section title, allowing for numbering, line breaks and macros. */
export function isHeadingText(title: string, printed: string): boolean {
  const body = printed.replace(NUMBERING, '')
  const wanted = condense(title)
  const shown = condense(body)
  if (!wanted || !shown || shown.length > wanted.length * 2 + 12) return false
  if (shown.includes(wanted)) return true
  if (shown.length >= 8 && wanted.includes(shown)) return true
  const titleWords = new Set(title.split(/\s+/).map(condense))
  const words = body.split(/\s+/).map(condense).filter(Boolean)
  return words.filter((word) => titleWords.has(word)).length >= Math.max(1, words.length * 0.6)
}
