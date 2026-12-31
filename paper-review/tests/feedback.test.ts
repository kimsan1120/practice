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
  const markdown = exportMarkdown(files, written, DEFAULT_LABELS, lines, '3')
  expect(markdown).toMatch(/^# 논문 피드백\n\n논문 버전: 3\n\n/)
  expect(markdown.slice(markdown.indexOf('---') + 5)).toBe(`# introduction.tex

## Feedback 1

- Type: 내용 수정
- Source: introduction.tex
- Lines: 1
- PDF: 1쪽 012–014행
- Selected Text:
  "서론 첫 문장"
- Comment:
  - 서론 피드백 1

## Feedback 2

- Type: 설명 보완
- Source: introduction.tex
- Lines: 1
- PDF: 1쪽 109행–2쪽 110행
- Selected Text:
  "서론 둘째 문장"
- Comment:
  - 근거가 약함
  - 인용 추가

---

# method.tex

## Feedback 1

- Type: 내용 삭제 요청
- Source: method.tex
- Lines: 1
- PDF: 2쪽 131행
- Selected Text:
  "방법 첫 문장"

## Feedback 2

### 지운 피드백 ###

- Source: method.tex
- Lines: 1
- PDF: 3쪽 220–221행
- Selected Text:
  "방법 둘째 문장"
- Comment:
  - 방법 피드백 2
`)
})

test('uses the labels chosen for the project, and TEX lines when the PDF has no line numbers', () => {
  const labels = { ...DEFAULT_LABELS, green: '오탈자' }
  const written = [feedback('main.tex', 1, 0, 'green', '문장', '')]
  expect(exportMarkdown(files, written, labels, new Map([['main.tex-1-0', [at(1, null), at(2, null)]]]))).toContain(
    '- Type: 오탈자\n- Source: main.tex\n- Lines: 1\n- PDF: 1–2쪽\n- Selected Text:\n  "문장"\n',
  )
})

test('leaves out feedback on sentences that have changed since', () => {
  const written = [{ ...feedback('main.tex', 1, 0, 'green', '문장', ''), outdated: { now: '새 문장' } }]
  expect(exportMarkdown(files, written, DEFAULT_LABELS, new Map(), '4')).toBe('# 논문 피드백\n\n논문 버전: 4\n\n이 review 폴더의 파일은 Paper Review가 관리하므로 수정하지 않습니다.\n\n남은 피드백이 없습니다.\n')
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
