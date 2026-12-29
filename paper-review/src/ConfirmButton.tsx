import { useEffect, useState } from 'react'

const PATIENCE = 4000

interface Props {
  children: string
  /** Replaces the text after the first click. */
  question: string
  label?: string
  disabled?: boolean
  onConfirm: () => void
}

/** For what cannot be undone: the first click asks, the second one does it. */
export function ConfirmButton({ children, question, label, disabled, onConfirm }: Props) {
  const [asking, setAsking] = useState(false)

  useEffect(() => {
    if (!asking) return
    const timer = setTimeout(() => setAsking(false), PATIENCE)
    return () => clearTimeout(timer)
  }, [asking])

  return (
    <button
      type="button"
      className="confirm"
      data-asking={asking}
      aria-label={asking ? undefined : label}
      disabled={disabled}
      onBlur={() => setAsking(false)}
      onClick={(event) => {
        if (event.detail > 1) return // a double click is one intention, not two
        setAsking(!asking)
        if (asking) onConfirm()
      }}
    >
      {asking ? question : children}
    </button>
  )
}
