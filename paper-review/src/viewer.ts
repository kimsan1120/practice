// The legacy build is the same viewer for browsers that are not the very latest, such as Safari on an older macOS.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { EventBus, PDFLinkService, PDFViewer, type PDFPageView } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import 'pdfjs-dist/legacy/web/pdf_viewer.css'
import { isHeadingText } from '../shared/text.ts'
import type { Anchor, Heading, Mark, PageRects, PrintedLine, Rect } from '../shared/types.ts'
import { group, PaperText, type Fragment, type Selected } from './paperText.ts'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const PAGE_MARGIN = 56
const MAX_SCALE = 1.8 // at 100%
const ZOOM_PAUSE = 250 // milliseconds without zooming before pages are drawn sharply again
const CLICK_REACH = 12 // pixels between a click and the text it is meant for

export const openPdf = (url: string): Promise<pdfjs.PDFDocumentProxy> =>
  pdfjs.getDocument({
    url,
    cMapUrl: '/pdfjs/cmaps/',
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    wasmUrl: '/pdfjs/wasm/',
    iccUrl: '/pdfjs/iccs/',
  }).promise

export interface Highlight {
  id: string
  /** Null marks a place only: where a sentence stood that has changed since. */
  mark: Mark | null
  areas: PageRects[]
  state: 'normal' | 'active' | 'draft' | 'replaced'
}

/** What the pane shows: a page, and how far down it the top edge is, as a fraction of its height. */
export interface Position {
  page: number
  top: number
}

interface Events {
  /** The user finished dragging over text, or cleared the selection (null). */
  onSelect(selected: Selected | null): void
  /** The user clicked, without dragging, on a highlight, a section title or other text. */
  onHighlight(id: string): void
  onHeading(file: string): void
  onText(line: PrintedLine): void
  /** Pages moved or changed size, so anything placed next to them must be placed again. */
  onLayout(): void
}

/** The PDF pane: pdf.js for the pages, plus highlights, text selection and clickable section titles on top. */
export class PaperViewer {
  private readonly abort = new AbortController()
  private readonly viewer: PDFViewer
  private readonly resizer: ResizeObserver
  private document: pdfjs.PDFDocumentProxy | null = null
  private paperText: PaperText | null = null
  private highlights: Highlight[] = []
  private readonly headings: Heading[]
  private readonly events: Events
  private readonly container: HTMLDivElement
  private dragging = false

  constructor(
    container: HTMLDivElement,
    headings: Heading[],
    private zoom: number,
    events: Events,
    start?: Position | null,
  ) {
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

    eventBus.on('pagesinit', () => {
      this.fit()
      container.scrollLeft = (container.scrollWidth - container.clientWidth) / 2
      const page = start && this.view(Math.min(start.page, this.viewer.pagesCount))?.div
      if (page) container.scrollTop = page.offsetTop + start.top * page.clientHeight
    })
    eventBus.on('pagesloaded', () => events.onLayout())
    // Drawing a page starts by clearing it, highlights included.
    eventBus.on('pagerender', ({ pageNumber }: { pageNumber: number }) => this.draw(pageNumber))
    eventBus.on('pagerendered', ({ pageNumber }: { pageNumber: number }) => this.draw(pageNumber))
    eventBus.on('textlayerrendered', ({ pageNumber }: { pageNumber: number }) => this.linkHeadings(pageNumber))

    this.resizer = new ResizeObserver(() => this.rescale())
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
    container.addEventListener('click', (event) => void this.click(event), { signal })
  }

  async load(url: string): Promise<void> {
    const document = await openPdf(url)
    if (this.abort.signal.aborted) return void document.loadingTask.destroy()
    this.document = document
    this.paperText = new PaperText(document)
    this.viewer.setDocument(document)
  }

  destroy() {
    this.abort.abort()
    this.resizer.disconnect()
    this.viewer.setDocument(null as never)
    void this.document?.loadingTask.destroy()
  }

  /** Available once the PDF is loaded. */
  get text(): PaperText {
    return this.paperText!
  }

  position(): Position | null {
    const top = this.container.scrollTop
    for (let page = this.viewer.pagesCount; page >= 1; page--) {
      const { offsetTop, clientHeight } = this.view(page)!.div
      if (offsetTop <= top || page === 1) return { page, top: (top - offsetTop) / clientHeight }
    }
    return null
  }

  setHighlights(highlights: Highlight[]) {
    this.highlights = highlights
    for (let page = 1; page <= this.viewer.pagesCount; page++) this.draw(page)
  }

  scrollTo({ areas }: Anchor) {
    const box = this.place(areas[0].page, areas[0].rects[0])
    if (!box) return
    const { clientWidth, clientHeight, scrollLeft } = this.container
    const visible = box.left >= scrollLeft && box.left + box.width <= scrollLeft + clientWidth
    const left = visible ? scrollLeft : box.left + Math.min(box.width, clientWidth) / 2 - clientWidth / 2
    this.container.scrollTo({ top: box.top - clientHeight / 3, left, behavior: 'smooth' })
  }

  private async click(event: MouseEvent) {
    const target = event.target as HTMLElement
    const page = Number(target.closest<HTMLElement>('.page')?.dataset.pageNumber)
    const view = page && this.view(page)
    if (!view || getSelection()?.isCollapsed === false) return
    const id = this.highlightAt(view, page, event)
    if (id) return this.events.onHighlight(id)
    const file = target.closest<HTMLElement>('[data-heading]')?.dataset.heading
    if (file) return this.events.onHeading(file)
    const line = this.textNear(view, page, event)
    if (line && !(await this.text.isLineNumber(page, { text: line.text, rect: line.rects[0] }))) this.events.onText(line)
  }

  /** The highlight under the pointer; the shortest one where several overlap. */
  private highlightAt(view: PDFPageView, page: number, { clientX, clientY }: MouseEvent): string | undefined {
    const [x, y] = this.toPoints(view, new DOMRect(clientX, clientY))
    const length = ({ areas }: Highlight) => areas.flatMap(({ rects }) => rects).reduce((sum, rect) => sum + rect[2], 0)
    return this.highlights
      .filter(({ areas }) =>
        areas.some(
          (area) =>
            area.page === page &&
            area.rects.some(([left, top, width, height]) => x >= left && x <= left + width && y >= top && y <= top + height),
        ),
      )
      .sort((a, b) => length(a) - length(b))[0]?.id
  }

  private textNear(view: PDFPageView, page: number, { clientX, clientY }: MouseEvent): PrintedLine | null {
    const nodes = view.textLayer ? textNodes(view.textLayer.div).filter((node) => node.data.trim()) : []
    let nearest: { distance: number; node: Text; box: DOMRect } | null = null
    for (const node of nodes) {
      const box = node.parentElement!.getBoundingClientRect()
      const dx = Math.max(box.left - clientX, clientX - box.right, 0)
      const dy = Math.max(box.top - clientY, clientY - box.bottom, 0)
      const distance = Math.hypot(dx, dy)
      if (distance <= CLICK_REACH && (!nearest || distance < nearest.distance)) nearest = { distance, node, box }
    }
    return nearest && { page, text: nearest.node.data, rects: [this.toPoints(view, nearest.box)] }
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

  /** The size of the paper: 1 fills the width of the pane. */
  setZoom(zoom: number) {
    this.zoom = zoom
    this.rescale()
  }

  private rescale() {
    const scale = this.targetScale()
    if (!scale || scale === this.viewer.currentScale) return this.events.onLayout()
    // What is in the middle of the pane stays there.
    const { container } = this
    const middle = container.scrollTop + container.clientHeight / 2
    const pages = Array.from({ length: this.viewer.pagesCount }, (_, i) => this.view(i + 1)!.div)
    const page = pages.findLast((div) => div.offsetTop <= middle) ?? pages[0]
    const x = (container.scrollLeft + container.clientWidth / 2 - page.offsetLeft) / page.clientWidth
    const y = (middle - page.offsetTop) / page.clientHeight
    this.viewer.updateScale({ drawingDelay: ZOOM_PAUSE, scaleFactor: scale / this.viewer.currentScale })
    container.scrollLeft = page.offsetLeft + x * page.clientWidth - container.clientWidth / 2
    container.scrollTop = page.offsetTop + y * page.clientHeight - container.clientHeight / 2
    this.events.onLayout()
  }

  private fit() {
    const scale = this.targetScale()
    if (!scale) return
    if (scale !== this.viewer.currentScale) this.viewer.currentScale = scale
    this.events.onLayout()
  }

  /** Whole percents, because pdf.js rounds to those when it zooms. */
  private targetScale(): number | null {
    const first = this.view(1)
    if (!first) return null
    const width = Math.min(((this.container.clientWidth - PAGE_MARGIN) / first.width) * first.scale, MAX_SCALE)
    return width > 0 ? Math.max(Math.floor(width * this.zoom * 100), 10) / 100 : null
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
    // The active one is drawn last, so that its outline stays whole where highlights touch.
    const ordered = [...this.highlights].sort((a, b) => Number(a.state === 'active') - Number(b.state === 'active'))
    for (const { mark, areas, state } of ordered) {
      const boxes = areas
        .filter((area) => area.page === page)
        .flatMap((area) => area.rects)
        .map((rect) => {
          const [left, top, width, height] = this.toFractions(view, rect).map((value) => `${value * 100}%`)
          const element = document.createElement('div')
          Object.assign(element.style, { left, top, width, height })
          element.dataset.mark = mark ?? 'none'
          element.dataset.state = state
          return element
        })
      // Outlines go below all the boxes of a highlight, so that together they get a single one.
      if (state === 'active') {
        for (const box of boxes) layer.append(Object.assign(box.cloneNode() as HTMLElement, { className: 'outline' }))
      }
      layer.append(...boxes)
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

    const fragments: Fragment[] = []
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
    return group(await this.text.bodyOf(fragments), offset)
  }
}

function textNodes(root: Node): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  return nodes
}
