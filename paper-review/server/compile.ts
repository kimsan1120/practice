import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { extract, pack } from 'tar-stream'
import { stripComments } from './tex.ts'

export const TEX_IMAGE = process.env.TEX_IMAGE ?? 'texlive/texlive:latest'
/** Where the project sits inside the container; SyncTeX reports source paths below it. */
export const COMPILE_ROOT = '/work'
const TIMEOUT_SECONDS = 240
const MAX_OUTPUT_BYTES = 400 * 1024 * 1024

export class CompileError extends Error {}

type Engine = 'pdf' | 'pdfxe' | 'pdflua'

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

/** Downloads TeX Live the first time it is needed. `onDownload` is called when that starts, as it takes minutes. */
export async function prepareImage(onDownload: () => void): Promise<void> {
  const inspected = await run(['image', 'inspect', '--format', 'ok', TEX_IMAGE])
  if (inspected.code === 0) return
  if (!/No such image/i.test(inspected.stderr)) throw dockerError(inspected.stderr)
  onDownload()
  const pulled = await run(['pull', '--quiet', TEX_IMAGE])
  if (pulled.code !== 0) throw new CompileError(`LaTeX 환경을 내려받지 못했습니다.\n${pulled.stderr.trim()}`)
}

const dockerError = (stderr: string) =>
  new CompileError(`Docker를 실행할 수 없습니다. Docker가 켜져 있는지 확인해 주세요.\n${stderr.trim()}`)

/** Compiles a project folder. Retries with XeLaTeX when the chosen engine turns out not to support the document. */
export async function compile(sourceDir: string, mainFile: string, engine: Engine): Promise<CompileOutput> {
  let output = await runLatex(sourceDir, mainFile, engine)
  const log = () => output.get('log')?.toString('latin1') ?? ''
  if (engine === 'pdf' && /requires either XeTeX or\s+LuaTeX|cannot-use-pdftex/.test(log())) {
    output = await runLatex(sourceDir, mainFile, 'pdfxe')
  }
  const pdf = output.get('pdf')
  const synctex = output.get('synctex.gz')
  if (!pdf?.length || !synctex) throw new CompileError(summarizeLog(log()))
  return { pdf, synctex }
}

// The project is untrusted: TeX can run programs and read files. The container has no network, no privileges and no
// access to files on this computer. It gets a copy of the sources as a tar stream on stdin, works in memory, and its
// only way out is the tar stream on stdout.
const SCRIPT = `
tar -xf - --no-same-owner
cd "$(dirname "$1")"
name="$(basename "$1")"
base="\${name%.*}"
[ "$PWD" != ${COMPILE_ROOT} ] && [ -f ${COMPILE_ROOT}/latexmkrc ] && rc="-r ${COMPILE_ROOT}/latexmkrc"
timeout -k 5 ${TIMEOUT_SECONDS} latexmk $rc -f "-$2" -outdir=. -auxdir=. -synctex=1 \
  -interaction=nonstopmode -file-line-error "./$name" >/dev/null 2>&1
status=$?
for ext in pdf synctex.gz log; do
  [ -f "$base.$ext" ] && cp "$base.$ext" "/out/paper.$ext"
done
tar -cf - -C /out .
[ "$status" -lt 124 ] || exit 124
`

async function runLatex(sourceDir: string, mainFile: string, engine: Engine): Promise<Map<string, Buffer>> {
  const name = `paper-review-${randomUUID()}`
  const args = [
    'run', '--rm', '--interactive', '--name', name, '--pull', 'never',
    '--network', 'none',
    '--read-only',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    '--user', '65534:65534',
    '--pids-limit', '256',
    '--memory', '3g',
    '--cpus', '2',
    '--tmpfs', `${COMPILE_ROOT}:size=1g,mode=1777`,
    '--tmpfs', '/out:size=512m,mode=1777',
    '--tmpfs', '/tmp:size=512m,mode=1777,exec', // biber unpacks itself here and runs
    '--env', 'HOME=/tmp',
    '--env', 'TEXMFVAR=/tmp/texmf-var',
    '--env', 'TEXMFCACHE=/tmp/texmf-var',
    '--workdir', COMPILE_ROOT,
    '--entrypoint', '/bin/sh',
    TEX_IMAGE, '-c', SCRIPT, 'compile', mainFile, engine,
  ]
  const { stdout, stderr, code } = await run(args, { name, input: writeTar(sourceDir) })
  if (code === 124 || code === 137) {
    throw new CompileError(`컴파일이 제한(시간 ${TIMEOUT_SECONDS}초, 메모리 3GB)을 넘어 중단되었습니다.`)
  }
  if (code !== 0) throw dockerError(stderr)
  return readTar(stdout)
}

/** Runs a docker command. `container` is the one it starts: it gets `input` and is stopped if it does not come back. */
function run(
  args: string[],
  container?: { name: string; input: Readable },
): Promise<{ stdout: Buffer; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    // A container that stops early leaves input unread; its exit code tells what went wrong.
    child.stdin.on('error', () => {})
    if (container) container.input.on('error', () => child.stdin.destroy()).pipe(child.stdin)
    else child.stdin.end()
    const kill = () => {
      if (container) spawn('docker', ['kill', container.name], { stdio: 'ignore', windowsHide: true }).on('error', () => {})
    }
    // The script stops LaTeX itself; this only covers a container that hangs.
    const deadline = container ? setTimeout(kill, (TIMEOUT_SECONDS + 60) * 1000) : undefined
    const chunks: Buffer[] = []
    let size = 0
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_OUTPUT_BYTES) kill()
      else chunks.push(chunk)
    })
    child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-4000)))
    child.on('error', () => {
      clearTimeout(deadline)
      reject(new CompileError('Docker를 찾을 수 없습니다. Docker Desktop(docker.com)을 설치하고 실행한 뒤 다시 시도해 주세요. 이미 설치했다면 PC를 다시 시작해 보세요.'))
    })
    child.on('close', (code) => {
      clearTimeout(deadline)
      if (size > MAX_OUTPUT_BYTES) reject(new CompileError('컴파일 결과물이 너무 큽니다.'))
      else resolve({ stdout: Buffer.concat(chunks), stderr, code })
    })
  })
}

/** The files of a folder as a tar stream, one in memory at a time. */
function writeTar(dir: string): Readable {
  const tar = pack()
  const fill = async () => {
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const file = path.join(entry.parentPath, entry.name)
      const name = path.relative(dir, file).split(path.sep).join('/')
      const content = await fs.promises.readFile(file)
      await new Promise<void>((resolve, reject) => {
        tar.entry({ name }, content, (error) => (error ? reject(error) : resolve()))
      })
    }
    tar.finalize()
  }
  fill().catch((error: Error) => tar.destroy(error))
  return tar as unknown as Readable
}

/** Reads paper.* from the container's tar stream into memory; nothing is unpacked to disk by name. */
async function readTar(tar: Buffer): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>()
  if (!tar.length) return files
  for await (const entry of Readable.from([tar]).pipe(extract())) {
    const chunks: Buffer[] = []
    for await (const chunk of entry) chunks.push(chunk as Buffer)
    const ext = /^\.\/paper\.(pdf|synctex\.gz|log)$/.exec(entry.header.name)?.[1]
    if (ext && entry.header.type === 'file') files.set(ext, Buffer.concat(chunks))
  }
  return files
}

function summarizeLog(log: string): string {
  const errors = log.split('\n').filter((line) => /^(?:! |(?:\.\/)?[^\s:]+\.\w+:\d+: )/.test(line))
  const detail = errors.length ? [...new Set(errors)].slice(0, 6) : log.trim().split('\n').slice(-6)
  return ['PDF를 만들지 못했습니다.', ...detail].join('\n').trim()
}
