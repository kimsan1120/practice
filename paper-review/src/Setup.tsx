import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { recolor } from '../shared/feedback.ts'
import {
  COLORS, DEFAULT_COLORS, DEFAULT_LABELS, isBusy, PALETTE,
  type Color, type Legend, type Project, type ProjectSummary, type Status,
} from '../shared/types.ts'
import { compileProject, deleteBuilds, deleteProject, listProjects, saveLegend, uploadProject } from './api.ts'
import { ConfirmButton } from './ConfirmButton.tsx'
import { canOpenFolders, forgetFolder, recentFolders, rememberFolder, type RecentFolder } from './folder.ts'
import { colorVariables, Palette } from './Legend.tsx'

const colorName = (value: string) => PALETTE.find((choice) => choice.value === value)!.name
const date = (value: string) => new Date(value).toLocaleDateString('ko-KR')

interface ViewProps {
  /** Of the paper that has been chosen. */
  name?: string
  status?: Status
  /** Something is on its way to the server. */
  busy?: boolean
  message?: string | null
  legend: Legend
  onLegend: (legend: Legend) => void
  onFolder: (folder: FileSystemDirectoryHandle) => void
  onZip: (file: File) => void
  onError: (message: string) => void
  onCompile: () => void
  children?: ReactNode
}

/** Choosing a paper, naming the colours and compiling: the same for a folder and for a ZIP. */
export function SetupView({ name, status, busy, message, legend, onLegend, onError, onCompile, children, ...props }: ViewProps) {
  const [recoloring, setRecoloring] = useState<Color | null>(null)
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const compiling = isBusy(status)
  const blocked = busy || compiling

  const pickFolder = async () => {
    try {
      props.onFolder(await window.showDirectoryPicker!({ id: 'paper', mode: 'readwrite' }))
    } catch (error) {
      if ((error as DOMException).name !== 'AbortError') onError('폴더를 열 수 없습니다. 다른 폴더인지 확인해 주세요.')
    }
  }
  const pickZip = (file: File | undefined) => {
    if (!file) return
    if (/\.zip$/i.test(file.name)) props.onZip(file)
    else onError(canOpenFolders ? '논문 폴더나 ZIP 파일을 놓아 주세요.' : 'ZIP 파일만 업로드할 수 있습니다.')
  }

  const onDrop = async (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    if (blocked) return
    const file = event.dataTransfer.files[0]
    const handle = await event.dataTransfer.items[0]?.getAsFileSystemHandle?.()
    if (handle?.kind === 'directory') props.onFolder(handle as FileSystemDirectoryHandle)
    else pickZip(file)
  }

  return (
    <main
      className="setup"
      style={colorVariables(legend.colors)}
      onDragOver={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(event) => event.currentTarget.contains(event.relatedTarget as Node) || setDragging(false)}
      onDrop={(event) => void onDrop(event)}
    >
      <h1>Paper Review</h1>

      <div className="choose">
        <button
          className="dropzone"
          data-dragging={dragging}
          data-filled={!!name}
          disabled={blocked}
          onClick={() => (canOpenFolders ? void pickFolder() : fileInput.current!.click())}
        >
          {name ? (
            <>
              <strong>{name}</strong>
              <span>다른 논문을 쓰려면 여기에 놓으세요</span>
            </>
          ) : canOpenFolders ? (
            <>
              <strong>{busy ? '업로드 중…' : '논문 폴더를 여기에 놓으세요'}</strong>
              <span>또는 클릭해서 폴더 선택. Google Drive와 동기화되는 폴더도 됩니다.</span>
            </>
          ) : (
            <>
              <strong>{busy ? '업로드 중…' : 'Overleaf ZIP을 여기에 놓으세요'}</strong>
              <span>또는 클릭해서 파일 선택</span>
            </>
          )}
        </button>
        {canOpenFolders ? (
          <button className="link" disabled={blocked} onClick={() => fileInput.current!.click()}>폴더 대신 ZIP 파일로 시작</button>
        ) : (
          <p className="hint">논문 폴더를 바로 열려면 Chrome이나 Edge로 접속하세요.</p>
        )}
      </div>
      <input
        ref={fileInput}
        type="file"
        accept=".zip"
        hidden
        onChange={(event) => {
          pickZip(event.target.files?.[0])
          event.target.value = ''
        }}
      />

      <fieldset className="labels" disabled={blocked}>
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
              onChange={(event) => onLegend({ ...legend, labels: { ...legend.labels, [color]: event.target.value } })}
            />
            {recoloring === color && (
              <Palette
                value={legend.colors[color]}
                onPick={(value) => {
                  onLegend({ ...legend, colors: recolor(legend.colors, color, value) })
                  setRecoloring(null)
                }}
              />
            )}
          </div>
        ))}
      </fieldset>

      <button className="primary large" disabled={!name || blocked} onClick={onCompile}>
        {status === 'downloading' ? 'LaTeX 환경 내려받는 중…' : compiling ? '컴파일 중…' : 'Compile'}
      </button>
      {status === 'downloading' && (
        <p className="hint">처음 한 번만 필요하며 약 3GB입니다. 끝나면 자동으로 컴파일합니다.</p>
      )}
      {message && <pre className="error" role="alert">{message}</pre>}

      {children}
    </main>
  )
}

interface Props {
  project: Project | null
  notice: string
  onChange: (project: Project | null) => void
  onFolder: (key: string) => void
}

/** The start page, and a project from a ZIP until it is compiled. */
export function Setup({ project, notice, onChange, onFolder }: Props) {
  const [legend, setLegend] = useState<Legend>({
    labels: project?.labels ?? DEFAULT_LABELS,
    colors: project?.colors ?? DEFAULT_COLORS,
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState<ProjectSummary[]>([])
  const [folders, setFolders] = useState<RecentFolder[]>([])
  const compiling = isBusy(project?.status)

  useEffect(() => {
    listProjects().then(setSaved, () => {})
    if (canOpenFolders) recentFolders().then(setFolders, () => {})
  }, [project])

  // Names and colours are saved as they change.
  const edited = useRef(false)
  useEffect(() => {
    if (!project || compiling || !edited.current) return
    const timer = setTimeout(() => saveLegend(project.id, legend).catch((e: Error) => setError(e.message)), 300)
    return () => clearTimeout(timer)
  }, [legend, project, compiling])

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

  const upload = (file: File) =>
    void attempt(async () => {
      const created = await uploadProject(file.name, file)
      await saveLegend(created.id, legend)
      return { ...created, ...legend }
    })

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

  const forget = async (key: string) => {
    await forgetFolder(key)
    setFolders((all) => all.filter((folder) => folder.key !== key))
    await deleteBuilds(key).catch(() => {})
  }

  return (
    <SetupView
      name={project?.name}
      status={project?.status}
      busy={busy}
      message={error || notice || (project?.status === 'failed' ? project.error : null)}
      legend={legend}
      onLegend={(next) => {
        edited.current = true
        setLegend(next)
      }}
      onFolder={(folder) => void rememberFolder(folder).then(onFolder)}
      onZip={upload}
      onError={setError}
      onCompile={compile}
    >
      {folders.length > 0 && (
        <section className="saved">
          <h2>논문 폴더</h2>
          {folders.map(({ key, name, openedAt }) => (
            <div className="saved-project" key={key}>
              <a href={`#/folder/${key}`}>
                <span>{name}</span>
                <small>{date(openedAt)}</small>
              </a>
              <ConfirmButton question="목록에서 뺄까요?" label={`${name} 목록에서 빼기`} onConfirm={() => void forget(key)}>빼기</ConfirmButton>
            </div>
          ))}
        </section>
      )}
      {saved.length > 0 && (
        <section className="saved">
          <h2>ZIP으로 만든 프로젝트</h2>
          {saved.map((item) => (
            <div className="saved-project" key={item.id}>
              <a href={`#/${item.id}`} aria-current={item.id === project?.id}>
                <span>{item.name}</span>
                <small>
                  피드백 {item.feedbackCount}개 · {date(item.updatedAt)}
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
    </SetupView>
  )
}
