import type { Rect } from '../shared/types.ts'

/** A piece of text on a page, placed in points from the top-left corner. */
export interface TextBox {
  text: string
  rect: Rect
}

/** A column of line numbers printed in the margin, as in papers under review. */
export interface Ruler {
  left: number
  right: number
  /** Top to bottom. */
  marks: Mark[]
}

interface Mark {
  text: string
  /** The middle of the number. */
  y: number
}

const ALIGNMENT = 1.5 // points
const MIN_NUMBERS = 3

/** Finds columns of evenly increasing numbers that stand outside all other text. */
export function findRulers(boxes: TextBox[]): Ruler[] {
  const printed = boxes.filter(({ text }) => text.trim())
  const numbers = printed.filter(({ text }) => /^\d{1,5}$/.test(text.trim()))
  const rulers: Ruler[] = []
  const taken = new Set<TextBox>()
  // Numbers of different lengths line up on one side only, usually the right.
  for (const edge of [({ rect }: TextBox) => rect[0] + rect[2], ({ rect }: TextBox) => rect[0]]) {
    for (const column of columns(numbers.filter((box) => !taken.has(box)), edge)) {
      const ruler = toRuler(column)
      if (!ruler || !standsApart(ruler, column, printed)) continue
      rulers.push(ruler)
      column.forEach((box) => taken.add(box))
    }
  }
  return rulers
}

export const isLineNumber = (rulers: Ruler[], { text, rect: [x, y, width, height] }: TextBox): boolean =>
  /^\d+$/.test(text.trim()) &&
  rulers.some(
    ({ left, right, marks }) =>
      x + width / 2 >= left - ALIGNMENT &&
      x + width / 2 <= right + ALIGNMENT &&
      marks.some((mark) => mark.text === text.trim() && mark.y >= y - height / 2 && mark.y <= y + height * 1.5),
  )

/** The number of the line at `rect`, read from the nearest ruler. */
export function lineNumberAt(rulers: Ruler[], [x, y, width, height]: Rect): string | null {
  const distance = ({ left, right }: Ruler) => Math.max(left - (x + width), x - right, 0)
  const ruler = rulers.toSorted((a, b) => distance(a) - distance(b))[0]
  if (!ruler) return null
  const { marks } = ruler
  const middle = y + height / 2
  const offset = (mark: Mark) => middle - mark.y
  const nearest = marks.reduce((best, mark) => (Math.abs(offset(mark)) < Math.abs(offset(best)) ? mark : best))
  // Some papers number only every fifth line. The lines between are counted from the nearest number.
  const step = stepOf(marks)
  const spacing = Math.min(...marks.slice(1).map((mark, i) => (mark.y - marks[i].y) / (Number(mark.text) - Number(marks[i].text))))
  const between = step === 1 ? 0 : Math.max(1 - step, Math.min(step - 1, Math.round(offset(nearest) / spacing)))
  const number = Math.max(Number(nearest.text) + between, 0)
  return String(number).padStart(nearest.text.startsWith('0') ? nearest.text.length : 0, '0')
}

const stepOf = (marks: Mark[]) => Number(marks[2].text) - Number(marks[1].text)

function columns(boxes: TextBox[], edge: (box: TextBox) => number): TextBox[][] {
  const groups: TextBox[][] = []
  for (const box of boxes.toSorted((a, b) => edge(a) - edge(b))) {
    const group = groups.at(-1)
    if (group && edge(box) - edge(group[0]) <= ALIGNMENT) group.push(box)
    else groups.push([box])
  }
  return groups
}

function toRuler(column: TextBox[]): Ruler | null {
  if (column.length < MIN_NUMBERS) return null
  const marks = column
    .map(({ text, rect }) => ({ y: rect[1] + rect[3] / 2, text: text.trim() }))
    .sort((a, b) => a.y - b.y)
  const step = stepOf(marks)
  const even = marks.every(({ y, text }, i) => {
    if (i === 0) return true
    const gap = Number(text) - Number(marks[i - 1].text)
    // Where only every fifth line is numbered, the very first one can be as well: 1, 5, 10, ...
    return y - marks[i - 1].y > 2 && (gap === step || (i === 1 && gap > 0 && gap < step))
  })
  if (!even || step < 1) return null
  return {
    left: Math.min(...column.map(({ rect }) => rect[0])),
    right: Math.max(...column.map(({ rect }) => rect[0] + rect[2])),
    marks,
  }
}

/** Table columns and section numbers count up too, but other text on the page shares their place. */
function standsApart({ left, right, marks }: Ruler, column: TextBox[], printed: TextBox[]): boolean {
  const others = printed.filter(
    (box) => !column.includes(box) && box.rect[1] < marks.at(-1)!.y + 2 && box.rect[1] + box.rect[3] > marks[0].y - 2,
  )
  const leftOf = others.filter(({ rect }) => rect[0] + rect[2] <= left).length
  const rightOf = others.filter(({ rect }) => rect[0] >= right).length
  const strays = others.length * 0.02 // a wide table or formula may stick out into the margin
  return others.length - leftOf <= strays || others.length - rightOf <= strays
}
