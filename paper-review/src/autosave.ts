import { useEffect, useMemo, useState } from 'react'

export type SaveState = 'saved' | 'saving' | 'error'

export const TYPING_PAUSE = 400
const RETRY_DELAY = 3000

type Send = (keepalive: boolean) => Promise<void>

/** Sends changes to the server one at a time. A newer change to the same thing replaces one that is still waiting. */
class Autosave {
  private readonly pending = new Map<string, Send>()
  private sending: [string, Send] | null = null
  private timer = 0

  constructor(private readonly report: (state: SaveState) => void) {}

  /** `key` names what is being changed. */
  save = (key: string, send: Send, delay = 0) => {
    this.pending.set(key, send)
    this.report('saving')
    this.schedule(delay)
  }

  /** The page is going away: send everything that is not confirmed yet, without waiting. */
  flush = () => {
    if (this.sending && !this.pending.has(this.sending[0])) this.pending.set(...this.sending)
    for (const send of this.pending.values()) send(true).catch(() => {})
  }

  private schedule(delay: number) {
    clearTimeout(this.timer)
    this.timer = window.setTimeout(this.drain, delay)
  }

  private drain = async () => {
    if (this.sending) return
    for (const [key, send] of this.pending) {
      this.pending.delete(key)
      this.sending = [key, send]
      try {
        await send(false)
      } catch {
        if (!this.pending.has(key)) this.pending.set(key, send)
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

export function useAutosave() {
  const [state, setState] = useState<SaveState>('saved')
  const autosave = useMemo(() => new Autosave(setState), [])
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
  return { saveState: state, save: autosave.save }
}
