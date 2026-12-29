import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { EventBus, PDFLinkService, PDFViewer, type PDFPageView } from 'pdfjs-dist/web/pdf_viewer.mjs'
import 'pdfjs-dist/web/pdf_viewer.css'
import { isHeadingText } from '../shared/text.ts'
import type { Anchor, Heading, Mark, PageRects, PrintedLine, Rect } from '../shared/types.ts'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const PAGE_MARGIN = 56
const MAX_SCALE = 1.8

export interface Selected {
  page: number
  /** Position of the first selected character in the page's reading order. */
  offset: number
  lines: PrintedLine[]
}

export interface Highlight {
  id: string
  mark: Mark | null
  areas: PageRects[]
  state: 'normal' | 'active' | 'draft' | 'replaced'
}

/** A piece of selected text inside one text-layer element. */
interface Fragment {
  page: number
  text: string
  rect: Rect
}

interface Events {
  /** The user finished dragging over text, or cleared the selection (null). */
  onSelect(selected: Selected | null): void
  onHeading(file: string): void
  /** Pages moved or changed size, so anything placed next to them must be placed again. */
  onLayout(): void
}

/** The PDF pane: pdf.js for the pages, plus highlights, text selection and clickable section titles on top. */
export class PaperViewer {
  private readonly abort = new AbortController()
  private readonly viewer: PDFViewer
  private readonly resizer: ResizeObserver
  private document: pdfjs.PDFDocumentProxy | null = null
  private highlights: Highlight[] = []
  private readonly headings: Heading[]
  private readonly events: Events
  private readonly container: HTMLDivElement
  private dragging = false

  constructor(container: HTMLDivElement, headings: Heading[], events: Events) {
    this.container = container
    this.headings = headings
    this.events = events
    const { signal } = this.abort
    const eventBus = new EventBus()
    const linkService = new PDFLinkService({ eventBus })
    this.viewer = new PDFViewer({
      container,
      eventBus,
      linkService,
      annotationMode: pdfjs.AnnotationMode.DISABLE, // links would get in the way of dragging over citations
      enableAutoLinking: false,
      removePageBorders: true,
      supportsPinchToZoom: false,
      abortSignal: signal,
    } as ConstructorParameters<typeof PDFViewer>[0])
    linkService.setViewer(this.viewer)

    eventBus.on('pagesinit', () => this.fit())
    eventBus.on('pagesloaded', () => events.onLayout())
    eventBus.on('pagerendered', ({ pageNumber }: { pageNumber: number }) => this.draw(pageNumber))
    eventBus.on('textlayerrendered', ({ pageNumber }: { pageNumber: number }) => this.linkHeadings(pageNumber))

    this.resizer = new ResizeObserver(() => this.fit())
    this.resizer.observe(container)

    container.addEventListener('pointerdown', () => (this.dragging = true), { signal })
    document.addEventListener(
      'pointerup',
      () => {
        if (!this.dragging) return
        this.dragging = false
        // The browser updates the selection after this event when a click clears it.
        setTimeout(() => void this.readSelection().then(events.onSelect))
      },
      { signal },
    )
    container.addEventListener(
      'click',
      (event) => {
        const file = (event.target as HTMLElement).closest<HTMLElement>('[data-heading]')?.dataset.heading
        if (file && getSelection()?.isCollapsed !== false) events.onHeading(file)
      },
      { signal },
    )
  }

  async load(url: string): Promise<void> {
    const document = await pdfjs.getDocument({
      url,
      cMapUrl: '/pdfjs/cmaps/',
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
      iccUrl: '/pdfjs/iccs/',
    }).promise
    if (this.abort.signal.aborted) return void document.loadingTask.destroy()
    this.document = document
    this.viewer.setDocument(document)
  }

  destroy() {
    this.abort.abort()
    this.resizer.disconnect()
    this.viewer.setDocument(null as never)
    void this.document?.loadingTask.destroy()
  }

  setHighlights(highlights: Highlight[]) {
    this.highlights = highlights
    for (let page = 1; page <= this.viewer.pagesCount; page++) this.draw(page)
  }

  scrollTo({ areas }: Anchor) {
    const box = this.place(areas[0].page, areas[0].rects[0])
    if (box) this.container.scrollTo({ top: box.top - this.container.clientHeight / 3, behavior: 'smooth' })
  }

  /** Where a page area currently is, in the container's scroll coordinates. */
  place(page: number, rect: Rect): { left: number; top: number; width: number; height: number } | null {
    const view = this.view(page)
    if (!view) return null
    const [left, top, width, height] = this.toFractions(view, rect)
    const { offsetLeft, offsetTop, clientWidth, clientHeight } = view.div
    return {
      left: offsetLeft + left * clientWidth,
      top: offsetTop + top * clientHeight,
      width: width * clientWidth,
      height: height * clientHeight,
    }
  }

  private view(page: number): PDFPageView | undefined {
    return this.viewer.getPageView(page - 1)
  }

  private fit() {
    const first = this.view(1)
    if (!first) return
    const available = this.container.clientWidth - PAGE_MARGIN
    const scale = Math.min((available / first.width) * first.scale, MAX_SCALE)
    if (scale > 0 && Math.abs(scale - this.viewer.currentScale) > 0.001) this.viewer.currentScale = scale
    this.events.onLayout()
  }

  /** Page coordinates (points from the top-left corner) → fractions of the page as shown. */
  private toFractions(view: PDFPageView, [x, y, width, height]: Rect): Rect {
    const { viewport } = view
    const [x0, , , y1] = viewport.viewBox
    const [ax, ay] = viewport.convertToViewportPoint(x0 + x, y1 - y)
    const [bx, by] = viewport.convertToViewportPoint(x0 + x + width, y1 - y - height)
    return [
      Math.min(ax, bx) / viewport.width,
      Math.min(ay, by) / viewport.height,
      Math.abs(bx - ax) / viewport.width,
      Math.abs(by - ay) / viewport.height,
    ]
  }

  private toPoints(view: PDFPageView, box: DOMRect): Rect {
    const page = view.div.getBoundingClientRect()
    const { viewport } = view
    const [x0, , , y1] = viewport.viewBox
    const point = (x: number, y: number) =>
      viewport.convertToPdfPoint(
        ((x - page.left) / page.width) * viewport.width,
        ((y - page.top) / page.height) * viewport.height,
      )
    const [ax, ay] = point(box.left, box.top)
    const [bx, by] = point(box.right, box.bottom)
    return [Math.min(ax, bx) - x0, y1 - Math.max(ay, by), Math.abs(bx - ax), Math.abs(by - ay)]
  }

  private draw(page: number) {
    const view = this.view(page)
    if (!view) return
    view.div.querySelector(':scope > .highlights')?.remove()
    const layer = document.createElement('div')
    layer.className = 'highlights'
    for (const { mark, areas, state } of this.highlights) {
      for (const rect of areas.filter((area) => area.page === page).flatMap((area) => area.rects)) {
        const [left, top, width, height] = this.toFractions(view, rect).map((value) => `${value * 100}%`)
        const element = document.createElement('div')
        Object.assign(element.style, { left, top, width, height })
        element.dataset.mark = mark ?? 'none'
        element.dataset.state = state
        layer.append(element)
      }
    }
    if (layer.childElementCount) view.div.append(layer)
  }

  private linkHeadings(page: number) {
    const view = this.view(page)
    const headings = this.headings.filter((heading) => heading.page === page)
    if (!view?.textLayer || !headings.length) return
    const elements = textNodes(view.textLayer.div).map((node) => {
      const element = node.parentElement!
      const [x, y, width, height] = this.toPoints(view, element.getBoundingClientRect())
      return { element, x: x + width / 2, y: y + height / 2 }
    })
    for (const { file, title, rect } of headings) {
      const inside = elements
        .filter(({ x, y }) => x >= rect[0] && x <= rect[0] + rect[2] && y >= rect[1] - 3 && y <= rect[1] + rect[3] + 3)
        .map(({ element }) => element)
      if (!isHeadingText(title, inside.map((element) => element.textContent).join(''))) continue
      for (const element of inside) element.dataset.heading = file
    }
  }

  private async readSelection(): Promise<Selected | null> {
    const selection = getSelection()
    if (!selection || selection.isCollapsed || !this.container.contains(selection.anchorNode)) return null
    const range = selection.getRangeAt(0)

    let fragments: Fragment[] = []
    let offset = 0
    for (let page = 1; page <= this.viewer.pagesCount; page++) {
      const view = this.view(page)
      const layer = view?.textLayer?.div
      if (!layer || !range.intersectsNode(layer)) continue
      let position = 0
      for (const node of textNodes(layer)) {
        const from = node === range.startContainer ? range.startOffset : 0
        const to = node === range.endContainer ? range.endOffset : node.length
        if (range.intersectsNode(node) && from < to) {
          const text = pdfjs.normalizeUnicode(node.data.slice(from, to))
          const part = document.createRange()
          part.setStart(node, from)
          part.setEnd(node, to)
          if (!fragments.length) offset = position + from
          fragments.push({ page, text, rect: this.toPoints(view, part.getBoundingClientRect()) })
        }
        position += node.length
      }
    }
    const pages = new Set(fragments.map((fragment) => fragment.page))
    if (pages.size > 1) fragments = await this.withoutRunningText(fragments, [...pages])
    return group(fragments, offset)
  }

  /** A sentence that continues on the next page is selected together with the footer and header in between. */
  private async withoutRunningText(fragments: Fragment[], pages: number[]): Promise<Fragment[]> {
    const running = new Map<number, number[]>()
    for (const page of pages) {
      const own = await this.printedLines(page)
      const nearby = [page - 2, page - 1, page + 1, page + 2].filter((n) => n >= 1 && n <= this.viewer.pagesCount)
      const others = new Set((await Promise.all(nearby.map((n) => this.printedLines(n)))).flatMap((l) => [...l.keys()]))
      // The same words at the same height on a nearby page, page numbers aside, are not part of the text.
      running.set(page, [...own].filter(([key]) => others.has(key)).map(([, y]) => y))
    }
    return fragments.filter(({ page, rect }) => !running.get(page)!.some((y) => y >= rect[1] && y <= rect[1] + rect[3]))
  }

  private async printedLines(pageNumber: number): Promise<Map<string, number>> {
    const page = await this.document!.getPage(pageNumber)
    const { items } = await page.getTextContent()
    const rows = new Map<number, string>()
    for (const item of items) {
      if (!('str' in item) || !item.str.trim()) continue
      const y = Math.round(page.view[3] - item.transform[5])
      rows.set(y, (rows.get(y) ?? '') + item.str)
    }
    return new Map([...rows].map(([y, text]) => [`${y}|${text.replace(/\s+/g, '').replace(/\d+/g, '#')}`, y]))
  }
}

function textNodes(root: Node): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  return nodes
}

/** Gathers fragments into printed lines, with one rectangle for each unbroken stretch of a line. */
function group(fragments: Fragment[], offset: number): Selected | null {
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
