import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { COMPILE_ROOT, CompileError, readTar, run, SCRIPT, TIMEOUT_SECONDS, timeoutError, writeTar, type Latex } from './latex.ts'

// What LaTeX may do. Everything else is refused, above all the network and the files of the person using this Mac.
const PROFILE = `
(version 1)
(deny default)
(import "system.sb")
(allow process-fork)
(allow process-info* signal (target same-sandbox))
(allow file-read-metadata)
(allow file-read* file-map-executable process-exec
  (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/System/Library")
  (subpath "/Library/Perl") (subpath "/private/var/select")
  (regex #"^(/usr/local|/opt/homebrew)/(bin|lib|share|opt|Cellar)(/|$)") ; Ghostscript, which EPS figures need
  (subpath (param "TEX"))
  (subpath (param "DIR")))
(allow file-read* (subpath "/Library/Fonts"))
(allow mach-lookup (global-name "com.apple.fonts") (global-name "com.apple.FontObjectsServer")) ; XeTeX
(allow file-write* (subpath (param "DIR")))
`

/**
 * LaTeX from a TeX Live on this Mac; `bin` is the folder with its programs. The project is untrusted here as well, so it runs
 * in the sandbox of macOS, on a copy of the sources, and hands back its results like the container does.
 */
export const macLatex = (bin: string): Latex => ({
  async prepare() {
    if (!fs.existsSync(path.join(bin, 'latexmk'))) {
      throw new CompileError('LaTeX를 찾을 수 없습니다. PaperReview.command를 다시 실행하면 새로 내려받습니다.')
    }
  },

  async run(sourceDir, mainFile, engine) {
    // The sandbox compares real paths, and the one macOS gives for temporary files is a link.
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'paper-review-')))
    const inside = (name: string) => path.join(dir, name)
    const root = inside('work')
    for (const folder of [root, inside('out'), inside('tmp')]) fs.mkdirSync(folder)
    let stopped = false
    try {
      const args = [
        '-p', PROFILE, '-D', `TEX=${path.resolve(fs.realpathSync(bin), '../..')}`, '-D', `DIR=${dir}`,
        // The limit on processor time also ends LaTeX if this program is closed meanwhile.
        '/bin/sh', '-c', `ulimit -t ${TIMEOUT_SECONDS}\n${SCRIPT}`, 'compile', mainFile, engine, inside('out'),
      ]
      const { stdout, stderr, code } = await run('/usr/bin/sandbox-exec', args, {
        cwd: root,
        env: {
          PATH: [bin, '/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin'].join(':'),
          HOME: inside('tmp'),
          TMPDIR: inside('tmp'),
          TEXMFVAR: inside('tmp/texmf-var'),
          TEXMFCACHE: inside('tmp/texmf-var'),
          COPYFILE_DISABLE: '1', // no extra entries for file attributes in the tar stream
        },
        input: writeTar(sourceDir),
        detached: true, // a group of its own, so that everything LaTeX has started is stopped with it
        seconds: TIMEOUT_SECONDS,
        stop: (pid) => {
          stopped = true
          process.kill(-pid, 'SIGKILL')
        },
      })
      if (stopped || code === 124) throw timeoutError(`시간 ${TIMEOUT_SECONDS}초`)
      if (code !== 0) throw new CompileError(`LaTeX를 실행하지 못했습니다.\n${stderr.trim()}`)
      const output = await readTar(stdout)
      const synctex = output.get('synctex.gz')
      if (synctex) output.set('synctex.gz', moveRoot(synctex, root))
      return output
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  },
})

/** SyncTeX names every source file with its full path, which was a different one in every temporary folder. */
function moveRoot(synctex: Buffer, root: string): Buffer {
  const text = gunzipSync(synctex).toString('latin1')
  const from = Buffer.from(root).toString('latin1')
  return gzipSync(Buffer.from(text.replace(/^(Input:\d+:)(.*)$/gm, (line, tag, file) =>
    file.startsWith(`${from}/`) ? tag + COMPILE_ROOT + file.slice(from.length) : line), 'latin1'))
}
