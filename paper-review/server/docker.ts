import { randomUUID } from 'node:crypto'
import {
  COMPILE_ROOT, CompileError, readTar, run, SCRIPT, TIMEOUT_SECONDS, timeoutError, writeTar, type Latex, type Outcome,
} from './latex.ts'

export const TEX_IMAGE = process.env.TEX_IMAGE ?? 'texlive/texlive:latest'

const docker = (args: string[], options?: Parameters<typeof run>[2]): Promise<Outcome> =>
  run('docker', args, options).catch((error) => {
    if (error instanceof CompileError) throw error
    throw new CompileError('Docker를 찾을 수 없습니다. Docker Desktop(docker.com)을 설치하고 실행한 뒤 다시 시도해 주세요. 이미 설치했다면 PC를 다시 시작해 보세요.')
  })

const dockerError = (stderr: string) =>
  new CompileError(`Docker를 실행할 수 없습니다. Docker가 켜져 있는지 확인해 주세요.\n${stderr.trim()}`)

/**
 * LaTeX in a throwaway container. The project is untrusted: TeX can run programs and read files. The container has no
 * network, no privileges and no access to files on this computer. It gets a copy of the sources, works in memory, and its
 * only way out is the tar stream on stdout.
 */
export const dockerLatex: Latex = {
  async prepare(onDownload) {
    const inspected = await docker(['image', 'inspect', '--format', 'ok', TEX_IMAGE])
    if (inspected.code === 0) return
    if (!/No such image/i.test(inspected.stderr)) throw dockerError(inspected.stderr)
    onDownload()
    const pulled = await docker(['pull', '--quiet', TEX_IMAGE])
    if (pulled.code !== 0) throw new CompileError(`LaTeX 환경을 내려받지 못했습니다.\n${pulled.stderr.trim()}`)
  },

  async run(sourceDir, mainFile, engine) {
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
      TEX_IMAGE, '-c', SCRIPT, 'compile', mainFile, engine, '/out', `timeout -k 5 ${TIMEOUT_SECONDS}`,
    ]
    const { stdout, stderr, code } = await docker(args, {
      input: writeTar(sourceDir),
      // The script stops LaTeX itself; this only covers a container that hangs.
      seconds: TIMEOUT_SECONDS + 60,
      stop: () => void docker(['kill', name]).catch(() => {}),
    })
    if (code === 124 || code === 137) throw timeoutError(`시간 ${TIMEOUT_SECONDS}초, 메모리 3GB`)
    if (code !== 0) throw dockerError(stderr)
    return readTar(stdout)
  },
}
