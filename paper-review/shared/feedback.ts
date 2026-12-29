import {
  COLORS, DEFAULT_LABELS, STRIKE_LABEL,
  type Color, type Colors, type Feedback, type Labels, type Mark, type Source, type TexFile,
} from './types.ts'

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** File name on its own, or the full path when two files in the project share that name. */
export function displayName(path: string, files: TexFile[]): string {
  const name = basename(path)
  return files.some((f) => f.path !== path && basename(f.path) === name) ? path : name
}

/** Feedback for one TEX file, in the order the sentences appear in the paper. */
export function feedbacksOf(file: string, feedbacks: Feedback[]): Feedback[] {
  return feedbacks
    .filter((f) => f.source.file === file)
    .sort((a, b) => a.anchor.page - b.anchor.page || a.anchor.offset - b.anchor.offset)
}

export const markLabel = (mark: Mark, labels: Labels): string =>
  mark === 'strike' ? STRIKE_LABEL : labels[mark].trim() || DEFAULT_LABELS[mark]

/** Gives a highlight another colour. If a different one already has it, the two trade places. */
export function recolor(colors: Colors, color: Color, value: string): Colors {
  const other = COLORS.find((c) => c !== color && colors[c] === value)
  return { ...colors, ...(other && { [other]: colors[color] }), [color]: value }
}

/** A line of the PDF: its page, and the number printed next to it in the margin if the paper has line numbers. */
export interface PdfLine {
  page: number
  number: string | null
}

export const lineRange = ({ lineStart, lineEnd }: Source) =>
  lineStart === lineEnd ? `${lineStart}행` : `${lineStart}–${lineEnd}행`

/** Papers without printed line numbers get the lines of the TEX file instead, which can be looked up just as well. */
function placeOf({ source }: Feedback, [from, to]: [PdfLine, PdfLine], file: string): string {
  if (from.number === null || to.number === null) {
    const pages = from.page === to.page ? from.page : `${from.page}–${to.page}`
    return `PDF ${pages}쪽 (${file} ${lineRange(source)})`
  }
  if (from.page !== to.page) return `PDF ${from.page}쪽 ${from.number}행–${to.page}쪽 ${to.number}행`
  return `PDF ${from.page}쪽 ${from.number === to.number ? from.number : `${from.number}–${to.number}`}행`
}

/** Every line of a comment becomes a bullet, whether or not it was typed as one. */
const bullets = (comment: string) =>
  comment
    .split('\n')
    .map((line) => line.replace(/^\s*[-*•]\s+/, '').trim())
    .filter(Boolean)
    .map((line) => `- ${line}`)
    .join('\n')

export function exportMarkdown(
  files: TexFile[],
  feedbacks: Feedback[],
  labels: Labels,
  /** First and last line of each feedback in the PDF, by feedback id. */
  pdfLines: Map<string, [PdfLine, PdfLine]>,
): string {
  const sections = files
    .map(({ path }) => ({ name: displayName(path, files), items: feedbacksOf(path, feedbacks) }))
    .filter(({ items }) => items.length > 0)
    .map(({ name, items }) => {
      const blocks = items.map((f, i) => {
        const head = f.highlightDeleted ? '### 지운 피드백 ###\n\n' : `(${markLabel(f.mark, labels)})\n`
        const place = placeOf(f, pdfLines.get(f.id)!, name)
        return `## 피드백 ${i + 1}\n\n${head}${place}: ${f.text}\n\n${bullets(f.comment)}`.trimEnd()
      })
      return [`# ${name} 피드백`, ...blocks].join('\n\n')
    })
  return sections.length ? sections.join('\n\n---\n\n') + '\n' : ''
}
