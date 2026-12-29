import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { markLabel, recolor } from '../shared/feedback.ts'
import {
  COLORS, DEFAULT_LABELS, PALETTE, STRIKE_LABEL, type Color, type Colors, type Legend,
} from '../shared/types.ts'

/** Makes the project's colours available to everything inside the element. */
export const colorVariables = (colors: Colors) =>
  Object.fromEntries(COLORS.map((color) => [`--${color}`, colors[color]])) as CSSProperties

interface PaletteProps {
  value: string
  onPick: (value: string) => void
}

export function Palette({ value, onPick }: PaletteProps) {
  return (
    <div className="palette" role="group" aria-label="색상">
      {PALETTE.map((choice) => (
        <button
          key={choice.value}
          type="button"
          className="swatch"
          style={{ background: choice.value }}
          title={choice.name}
          aria-label={choice.name}
          aria-pressed={choice.value === value}
          onClick={() => onPick(choice.value)}
        />
      ))}
    </div>
  )
}

interface Props {
  legend: Legend
  onChange: (legend: Legend) => void
}

/** The strip along the bottom: what each colour means. Clicking an entry changes its name and colour. */
export function LegendBar({ legend, onChange }: Props) {
  const [editing, setEditing] = useState<Color | null>(null)
  return (
    <ul className="legend" aria-label="색상별 피드백 유형">
      {COLORS.map((color) => (
        <li key={color}>
          <button
            type="button"
            className="entry"
            data-legend={color}
            title="이름과 색상 바꾸기"
            aria-expanded={editing === color}
            onClick={() => setEditing(editing === color ? null : color)}
          >
            <span className="swatch" data-mark={color} />
            <span>{markLabel(color, legend.labels)}</span>
          </button>
          {editing === color && (
            <Editor color={color} legend={legend} onChange={onChange} onClose={() => setEditing(null)} />
          )}
        </li>
      ))}
      <li className="entry">
        <span className="swatch" data-mark="strike" />
        <span>{STRIKE_LABEL}</span>
      </li>
    </ul>
  )
}

function Editor({ color, legend, onChange, onClose }: Props & { color: Color; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const { labels, colors } = legend
  const rename = (label: string) => onChange({ ...legend, labels: { ...labels, [color]: label } })

  // Opens above its entry, moved left as far as needed to stay on screen.
  useLayoutEffect(() => {
    const overflow = box.current!.getBoundingClientRect().right - (innerWidth - 8)
    if (overflow > 0) box.current!.style.marginLeft = `${-overflow}px`
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!box.current!.parentElement!.contains(event.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [onClose])

  return (
    <div
      ref={box}
      className="legend-editor"
      role="dialog"
      aria-label="이름과 색상 바꾸기"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' && (event.key !== 'Enter' || event.nativeEvent.isComposing)) return
        if (event.key === 'Enter' && !(event.target instanceof HTMLInputElement)) return
        event.stopPropagation()
        onClose()
      }}
    >
      <input
        autoFocus
        value={labels[color]}
        placeholder={DEFAULT_LABELS[color]}
        maxLength={100}
        aria-label="이름"
        onFocus={(event) => event.target.select()}
        onChange={(event) => rename(event.target.value)}
      />
      <Palette value={colors[color]} onPick={(value) => onChange({ ...legend, colors: recolor(colors, color, value) })} />
    </div>
  )
}
