import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { markLabel } from '../shared/feedback.ts'
import { COLORS, type Labels, type Mark, type PageRects, type Rect } from '../shared/types.ts'

const GAP = 8

interface Props {
  place: (page: number, rect: Rect) => { left: number; top: number; width: number; height: number } | null
  container: RefObject<HTMLDivElement | null>
  areas: PageRects[]
  mark: Mark | null
  labels: Labels
  /** When a highlight gets a new range its type stays, so there is nothing to choose. */
  fixedMark: boolean
  /** A mark is chosen and the place in the TEX source is known. */
  ready: boolean
  error: string
  onMark: (mark: Mark) => void
  onCancel: () => void
  onConfirm: () => void
}

export function SelectionMenu(props: Props) {
  const { place, container, areas, mark, labels, fixedMark, ready, error, onMark, onCancel, onConfirm } = props
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: 0, top: 0 })

  // Sits below the selection, or above it when there is no room, and always within view.
  useLayoutEffect(() => {
    const view = container.current!
    const first = place(areas[0].page, areas[0].rects[0])
    const lastArea = areas[areas.length - 1]
    const last = place(lastArea.page, lastArea.rects[lastArea.rects.length - 1])
    if (!first || !last) return
    const { offsetWidth, offsetHeight } = menu.current!
    const bottom = view.scrollTop + view.clientHeight
    let top = last.top + last.height + GAP
    if (top + offsetHeight > bottom - GAP) top = first.top - offsetHeight - GAP
    top = Math.min(Math.max(top, view.scrollTop + GAP), bottom - offsetHeight - GAP)
    const right = view.scrollLeft + view.clientWidth
    const left = Math.min(Math.max(last.left, view.scrollLeft + GAP), right - offsetWidth - GAP)
    setPosition((old) => (Math.abs(old.left - left) + Math.abs(old.top - top) < 1 ? old : { left, top }))
  })

  const label = (value: Mark) => markLabel(value, labels)

  return (
    <div
      ref={menu}
      className="selection-menu"
      role="dialog"
      aria-label="하이라이트 선택"
      style={position}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.preventDefault()}
    >
      {!fixedMark && (
        <div className="marks">
          {[...COLORS, 'strike' as const].map((value) => (
            <button
              key={value}
              className="swatch"
              data-mark={value}
              aria-pressed={mark === value}
              aria-label={label(value)}
              title={label(value)}
              onClick={() => onMark(value)}
            />
          ))}
        </div>
      )}
      <p>{error || (fixedMark ? '이 범위로 바꿀까요?' : mark ? label(mark) : '색상 또는 취소선을 선택하세요')}</p>
      <div className="actions">
        <button onClick={onCancel}>취소</button>
        <button className="primary" disabled={!ready} onClick={onConfirm}>확정</button>
      </div>
    </div>
  )
}
