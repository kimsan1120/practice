import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { expect, test } from 'vitest'
import { compile, detectEngine, findMainFile } from '../server/compile.ts'
import { TEX_IMAGE } from '../server/docker.ts'
import { CompileError } from '../server/latex.ts'

const doc = (body = '') => `\\documentclass{article}\n${body}\n\\begin{document}\nx\n\\end{document}`

test('picks the document to compile', () => {
  const sources = new Map([
    ['sections/main.tex', 'text only'],
    ['response.tex', doc()],
    ['main.tex', doc()],
    ['old/main.tex', doc()],
    ['figures/plot.tex', doc().replace('{article}', '[tikz]{standalone}')],
  ])
  expect(findMainFile(sources)).toBe('main.tex')
  sources.delete('main.tex')
  expect(findMainFile(sources)).toBe('response.tex')
  expect(findMainFile(new Map([['a.tex', '% ' + doc().replaceAll('\n', '\n% ')]]))).toBeNull()
})

test('infers the engine', () => {
  const engine = (tex: string, rc?: string) => detectEngine('main.tex', new Map([['main.tex', tex]]), rc)
  expect(engine(doc())).toBe('pdf')
  expect(engine('% !TEX program = lualatex\n' + doc())).toBe('pdflua')
  expect(engine(doc('\\usepackage[no-math]{fontspec}'))).toBe('pdfxe')
  expect(engine(doc('% \\usepackage{fontspec}'))).toBe('pdf')
  expect(engine(doc(), '$pdf_mode = 5;')).toBe('pdfxe')
})

const hasLatex = (() => {
  if (process.env.TEX_BIN) return true
  try {
    execFileSync('docker', ['image', 'inspect', TEX_IMAGE], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

test.skipIf(!hasLatex)('compiles a project', { timeout: 120_000 }, async () => {
  const fixture = path.join(import.meta.dirname, 'fixtures/paper')
  const { pdf, synctex } = await compile(fixture, 'main.tex', 'pdf')
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  expect(synctex.length).toBeGreaterThan(0)
  await expect(compile(fixture, 'sections/method.tex', 'pdf')).rejects.toThrow(CompileError)
})
