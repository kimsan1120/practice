import { expect, test } from 'vitest'
import { displayName, exportMarkdown, recolor } from '../shared/feedback.ts'
import { DEFAULT_COLORS, DEFAULT_LABELS, type Feedback, type Mark } from '../shared/types.ts'

const files = ['main.tex', 'introduction.tex', 'method.tex'].map((path) => ({ path, printed: true }))

const feedback = (file: string, page: number, offset: number, mark: Mark, text: string, comment: string): Feedback => ({
  id: `${file}-${page}-${offset}`,
  mark, text, comment,
  highlightDeleted: false,
  anchor: { page, offset, areas: [{ page, rects: [[0, 0, 1, 1]] }] },
  source: { file, lineStart: 1, lineEnd: 1 },
})

const at = (page: number, number: string | null) => ({ page, number })

test('exports the agreed format, in paper order whatever order it was written in', () => {
  const written = [
    { ...feedback('method.tex', 3, 5, 'red', '방법 둘째 문장', '방법 피드백 2'), highlightDeleted: true },
    feedback('introduction.tex', 2, 10, 'blue', '서론 둘째 문장', '근거가 약함\n\n- 인용 추가'),
    feedback('method.tex', 2, 900, 'strike', '방법 첫 문장', ''),
    feedback('introduction.tex', 1, 700, 'yellow', '서론 첫 문장', '서론 피드백 1'),
  ]
  const lines = new Map([
    ['introduction.tex-1-700', [at(1, '012'), at(1, '014')]],
    ['introduction.tex-2-10', [at(1, '109'), at(2, '110')]],
    ['method.tex-2-900', [at(2, '131'), at(2, '131')]],
    ['method.tex-3-5', [at(3, '220'), at(3, '221')]],
  ] as const) as Parameters<typeof exportMarkdown>[3]
  expect(exportMarkdown(files, written, DEFAULT_LABELS, lines)).toBe(`# introduction.tex 피드백

## 피드백 1

(내용 수정)
PDF 1쪽 012–014행: 서론 첫 문장

- 서론 피드백 1

## 피드백 2

(설명 보완)
PDF 1쪽 109행–2쪽 110행: 서론 둘째 문장

- 근거가 약함
- 인용 추가

---

# method.tex 피드백

## 피드백 1

(내용 삭제 요청)
PDF 2쪽 131행: 방법 첫 문장

## 피드백 2

### 지운 피드백 ###

PDF 3쪽 220–221행: 방법 둘째 문장

- 방법 피드백 2
`)
})

test('uses the labels chosen for the project, and TEX lines when the PDF has no line numbers', () => {
  const labels = { ...DEFAULT_LABELS, green: '오탈자' }
  const written = [feedback('main.tex', 1, 0, 'green', '문장', '')]
  expect(exportMarkdown(files, written, labels, new Map([['main.tex-1-0', [at(1, null), at(2, null)]]]))).toContain(
    '(오탈자)\nPDF 1–2쪽 (main.tex 1행): 문장',
  )
})

test('two highlights never end up with the same colour', () => {
  const { yellow, blue } = DEFAULT_COLORS
  expect(recolor(DEFAULT_COLORS, 'yellow', blue)).toEqual({ ...DEFAULT_COLORS, yellow: blue, blue: yellow })
  expect(recolor(DEFAULT_COLORS, 'yellow', '#ffc078')).toEqual({ ...DEFAULT_COLORS, yellow: '#ffc078' })
})

test('shows the folder only when two files share a name', () => {
  const chapters = ['a/intro.tex', 'b/intro.tex', 'b/method.tex'].map((path) => ({ path, printed: true }))
  expect(chapters.map(({ path }) => displayName(path, chapters))).toEqual(['a/intro.tex', 'b/intro.tex', 'method.tex'])
})
