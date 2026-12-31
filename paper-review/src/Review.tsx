import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { exportMarkdown, feedbacksOf } from '../shared/feedback.ts'
import type { Version } from '../shared/review.ts'
import type { Feedback, Legend, LocateResponse, Mark, PrintedLine, Project, Status } from '../shared/types.ts'
import { deleteFeedback, locate, pdfUrl, saveFeedback, saveLegend } from './api.ts'
import { TYPING_PAUSE, useAutosave, type SaveState } from './autosave.ts'
import { FeedbackPanel } from './FeedbackPanel.tsx'
import { describe, FEEDBACK_FILE, moveTo, type Build, type PaperFolder } from './folder.ts'
import { colorVariables, LegendBar } from './Legend.tsx'
import { SelectionMenu } from './SelectionMenu.tsx'
import type { Selected } from './paperText.ts'
import { PaperViewer, type Highlight, type Position } from './viewer.ts'
import { savedZoom, ZoomControl } from './ZoomControl.tsx'

const SAVE_TEXT: Record<SaveState, string> = { saved: '저장됨', saving: '저장 중…', error: '저장 실패 · 다시 시도 중' }

const BUILD_TEXT: Partial<Record<Status, string>> = { downloading: 'LaTeX 환경 내려받는 중…' }

const SWITCH_PAUSE = 300 // milliseconds of doing nothing before a new PDF replaces the old one
const CHECK_INTERVAL = 3000 // between looks at the paper folder

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('')

/** A selection that has not been confirmed. `located` arrives a moment later, with its place in the TEX source. */
interface Draft {
  selected: Selected
  mark: Mark | null
  located: LocateResponse | null
  error: string
}

interface Props {
  project: Project
  /** Set when the paper is in a folder on this computer. Its review is kept there too, and it can be compiled again. */
  source?: { folder: PaperFolder; version: Version; onReviewedElsewhere: () => void }
  onLeave: () => void
}

export function Review({ project, source, onLeave }: Props) {
  /** The compiled paper on screen. */
  const [paper, setPaper] = useState(project)
  const { id: projectId, files, headings } = paper
  const folder = source?.folder
  const [version, setVersion] = useState(source?.version)
  const [legend, setLegend] = useState<Legend>({ labels: project.labels, colors: project.colors })
  const { labels } = legend
  const [feedbacks, setFeedbacks] = useState(project.feedbacks)
  const [activeFile, setActiveFile] = useState(
    () => files.find((f) => feedbacksOf(f.path, feedbacks).length)?.path ?? files.find((f) => f.printed)?.path ?? '',
  )
  const [activeId, setActiveId] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  /** Feedback whose highlight is being given a new range. */
  const [retargetId, setRetargetId] = useState('')
  const [zoom, setZoom] = useState(savedZoom)
  const [loadedId, setLoadedId] = useState('')
  const loaded = loadedId === projectId
  const [loadError, setLoadError] = useState('')
  const [, relayout] = useState(0)
  const { saveState, save } = useAutosave()

  const container = useRef<HTMLDivElement>(null)
  const viewer = useRef<PaperViewer | null>(null)
  const position = useRef<Position | null>(null)
  const retarget = feedbacks.find((f) => f.id === retargetId)

  const showFile = useCallback((file: string) => {
    setActiveFile(file)
    setActiveId('')
  }, [])

  const cancelDraft = useCallback(() => {
    setDraft(null)
    getSelection()?.removeAllRanges()
  }, [])

  const onSelect = (selected: Selected | null) => {
    if (selected) {
      setDraft({ selected, mark: retarget?.mark ?? null, located: null, error: '' })
      const update = (change: Partial<Draft>) =>
        setDraft((current) => (current?.selected === selected ? { ...current, ...change } : current))
      locate(projectId, selected.lines).then(
        (located) => update({ located }),
        (reason: Error) => update({ error: reason.message }),
      )
    }
    // A plain click drops a bare selection, but not one that already has a colour waiting to be confirmed.
    else setDraft((current) => (current?.mark && !retarget ? current : null))
  }

  /** Clicking a highlight brings up its feedback, and clicking other text the file it is written in. */
  const onHighlight = (id: string) => {
    const feedback = feedbacks.find((f) => f.id === id)
    if (!feedback || draft || retarget) return
    setActiveFile(feedback.source.file)
    setActiveId(id)
  }
  const onText = (line: PrintedLine) => {
    if (draft || retarget) return
    locate(projectId, [line]).then(
      ({ source }) => source.file !== activeFile && showFile(source.file),
      () => {}, // nothing was asked for that could fail visibly
    )
  }
  const events = useRef({ onSelect, onHighlight, onText })
  useLayoutEffect(() => void (events.current = { onSelect, onHighlight, onText }))

  useEffect(() => {
    const handlers = {
      onSelect: (selected: Selected | null) => events.current.onSelect(selected),
      onHighlight: (id: string) => events.current.onHighlight(id),
      onHeading: showFile,
      onText: (line: PrintedLine) => events.current.onText(line),
      onLayout: () => relayout((n) => n + 1),
    }
    const pane = new PaperViewer(container.current!, headings, savedZoom() / 100, handlers, position.current)
    viewer.current = pane
    pane.load(pdfUrl(projectId)).then(
      () => setLoadedId(projectId),
      () => setLoadError('PDF를 불러오지 못했습니다. 페이지를 새로고침해 주세요.'),
    )
    return () => pane.destroy()
  }, [projectId, headings, showFile])

  useEffect(() => {
    const highlights: Highlight[] = feedbacks
      .filter((f) => !f.highlightDeleted && (!f.outdated || f.outdated.now))
      .map((f) => ({
        id: f.id,
        mark: f.outdated ? null : f.mark,
        areas: f.anchor.areas,
        state: f.id === retargetId ? 'replaced' : f.id === activeId ? 'active' : 'normal',
      }))
    if (draft?.mark) {
      const areas = draft.located?.areas ?? draft.selected.lines
      highlights.push({ id: 'draft', mark: draft.mark, areas, state: 'draft' })
    }
    viewer.current?.setHighlights(highlights)
  }, [projectId, feedbacks, activeId, retargetId, draft])

  useEffect(() => {
    if (!draft && !retargetId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (draft) cancelDraft()
      else setRetargetId('')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [draft, retargetId, cancelDraft])

  const put = (feedback: Feedback, delay?: number) => {
    setFeedbacks((all) =>
      all.some((f) => f.id === feedback.id) ? all.map((f) => (f.id === feedback.id ? feedback : f)) : [...all, feedback],
    )
    if (!folder) save(feedback.id, (keepalive) => saveFeedback(projectId, feedback, keepalive), delay)
  }

  const reveal = (feedback: Feedback) => {
    if (feedback.outdated?.now !== null) viewer.current?.scrollTo(feedback.anchor)
  }

  const chooseMark = (mark: Mark) => {
    getSelection()?.removeAllRanges() // the preview highlight takes over from the browser's selection
    setDraft((current) => current && { ...current, mark })
  }

  const confirm = () => {
    if (!draft?.mark || !draft.located) return
    const { text, source, areas } = draft.located
    const { page, offset } = draft.selected
    const fresh = { id: newId(), mark: draft.mark, comment: '', highlightDeleted: false }
    const { id, mark, comment, highlightDeleted } = retarget ?? fresh
    put({ id, mark, comment, highlightDeleted, text, source, anchor: { page, offset, areas } })
    setActiveFile(source.file)
    setActiveId(id)
    setRetargetId('')
    cancelDraft()
  }

  const remove = ({ id }: Feedback) => {
    setFeedbacks((all) => all.filter((f) => f.id !== id))
    if (id === retargetId) setRetargetId('')
    if (!folder) save(id, (keepalive) => deleteFeedback(projectId, id, keepalive))
  }

  const changeLegend = (next: Legend) => {
    setLegend(next)
    if (!folder) save('legend', (keepalive) => saveLegend(projectId, next, keepalive), TYPING_PAUSE)
  }

  const markdown = async (feedbacks: Feedback[], labels: Legend['labels'], version?: Version) => {
    const { text } = viewer.current!
    const wanted = feedbacks.filter((f) => !f.outdated)
    const pdfLines = new Map(await Promise.all(wanted.map(async (f) => [f.id, await text.pdfLines(f.anchor)] as const)))
    const compiled = version && new Date(version.compiledAt).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
    return exportMarkdown(files, feedbacks, labels, pdfLines, version && `${version.number} (${compiled} 컴파일)`)
  }

  const download = async () => {
    const url = URL.createObjectURL(new Blob([await markdown(feedbacks, labels)], { type: 'text/markdown' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: FEEDBACK_FILE })
    link.click()
    URL.revokeObjectURL(url)
  }

  // ---------- A paper in a folder ----------

  // The whole review goes into the folder whenever anything in it changes.
  const { onReviewedElsewhere } = source ?? {}
  useEffect(() => {
    if (!folder || !version) return
    const review = { version, ...legend, feedbacks }
    folder.stage(review)
    const write = async () => {
      const text = loaded ? await markdown(feedbacks, legend.labels, version) : undefined
      if (!(await folder.save(review, text))) onReviewedElsewhere!()
    }
    save('review', write, TYPING_PAUSE)
  }, [folder, version, legend, feedbacks, loaded])

  /** What stands around a sentence is needed to find it again once the paper has changed. */
  const withContext = async (all: Feedback[]) => {
    const { text } = viewer.current!
    return Promise.all(all.map(async (f) => (f.context || f.outdated ? f : { ...f, context: await text.contextOf(f) })))
  }
  useEffect(() => {
    if (!folder || !loaded || feedbacks.every((f) => f.context || f.outdated)) return
    let current = true
    void withContext(feedbacks).then((known) => current && setFeedbacks(known))
    return () => void (current = false)
  }, [folder, loaded, feedbacks])

  const [changes, setChanges] = useState<string[]>([])
  const [problem, setProblem] = useState('')
  const [building, setBuilding] = useState<Status | null>(null)
  const [next, setNext] = useState<Build | null>(null)

  useEffect(() => {
    if (!folder || !version || building) return
    let stopped = false
    let timer = 0
    let failures = 0
    const look = async () => {
      clearTimeout(timer)
      if (document.visibilityState === 'visible') {
        try {
          const changed = await folder.changesSince(version)
          const elsewhere = await folder.isReviewedElsewhere()
          if (stopped) return
          setChanges((old) => (old.join('\n') === changed.join('\n') ? old : changed))
          if (elsewhere) return onReviewedElsewhere!()
          if (failures > 2) setProblem('')
          failures = 0
        } catch (error) {
          // Files can be missing for a moment while they are being replaced.
          if (++failures === 3 && !stopped) setProblem(describe(error))
        }
      }
      if (!stopped) timer = window.setTimeout(look, CHECK_INTERVAL)
    }
    void look()
    document.addEventListener('visibilitychange', look)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', look)
    }
  }, [folder, version, building, onReviewedElsewhere])

  const recompile = () => {
    setBuilding('compiling')
    setProblem('')
    folder!.compile(version!, setBuilding).then(setNext, (error) => {
      setProblem(`컴파일하지 못해 이전 PDF를 그대로 보여 줍니다.\n${describe(error)}`)
      setBuilding(null)
    })
  }

  // The new PDF takes over once nothing is being selected on the old one, or written. A confirmed selection leads
  // straight to its comment, so a moment has to pass before that is certain.
  const [typing, setTyping] = useState(false)
  const [switching, setSwitching] = useState(false)
  const idle = !!next && !draft && !retargetId && !typing
  useEffect(() => {
    if (!idle) return
    const timer = setTimeout(() => setSwitching(true), SWITCH_PAUSE)
    return () => clearTimeout(timer)
  }, [idle])
  useEffect(() => {
    if (!switching || !next) return
    withContext(feedbacks)
      .then((known) => moveTo(next.project, known))
      .then(
        (moved) => {
          position.current = viewer.current?.position() ?? null
          setFeedbacks(moved)
          setPaper(next.project)
          setVersion(next.version)
          setChanges([])
        },
        (error) => setProblem(describe(error)),
      )
      .finally(() => {
        setNext(null)
        setBuilding(null)
        setSwitching(false)
      })
  }, [switching])

  const visibleFiles = useMemo(() => {
    const listed = files.filter((f) => f.printed || feedbacks.some((feedback) => feedback.source.file === f.path))
    // Feedback stays within reach when its file is gone from the paper.
    const gone = new Set(feedbacks.map((f) => f.source.file).filter((path) => !files.some((f) => f.path === path)))
    return [...listed, ...[...gone].map((path) => ({ path, printed: false }))]
  }, [files, feedbacks])
  const shownFile = visibleFiles.some((f) => f.path === activeFile) ? activeFile : (visibleFiles[0]?.path ?? '')

  return (
    <div
      className="review"
      style={colorVariables(legend.colors)}
      inert={switching}
      onFocus={(event) => setTyping(event.target instanceof HTMLTextAreaElement)}
      onBlur={() => setTyping(false)}
    >
      <div className="top">
        <header>
          <h1>{project.name}</h1>
          {version && <small title={new Date(version.compiledAt).toLocaleString('ko-KR')}>버전 {version.number}</small>}
          <span className="save-state" data-state={saveState} role="status">
            {SAVE_TEXT[saveState]}
            {folder && saveState === 'saved' && ` · review/${FEEDBACK_FILE}`}
          </span>
          <button onClick={onLeave}>프로젝트 목록</button>
          {folder ? (
            <button className={changes.length ? 'primary' : ''} disabled={!!building} onClick={recompile}>
              {building ? BUILD_TEXT[building] ?? '컴파일 중…' : '다시 컴파일'}
            </button>
          ) : (
            <button className="primary" disabled={!feedbacks.length || !loaded} onClick={() => void download()}>Export Feedback</button>
          )}
        </header>
        {next && !switching && <p className="notice" role="status">새 PDF가 준비되었습니다. 지금 하던 선택이나 메모를 마치면 바뀝니다.</p>}
        {!building && changes.length > 0 && (
          <p className="notice" role="status">
            논문 파일이 바뀌었습니다: {changes.slice(0, 4).join(', ')}
            {changes.length > 4 && ` 외 ${changes.length - 4}개`}. 다시 컴파일하면 반영됩니다.
          </p>
        )}
        {problem && (
          <div className="notice problem" role="alert">
            <pre>{problem}</pre>
            <button onClick={() => setProblem('')}>닫기</button>
          </div>
        )}
      </div>

      <FeedbackPanel
        files={visibleFiles}
        feedbacks={feedbacks}
        labels={labels}
        activeFile={shownFile}
        activeId={activeId}
        retargetId={retargetId}
        onFile={showFile}
        onOpen={(feedback) => {
          setActiveId(feedback.id)
          reveal(feedback)
        }}
        onComment={(feedback, comment) => put({ ...feedback, comment }, TYPING_PAUSE)}
        onDeleteHighlight={(feedback) => {
          put({ ...feedback, highlightDeleted: true })
          if (feedback.id === retargetId) setRetargetId('')
        }}
        onRetarget={(feedback) => {
          cancelDraft()
          setActiveId(feedback.id)
          setRetargetId(feedback.id === retargetId ? '' : feedback.id)
          reveal(feedback)
        }}
        onDelete={remove}
      />

      <section className="paper" aria-label="논문 PDF">
        <div className="pages" ref={container}>
          <div className="pdfViewer" />
          {draft && (
            <SelectionMenu
              place={(page, rect) => viewer.current?.place(page, rect) ?? null}
              container={container}
              areas={draft.selected.lines}
              mark={draft.mark}
              labels={labels}
              fixedMark={!!retarget}
              ready={!!draft.mark && !!draft.located}
              error={draft.error}
              onMark={chooseMark}
              onCancel={cancelDraft}
              onConfirm={confirm}
            />
          )}
        </div>
        {loadError && <p className="load-error" role="alert">{loadError}</p>}
        {retarget && !draft && (
          <div className="retarget-hint" role="status">
            새 범위를 드래그하세요
            <button onClick={() => setRetargetId('')}>취소</button>
          </div>
        )}
      </section>

      <footer className="bottom-bar">
        <LegendBar legend={legend} onChange={changeLegend} />
        <ZoomControl
          zoom={zoom}
          onZoom={(percent) => {
            setZoom(percent)
            viewer.current?.setZoom(percent / 100)
          }}
        />
      </footer>
    </div>
  )
}
