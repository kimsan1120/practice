import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReviewFile } from '../shared/review.ts'
import { DEFAULT_COLORS, DEFAULT_LABELS, type Legend, type Project, type Status } from '../shared/types.ts'
import { describe, moveTo, PaperFolder, recentFolder, rememberFolder, type Build } from './folder.ts'
import { Review } from './Review.tsx'
import { SetupView } from './Setup.tsx'

interface Props {
  folderKey: string
  onLeave: () => void
  onFolder: (key: string) => void
}

type State =
  | { step: 'opening' }
  /** The browser asks again whether the page may use the folder, and only after a click. */
  | { step: 'locked'; name: string }
  | { step: 'new'; folder: PaperFolder; status?: Status; error?: string }
  | { step: 'compiling'; name: string; status: Status }
  | { step: 'failed'; name: string; error: string }
  | { step: 'ready'; folder: PaperFolder; project: Project; version: Build['version'] }

const WRITE = { mode: 'readwrite' } as const

/** Opens a paper folder: its review if there is one, or the first steps of a new one. */
export function FolderProject({ folderKey, onLeave, onFolder }: Props) {
  const [state, setState] = useState<State>({ step: 'opening' })
  const [legend, setLegend] = useState<Legend>({ labels: DEFAULT_LABELS, colors: DEFAULT_COLORS })
  /** Which opening is the current one; whatever an earlier one still reports is ignored. */
  const session = useRef(0)

  const open = useCallback(async () => {
    const own = ++session.current
    const show = (next: State) => {
      if (own === session.current) setState(next)
    }
    show({ step: 'opening' })
    const recent = await recentFolder(folderKey).catch(() => undefined)
    if (!recent) return show({ step: 'failed', name: '논문 폴더', error: '이 브라우저에서 연 적이 없는 폴더입니다. 프로젝트 목록에서 폴더를 다시 선택해 주세요.' })
    const { handle, name } = recent
    try {
      let permission = await handle.queryPermission(WRITE)
      if (permission === 'prompt') permission = await handle.requestPermission(WRITE).catch(() => 'prompt' as const)
      if (permission !== 'granted') return show({ step: 'locked', name })
      void rememberFolder(handle)

      const folder = new PaperFolder(folderKey, handle)
      const opened = await folder.open()
      if (!opened) return show({ step: 'new', folder })
      const { file } = opened
      const build =
        (await folder.findBuild(file.version)) ??
        (await folder.compile(file.version, (status) => show({ step: 'compiling', name, status })))
      const isSameBuild = !opened.moved && build.project.id === file.version.build
      const feedbacks = isSameBuild ? file.feedbacks : await moveTo(build.project, file.feedbacks)
      if (!opened.unsaved && build.version.digest === file.version.digest) {
        folder.accept({ ...file, version: build.version, feedbacks })
      }
      show(ready(folder, build, { ...file, feedbacks }))
    } catch (error) {
      show({ step: 'failed', name, error: describe(error) })
    }
  }, [folderKey])

  useEffect(() => {
    void open()
    return () => void session.current++
  }, [open])

  const compile = async (folder: PaperFolder) => {
    const own = session.current
    const show = (next: State) => {
      if (own === session.current) setState(next)
    }
    try {
      const build = await folder.compile(null, (status) => show({ step: 'new', folder, status }))
      show(ready(folder, build, { ...legend, feedbacks: [] }))
    } catch (error) {
      show({ step: 'new', folder, error: describe(error) })
    }
  }

  if (state.step === 'ready') {
    const { folder, project, version } = state
    return (
      <Review key={session.current} project={project} source={{ folder, version, onReviewedElsewhere: open }} onLeave={onLeave} />
    )
  }
  if (state.step === 'new') {
    const { folder, status, error } = state
    return (
      <SetupView
        name={folder.name}
        status={status}
        message={error}
        legend={legend}
        onLegend={setLegend}
        onFolder={(handle) => void rememberFolder(handle).then(onFolder)}
        onZip={() => setState({ ...state, error: 'ZIP으로 시작하려면 먼저 프로젝트 목록으로 돌아가 주세요.' })}
        onError={(message) => setState({ ...state, error: message })}
        onCompile={() => void compile(folder)}
      >
        <button className="link" onClick={onLeave}>프로젝트 목록</button>
      </SetupView>
    )
  }
  if (state.step === 'opening') return <p className="splash">논문 폴더를 여는 중…</p>
  return (
    <main className="setup">
      <h1>{state.name}</h1>
      {state.step === 'locked' && (
        <>
          <p>브라우저가 이 폴더를 다시 쓸 수 있게 허용해 주세요. 보기와 저장을 따로 물을 수 있습니다. ‘방문할 때마다 허용’이 있으면 그것을 고르세요.</p>
          <button className="primary large" onClick={() => void open()}>폴더 연결</button>
        </>
      )}
      {state.step === 'compiling' && (
        <p role="status">
          {state.status === 'downloading' ? 'LaTeX 환경을 내려받는 중… 처음 한 번만 필요하며 약 3GB입니다.' : '논문을 컴파일하는 중…'}
        </p>
      )}
      {state.step === 'failed' && (
        <>
          <pre className="error" role="alert">{state.error}</pre>
          <button className="primary large" onClick={() => void open()}>다시 시도</button>
        </>
      )}
      <button className="link" onClick={onLeave}>프로젝트 목록</button>
    </main>
  )
}

const ready = (folder: PaperFolder, { project, version }: Build, { labels, colors, feedbacks }: Omit<ReviewFile, 'version'>): State => ({
  step: 'ready',
  folder,
  project: { ...project, name: folder.name, labels, colors, feedbacks },
  version,
})
