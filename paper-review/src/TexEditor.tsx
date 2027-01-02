import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { Annotation, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state'
import { Decoration, EditorView, highlightActiveLine, keymap, lineNumbers, type DecorationSet } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { useEffect, useRef, useState } from 'react'
import { findPrinted, follow, type Range } from '../shared/place.ts'
import type { Source } from '../shared/types.ts'
import { getSource } from './api.ts'
import { TYPING_PAUSE } from './autosave.ts'
import { describe, FolderError, type PaperFolder } from './folder.ts'

const CHECK_INTERVAL = 3000 // between looks at the file

/** Printed text to bring up in the editor. Every request is a new object. */
export interface Spot {
  /** The compiled paper that `source` refers to. */
  projectId: string
  source: Source
  text: string
  /** Puts the cursor there, ready for typing. */
  focus: boolean
}

interface Props {
  folder: PaperFolder
  path: string
  spot: Spot | null
  hidden: boolean
  save: (key: string, send: () => Promise<void>, delay?: number) => void
}

/** A file that has been opened. Its text on disk is known, and its editor state keeps what can be undone. */
interface Opened {
  disk: string
  state: EditorState
  /** The file was changed elsewhere, while there were changes here. Nothing is saved until one of them is chosen. */
  conflict: boolean
}

const setPlace = StateEffect.define<Range | null>()
const place = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(setPlace)) continue
      if (!effect.value || effect.value[0] === effect.value[1]) return Decoration.none
      return Decoration.set(Decoration.mark({ class: 'place' }).range(...effect.value))
    }
    return marks.map(transaction.changes)
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** On changes that come from the file instead of from typing. */
const fromDisk = Annotation.define<boolean>()

const colours = HighlightStyle.define([
  { tag: tags.comment, color: '#6c7587' },
  { tag: [tags.tagName, tags.keyword], color: '#1f4fc4' },
  { tag: [tags.atom, tags.string, tags.special(tags.variableName)], color: '#8a3ab0' },
  { tag: tags.number, color: '#9a5200' },
])

/** The TEX file itself, in the paper folder. What is typed is saved there. */
export function TexEditor({ folder, path, spot, hidden, save }: Props) {
  const parent = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const files = useRef(new Map<string, Opened>())
  /** The file that is in the editor now, which takes a moment to follow `path`. */
  const [shown, setShown] = useState('')
  const shownNow = useRef('')
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState('')

  const textOf = (file: string) => {
    const { state } = files.current.get(file)!
    return (file === shownNow.current ? view.current!.state : state).doc.toString()
  }
  const write = (file: string) => async () => {
    const opened = files.current.get(file)!
    const text = textOf(file)
    if (text === opened.disk) return
    if (!opened.conflict) {
      if (await folder.writeSource(file, opened.disk, text)) return void (opened.disk = text)
      await compare(file)
    }
    if (opened.conflict) throw new FolderError(`${file}: 다른 곳에서도 바뀐 파일입니다. 어느 쪽을 남길지 먼저 골라 주세요.`)
  }

  /** Brings the editor and the file on disk together, after either may have changed. */
  const compare = async (file: string) => {
    const disk = await folder.readSource(file)
    const opened = files.current.get(file)
    if (!opened || disk === opened.disk) return
    const text = textOf(file)
    if (text === opened.disk) apply(file, disk)
    else if (text !== disk) return mark(file, true)
    opened.disk = disk
    mark(file, false)
  }

  const mark = (file: string, conflict: boolean) => {
    files.current.get(file)!.conflict = conflict
    if (file === shownNow.current) setConflict(conflict)
  }

  /** Changes only the part that differs, so that the cursor and the view stay where they are. */
  const apply = (file: string, text: string) => {
    const opened = files.current.get(file)!
    const old = textOf(file)
    let from = 0
    while (from < old.length && from < text.length && old[from] === text[from]) from++
    let tail = 0
    while (tail < old.length - from && tail < text.length - from && old.at(-1 - tail) === text.at(-1 - tail)) tail++
    const change = {
      changes: { from, to: old.length - tail, insert: text.slice(from, text.length - tail) },
      annotations: [fromDisk.of(true), Transaction.addToHistory.of(false)],
    }
    if (file === shownNow.current) view.current!.dispatch(change)
    else opened.state = opened.state.update(change).state
  }

  const settle = (keepMine: boolean) => {
    const file = shownNow.current
    const choose = async () => {
      const opened = files.current.get(file)!
      const disk = await folder.readSource(file)
      if (!keepMine) apply(file, disk)
      opened.disk = disk
      mark(file, false)
      if (keepMine) save(`tex:${file}`, write(file))
    }
    choose().catch((error) => setError(describe(error)))
  }

  const typed = useRef<() => void>(() => {})
  useEffect(() => {
    typed.current = () => save(`tex:${shownNow.current}`, write(shownNow.current), TYPING_PAUSE)
  })

  useEffect(() => {
    const editor = new EditorView({ parent: parent.current! })
    view.current = editor
    return () => editor.destroy()
  }, [])

  // The file that is asked for.
  useEffect(() => {
    let current = true
    const open = async () => {
      const text = await folder.readSource(path)
      if (!current) return
      const before = files.current.get(shownNow.current)
      if (before) before.state = view.current!.state
      if (!files.current.has(path)) {
        const extensions = [
          lineNumbers(), history(), highlightActiveLine(), EditorView.lineWrapping, place,
          StreamLanguage.define(stex), syntaxHighlighting(colours),
          // Everything is saved by itself, so the usual keys for it only have to keep the browser from saving the page.
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab, { key: 'Mod-s', run: () => true }]),
          EditorView.contentAttributes.of({ 'aria-label': 'TEX 수정' }),
          EditorView.updateListener.of(({ docChanged, transactions }) => {
            if (docChanged && !transactions.some((transaction) => transaction.annotation(fromDisk))) typed.current()
          }),
        ]
        files.current.set(path, { disk: text, state: EditorState.create({ doc: text, extensions }), conflict: false })
      }
      const opened = files.current.get(path)!
      shownNow.current = path
      view.current!.setState(opened.state)
      setError('')
      setConflict(opened.conflict)
      setShown(path)
      await compare(path)
    }
    setShown('')
    if (path) open().catch((error) => current && setError(describe(error)))
    return () => void (current = false)
  }, [folder, path])

  useEffect(() => {
    if (!shown || hidden) return
    const look = () => {
      // The file can be missing for a moment while it is being replaced.
      if (document.visibilityState === 'visible') compare(shown).catch(() => {})
    }
    const timer = setInterval(look, CHECK_INTERVAL)
    return () => clearInterval(timer)
  }, [shown, hidden])

  // The place that is asked for. The paper may have been edited since it was compiled, so it is looked for in both versions.
  useEffect(() => {
    if (!spot || hidden || shown !== spot.source.file) return
    let current = true
    const show = async () => {
      const compiled = await getSource(spot.projectId, shown)
      if (!current) return
      const editor = view.current!
      const text = editor.state.doc.toString()
      const range = follow(compiled, text, findPrinted(compiled, spot.text, spot.source))
      const line = editor.state.doc.line(Math.min(spot.source.lineStart, editor.state.doc.lines))
      const [start] = range ?? [line.from]
      editor.dispatch({
        effects: [setPlace.of(range), EditorView.scrollIntoView(start, { y: 'center' })],
        selection: spot.focus ? { anchor: start } : undefined,
      })
      if (spot.focus) editor.focus()
    }
    show().catch((error) => current && setError(describe(error)))
    return () => void (current = false)
  }, [spot, shown, hidden])

  // Closing the page within the moment before something typed is saved would lose it.
  useEffect(() => {
    const onLeave = (event: BeforeUnloadEvent) => {
      if ([...files.current].some(([file, { disk }]) => textOf(file) !== disk)) event.preventDefault()
    }
    window.addEventListener('beforeunload', onLeave)
    return () => window.removeEventListener('beforeunload', onLeave)
  }, [])

  return (
    <section className="tex" hidden={hidden} aria-label="TEX 수정">
      {error && <p className="notice" role="alert">{error}</p>}
      {conflict && (
        <div className="notice" role="alert">
          <p>이 파일이 다른 곳에서도 바뀌어 저장을 멈췄습니다. 어느 쪽을 남길까요?</p>
          <button onClick={() => settle(true)}>여기에서 수정한 내용</button>
          <button onClick={() => settle(false)}>다른 곳에서 바뀐 내용</button>
        </div>
      )}
      <div className="source" ref={parent} inert={!shown || !!error} />
    </section>
  )
}
