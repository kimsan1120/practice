import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
  DEFAULT_COLORS, DEFAULT_LABELS, isBusy,
  type BuildSummary, type Feedback, type FolderBuild, type Legend, type Project, type ProjectSummary,
} from '../shared/types.ts'
import { compile, detectEngine, findMainFile, prepareLatex } from './compile.ts'
import { COMPILE_ROOT, CompileError } from './latex.ts'
import { Paper } from './paper.ts'
import { parseSyncTex } from './synctex.ts'
import { extractZip, ZipError } from './zip.ts'

type StoredProject = Project & { mainFile: string }

const MAX_SYNCTEX_BYTES = 512 * 1024 * 1024
const KEPT_BUILDS = 2 // the version being compiled, and the one still on screen meanwhile

/** Projects on disk, one folder each: project.json, source/, paper.pdf and paper.synctex.gz. */
export class Store {
  private readonly compiling = new Set<string>()
  private lastPaper: { id: string; paper: Paper } | null = null

  constructor(private readonly root: string) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 }) // unpublished papers: not for other users of this computer
  }

  private dir = (id: string) => path.join(this.root, id)
  pdfPath = (id: string) => path.join(this.dir(id), 'paper.pdf')

  get(id: string): Project | null {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null
    const file = path.join(this.dir(id), 'project.json')
    if (!fs.existsSync(file)) return null
    const project = JSON.parse(fs.readFileSync(file, 'utf8')) as StoredProject
    project.colors ??= DEFAULT_COLORS // projects from before colours could be changed
    if (isBusy(project.status) && !this.compiling.has(id)) {
      project.status = 'failed'
      project.error = '컴파일 도중 서버가 종료되었습니다. 다시 Compile해 주세요.'
    }
    return project
  }

  private all(): Project[] {
    return fs
      .readdirSync(this.root)
      .map((id) => this.get(id))
      .filter((project) => project !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  list(): ProjectSummary[] {
    return this.all()
      .filter((project) => !project.folder)
      .map(({ id, name, updatedAt, status, feedbacks }) => ({
        id, name, updatedAt, status, feedbackCount: feedbacks.length,
      }))
  }

  /** The compiled versions of a paper folder, latest first. */
  builds(key: string): BuildSummary[] {
    return this.all()
      .filter(({ folder }) => folder?.key === key)
      .map(({ id, status, folder }) => ({ id, status, digest: folder!.digest }))
  }

  deleteBuilds(key: string) {
    for (const { id } of this.builds(key)) this.delete(id)
  }

  /** Earlier versions are not needed once there are newer ones: the paper is in its folder. */
  private prune(key: string, latest: string) {
    let ready = 0
    for (const { id, status } of this.builds(key)) {
      if (status === 'ready' ? ++ready > KEPT_BUILDS : id !== latest && !isBusy(status)) this.delete(id)
    }
  }

  async create(name: string, zip: Buffer, folder?: FolderBuild | null): Promise<Project> {
    const id = randomUUID()
    const sourceDir = path.join(this.dir(id), 'source')
    fs.mkdirSync(sourceDir, { recursive: true, mode: 0o755 })
    try {
      await extractZip(zip, sourceDir)
      const mainFile = findMainFile(readSources(sourceDir))
      if (!mainFile) throw new ZipError('\\documentclass가 있는 TEX 파일을 찾지 못했습니다. 논문 전체가 들어 있는지 확인해 주세요.')
      const project: StoredProject = {
        id, name, mainFile,
        updatedAt: '', status: 'uploaded', error: null, labels: DEFAULT_LABELS, colors: DEFAULT_COLORS,
        files: [], headings: [], feedbacks: [], ...(folder && { folder }),
      }
      this.write(project)
      return project
    } catch (error) {
      fs.rmSync(this.dir(id), { recursive: true, force: true })
      throw error
    }
  }

  /** Removes the project with its sources, PDF and feedback. Returns false while it is being compiled. */
  delete(id: string): boolean {
    if (this.compiling.has(id)) return false
    if (this.lastPaper?.id === id) this.lastPaper = null
    if (this.get(id)) fs.rmSync(this.dir(id), { recursive: true, force: true, maxRetries: 3 })
    return true
  }

  setLegend(id: string, { labels, colors }: Legend) {
    this.update(id, (project) => void Object.assign(project, { labels, colors }))
  }

  saveFeedback(id: string, feedback: Feedback) {
    this.update(id, ({ feedbacks }) => {
      const at = feedbacks.findIndex((f) => f.id === feedback.id)
      feedbacks.splice(at < 0 ? feedbacks.length : at, 1, feedback)
    })
  }

  deleteFeedback(id: string, feedbackId: string) {
    this.update(id, (project) => void (project.feedbacks = project.feedbacks.filter((f) => f.id !== feedbackId)))
  }

  /** Starts compiling in the background; the project's status reports the outcome. */
  compile(id: string): Project {
    const project = this.get(id) as StoredProject
    if (this.compiling.has(id) || project.status === 'ready') return project
    this.compiling.add(id)
    const started = this.update(id, (p) => void Object.assign(p, { status: 'compiling', error: null }))
    this.build(project)
      .then(
        (result) => ({ status: 'ready', ...result }),
        (error) => {
          if (!(error instanceof CompileError)) console.error(error)
          return { status: 'failed', error: error instanceof CompileError ? error.message : '컴파일 중 오류가 발생했습니다.' }
        },
      )
      .then((outcome) => this.update(id, (p) => void Object.assign(p, outcome)))
      .finally(() => {
        this.compiling.delete(id)
        if (project.folder) this.prune(project.folder.key, id)
      })
    return started
  }

  private async build({ id, mainFile }: StoredProject): Promise<Pick<Project, 'files' | 'headings'>> {
    const sourceDir = path.join(this.dir(id), 'source')
    const rc = [path.join(sourceDir, path.dirname(mainFile)), sourceDir]
      .flatMap((dir) => [path.join(dir, 'latexmkrc'), path.join(dir, '.latexmkrc')])
      .find((file) => fs.existsSync(file))
    const engine = detectEngine(mainFile, readSources(sourceDir, /\.(tex|sty|cls)$/i), rc && fs.readFileSync(rc, 'utf8'))
    await prepareLatex(() => this.update(id, (p) => void (p.status = 'downloading')))
    this.update(id, (p) => void (p.status = 'compiling'))
    const { pdf, synctex } = await compile(sourceDir, mainFile, engine)
    fs.writeFileSync(this.pdfPath(id), pdf)
    fs.writeFileSync(path.join(this.dir(id), 'paper.synctex.gz'), synctex)
    const paper = this.paper(id, mainFile)
    return { files: paper.files, headings: paper.headings() }
  }

  /** Parsing SyncTeX takes a moment on long papers, so the paper being reviewed stays in memory. */
  paper(id: string, mainFile = (this.get(id) as StoredProject).mainFile): Paper {
    if (this.lastPaper?.id !== id) {
      const packed = fs.readFileSync(path.join(this.dir(id), 'paper.synctex.gz'))
      const synctex = parseSyncTex(gunzipSync(packed, { maxOutputLength: MAX_SYNCTEX_BYTES }).toString(), COMPILE_ROOT)
      this.lastPaper = { id, paper: new Paper(synctex, readSources(path.join(this.dir(id), 'source')), mainFile) }
    }
    return this.lastPaper.paper
  }

  private update(id: string, change: (project: Project) => void): Project {
    const project = this.get(id)
    if (!project) throw new Error(`Unknown project ${id}`)
    change(project)
    this.write(project)
    return project
  }

  /** Replaces project.json in one step, so a crash cannot leave a half-written file. */
  private write(project: Project) {
    project.updatedAt = new Date().toISOString()
    const file = path.join(this.dir(project.id), 'project.json')
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(project))
    fs.renameSync(`${file}.tmp`, file)
  }
}

function readSources(dir: string, pattern = /\.tex$/i): Map<string, string> {
  const sources = new Map<string, string>()
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !pattern.test(entry.name)) continue
    const file = path.join(entry.parentPath, entry.name)
    sources.set(path.relative(dir, file).split(path.sep).join('/'), fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n'))
  }
  return sources
}
