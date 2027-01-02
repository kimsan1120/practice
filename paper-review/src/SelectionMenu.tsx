import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { markLabel } from '../shared/feedback.ts'
import { COLORS, type Labels, type Mark, type PageRects, type Rect } from '../shared/types.ts'

const GAP = 8

interface Props {
  place: (page: number, rect: Rect) => { left: number; top: number; width: number; height: number } | null
  container: RefObject<HTMLDivElement | null>
  areas: PageRects[]
  labels: Labels
  /** Whether the TEX source can be edited too. If not, there is only the choice of a mark. */
  canEdit: boolean
  /** Something has been chosen, and only the place in the TEX source is still being looked up. */
  waiting: boolean
  error: string
  onEdit: () => void
  onMark: (mark: Mark) => void
}

/** What to do with the selected text: edit it, or highlight it, which takes one more click for the mark. */
export function SelectionMenu({ place, container, areas, labels, canEdit, waiting, error, onEdit, onMark }: Props) {
  const [marking, setMarking] = useState(!canEdit)
  const [hovered, setHovered] = useState<Mark | null>(null)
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
      aria-label="선택한 문장"
      style={position}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.preventDefault()}
    >
      {error || waiting ? (
        <p>{error || 'TEX에서 위치를 찾는 중…'}</p>
      ) : marking ? (
        <>
          <div className="marks">
            {[...COLORS, 'strike' as const].map((value) => (
              <button
                key={value}
                className="swatch"
                data-mark={value}
                aria-label={label(value)}
                onPointerEnter={() => setHovered(value)}
                onPointerLeave={() => setHovered(null)}
                onClick={() => onMark(value)}
              />
            ))}
          </div>
          <p>{hovered ? label(hovered) : '색상 또는 취소선을 선택하세요'}</p>
        </>
      ) : (
        <div className="actions">
          <button onClick={onEdit}>수정</button>
          <button onClick={() => setMarking(true)}>하이라이트</button>
        </div>
      )}
    </div>
  )
}
