import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { exportMarkdown, feedbacksOf } from '../shared/feedback.ts'
import { COLORS, STRIKE_LABEL, type Feedback, type LocateResponse, type Mark, type Project } from '../shared/types.ts'
import { locate, pdfUrl } from './api.ts'
import { TYPING_PAUSE, useAutosave, type SaveState } from './autosave.ts'
import { FeedbackPanel } from './FeedbackPanel.tsx'
import { SelectionMenu } from './SelectionMenu.tsx'
import { PaperViewer, type Highlight, type Selected } from './viewer.ts'

const SAVE_TEXT: Record<SaveState, string> = { saved: '저장됨', saving: '저장 중…', error: '저장 실패 · 다시 시도 중' }
const MARKS: Mark[] = [...COLORS, 'strike']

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
  onNewProject: () => void
}

export function Review({ project, onNewProject }: Props) {
  const { id: projectId, labels, files } = project
  const [feedbacks, setFeedbacks] = useState(project.feedbacks)
  const [activeFile, setActiveFile] = useState(
    () => files.find((f) => feedbacksOf(f.path, feedbacks).length)?.path ?? files.find((f) => f.printed)?.path ?? '',
  )
  const [activeId, setActiveId] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  /** Feedback whose highlight is being given a new range. */
  const [retargetId, setRetargetId] = useState('')
  const [loadError, setLoadError] = useState('')
  const [, relayout] = useState(0)
  const { saveState, save } = useAutosave(projectId)

  const container = useRef<HTMLDivElement>(null)
  const viewer = useRef<PaperViewer | null>(null)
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
  const select = useRef(onSelect)
  useLayoutEffect(() => void (select.current = onSelect))

  useEffect(() => {
    const paper = new PaperViewer(container.current!, project.headings, {
      onSelect: (selected) => select.current(selected),
      onHeading: showFile,
      onLayout: () => relayout((n) => n + 1),
    })
    viewer.current = paper
    paper.load(pdfUrl(projectId)).catch(() => setLoadError('PDF를 불러오지 못했습니다. 페이지를 새로고침해 주세요.'))
    return () => paper.destroy()
  }, [projectId, project.headings, showFile])

  useEffect(() => {
    const highlights: Highlight[] = feedbacks
      .filter((f) => !f.highlightDeleted)
      .map((f) => ({
        id: f.id,
        mark: f.mark,
        areas: f.anchor.areas,
        state: f.id === retargetId ? 'replaced' : f.id === activeId ? 'active' : 'normal',
      }))
    if (draft?.mark) {
      const areas = draft.located?.areas ?? draft.selected.lines
      highlights.push({ id: 'draft', mark: draft.mark, areas, state: 'draft' })
    }
    viewer.current?.setHighlights(highlights)
  }, [feedbacks, activeId, retargetId, draft])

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
    save(feedback, delay)
  }

  const chooseMark = (mark: Mark) => {
    getSelection()?.removeAllRanges() // the preview highlight takes over from the browser's selection
    setDraft((current) => current && { ...current, mark })
  }

  const confirm = () => {
    if (!draft?.mark || !draft.located) return
    const { text, source, areas } = draft.located
    const { page, offset } = draft.selected
    const base = retarget ?? { id: newId(), mark: draft.mark, comment: '', highlightDeleted: false }
    put({ ...base, text, source, anchor: { page, offset, areas } })
    setActiveFile(source.file)
    setActiveId(base.id)
    setRetargetId('')
    cancelDraft()
  }

  const download = () => {
    const url = URL.createObjectURL(new Blob([exportMarkdown(files, feedbacks, labels)], { type: 'text/markdown' }))
    const link = Object.assign(document.createElement('a'), { href: url, download: 'feedback.md' })
    link.click()
    URL.revokeObjectURL(url)
  }

  const visibleFiles = useMemo(
    () => files.filter((f) => f.printed || feedbacks.some((feedback) => feedback.source.file === f.path)),
    [files, feedbacks],
  )

  return (
    <div className="review">
      <header>
        <h1>{project.name}</h1>
        <span className="save-state" data-state={saveState} role="status">{SAVE_TEXT[saveState]}</span>
        <button onClick={onNewProject}>새 프로젝트</button>
        <button className="primary" disabled={!feedbacks.length} onClick={download}>Export Feedback</button>
      </header>

      <FeedbackPanel
        files={visibleFiles}
        feedbacks={feedbacks}
        labels={labels}
        activeFile={activeFile}
        activeId={activeId}
        retargetId={retargetId}
        onFile={showFile}
        onOpen={(feedback) => {
          setActiveId(feedback.id)
          viewer.current?.scrollTo(feedback.anchor)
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
          viewer.current?.scrollTo(feedback.anchor)
        }}
      />

      <section className="paper" aria-label="논문 PDF">
        <div className="pages-frame">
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
        </div>
        <ul className="legend" aria-label="색상별 피드백 유형">
          {MARKS.map((mark) => (
            <li key={mark}>
              <span className="swatch" data-mark={mark} />
              {mark === 'strike' ? STRIKE_LABEL : labels[mark]}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
