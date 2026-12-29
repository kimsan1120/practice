import { useEffect, useRef, useState, type DragEvent } from 'react'
import { COLORS, DEFAULT_LABELS, isBusy, type Color, type Labels, type Project, type ProjectSummary } from '../shared/types.ts'
import { compileProject, listProjects, saveLabels, uploadProject } from './api.ts'

const COLOR_NAMES: Record<Color, string> = {
  yellow: '노란색',
  blue: '파란색',
  green: '초록색',
  red: '빨간색',
  purple: '보라색',
}

interface Props {
  project: Project | null
  notice: string
  onChange: (project: Project) => void
}

export function Setup({ project, notice, onChange }: Props) {
  const [labels, setLabels] = useState<Labels>(project?.labels ?? DEFAULT_LABELS)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [saved, setSaved] = useState<ProjectSummary[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const compiling = isBusy(project?.status)

  useEffect(() => {
    if (!project) listProjects().then(setSaved, () => {})
  }, [project])

  // Labels are saved as they are typed.
  useEffect(() => {
    if (!project || compiling || labels === project.labels) return
    const timer = setTimeout(() => saveLabels(project.id, labels).catch((e: Error) => setError(e.message)), 300)
    return () => clearTimeout(timer)
  }, [labels, project, compiling])

  const attempt = async (action: () => Promise<Project>) => {
    setBusy(true)
    setError('')
    try {
      onChange(await action())
    } catch (reason) {
      setError((reason as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const upload = (file: File | undefined) => {
    if (!file || busy || compiling) return
    if (!/\.zip$/i.test(file.name)) {
      setError('ZIP 파일만 업로드할 수 있습니다.')
      return
    }
    void attempt(async () => {
      const created = await uploadProject(file)
      await saveLabels(created.id, labels)
      return { ...created, labels }
    })
  }

  const compile = () =>
    void attempt(async () => {
      await saveLabels(project!.id, labels)
      return { ...(await compileProject(project!.id)), labels }
    })

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    upload(event.dataTransfer.files[0])
  }

  const message = error || notice || (project?.status === 'failed' && project.error)

  return (
    <main
      className="setup"
      onDragOver={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(event) => event.currentTarget.contains(event.relatedTarget as Node) || setDragging(false)}
      onDrop={onDrop}
    >
      <h1>Paper Review</h1>

      <button
        className="dropzone"
        data-dragging={dragging}
        data-filled={!!project}
        disabled={busy || compiling}
        onClick={() => fileInput.current!.click()}
      >
        {project ? (
          <>
            <strong>{project.name}</strong>
            <span>다른 프로젝트를 쓰려면 ZIP을 여기에 놓으세요</span>
          </>
        ) : (
          <>
            <strong>{busy ? '업로드 중…' : 'Overleaf ZIP을 여기에 놓으세요'}</strong>
            <span>또는 클릭해서 파일 선택</span>
          </>
        )}
      </button>
      <input
        ref={fileInput}
        type="file"
        accept=".zip"
        hidden
        onChange={(event) => {
          upload(event.target.files?.[0])
          event.target.value = ''
        }}
      />

      <fieldset className="labels" disabled={busy || compiling}>
        <legend>색상별 피드백 유형</legend>
        {COLORS.map((color) => (
          <label key={color}>
            <span className="swatch" data-mark={color} />
            <span className="color-name">{COLOR_NAMES[color]}</span>
            <input
              value={labels[color]}
              placeholder={DEFAULT_LABELS[color]}
              maxLength={100}
              onChange={(event) => setLabels({ ...labels, [color]: event.target.value })}
            />
          </label>
        ))}
      </fieldset>

      <button className="primary large" disabled={!project || busy || compiling} onClick={compile}>
        {project?.status === 'downloading' ? 'LaTeX 환경 내려받는 중…' : compiling ? '컴파일 중…' : 'Compile'}
      </button>
      {project?.status === 'downloading' && (
        <p className="hint">처음 한 번만 필요하며 약 3GB입니다. 끝나면 자동으로 컴파일합니다.</p>
      )}
      {message && <pre className="error" role="alert">{message}</pre>}

      {!project && saved.length > 0 && (
        <section className="saved">
          <h2>저장된 프로젝트</h2>
          {saved.map((item) => (
            <a key={item.id} href={`#/${item.id}`}>
              <span>{item.name}</span>
              <small>
                피드백 {item.feedbackCount}개 · {new Date(item.updatedAt).toLocaleDateString('ko-KR')}
              </small>
            </a>
          ))}
        </section>
      )}
    </main>
  )
}
