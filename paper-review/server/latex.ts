import { spawn, type SpawnOptions } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { extract, pack } from 'tar-stream'

/** Where SyncTeX says the project is, wherever it has been compiled. */
export const COMPILE_ROOT = '/work'
export const TIMEOUT_SECONDS = 240
const MAX_OUTPUT_BYTES = 400 * 1024 * 1024

export class CompileError extends Error {}

export type Engine = 'pdf' | 'pdfxe' | 'pdflua'

/** A way to run LaTeX. */
export interface Latex {
  /** Gets everything ready. `onDownload` is called if something large has to be downloaded first. */
  prepare(onDownload: () => void): Promise<void>
  /** Returns what came out, by extension: pdf, synctex.gz and log. Any of them can be missing. */
  run(sourceDir: string, mainFile: string, engine: Engine): Promise<Map<string, Buffer>>
}

/**
 * Takes a project as a tar stream on stdin, compiles it in the current folder, which is empty, and returns paper.* as a tar
 * stream on stdout. Arguments: the main file, the engine, an empty folder for the results, and a command to run latexmk with.
 */
export const SCRIPT = `
tar -xf - --no-same-owner
root="$PWD"
cd "$(dirname "$1")"
name="$(basename "$1")"
base="\${name%.*}"
[ "$PWD" != "$root" ] && [ -f "$root/latexmkrc" ] && rc="$root/latexmkrc"
$4 latexmk \${rc:+-r "$rc"} -f "-$2" -outdir=. -auxdir=. -synctex=1 \
  -interaction=nonstopmode -file-line-error "./$name" >/dev/null 2>&1
status=$?
for ext in pdf synctex.gz log; do
  [ -f "$base.$ext" ] && cp "$base.$ext" "$3/paper.$ext"
done
tar -cf - -C "$3" .
[ "$status" -lt 124 ] || exit 124
`

export const timeoutError = (limits: string) => new CompileError(`컴파일이 제한(${limits})을 넘어 중단되었습니다.`)

export interface Outcome {
  stdout: Buffer
  stderr: string
  code: number | null
}

/** Runs a command to its end, or until `stop` ends it: when it takes longer than `seconds` or puts out too much. */
export function run(
  command: string,
  args: string[],
  { input, stop = () => {}, seconds, ...options }: SpawnOptions & { input?: Readable; stop?: (pid: number) => void; seconds?: number } = {},
): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    // A command that stops early leaves input unread; its exit code tells what went wrong.
    child.stdin.on('error', () => {})
    if (input) input.on('error', () => child.stdin.destroy()).pipe(child.stdin)
    else child.stdin.end()
    const deadline = seconds ? setTimeout(() => stop(child.pid!), seconds * 1000) : undefined
    const chunks: Buffer[] = []
    let size = 0
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_OUTPUT_BYTES) stop(child.pid!)
      else chunks.push(chunk)
    })
    child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-4000)))
    child.on('error', (error) => {
      clearTimeout(deadline)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(deadline)
      if (size > MAX_OUTPUT_BYTES) reject(new CompileError('컴파일 결과물이 너무 큽니다.'))
      else resolve({ stdout: Buffer.concat(chunks), stderr, code })
    })
  })
}

/** The files of a folder as a tar stream, one in memory at a time. */
export function writeTar(dir: string): Readable {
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

/** Reads paper.* from the tar stream into memory; nothing is unpacked to disk by name. */
export async function readTar(tar: Buffer): Promise<Map<string, Buffer>> {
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
