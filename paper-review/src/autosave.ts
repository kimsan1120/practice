import { useEffect, useMemo, useState } from 'react'
import type { Feedback } from '../shared/types.ts'
import { saveFeedback } from './api.ts'

export type SaveState = 'saved' | 'saving' | 'error'

export const TYPING_PAUSE = 400
const RETRY_DELAY = 3000

/** Sends changed feedback to the server one request at a time, always with the latest content. */
class Autosave {
  private readonly pending = new Map<string, Feedback>()
  private sending: Feedback | null = null
  private timer = 0

  constructor(
    private readonly projectId: string,
    private readonly report: (state: SaveState) => void,
  ) {}

  save(feedback: Feedback, delay = 0) {
    this.pending.set(feedback.id, feedback)
    this.report('saving')
    this.schedule(delay)
  }

  /** The page is going away: send everything that is not confirmed yet, without waiting. */
  flush = () => {
    if (this.sending && !this.pending.has(this.sending.id)) this.pending.set(this.sending.id, this.sending)
    for (const feedback of this.pending.values()) saveFeedback(this.projectId, feedback, true).catch(() => {})
  }

  private schedule(delay: number) {
    clearTimeout(this.timer)
    this.timer = window.setTimeout(this.drain, delay)
  }

  private drain = async () => {
    if (this.sending) return
    for (const [id, feedback] of this.pending) {
      this.pending.delete(id)
      this.sending = feedback
      try {
        await saveFeedback(this.projectId, feedback)
      } catch {
        if (!this.pending.has(id)) this.pending.set(id, feedback)
        this.sending = null
        this.report('error')
        this.schedule(RETRY_DELAY)
        return
      }
      this.sending = null
    }
    this.report('saved')
  }
}

export function useAutosave(projectId: string) {
  const [state, setState] = useState<SaveState>('saved')
  const autosave = useMemo(() => new Autosave(projectId, setState), [projectId])
  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && autosave.flush()
    window.addEventListener('pagehide', autosave.flush)
    document.addEventListener('visibilitychange', onHide)
    return () => {
      autosave.flush()
      window.removeEventListener('pagehide', autosave.flush)
      document.removeEventListener('visibilitychange', onHide)
    }
  }, [autosave])
  return { saveState: state, save: autosave.save.bind(autosave) as Autosave['save'] }
}
