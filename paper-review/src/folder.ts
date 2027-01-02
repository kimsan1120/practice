import { zipSync } from 'fflate'
import { condense } from '../shared/text.ts'
import { mergeReviews, readReview, writeReview, type ReviewFile, type Version } from '../shared/review.ts'
import { isBusy, type Feedback, type Project, type Status } from '../shared/types.ts'
import { parseFeedback } from '../shared/validate.ts'
import { ApiError, compileProject, getProject, listBuilds, locate, pdfUrl, uploadProject } from './api.ts'
import { PaperText } from './paperText.ts'
import { openPdf } from './viewer.ts'

// Not in TypeScript's own definitions, because only Chrome and Edge have them.
declare global {
  interface Window {
    showDirectoryPicker?(options: { id: string; mode: 'readwrite' }): Promise<FileSystemDirectoryHandle>
  }
  interface FileSystemHandle {
    queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>
    requestPermission(options: { mode: 'readwrite' }): Promise<PermissionState>
  }
  interface DataTransferItem {
    getAsFileSystemHandle?(): Promise<FileSystemHandle | null>
  }
}

export const canOpenFolders = 'showDirectoryPicker' in window

const REVIEW_FOLDER = 'review'
const REVIEW_FILE = 'paper-review.json'
export const FEEDBACK_FILE = 'feedback.md'

const MAX_FILES = 5000
const MAX_BYTES = 200 * 1024 * 1024
const POLL_INTERVAL = 1000

/** Files of the system, of sync programs and of Google Docs, and what LaTeX leaves behind when it runs in the folder. */
const IGNORED =
  /^(?:\.(?!latexmkrc$).*|__MACOSX|desktop\.ini|thumbs\.db|icon\r|~\$.*|.*\.(?:gdoc|gsheet|gslides|gdraw|gform|crswap|tmp|aux|log|out|toc|lof|lot|fls|fdb_latexmk|synctex\.gz|blg|bcf|run\.xml|nav|snm|vrb))$/i

export class FolderError extends Error {}

interface SourceFile {
  file: File
  hash: string
}

/** A compiled version of the paper that is not in use yet. */
export interface Build {
  project: Project
  version: Version
}

/** Unsaved changes, kept in the browser until they are in the folder. */
interface Journal {
  base: ReviewFile
  ours: ReviewFile
}

/** A paper folder on this computer. The paper and its review live there; the server only compiles copies. */
export class PaperFolder {
  /** The review as it is in the folder. */
  private saved: ReviewFile | null = null
  private savedText: string | null = null
  private accepted: string | null = null
  private feedbackText: string | null = null
  /** Where the source files were found last. */
  private handles = new Map<string, FileSystemFileHandle>()
  private readonly hashes = new Map<string, { size: number; modified: number; hash: string }>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    readonly key: string,
    private readonly handle: FileSystemDirectoryHandle,
  ) {}

  get name() {
    return this.handle.name
  }

  // ---------- The review ----------

  /** Reads the review from the folder, together with changes that did not get there last time. Null for a new paper. */
  async open(): Promise<{ file: ReviewFile; unsaved: boolean; moved: boolean } | null> {
    this.savedText = await this.read(REVIEW_FILE)
    this.feedbackText = await this.read(FEEDBACK_FILE)
    if (this.savedText === null) return null
    this.saved = readReview(this.savedText)
    if (!this.saved) {
      throw new FolderError(`${REVIEW_FOLDER}/${REVIEW_FILE} 파일을 읽을 수 없습니다. 다른 이름으로 옮기면 새로 시작할 수 있습니다.`)
    }
    const journal = JSON.parse(localStorage.getItem(this.journalKey) ?? 'null') as Journal | null
    if (!journal) return { file: this.saved, unsaved: false, moved: false }
    return {
      file: { ...this.saved, ...mergeReviews(journal.base, journal.ours, this.saved) },
      unsaved: true,
      moved: journal.ours.version.build !== this.saved.version.build,
    }
  }

  private get journalKey() {
    return `paper-review:unsaved:${this.key}`
  }

  /**
   * Says that `file` is the review in the folder, only with places for this computer's own copy of the PDF. Without a
   * real change it is not written: two computers would keep replacing each other's places.
   */
  accept(file: ReviewFile) {
    this.accepted = writeReview(normal(file))
  }

  private isSaved = (text: string) => text === this.savedText || text === this.accepted

  /** Keeps the changes safe right away, because the page can close before they are written to the folder. */
  stage(file: ReviewFile) {
    if (!this.saved || this.isSaved(writeReview(normal(file)))) return
    try {
      localStorage.setItem(this.journalKey, JSON.stringify({ base: this.saved, ours: normal(file) } satisfies Journal))
    } catch {
      // Without room in the browser there is no second copy, but the folder gets the changes all the same.
    }
  }

  /** Writes what is different. Returns false, and writes nothing, if the review has been changed elsewhere. */
  save = (file: ReviewFile, feedbackText?: string) => this.inTurn(() => this.saveNow(file, feedbackText))

  isReviewedElsewhere = () => this.inTurn(async () => (await this.read(REVIEW_FILE)) !== this.savedText)

  /** One at a time, so that a file being saved is not taken for a change made elsewhere. */
  private inTurn<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(action)
    this.queue = result.catch(() => {})
    return result
  }

  private async saveNow(file: ReviewFile, feedbackText?: string): Promise<boolean> {
    if ((await this.read(REVIEW_FILE)) !== this.savedText) return false
    const next = normal(file)
    const text = writeReview(next)
    if (!this.isSaved(text)) {
      await this.write(REVIEW_FILE, text)
      this.savedText = text
      this.saved = next
      this.accepted = null
    }
    localStorage.removeItem(this.journalKey)
    const wanted = feedbackText !== undefined && feedbackText !== this.feedbackText
    // A file without any feedback is of no use until there has been some.
    if (wanted && (this.feedbackText !== null || file.feedbacks.length)) {
      await this.write(FEEDBACK_FILE, feedbackText)
      this.feedbackText = feedbackText
    }
    return true
  }

  private async read(name: string): Promise<string | null> {
    try {
      const folder = await this.handle.getDirectoryHandle(REVIEW_FOLDER)
      return await (await (await folder.getFileHandle(name)).getFile()).text()
    } catch (error) {
      if ((error as DOMException).name === 'NotFoundError') return null
      throw error
    }
  }

  private async write(name: string, text: string) {
    const folder = await this.handle.getDirectoryHandle(REVIEW_FOLDER, { create: true })
    await replace(await folder.getFileHandle(name, { create: true }), text)
  }

  // ---------- The paper ----------

  /** Paths of the source files that are not as they were when `version` was compiled. */
  async changesSince({ sources }: Version): Promise<string[]> {
    const now = await this.scan()
    return [...new Set([...now.keys(), ...Object.keys(sources)])].filter((path) => now.get(path)?.hash !== sources[path]).sort()
  }

  /** Compiles the paper as it is in the folder now. */
  async compile(previous: Version | null, onStatus: (status: Status) => void): Promise<Build> {
    onStatus('compiling')
    const files = await this.scan()
    const sources = Object.fromEntries([...files].map(([path, { hash }]) => [path, hash]))
    const digest = await sha256(new TextEncoder().encode(JSON.stringify(sources)))
    const contents: Record<string, Uint8Array> = {}
    for (const [path, { file }] of files) contents[path] = await bytes(file)
    const zip = new Blob([zipSync(contents, { level: 0 }) as Uint8Array<ArrayBuffer>], { type: 'application/zip' })
    let project = await compileProject((await uploadProject(this.name, zip, { key: this.key, digest })).id)
    while (isBusy(project.status)) {
      onStatus(project.status)
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL))
      project = await getProject(project.id)
    }
    if (project.status !== 'ready') throw new FolderError(project.error ?? '컴파일 중 오류가 발생했습니다.')
    if (previous?.digest === digest) return { project, version: { ...previous, build: project.id } }
    const version = { build: project.id, digest, number: (previous?.number ?? 0) + 1, compiledAt: new Date().toISOString(), sources }
    return { project, version }
  }

  /** The given version if it was compiled on this computer and is still there. */
  async findBuild(version: Version): Promise<Build | null> {
    const ready = (await listBuilds(this.key)).filter(({ status }) => status === 'ready')
    const build = ready.find(({ id }) => id === version.build) ?? ready.find(({ digest }) => digest === version.digest)
    return build ? { project: await getProject(build.id), version: { ...version, build: build.id } } : null
  }

  /** A TEX file as it is in the folder now. Line ends are always plain here, whatever the file uses. */
  readSource = (path: string) => this.inTurn(async () => (await this.readTex(path)).text)

  /** Changes a TEX file from one text to another. Returns false, and writes nothing, if it is not the first one any more. */
  writeSource = (path: string, from: string, to: string) =>
    this.inTurn(async () => {
      const { handle, text, mark, lineEnd } = await this.readTex(path)
      if (text !== from) return false
      await replace(handle, mark + to.replaceAll('\n', lineEnd))
      return true
    })

  private async readTex(path: string) {
    if (!this.handles.has(path)) await this.scan()
    const handle = this.handles.get(path)
    if (!handle) throw new FolderError('논문 폴더에서 이 파일을 찾을 수 없습니다.')
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await (await handle.getFile()).arrayBuffer())
    } catch (error) {
      if (error instanceof TypeError) throw new FolderError('UTF-8로 저장된 파일이 아니어서 여기에서 수정할 수 없습니다.')
      throw error
    }
    const mark = text.startsWith('\ufeff') ? '\ufeff' : ''
    const lineEnd = /\r?\n/.exec(text)?.[0] ?? '\n'
    return { handle, text: text.slice(mark.length).replaceAll('\r\n', '\n'), mark, lineEnd }
  }

  private async scan(): Promise<Map<string, SourceFile>> {
    const files: [string, File][] = []
    let size = 0
    const handles = new Map<string, FileSystemFileHandle>()
    for await (const [path, handle] of walk(this.handle)) {
      handles.set(path, handle)
      const file = await handle.getFile()
      size += file.size
      if (files.push([path, file]) > MAX_FILES || size > MAX_BYTES) {
        throw new FolderError('폴더가 너무 큽니다 (최대 200MB, 파일 5,000개). 논문 폴더를 선택했는지 확인해 주세요.')
      }
    }
    if (!files.some(([path]) => /\.tex$/i.test(path))) {
      throw new FolderError('이 폴더에는 TEX 파일이 없습니다. 압축을 푼 논문 폴더를 선택해 주세요.')
    }
    this.handles = handles
    const sources = new Map<string, SourceFile>()
    for (const [path, file] of files.sort(([a], [b]) => (a < b ? -1 : 1))) {
      let known = this.hashes.get(path)
      if (known?.size !== file.size || known.modified !== file.lastModified) {
        known = { size: file.size, modified: file.lastModified, hash: await sha256(await bytes(file)) }
        this.hashes.set(path, known)
      }
      sources.set(path, { file, hash: known.hash })
    }
    return sources
  }
}

async function* walk(folder: FileSystemDirectoryHandle, prefix = ''): AsyncGenerator<[string, FileSystemFileHandle]> {
  for await (const [name, handle] of folder.entries()) {
    const path = (prefix + name).normalize('NFC') // macOS stores Hangul decomposed
    if (IGNORED.test(name) || path === `${REVIEW_FOLDER}/${REVIEW_FILE}` || path === `${REVIEW_FOLDER}/${FEEDBACK_FILE}`) continue
    if (handle.kind === 'directory') yield* walk(handle as FileSystemDirectoryHandle, `${path}/`)
    else yield [path, handle as FileSystemFileHandle]
  }
}

async function replace(handle: FileSystemFileHandle, text: string) {
  const stream = await handle.createWritable()
  await stream.write(text)
  await stream.close() // only now does the new content take the place of the old
}

const bytes = async (file: File) => new Uint8Array(await file.arrayBuffer())

const sha256 = async (data: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (byte) => byte.toString(16).padStart(2, '0')).join('')

const normal = (file: ReviewFile): ReviewFile => ({ ...file, feedbacks: file.feedbacks.map((f) => parseFeedback(f)!) })

/**
 * Finds the sentences of all feedback in another version of the paper. Coordinates mean nothing there, so this goes by
 * the words. Feedback whose sentence is not the same any more is marked as outdated.
 */
export async function moveTo({ id }: Project, feedbacks: Feedback[]): Promise<Feedback[]> {
  if (!feedbacks.length) return feedbacks
  const document = await openPdf(pdfUrl(id))
  try {
    const text = new PaperText(document)
    const moved: Feedback[] = []
    for (const feedback of feedbacks) {
      const found = await text.find(feedback)
      if (!found) {
        moved.push({ ...feedback, outdated: { now: null } })
        continue
      }
      const { selected, context, deleted } = found
      const { text: now, source, areas } = await locate(id, selected.lines)
      const { outdated: _, ...rest } = feedback
      const unchanged = !deleted && condense(now) === condense(feedback.text)
      moved.push({
        ...rest,
        anchor: { page: selected.page, offset: selected.offset, areas },
        source,
        context,
        ...(!unchanged && { outdated: { now: deleted ? '' : now } }),
      })
    }
    return moved
  } finally {
    void document.loadingTask.destroy()
  }
}

export const describe = (error: unknown): string =>
  error instanceof FolderError || error instanceof ApiError
    ? error.message
    : (error as DOMException).name === 'NotReadableError'
      ? '파일이 아직 바뀌는 중입니다. 동기화가 끝난 뒤 다시 시도해 주세요.'
      : '논문 폴더를 읽을 수 없습니다. 폴더가 그대로 있는지, Google Drive가 켜져 있는지 확인해 주세요.'

// ---------- Folders opened before ----------

export interface RecentFolder {
  key: string
  name: string
  handle: FileSystemDirectoryHandle
  openedAt: string
}

const STORE = 'folders'

/** The browser can store a handle to a folder, but only in IndexedDB. */
async function database<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const settle = <R>(request: IDBRequest<R>) =>
    new Promise<R>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  const opening = indexedDB.open('paper-review', 1)
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, { keyPath: 'key' })
  const db = await settle(opening)
  try {
    return await settle(action(db.transaction(STORE, mode).objectStore(STORE)))
  } finally {
    db.close()
  }
}

export const recentFolders = async (): Promise<RecentFolder[]> =>
  ((await database('readonly', (store) => store.getAll())) as RecentFolder[]).sort((a, b) => b.openedAt.localeCompare(a.openedAt))

export const recentFolder = (key: string): Promise<RecentFolder | undefined> => database('readonly', (store) => store.get(key))

/** Remembers the folder and returns its key, the one from last time if it was opened before. */
export async function rememberFolder(handle: FileSystemDirectoryHandle): Promise<string> {
  let key: string | undefined
  for (const recent of await recentFolders()) if (await recent.handle.isSameEntry(handle)) key = recent.key
  key ??= crypto.randomUUID()
  await database('readwrite', (store) =>
    store.put({ key, name: handle.name, handle, openedAt: new Date().toISOString() } satisfies RecentFolder),
  )
  return key
}

export const forgetFolder = async (key: string) => {
  localStorage.removeItem(`paper-review:unsaved:${key}`)
  await database('readwrite', (store) => store.delete(key))
}
