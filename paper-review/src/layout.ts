import { useEffect, useState } from 'react'

/** What the left side shows. */
export type Mode = 'feedback' | 'source' | 'both'

export interface Layout {
  /** Whether the list of TEX files has its place. Otherwise it only comes out when the pointer is at the left edge. */
  files: boolean
  mode: Mode
  /** With both, which one is on top. */
  top: 'feedback' | 'source'
  /** Width of the left side in pixels, once it has been changed. */
  width: number | null
  /** Share of the height that the upper one of both gets. */
  split: number
}

const STORAGE_KEY = 'paper-review:layout'
const DEFAULT: Layout = { files: true, mode: 'feedback', top: 'feedback', width: null, split: 0.5 }

/** The arrangement of the screen, as it was left last time. */
export function useLayout() {
  const [layout, setLayout] = useState<Layout>(() => ({ ...DEFAULT, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') }))
  useEffect(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(layout)), [layout])
  const change = (next: Partial<Layout>) => setLayout((old) => ({ ...old, ...next }))
  return [layout, change] as const
}
