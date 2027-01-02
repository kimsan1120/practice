import type { KeyboardEvent, PointerEvent } from 'react'

const STEP = 24 // pixels for an arrow key

interface Props {
  /** The direction in which the line runs. */
  orientation: 'vertical' | 'horizontal'
  label: string
  /** Gets the pointer's distance in pixels from the start of the element that holds the divider, and the size of that. */
  onMove: (position: number, size: number) => void
}

/** A line between two areas that can be dragged to change their sizes. */
export function Divider({ orientation, label, onMove }: Props) {
  const vertical = orientation === 'vertical'
  const move = (divider: HTMLElement, x: number, y: number) => {
    const box = divider.parentElement!.getBoundingClientRect()
    if (vertical) onMove(x - box.left, box.width)
    else onMove(y - box.top, box.height)
  }
  const onPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (event.type === 'pointerdown') {
      event.preventDefault() // no text gets selected on the way
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event.currentTarget, event.clientX, event.clientY)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowLeft: -STEP, ArrowUp: -STEP, ArrowRight: STEP, ArrowDown: STEP }[event.key]
    if (!step) return
    event.preventDefault()
    const { left, top } = event.currentTarget.getBoundingClientRect()
    move(event.currentTarget, left + step, top + step)
  }
  return (
    <div
      className="divider"
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={label}
      onPointerDown={onPointer}
      onPointerMove={onPointer}
      onKeyDown={onKeyDown}
    />
  )
}
