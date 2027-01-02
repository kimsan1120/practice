import path from 'node:path'
import { dockerLatex } from './docker.ts'
import { CompileError, type Engine } from './latex.ts'
import { macLatex } from './mac.ts'
import { stripComments } from '../shared/tex.ts'

/** PaperReview.command brings its own TeX Live and says where it is. Everywhere else LaTeX comes from Docker. */
const latex = process.env.TEX_BIN ? macLatex(process.env.TEX_BIN) : dockerLatex

export const prepareLatex = latex.prepare

/** The document to compile: a complete one, as close to the project root as possible, preferably main.tex. */
export function findMainFile(sources: Map<string, string>): string | null {
  const candidates = [...sources]
    .map(([file, tex]) => ({ file, tex: stripComments(tex) }))
    .filter(({ tex }) => /\\documentclass(?!\s*(?:\[[^\]]*\])?\s*\{(?:subfiles|standalone)\})/.test(tex))
    .filter(({ tex }) => /\\begin\s*\{document\}/.test(tex))
    .map(({ file, tex }) => ({
      file,
      depth: file.split('/').length,
      isMain: path.posix.basename(file).toLowerCase() === 'main.tex',
      size: tex.match(/\\(?:input|include|subfile|section)\b/g)?.length ?? 0,
    }))
    .sort(
      (a, b) =>
        a.depth - b.depth || Number(b.isMain) - Number(a.isMain) || b.size - a.size || a.file.localeCompare(b.file),
    )
  return candidates[0]?.file ?? null
}

/** Overleaf keeps the compiler choice out of its ZIP, so it is inferred from the project. */
export function detectEngine(mainFile: string, sources: Map<string, string>, latexmkrc = ''): Engine {
  const magic = /^%\s*!T[eE]X\s+(?:TS-)?program\s*=\s*(\w+)/m.exec(sources.get(mainFile) ?? '')?.[1].toLowerCase()
  if (magic === 'xelatex') return 'pdfxe'
  if (magic === 'lualatex') return 'pdflua'
  if (magic === 'pdflatex') return 'pdf'
  const mode = /^\s*\$pdf_mode\s*=\s*(\d)/m.exec(latexmkrc)?.[1]
  if (mode === '5') return 'pdfxe'
  if (mode === '4') return 'pdflua'
  const all = [...sources.values()].map(stripComments).join('\n')
  const uses = (names: string) =>
    new RegExp(`\\\\(?:usepackage|RequirePackage)\\s*(?:\\[[^\\]]*\\])?\\s*\\{[^}]*\\b(?:${names})\\b`).test(all)
  if (uses('luacode|luatexja|luatexko')) return 'pdflua'
  if (uses('fontspec|xeCJK|unicode-math|xetexko|mathspec')) return 'pdfxe'
  return 'pdf'
}

export interface CompileOutput {
  pdf: Buffer
  synctex: Buffer
}

/** Compiles a project folder. Retries with XeLaTeX when the chosen engine turns out not to support the document. */
export async function compile(sourceDir: string, mainFile: string, engine: Engine): Promise<CompileOutput> {
  let output = await latex.run(sourceDir, mainFile, engine)
  const log = () => output.get('log')?.toString('latin1') ?? ''
  if (engine === 'pdf' && /requires either XeTeX or\s+LuaTeX|cannot-use-pdftex/.test(log())) {
    output = await latex.run(sourceDir, mainFile, 'pdfxe')
  }
  const pdf = output.get('pdf')
  const synctex = output.get('synctex.gz')
  if (!pdf?.length || !synctex) throw new CompileError(summarizeLog(log()))
  return { pdf, synctex }
}

function summarizeLog(log: string): string {
  const errors = log.split('\n').filter((line) => /^(?:! |(?:\.\/)?[^\s:]+\.\w+:\d+: )/.test(line))
  const detail = errors.length ? [...new Set(errors)].slice(0, 6) : log.trim().split('\n').slice(-6)
  return ['PDF를 만들지 못했습니다.', ...detail].join('\n').trim()
}
