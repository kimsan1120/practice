import type { Context } from './types.ts'

const REACH = 600 // characters of context kept on each side
const CLUE = 20 // characters that have to agree to recognize a place
const MIN_AGREEMENT = 12
const MAX_GROWTH = 2 // how many times longer a rewritten passage may be,
const ROOM = 200 // and how many characters on top of that

/** `text` is a whole paper and `start` and `end` a sentence in it. Everything here works on condensed text. */
export const contextOf = (text: string, start: number, end: number): Context => ({
  before: text.slice(Math.max(start - REACH, 0), start),
  after: text.slice(end, end + REACH),
})

/**
 * Finds a sentence in another version of the paper. `wordings` are the ways it may be written, the preferred one first.
 * Returns the place where it stands now, or what has replaced it: an empty range if it was taken out.
 */
export function findAgain(text: string, wordings: string[], context?: Context): [start: number, end: number] | null {
  const longest = Math.max(...wordings.map((wording) => wording.length))
  const place = context ? between(text, context, longest) : null
  for (const wording of wordings.filter(Boolean)) {
    const match = bestMatch(text, wording, context)
    if (!match) continue
    const { range, before, after, only } = match
    if (!place) {
      if (before + after >= MIN_AGREEMENT || (only && wording.length >= CLUE)) return range
      continue
    }
    const inPlace = range[0] >= place[0] && range[1] <= place[1]
    // A copy of the whole paragraph has the same neighbours too, but what is around the old place agrees for longer.
    const surrounded = before >= MIN_AGREEMENT && after >= MIN_AGREEMENT && before + after > agreement(text, place, context!)
    // The same words elsewhere are another sentence, unless nothing at all is left in the old place.
    const moved = place[0] === place[1] && only && wording.length >= CLUE
    if (inPlace || surrounded || moved) return range
  }
  return place
}

/** How many characters right before and right after a place are the same as they were around the sentence. */
const around = (text: string, [start, end]: [number, number], context: Context) => ({
  before: commonEnd(text.slice(Math.max(start - REACH, 0), start), context.before),
  after: commonStart(text.slice(end, end + REACH), context.after),
})

function agreement(text: string, place: [number, number], context: Context): number {
  const { before, after } = around(text, place, context)
  return before + after
}

/** Where the wording stands in the surroundings most like the ones it had, and how many characters of them agree. */
function bestMatch(text: string, wording: string, context: Context = { before: '', after: '' }) {
  let best: { range: [number, number]; before: number; after: number; only: boolean } | null = null
  for (let at = text.indexOf(wording); at >= 0; at = text.indexOf(wording, at + 1)) {
    const end = at + wording.length
    const { before, after } = around(text, [at, end], context)
    if (best) best.only = false
    if (!best || before + after > best.before + best.after) best = { range: [at, end], before, after, only: !best }
  }
  return best
}

/**
 * The text between what used to stand right before and right after a sentence of the given length, as near to it as still
 * recognizable. Null if that is far more than what was there: then the clues have been found in unrelated places.
 */
function between(text: string, { before, after }: Context, length: number): [number, number] | null {
  let start = -1
  let replaced = length
  for (let end = before.length; end >= CLUE && start < 0; end--) {
    const at = onlyPlace(text, before.slice(end - CLUE, end))
    // Past the clue the text may go on as it used to.
    if (at < 0) continue
    const same = commonStart(text.slice(at + CLUE, at + CLUE + REACH), before.slice(end))
    start = at + CLUE + same
    replaced += before.length - end - same
  }
  if (start < 0) return null
  for (let from = 0; from + CLUE <= after.length; from++) {
    const at = text.indexOf(after.slice(from, from + CLUE), start) // the first one, as it used to follow closely
    if (at < 0) continue
    const same = commonEnd(text.slice(start, at), after.slice(0, from))
    const end = at - same
    replaced += from - same
    return end - start <= replaced * MAX_GROWTH + ROOM ? [start, end] : null
  }
  return null
}

function onlyPlace(text: string, clue: string): number {
  const at = text.indexOf(clue)
  return at >= 0 && text.indexOf(clue, at + 1) < 0 ? at : -1
}

function commonStart(a: string, b: string): number {
  let n = 0
  while (n < a.length && n < b.length && a[n] === b[n]) n++
  return n
}

function commonEnd(a: string, b: string): number {
  let n = 0
  while (n < a.length && n < b.length && a.at(-1 - n) === b.at(-1 - n)) n++
  return n
}
