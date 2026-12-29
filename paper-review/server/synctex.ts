import path from 'node:path'
import type { Rect } from '../shared/types.ts'

const SP_PER_POINT = 65781.76 // TeX scaled points in one PDF point (1/72 inch)
const MIN_SPACE = 1 // points; anything narrower is a font kern inside a word

/** A spot on the page that TeX tagged with the source line being read when it was made. */
export interface Mark {
  file: number
  line: number
  x: number
  y: number
  /** Width of the space that starts at `x`, if known. */
  space: number
  /**
   * True for spaces between words and math, which keep the line they were typed on. Marks inside words are
   * rebuilt by hyphenation, and glue at a line's edges is added by line breaking: both happen when the
   * paragraph ends, so they carry the paragraph's last line instead.
   */
  reliable: boolean
}

export interface Box {
  file: number
  line: number
  rect: Rect
}

/** One typeset line: an hbox stacked directly in a vertical list, with every mark inside it. */
export interface TextLine extends Box {
  marks: Mark[]
}

export interface Page {
  boxes: Box[]
  lines: TextLine[]
  marks: Mark[]
}

export interface SyncTex {
  /** Input tag → path relative to the compile root, in the order TeX opened them. */
  inputs: Map<number, string>
  pages: Map<number, Page>
}

const RECORD = /^([[(gkx$])(\d+),(\d+)(?:,-?\d+)?:(-?\d+),(-?\d+|=)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/

export function parseSyncTex(text: string, root: string): SyncTex {
  const inputs = new Map<number, string>()
  const pages = new Map<number, Page>()
  let unit = 1
  let magnification = 1000
  let offsetX = 0
  let offsetY = 0

  let page: Page | null = null
  let formDepth = 0
  let lastV = 0
  let stack: { box: Box; line: TextLine | null; vertical: boolean; marks: Mark[] }[] = []

  for (const row of text.split('\n')) {
    if (row.startsWith('Input:')) {
      const [, tag, name] = /^Input:(\d+):(.*)$/.exec(row) ?? []
      if (tag) inputs.set(Number(tag), path.posix.relative(root, path.posix.resolve(root, name)).normalize('NFC'))
      continue
    }
    if (!page && !formDepth) {
      const [, key, value] = /^(Unit|Magnification|X Offset|Y Offset):(-?\d+)/.exec(row) ?? []
      if (key === 'Unit') unit = Number(value)
      else if (key === 'Magnification') magnification = Number(value)
      else if (key === 'X Offset') offsetX = Number(value)
      else if (key === 'Y Offset') offsetY = Number(value)
    }

    const kind = row[0]
    // Reusable forms carry their own coordinate system, so what is inside them has no page position.
    if (kind === '<') formDepth++
    else if (kind === '>') formDepth--
    if (formDepth) continue

    if (kind === '{') {
      page = { boxes: [], lines: [], marks: [] }
      pages.set(Number(row.slice(1)), page)
      stack = []
      continue
    }
    if (kind === '}') {
      page = null
      continue
    }
    if (!page) continue

    if (kind === ')' || kind === ']') {
      const closed = stack.pop()
      if (closed && !closed.vertical) {
        const { rect } = closed.box
        for (const mark of closed.marks) {
          if (mark.x < rect[0] + 0.05 || mark.x + mark.space > rect[0] + rect[2] - 0.05) mark.reliable = false
        }
      }
      continue
    }

    const match = RECORD.exec(row)
    if (!match) continue
    const scale = (unit * magnification) / 1000 / SP_PER_POINT
    const v = match[5] === '=' ? lastV : Number(match[5])
    lastV = v
    const x = (Number(match[4]) + offsetX) * scale
    const y = (v + offsetY) * scale
    const file = Number(match[2])
    const line = Number(match[3])
    const parent = stack.at(-1)

    if (kind === '[' || kind === '(') {
      const width = Number(match[6] ?? 0) * scale
      const height = Number(match[7] ?? 0) * scale
      const depth = Number(match[8] ?? 0) * scale
      const box: Box = { file, line, rect: [x, y - height, width, height + depth] }
      page.boxes.push(box)
      let textLine = parent?.line ?? null
      if (kind === '(' && (!parent || parent.vertical)) {
        textLine = { ...box, marks: [] }
        page.lines.push(textLine)
      }
      stack.push({ box, line: textLine, vertical: kind === '[', marks: [] })
      continue
    }

    // Spaces are recorded at their right end; move them back to where the word before them ends.
    const space = kind === 'k' ? Number(match[6] ?? 0) * scale : 0
    const reliable = kind === 'g' || kind === '$' || space >= MIN_SPACE
    const mark: Mark = { file, line, x: x - space, y, space, reliable }
    page.marks.push(mark)
    parent?.marks.push(mark)
    parent?.line?.marks.push(mark)
  }
  return { inputs, pages }
}

const contains = ([x, y, width, height]: Rect, px: number, py: number) =>
  px >= x - 1 && px <= x + width + 1 && py >= y - 1 && py <= y + height + 1

const smallest = <T extends Box>(boxes: T[]): T | undefined =>
  boxes.sort((a, b) => a.rect[2] * a.rect[3] - b.rect[2] * b.rect[3])[0]

/**
 * Inverse search: the source positions behind a piece of printed text.
 * Looks at the typeset line it is on for spaces inside the text, then for the closest space, then at the line itself.
 */
export function marksUnder(page: Page, [x, y, width, height]: Rect): { file: number; line: number }[] {
  const cx = x + width / 2
  const cy = y + height / 2
  const line = smallest(page.lines.filter(({ rect }) => rect[3] > 0 && contains(rect, cx, cy)))
  if (!line) {
    const box = smallest(page.boxes.filter(({ rect }) => contains(rect, cx, cy)))
    return box ? [box] : []
  }
  const marks = line.marks.filter((mark) => mark.reliable)
  const inside = marks.filter((mark) => mark.x > x + 0.5 && mark.x < x + width - 0.5)
  if (inside.length) return inside

  // The space after a word is typed on the word's own line; the one before may still be on the previous line.
  const cost = (mark: Mark) => Math.max(x - mark.x + 2, mark.x - x - width, 0)
  const nearest = marks.sort((a, b) => cost(a) - cost(b))[0]
  return [nearest ?? line]
}
