import { expect, test } from 'vitest'
import { displayName, exportMarkdown } from '../shared/feedback.ts'
import { DEFAULT_LABELS, type Feedback, type Mark } from '../shared/types.ts'

const files = ['main.tex', 'introduction.tex', 'method.tex'].map((path) => ({ path, printed: true }))

const feedback = (file: string, page: number, offset: number, mark: Mark, text: string, comment: string): Feedback => ({
  id: `${file}-${page}-${offset}`,
  mark, text, comment,
  highlightDeleted: false,
  anchor: { page, offset, areas: [{ page, rects: [[0, 0, 1, 1]] }] },
  source: { file, lineStart: 1, lineEnd: 1 },
})

test('exports the agreed format, in paper order whatever order it was written in', () => {
  const written = [
    { ...feedback('method.tex', 3, 5, 'red', '방법 둘째 문장', '방법 피드백 2'), highlightDeleted: true },
    feedback('introduction.tex', 2, 10, 'blue', '서론 둘째 문장', '서론 피드백 2'),
    feedback('method.tex', 2, 900, 'strike', '방법 첫 문장', '방법 피드백 1'),
    feedback('introduction.tex', 1, 700, 'yellow', '서론 첫 문장', '서론 피드백 1'),
  ]
  expect(exportMarkdown(files, written, DEFAULT_LABELS)).toBe(`# introduction.tex 피드백

## 피드백 1

(내용 수정)
서론 첫 문장

~~ 서론 피드백 1

## 피드백 2

(설명 보완)
서론 둘째 문장

~~ 서론 피드백 2

---

# method.tex 피드백

## 피드백 1

(내용 삭제 요청)
방법 첫 문장

~~ 방법 피드백 1

## 피드백 2

### 지운 피드백 ###

방법 둘째 문장

~~ 방법 피드백 2
`)
})

test('uses the labels chosen for the project', () => {
  const labels = { ...DEFAULT_LABELS, green: '오탈자' }
  expect(exportMarkdown(files, [feedback('main.tex', 1, 0, 'green', '문장', '')], labels)).toContain('(오탈자)\n문장')
})

test('shows the folder only when two files share a name', () => {
  const chapters = ['a/intro.tex', 'b/intro.tex', 'b/method.tex'].map((path) => ({ path, printed: true }))
  expect(chapters.map(({ path }) => displayName(path, chapters))).toEqual(['a/intro.tex', 'b/intro.tex', 'method.tex'])
})
