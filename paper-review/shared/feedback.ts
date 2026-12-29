import { STRIKE_LABEL, type Feedback, type Labels, type TexFile } from './types.ts'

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

export function markLabel(feedback: Feedback, labels: Labels): string {
  return feedback.mark === 'strike' ? STRIKE_LABEL : labels[feedback.mark]
}

export function exportMarkdown(files: TexFile[], feedbacks: Feedback[], labels: Labels): string {
  const sections = files
    .map((file) => ({ file, items: feedbacksOf(file.path, feedbacks) }))
    .filter(({ items }) => items.length > 0)
    .map(({ file, items }) => {
      const blocks = items.map((f, i) => {
        const head = f.highlightDeleted ? '### 지운 피드백 ###\n\n' : `(${markLabel(f, labels)})\n`
        return `## 피드백 ${i + 1}\n\n${head}${f.text}\n\n~~ ${f.comment.trim()}`.trimEnd()
      })
      return [`# ${displayName(file.path, files)} 피드백`, ...blocks].join('\n\n')
    })
  return sections.length ? sections.join('\n\n---\n\n') + '\n' : ''
}
