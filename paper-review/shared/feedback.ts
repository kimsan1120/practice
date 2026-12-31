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

const printedLines = ([from, to]: [PdfLine, PdfLine]): string => {
  if (from.number === null || to.number === null) return `${from.page === to.page ? from.page : `${from.page}–${to.page}`}쪽`
  if (from.page !== to.page) return `${from.page}쪽 ${from.number}행–${to.page}쪽 ${to.number}행`
  return `${from.page}쪽 ${from.number === to.number ? from.number : `${from.number}–${to.number}`}행`
}

/** Every line of a comment becomes a bullet, whether or not it was typed as one. */
const bullets = (comment: string) =>
  comment
    .split('\n')
    .map((line) => line.replace(/^\s*[-*•]\s+/, '').trim())
    .filter(Boolean)
    .map((line) => `  - ${line}`)

const GUIDE = `이 파일의 피드백에 따라 논문 원본을 직접 수정해 주세요.

- 위치는 행 번호만 믿지 말고, Source 파일에서 Selected Text와 앞뒤 문맥을 확인한 뒤 수정합니다.
  Selected Text는 PDF에 인쇄된 문장이므로 TEX 원문과는 명령어나 줄바꿈이 다를 수 있습니다.
- Figure를 바꾸면 TEX의 경로와 참조도 함께 맞춥니다.
- 마치면 다음을 알려 주세요: 수정한 파일 목록, 파일별 변경 내용, 추가하거나 교체한 Figure,
  해결하지 못한 피드백, 수정하지 않은 피드백과 그 이유.`

/** What the reviewer asks for, for whoever edits the paper. Feedback on sentences that have changed since is left out. */
export function exportMarkdown(
  files: TexFile[],
  feedbacks: Feedback[],
  labels: Labels,
  /** First and last line of each feedback in the PDF, by feedback id. */
  pdfLines: Map<string, [PdfLine, PdfLine]>,
  /** Which version of the paper this is about, if that is known. */
  version?: string,
): string {
  const sections = files
    .map(({ path }) => ({ path, items: feedbacksOf(path, feedbacks).filter((f) => !f.outdated) }))
    .filter(({ items }) => items.length > 0)
    .map(({ path, items }) => {
      const blocks = items.map((f, i) =>
        [
          `## Feedback ${i + 1}\n`,
          f.highlightDeleted ? '### 지운 피드백 ###\n' : `- Type: ${markLabel(f.mark, labels)}`,
          `- Source: ${path}`,
          `- Lines: ${lineRange(f.source).replace('행', '')}`,
          `- PDF: ${printedLines(pdfLines.get(f.id)!)}`,
          `- Selected Text:\n  "${f.text}"`,
          ...(f.comment.trim() ? ['- Comment:', ...bullets(f.comment)] : []),
        ].join('\n'),
      )
      return [`# ${displayName(path, files)}`, ...blocks].join('\n\n')
    })
  const head = ['# 논문 피드백', ...(version ? [`논문 버전: ${version}`, '이 review 폴더의 파일은 Paper Review가 관리하므로 수정하지 않습니다.'] : [])]
  if (!sections.length) return [...head, '남은 피드백이 없습니다.'].join('\n\n') + '\n'
  return [[...head, GUIDE].join('\n\n'), ...sections].join('\n\n---\n\n') + '\n'
}
