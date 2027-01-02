import type { Heading, LocateResponse, PageRects, PrintedLine, Source, TexFile } from '../shared/types.ts'
import { condense } from '../shared/text.ts'
import { marksUnder, type SyncTex } from './synctex.ts'
import { findInSource, findSections, indexSource, joinLines, stripComments, type SourceIndex } from '../shared/tex.ts'

interface Hit {
  file: string
  line: number
}

const MAX_HEADING_HEIGHT = 60 // points; taller boxes hold a whole column or page

/** A compiled project: links positions in the PDF to its TEX sources. */
export class Paper {
  readonly files: TexFile[]
  private readonly indexes = new Map<string, SourceIndex>()

  constructor(
    private readonly synctex: SyncTex,
    /** Contents of every .tex file in the project, by path. */
    private readonly sources: Map<string, string>,
    private readonly mainFile: string,
  ) {
    this.files = this.orderFiles()
  }

  /**
   * TeX opens files in the order their content appears, except that the main file is always opened first.
   * It is moved to where it first prints something, which matters when the title or abstract is in another file.
   */
  private orderFiles(): TexFile[] {
    const firstSeen = new Map<string, number>()
    let position = 0
    for (const [, page] of [...this.synctex.pages].sort(([a], [b]) => a - b)) {
      for (const mark of page.marks) {
        position++
        const file = this.synctex.inputs.get(mark.file)
        if (file && !firstSeen.has(file)) firstSeen.set(file, position)
      }
    }
    const opened = [...new Set(this.synctex.inputs.values())].filter((f) => this.sources.has(f) && f !== this.mainFile)
    const mainSeen = firstSeen.get(this.mainFile) ?? Infinity
    const before = opened.findIndex((f) => (firstSeen.get(f) ?? -1) > mainSeen)
    opened.splice(before < 0 ? opened.length : before, 0, this.mainFile)
    return opened.map((path) => ({ path, printed: firstSeen.has(path) }))
  }

  /** Printed lines made by a sectioning command. The viewer confirms each against the text on the page. */
  headings(): Heading[] {
    const sections = new Map(this.files.map(({ path }) => [path, findSections(this.sources.get(path)!)]))
    const headings: Heading[] = []
    for (const [page, { lines }] of this.synctex.pages) {
      for (const { rect, file: tag, line, marks } of lines) {
        const file = this.synctex.inputs.get(tag)
        if (!file || rect[3] <= 0 || rect[3] > MAX_HEADING_HEIGHT) continue
        // The paragraph before a section ends on the section's line too, but its spaces were typed earlier.
        const section = sections
          .get(file)
          ?.find(({ lineStart, lineEnd }) =>
            [{ file: tag, line }, ...marks.filter((mark) => mark.reliable)].every(
              (spot) => spot.file === tag && spot.line >= lineStart && spot.line <= lineEnd,
            ),
          )
        if (section?.title) headings.push({ file, title: section.title, page, rect })
      }
    }
    return headings
  }

  /** A TEX file as it was compiled. */
  source(file: string): string | undefined {
    return this.sources.get(file)
  }

  locate(selected: PrintedLine[]): LocateResponse {
    const lines = withoutFloats(selected.map((line) => ({ ...line, hits: this.inverseSearch(line) })))
    // A selection that runs into another file belongs to the file it starts in.
    const file = commonFile(lines.find((line) => line.hits.length)?.hits ?? []) ?? this.mainFile
    const found = lines.flatMap((line) => line.hits).filter((hit) => hit.file === file)
    const numbers = found.length ? found.map((hit) => hit.line) : [1]
    const text = joinLines(
      lines.map((line) => line.text),
      this.files.map(({ path }) => this.sources.get(path)).join('\n'),
    )
    const areas: PageRects[] = []
    for (const { page, rects } of lines) {
      if (areas.at(-1)?.page !== page) areas.push({ page, rects: [] })
      areas.at(-1)!.rects.push(...rects)
    }
    const hint = { file, lineStart: Math.min(...numbers), lineEnd: Math.max(...numbers) }
    return { text, source: this.refine(condense(text), hint), areas }
  }

  private inverseSearch({ page, rects }: PageRects): Hit[] {
    const synced = this.synctex.pages.get(page)
    if (!synced) return []
    return rects.flatMap((rect) =>
      marksUnder(synced, rect).map(({ file, line }) => this.texSource(this.synctex.inputs.get(file), line)),
    )
  }

  /** Text can come from a file that is not one of the project's TEX files, such as the generated bibliography. */
  private texSource(input: string | undefined, line: number): Hit {
    if (input && this.sources.has(input)) return { file: input, line }
    const command = input?.endsWith('.bbl') ? /\\(?:bibliography|printbibliography)\b/ : /\\begin\s*\{document\}/
    for (const { path } of this.files) {
      const at = stripComments(this.sources.get(path)!).split('\n').findIndex((row) => command.test(row))
      if (at >= 0) return { file: path, line: at + 1 }
    }
    return { file: this.mainFile, line: 1 }
  }

  /**
   * SyncTeX reports where text was typeset, which for titles, authors and captions is not where it was written.
   * When the sentence can be found word for word in the source, that position wins.
   */
  private refine(needle: string, hint: Source): Source {
    if (needle.length < 4) return hint
    const nearest = findInSource(this.index(hint.file), needle).sort(
      (a, b) => Math.abs(a.lineStart - hint.lineStart) - Math.abs(b.lineStart - hint.lineStart),
    )[0]
    if (nearest) return { file: hint.file, ...nearest }
    if (needle.length < 20) return hint
    const elsewhere = this.files.flatMap(({ path }) =>
      findInSource(this.index(path), needle).map((range) => ({ file: path, ...range })),
    )
    return elsewhere.length === 1 ? elsewhere[0] : hint
  }

  private index(file: string): SourceIndex {
    let index = this.indexes.get(file)
    if (!index) this.indexes.set(file, (index = indexSource(this.sources.get(file) ?? '')))
    return index
  }
}

function commonFile(hits: Hit[]): string | undefined {
  const counts = new Map<string, number>()
  for (const { file } of hits) counts.set(file, (counts.get(file) ?? 0) + 1)
  return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0]
}

/**
 * A sentence that continues in the next column or page is selected together with the figures and tables placed in
 * between. Those lines give themselves away by coming from outside the source lines the sentence starts and ends on.
 */
function withoutFloats<T extends PrintedLine & { hits: Hit[] }>(lines: T[]): T[] {
  const jumps = lines.some((line, i) => {
    const previous = lines[i - 1]
    return previous && (line.page !== previous.page || line.rects[0][1] < previous.rects[0][1] - 2 * line.rects[0][3])
  })
  const start = lines[0]?.hits ?? []
  const end = lines.at(-1)?.hits ?? []
  const file = commonFile(start)
  if (!jumps || !file || commonFile(end) !== file) return lines
  const numbers = (hits: Hit[]) => hits.filter((hit) => hit.file === file).map((hit) => hit.line)
  const from = Math.min(...numbers(start)) - 1
  const to = Math.max(...numbers(end)) + 1
  if (from > to) return lines
  return lines.filter(
    ({ hits }, i) =>
      i === 0 ||
      i === lines.length - 1 ||
      hits.length === 0 ||
      hits.some((hit) => hit.file === file && hit.line >= from && hit.line <= to),
  )
}
