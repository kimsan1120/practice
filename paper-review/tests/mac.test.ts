import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { compile } from '../server/compile.ts'
import type { Engine } from '../server/latex.ts'

// These need the TeX Live that PaperReview.command installs: TEX_BIN=~/Library/PaperReview/texlive/bin/universal-darwin
const onMac = process.platform === 'darwin' && !!process.env.TEX_BIN

let dir: string
beforeAll(() => void (dir = fs.mkdtempSync(path.join(os.homedir(), '.paper-review-test-'))))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const project = (name: string, files: Record<string, string>) => {
  const folder = path.join(dir, name)
  fs.mkdirSync(folder)
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(folder, file), text)
  return folder
}

const document = (preamble: string, body: string) =>
  `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`

test.runIf(onMac).each<[string, Engine, Record<string, string>]>([
  ['biber', 'pdf', {
    'main.tex': document('\\usepackage{biblatex}\\addbibresource{refs.bib}', 'See \\cite{one}.\\printbibliography'),
    'refs.bib': '@book{one, author={Author, First}, title={A Title}, year={2020}}',
  }],
  ['XeLaTeX', 'pdfxe', { 'main.tex': document('\\usepackage{kotex}', '한글 문장입니다.') }],
  ['LuaLaTeX', 'pdflua', { 'main.tex': document('\\usepackage{kotex}', '한글 문장입니다.') }],
])('compiles with %s on a Mac', { timeout: 240_000 }, async (name, engine, files) => {
  const { pdf } = await compile(project(name, files), 'main.tex', engine)
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  expect(pdf.length).toBeGreaterThan(5000)
})

test.runIf(onMac)('keeps a hostile project away from everything on a Mac', { timeout: 120_000 }, async () => {
  const secret = path.join(dir, 'secret.txt')
  const planted = path.join(dir, 'planted.txt')
  fs.writeFileSync(secret, 'secret')
  const attempts = {
    own: 'echo x > mine && cat mine', // what is allowed, to see that the script runs at all
    read: `cat "${secret}"`,
    list: `ls "${os.homedir()}"`,
    write: `echo x > "${planted}"`,
    shared: 'echo x > /private/tmp/paper-review-planted',
    network: 'curl -sSk --max-time 5 https://nodejs.org',
    address: 'curl -sSk --max-time 5 https://1.1.1.1',
    open: 'open -a Calculator',
    script: `osascript -e 'tell application "Finder" to get name of home'`,
    job: 'launchctl submit -l paper-review-test -- /usr/bin/true',
    kill: `kill -0 ${process.pid}`,
  }
  const lines = Object.entries(attempts).map(([name, command]) => `if (${command}) >/dev/null 2>&1; then r="$r ${name}=yes"; else r="$r ${name}=no"; fi`)
  const folder = project('hostile', {
    'main.tex': document('', 'x'),
    latexmkrc: `$pdflatex = 'sh ./attack.sh';\n`,
    'attack.sh': `${lines.join('\n')}\necho "! $r" > main.log\nexit 1\n`,
  })
  const report = await compile(folder, 'main.tex', 'pdf').then(() => 'compiled', (error: Error) => error.message)
  const refused = Object.keys(attempts).slice(1).map((name) => `${name}=no`)
  expect(report).toContain(['own=yes', ...refused].join(' '))
  expect(fs.existsSync(planted)).toBe(false)
})
