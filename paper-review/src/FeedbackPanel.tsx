import { useEffect, useRef } from 'react'
import { displayName, feedbacksOf, lineRange, markLabel } from '../shared/feedback.ts'
import type { Feedback, Labels, TexFile } from '../shared/types.ts'
import { ConfirmButton } from './ConfirmButton.tsx'

interface Props {
  files: TexFile[]
  feedbacks: Feedback[]
  labels: Labels
  activeFile: string
  activeId: string
  retargetId: string
  onFile: (path: string) => void
  onOpen: (feedback: Feedback) => void
  onComment: (feedback: Feedback, comment: string) => void
  onDeleteHighlight: (feedback: Feedback) => void
  onRetarget: (feedback: Feedback) => void
  onDelete: (feedback: Feedback) => void
}

export function FeedbackPanel({ files, feedbacks, labels, activeFile, activeId, ...actions }: Props) {
  const all = feedbacksOf(activeFile, feedbacks)
  const items = all.filter((f) => !f.outdated)
  const outdated = all.filter((f) => f.outdated)
  return (
    <section className="panel" aria-label="피드백">
      <nav aria-label="TEX 파일">
        {files.map(({ path }) => {
          const count = feedbacksOf(path, feedbacks).length
          return (
            <button key={path} title={path} aria-current={path === activeFile} onClick={() => actions.onFile(path)}>
              <span>{displayName(path, files)}</span>
              {count > 0 && <small>{count}</small>}
            </button>
          )
        })}
      </nav>
      <div className="cards" key={activeFile}>
        <h2>{displayName(activeFile, files)}</h2>
        {items.map((feedback, i) => (
          <Card
            key={feedback.id}
            feedback={feedback}
            title={`피드백 ${i + 1}`}
            type={markLabel(feedback.mark, labels)}
            active={feedback.id === activeId}
            retargeting={feedback.id === actions.retargetId}
            {...actions}
          />
        ))}
        {!items.length && <p className="empty">PDF에서 문장을 드래그하면 이 파일의 피드백이 여기에 쌓입니다.</p>}
        {outdated.length > 0 && (
          <div className="outdated">
            <h2>이전 버전 피드백</h2>
            <p>문장이 바뀌어 feedback.md에서 빠졌습니다. 잘 고쳐졌으면 삭제하고, 더 고칠 곳이 있으면 범위를 다시 지정하세요.</p>
          </div>
        )}
        {outdated.map((feedback) => (
          <Card
            key={feedback.id}
            feedback={feedback}
            title="이전 피드백"
            type={markLabel(feedback.mark, labels)}
            active={feedback.id === activeId}
            retargeting={feedback.id === actions.retargetId}
            {...actions}
          />
        ))}
      </div>
    </section>
  )
}

interface CardProps extends Pick<Props, 'onOpen' | 'onComment' | 'onDeleteHighlight' | 'onRetarget' | 'onDelete'> {
  feedback: Feedback
  title: string
  type: string
  active: boolean
  retargeting: boolean
}

function Card({ feedback, title, type, active, retargeting, ...actions }: CardProps) {
  const card = useRef<HTMLElement>(null)
  const comment = useRef<HTMLTextAreaElement>(null)
  const { text, mark, highlightDeleted, source, outdated } = feedback

  // A card that becomes active because its highlight was just confirmed is ready to be written in.
  useEffect(() => {
    if (!active) return
    card.current!.scrollIntoView({ block: 'nearest' })
    if (!card.current!.contains(document.activeElement)) comment.current!.focus({ preventScroll: true })
  }, [active])

  return (
    <article ref={card} className="card" data-active={active} onClick={() => actions.onOpen(feedback)}>
      <header>
        <h3>{title}</h3>
        {highlightDeleted ? (
          <span className="type">### 지운 피드백 ###</span>
        ) : (
          <span className="type">
            <span className="swatch" data-mark={mark} />
            {type}
          </span>
        )}
        {outdated?.now !== null && <small title={source.file}>{lineRange(source)}</small>}
      </header>
      <blockquote>
        <span data-mark={highlightDeleted || outdated ? undefined : mark}>{text}</span>
      </blockquote>
      {outdated && (
        <div className="now">
          <h4>{outdated.now ? '지금 문장' : outdated.now === '' ? '문장이 삭제되었습니다' : '새 PDF에서 이 문장의 자리를 찾지 못했습니다'}</h4>
          {outdated.now && <blockquote>{outdated.now}</blockquote>}
        </div>
      )}
      <div className="comment" data-value={feedback.comment}>
        <textarea
          ref={comment}
          rows={1}
          value={feedback.comment}
          placeholder="피드백을 작성하세요"
          aria-label={title}
          onChange={(event) => actions.onComment(feedback, event.target.value)}
        />
      </div>
      <footer onClick={(event) => event.stopPropagation()}>
        {!highlightDeleted && (
          <>
            <button aria-pressed={retargeting} onClick={() => actions.onRetarget(feedback)}>
              {retargeting ? '범위 지정 취소' : '범위 다시 지정'}
            </button>
            {!outdated && <button onClick={() => actions.onDeleteHighlight(feedback)}>하이라이트 삭제</button>}
          </>
        )}
        <ConfirmButton question="정말 삭제할까요?" onConfirm={() => actions.onDelete(feedback)}>피드백 삭제</ConfirmButton>
      </footer>
    </article>
  )
}
