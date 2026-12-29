import { useEffect, useRef, useState, type DragEvent } from 'react'
import { recolor } from '../shared/feedback.ts'
import {
  COLORS, DEFAULT_COLORS, DEFAULT_LABELS, isBusy, PALETTE, type Color, type Legend, type Project, type ProjectSummary,
} from '../shared/types.ts'
import { compileProject, deleteProject, listProjects, saveLegend, uploadProject } from './api.ts'
import { ConfirmButton } from './ConfirmButton.tsx'
import { colorVariables, Palette } from './Legend.tsx'

const colorName = (value: string) => PALETTE.find((choice) => choice.value === value)!.name

interface Props {
  project: Project | null
  notice: string
  onChange: (project: Project | null) => void
}

export function Setup({ project, notice, onChange }: Props) {
  const [legend, setLegend] = useState<Legend>({
    labels: project?.labels ?? DEFAULT_LABELS,
    colors: project?.colors ?? DEFAULT_COLORS,
  })
  const [recoloring, setRecoloring] = useState<Color | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [saved, setSaved] = useState<ProjectSummary[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const compiling = isBusy(project?.status)

  useEffect(() => {
    listProjects().then(setSaved, () => {})
  }, [project])

  // Names and colours are saved as they change.
  const edited = useRef(false)
  useEffect(() => {
    if (!project || compiling || !edited.current) return
    const timer = setTimeout(() => saveLegend(project.id, legend).catch((e: Error) => setError(e.message)), 300)
    return () => clearTimeout(timer)
  }, [legend, project, compiling])

  const change = (part: Partial<Legend>) => {
    edited.current = true
    setLegend({ ...legend, ...part })
  }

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
      await saveLegend(created.id, legend)
      return { ...created, ...legend }
    })
  }

  const compile = () =>
    void attempt(async () => {
      await saveLegend(project!.id, legend)
      return { ...(await compileProject(project!.id)), ...legend }
    })

  const remove = async (id: string) => {
    setError('')
    try {
      await deleteProject(id)
      setSaved((all) => all.filter((item) => item.id !== id))
      if (id === project?.id) onChange(null)
    } catch (reason) {
      setError((reason as Error).message)
    }
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    upload(event.dataTransfer.files[0])
  }

  const message = error || notice || (project?.status === 'failed' && project.error)

  return (
    <main
      className="setup"
      style={colorVariables(legend.colors)}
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
          <div className="label" key={color}>
            <button
              type="button"
              className="pick-color"
              title="색상 바꾸기"
              aria-expanded={recoloring === color}
              onClick={() => setRecoloring(recoloring === color ? null : color)}
            >
              <span className="swatch" data-mark={color} />
              {colorName(legend.colors[color])}
            </button>
            <input
              value={legend.labels[color]}
              placeholder={DEFAULT_LABELS[color]}
              maxLength={100}
              aria-label={`${colorName(legend.colors[color])}의 의미`}
              onChange={(event) => change({ labels: { ...legend.labels, [color]: event.target.value } })}
            />
            {recoloring === color && (
              <Palette
                value={legend.colors[color]}
                onPick={(value) => {
                  change({ colors: recolor(legend.colors, color, value) })
                  setRecoloring(null)
                }}
              />
            )}
          </div>
        ))}
      </fieldset>

      <button className="primary large" disabled={!project || busy || compiling} onClick={compile}>
        {project?.status === 'downloading' ? 'LaTeX 환경 내려받는 중…' : compiling ? '컴파일 중…' : 'Compile'}
      </button>
      {project?.status === 'downloading' && (
        <p className="hint">처음 한 번만 필요하며 약 3GB입니다. 끝나면 자동으로 컴파일합니다.</p>
      )}
      {message && <pre className="error" role="alert">{message}</pre>}

      {saved.length > 0 && (
        <section className="saved">
          <h2>저장된 프로젝트</h2>
          {saved.map((item) => (
            <div className="saved-project" key={item.id}>
              <a href={`#/${item.id}`} aria-current={item.id === project?.id}>
                <span>{item.name}</span>
                <small>
                  피드백 {item.feedbackCount}개 · {new Date(item.updatedAt).toLocaleDateString('ko-KR')}
                </small>
              </a>
              <ConfirmButton
                question="정말 삭제할까요?"
                label={`${item.name} 삭제`}
                disabled={isBusy(item.id === project?.id ? project.status : item.status)}
                onConfirm={() => void remove(item.id)}
              >
                삭제
              </ConfirmButton>
            </div>
          ))}
        </section>
      )}
    </main>
  )
}
