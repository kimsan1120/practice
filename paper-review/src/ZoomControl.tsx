const MIN = 50
const MAX = 300
const STEP = 10
const STORAGE_KEY = 'paper-review:zoom'

const clamp = (percent: number) => Math.min(Math.max(percent, MIN), MAX)

/** The size chosen last time, in percent. */
export const savedZoom = () => clamp(Number(localStorage.getItem(STORAGE_KEY)) || 100)

interface Props {
  /** In percent; 100 fills the width of the pane. */
  zoom: number
  onZoom: (percent: number) => void
}

export function ZoomControl({ zoom, onZoom }: Props) {
  const change = (percent: number) => {
    localStorage.setItem(STORAGE_KEY, String(clamp(percent)))
    onZoom(clamp(percent))
  }
  return (
    <div className="zoom" role="group" aria-label="논문 크기">
      <button type="button" aria-label="작게" disabled={zoom <= MIN} onClick={() => change(zoom - STEP)}>−</button>
      <input
        type="range"
        min={MIN}
        max={MAX}
        step={5}
        value={zoom}
        aria-label="논문 크기"
        aria-valuetext={`${zoom}%`}
        onChange={(event) => change(Number(event.target.value))}
      />
      <button type="button" aria-label="크게" disabled={zoom >= MAX} onClick={() => change(zoom + STEP)}>+</button>
      <button type="button" className="percent" title="화면 너비에 맞추기" onClick={() => change(100)}>{zoom}%</button>
    </div>
  )
}
