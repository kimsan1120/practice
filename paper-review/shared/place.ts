import { contextOf, findAgain } from './sentences.ts'
import { indexSource } from './tex.ts'
import { condense } from './text.ts'
import type { Source } from './types.ts'

const CLUE = 12 // characters that have to agree to recognize a place

/** A part of a TEX file, as offsets into its text. */
export type Range = [start: number, end: number]

/**
 * The exact place of printed text in a TEX file, when it is known to be on the given lines. What is printed can differ from
 * what is written, as with citations and formulas; then its beginning and end are looked for, and if need be it is the lines.
 */
export function findPrinted(tex: string, printed: string, { lineStart, lineEnd }: Source): Range {
  const { text, offsets, lines } = indexSource(tex)
  const wanted = condense(printed)
  // Closing punctuation belongs to the sentence.
  const range = (from: number, to: number): Range => {
    const end = offsets[to - 1] + 1
    return [offsets[from], end + /^[.,;:!?'")]*/.exec(tex.slice(end, end + 5))![0].length]
  }

  let nearest = -1
  const distance = (at: number) => Math.abs(lines[at] - lineStart)
  for (let at = wanted ? text.indexOf(wanted) : -1; at >= 0; at = text.indexOf(wanted, at + 1)) {
    if (nearest < 0 || distance(at) < distance(nearest)) nearest = at
  }
  if (nearest >= 0) return range(nearest, nearest + wanted.length)

  const first = lines.findIndex((line) => line >= lineStart)
  const last = lines.findLastIndex((line) => line <= lineEnd) + 1
  if (first >= 0 && last > first) {
    const there = text.slice(first, last)
    for (let i = 0; i + CLUE <= wanted.length; i++) {
      const start = there.indexOf(wanted.slice(i, i + CLUE))
      if (start < 0) continue
      for (let end = wanted.length; end - CLUE >= i; end--) {
        const at = there.indexOf(wanted.slice(end - CLUE, end), start)
        if (at >= 0) return range(first + start, first + at + CLUE)
      }
    }
  }
  return wholeLines(tex, lineStart, lineEnd)
}

function wholeLines(tex: string, lineStart: number, lineEnd: number): Range {
  const rows = tex.split('\n')
  const before = (line: number) => rows.slice(0, line).reduce((sum, row) => sum + row.length + 1, 0)
  const start = before(Math.min(lineStart, rows.length) - 1)
  return [start, Math.min(before(lineEnd) - 1, tex.length)]
}

/** Where a part of a TEX file is after the file has been edited. An empty range if it was taken out, null if it is lost. */
export function follow(before: string, after: string, [start, end]: Range): Range | null {
  if (before === after) return [start, end]
  const old = indexSource(before)
  const now = indexSource(after)
  const count = (offset: number) => {
    const at = old.offsets.findIndex((from) => from >= offset)
    return at < 0 ? old.offsets.length : at
  }
  const [from, to] = [count(start), count(end)]
  const found = findAgain(now.text, [old.text.slice(from, to)], contextOf(old.text, from, to))
  if (!found) return null
  const place = now.offsets[found[0]] ?? after.length
  return found[0] === found[1] ? [place, place] : [place, now.offsets[found[1] - 1] + 1]
}
