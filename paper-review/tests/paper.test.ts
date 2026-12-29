import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { expect, test } from 'vitest'
import { COMPILE_ROOT } from '../server/compile.ts'
import { Paper } from '../server/paper.ts'
import { parseSyncTex } from '../server/synctex.ts'
import type { PrintedLine, Rect } from '../shared/types.ts'

// A two-column paper compiled with pdfLaTeX. Rectangles below are where its lines are printed.
const root = path.join(import.meta.dirname, 'fixtures')
const sources = new Map(
  ['main.tex', 'macros.tex', ...['introduction', 'related', 'method', 'results'].map((name) => `sections/${name}.tex`)].map(
    (file) => [file, fs.readFileSync(path.join(root, 'paper', file), 'utf8')],
  ),
)
const synctex = parseSyncTex(gunzipSync(fs.readFileSync(path.join(root, 'paper.synctex.gz'))).toString(), COMPILE_ROOT)
const paper = new Paper(synctex, sources, 'main.tex')
const line = (page: number, rect: Rect, text: string): PrintedLine => ({ page, rects: [rect], text })

test('lists TEX files in paper order and knows which ones print', () => {
  expect(paper.files.filter((f) => f.printed).map((f) => f.path)).toEqual([
    'main.tex', 'sections/introduction.tex', 'sections/related.tex', 'sections/method.tex', 'sections/results.tex',
  ])
  expect(paper.files.find((f) => f.path === 'macros.tex')?.printed).toBe(false)
})

test('puts the main file later when other files print first', () => {
  const text = 'Input:1:/work/main.tex\nInput:2:/work/title.tex\nInput:3:/work/end.tex\n{1\n[2,1:0,0:9,9,0\ng2,1:0,0\ng1,5:0,0\ng3,1:0,0\n]\n}1'
  const files = new Map([['main.tex', ''], ['title.tex', ''], ['end.tex', '']])
  const ordered = new Paper(parseSyncTex(text, '/work'), files, 'main.tex').files.map((f) => f.path)
  expect(ordered).toEqual(['title.tex', 'main.tex', 'end.tex'])
})

test('finds every section title', () => {
  const titles = [...new Set(paper.headings().map((h) => `${path.posix.basename(h.file)}: ${h.title}`))]
  expect(titles).toEqual([
    'introduction.tex: Introduction',
    'introduction.tex: Contributions',
    'related.tex: Related Work and a Rather Long Heading That Needs to Wrap onto a Second Line of the Page',
    'method.tex: Method',
    'method.tex: Training Details',
    'results.tex: Results',
    'main.tex: Conclusion',
  ])
})

test('leaves out figures and tables between the two halves of a sentence', () => {
  const start = line(1, [312, 710, 251, 9], 'mini-batch of size B = 32 and a learning rate that decays')
  const caption = line(2, [62, 123, 225, 7], 'Fig. 1. An illustrative figure whose caption lives in the method file.')
  const cell = line(2, [123, 152, 27, 7], 'Baseline')
  const end = line(2, [49, 221, 122, 9], 'with a cosine schedule.')
  expect(paper.locate([start, caption, cell, end])).toEqual({
    text: 'mini-batch of size B = 32 and a learning rate that decays with a cosine schedule.',
    source: { file: 'sections/method.tex', lineStart: 15, lineEnd: 15 },
    areas: [{ page: 1, rects: start.rects }, { page: 2, rects: end.rects }],
  })
})

test('keeps a caption that was selected on its own', () => {
  const caption = line(2, [62, 123, 225, 7], 'Fig. 1. An illustrative figure whose caption lives in the method file.')
  expect(paper.locate([caption]).source).toEqual({ file: 'sections/method.tex', lineStart: 19, lineEnd: 19 })
})

test('traces the title to where it is written, not to \\maketitle', () => {
  const title = line(1, [68, 55, 475, 21], 'A Study of Feedback on Multi-File Manuscripts')
  expect(paper.locate([title]).source).toEqual({ file: 'main.tex', lineStart: 4, lineEnd: 4 })
})

test('traces the generated bibliography to \\bibliography', () => {
  const reference = line(2, [312, 384, 251, 7], '[1] Donald E. Knuth. Literate programming. The Computer Journal, 27:97–')
  const { file, lineStart } = paper.locate([reference]).source
  expect(sources.get(file)!.split('\n')[lineStart - 1]).toBe('\\bibliography{refs}')
})
