import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PdfLine } from '../shared/feedback.ts'
import { contextOf, findAgain } from '../shared/sentences.ts'
import { condense } from '../shared/text.ts'
import type { Anchor, Context, Feedback, PrintedLine, Rect } from '../shared/types.ts'
import { findRulers, isLineNumber, lineNumberAt, type Ruler, type TextBox } from './lineNumbers.ts'

export interface Selected {
  page: number
  /** Position of the first selected character in the page's reading order. */
  offset: number
  lines: PrintedLine[]
}

/** A piece of text inside one text-layer element. */
export interface Fragment {
  page: number
  text: string
  rect: Rect
}

/** A piece of text as the PDF has it. */
interface Item extends TextBox {
  page: number
  /** Position of its first character in the page's reading order. */
  offset: number
  baseline: number
  font: string
  upright: boolean
}

/** The body of the paper as one condensed text, and where each of its characters is printed. */
interface Stream {
  items: Item[]
  text: string
  /** For each character of `text`, the item it comes from and its position there. */
  places: { index: number; at: number }[]
}

/** Where a sentence was found again. `deleted`: something else follows directly on what stood before it. */
export interface Found {
  selected: Selected
  context: Context
  deleted: boolean
}

const canvas = document.createElement('canvas').getContext('2d')!

/** The text of a PDF without its layout: line numbers, running heads, and finding sentences. */
export class PaperText {
  private readonly items = new Map<number, Promise<Item[]>>()
  private readonly rulers = new Map<number, Promise<Ruler[]>>()
  private wholeText: Promise<Stream> | null = null

  constructor(private readonly document: PDFDocumentProxy) {}

  /** The first and last printed line of an area, with their line numbers if the paper has them. */
  async pdfLines({ areas }: Anchor): Promise<[PdfLine, PdfLine]> {
    const last = areas.at(-1)!
    const line = async (page: number, rect: Rect) => ({ page, number: lineNumberAt(await this.rulersOf(page), rect) })
    return Promise.all([line(areas[0].page, areas[0].rects[0]), line(last.page, last.rects.at(-1)!)])
  }

  isLineNumber = async (page: number, box: TextBox) => isLineNumber(await this.rulersOf(page), box)

  /** Leaves out the line numbers, and between two pages the footer and header, that get selected along with a sentence. */
  async bodyOf(fragments: Fragment[]): Promise<Fragment[]> {
    const pages = [...new Set(fragments.map(({ page }) => page))]
    const rulers = new Map(await Promise.all(pages.map(async (page) => [page, await this.rulersOf(page)] as const)))
    const body = fragments.filter((fragment) => !isLineNumber(rulers.get(fragment.page)!, fragment))
    if (pages.length < 2) return body
    const running = new Map(await Promise.all(pages.map(async (page) => [page, await this.runningRows(page)] as const)))
    return body.filter(({ page, rect }) => ![...running.get(page)!].some((y) => y >= rect[1] && y <= rect[1] + rect[3]))
  }

  async contextOf({ text, anchor }: Feedback): Promise<Context> {
    const stream = await this.stream()
    const needle = condense(text)
    const from = stream.places.findIndex(({ index, at }) => {
      const { page, offset } = stream.items[index]
      return page > anchor.page || (page === anchor.page && offset + at >= anchor.offset)
    })
    if (from < 0 || !needle) return { before: '', after: '' }
    if (stream.text.startsWith(needle, from)) return contextOf(stream.text, from, from + needle.length)
    // A figure can stand in the middle of the sentence.
    const ending = needle.slice(-20)
    const at = stream.text.indexOf(ending, from)
    return contextOf(stream.text, from, at < 0 ? from + needle.length : at + ending.length)
  }

  /** Finds the sentence of a feedback that was written on another version of the paper. */
  async find({ text, context, outdated }: Feedback): Promise<Found | null> {
    const stream = await this.stream()
    const range = findAgain(stream.text, [text, outdated?.now ?? ''].map(condense), context)
    if (!range) return null
    const [start, end] = range
    const deleted = start === end
    // Nothing is left of a deleted sentence, so its place is the text before it.
    const selected = this.select(stream, deleted ? Math.max(start - 20, 0) : start, deleted ? Math.max(start, 1) : end)
    return selected && { selected, context: contextOf(stream.text, start, end), deleted }
  }

  private select({ items, places }: Stream, start: number, end: number): Selected | null {
    const first = places[start]
    const last = places[end - 1]
    if (!first || !last) return null
    const fragments = items.slice(first.index, last.index + 1).map((item, i): Fragment => {
      const index = first.index + i
      const from = index === first.index ? first.at : 0
      let to = item.text.length
      // Closing punctuation belongs to the sentence, but is not part of the condensed text.
      if (index === last.index) to = last.at + 1 + item.text.slice(last.at + 1).match(/^[\p{Pe}\p{Pf}.,;:!?'"]*/u)![0].length
      return { page: item.page, text: item.text.slice(from, to), rect: slice(item, from, to) }
    })
    return group(fragments, items[first.index].offset + first.at)
  }

  private stream(): Promise<Stream> {
    return (this.wholeText ??= this.readAll())
  }

  private async readAll(): Promise<Stream> {
    const stream: Stream = { items: [], text: '', places: [] }
    for (let page = 1; page <= this.document.numPages; page++) {
      const [items, rulers, running] = await Promise.all([this.itemsOf(page), this.rulersOf(page), this.runningRows(page)])
      for (const item of items) {
        const isBody = item.upright && !running.has(Math.round(item.baseline)) && !isLineNumber(rulers, item)
        if (!isBody && item.text.trim()) continue // spaces have no height of their own
        const index = stream.items.push(item) - 1
        for (let at = 0; at < item.text.length; at++) {
          const plain = condense(item.text[at])
          stream.text += plain
          for (let n = 0; n < plain.length; n++) stream.places.push({ index, at })
        }
      }
    }
    return stream
  }

  private rulersOf(page: number): Promise<Ruler[]> {
    let rulers = this.rulers.get(page)
    if (!rulers) this.rulers.set(page, (rulers = this.itemsOf(page).then(findRulers)))
    return rulers
  }

  /** Baselines of the rows that a nearby page has as well, page numbers aside: they are not part of the text. */
  private async runningRows(page: number): Promise<Set<number>> {
    const nearby = [page - 2, page - 1, page + 1, page + 2].filter((n) => n >= 1 && n <= this.document.numPages)
    const [own, ...others] = await Promise.all([page, ...nearby].map((n) => this.rows(n)))
    return new Set([...own].filter(([y, text]) => others.some((rows) => rows.get(y) === text)).map(([y]) => y))
  }

  private async rows(page: number): Promise<Map<number, string>> {
    const rows = new Map<number, string>()
    for (const { text, baseline } of await this.itemsOf(page)) {
      const y = Math.round(baseline)
      if (text.trim()) rows.set(y, (rows.get(y) ?? '') + text.replace(/\s+/g, ''))
    }
    return new Map([...rows].map(([y, text]) => [y, text.replace(/\d+/g, '#')]))
  }

  private itemsOf(page: number): Promise<Item[]> {
    let items = this.items.get(page)
    if (!items) this.items.set(page, (items = this.readItems(page)))
    return items
  }

  private async readItems(pageNumber: number): Promise<Item[]> {
    const page = await this.document.getPage(pageNumber)
    const [x0, , , y1] = page.view
    const { items, styles } = await page.getTextContent()
    let offset = 0
    return items.flatMap((item) => {
      if (!('str' in item) || !item.str) return []
      const [, skew, , , x, y] = item.transform as number[]
      const baseline = y1 - y
      const read: Item = {
        page: pageNumber,
        offset,
        text: item.str,
        rect: [x - x0, baseline - item.height, item.width, item.height],
        baseline,
        font: styles[item.fontName]?.fontFamily ?? 'serif',
        upright: Math.abs(skew) < 0.01 && item.height > 0,
      }
      offset += item.str.length
      return [read]
    })
  }
}

/** The box around some of an item's characters, measured the way the text layer lays them out. */
function slice({ text, rect: [x, , width, height], baseline, font }: Item, from: number, to: number): Rect {
  const size = 30
  canvas.font = `${size}px ${font}`
  const { fontBoundingBoxAscent, fontBoundingBoxDescent } = canvas.measureText(text)
  const [above, below] = [fontBoundingBoxAscent, fontBoundingBoxDescent].map((length) => (length / size) * height)
  const upTo = (n: number) => (canvas.measureText(text.slice(0, n)).width / canvas.measureText(text).width) * width
  return [x + upTo(from), baseline - above, upTo(to) - upTo(from), above + below]
}

/** Gathers fragments into printed lines, with one rectangle for each unbroken stretch of a line. */
export function group(fragments: Fragment[], offset: number): Selected | null {
  const lines: PrintedLine[] = []
  for (const { page, text, rect } of fragments) {
    const line = lines.at(-1)
    if (!text.trim()) {
      if (line) line.text += text
      continue
    }
    const [x, y, width, height] = rect
    const [px, py, pw, ph] = line?.rects.at(-1) ?? rect
    const overlap = Math.min(py + ph, y + height) - Math.max(py, y)
    const gap = x - (px + pw)
    if (!line || line.page !== page || overlap <= 0.3 * Math.min(height, ph) || gap <= -height) {
      lines.push({ page, text, rects: [rect] })
      continue
    }
    line.text += text
    if (gap < 1.5 * height) {
      const top = Math.min(py, y)
      line.rects[line.rects.length - 1] = [px, top, Math.max(px + pw, x + width) - px, Math.max(py + ph, y + height) - top]
    } else {
      line.rects.push(rect)
    }
  }
  return lines.length ? { page: lines[0].page, offset, lines } : null
}
