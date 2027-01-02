/** Helpers for reading TEX source as text. */
import { condense } from './text.ts'

const COMMENT = /(?<!\\)((?:\\\\)*)%.*$/
const COMMENTS = new RegExp(COMMENT, 'gm')

export const stripComments = (tex: string) =>
  tex
    .split('\n')
    .map((line) => line.replace(COMMENT, '$1'))
    .join('\n')

// Commands whose arguments are not printed where they stand.
const SILENT =
  /\\(?:[a-zA-Z]*cite[a-zA-Z]*|[a-zA-Z]*ref|label|input|include|subfile|includegraphics|bibliography|bibliographystyle|begin|end|vspace|hspace|setlength|href)\*?(?:\s*\[[^\]]*\])*\s*\{[^}]*\}/g
const COMMAND = /\\(?:[a-zA-Z@]+\*?|.)/g

export interface SourceIndex {
  /** What the source prints, condensed. */
  text: string
  /** Where in the source each character of `text` comes from. */
  offsets: number[]
  /** Line number (from 1) of each character in `text`. */
  lines: number[]
}

export function indexSource(tex: string): SourceIndex {
  const blank = (match: string) => match.replace(/[^\n]/g, ' ')
  // \'e and \"{o} print one accented letter: keep the letter, drop the accent.
  const accents = /\\['"`^~=.](?=[a-zA-Z{])/g
  const visible = tex
    .replace(COMMENTS, (comment, backslashes: string) => backslashes + blank(comment.slice(backslashes.length)))
    .replace(SILENT, blank)
    .replace(accents, blank)
    .replace(COMMAND, blank)
  let text = ''
  let line = 1
  const offsets: number[] = []
  const lines: number[] = []
  // Hangul that is stored in parts, as macOS likes to do, only makes sense as a whole.
  for (const { 0: part, index } of visible.matchAll(/[\u1100-\u11ff]+|./gsu)) {
    if (part === '\n') line++
    for (const character of /^[a-z0-9 ]$/.test(part) ? part.trim() : condense(part)) {
      text += character
      for (let n = 0; n < character.length; n++) {
        offsets.push(index)
        lines.push(line)
      }
    }
  }
  return { text, offsets, lines }
}

/** Line ranges where `needle` (condensed) occurs. */
export function findInSource(index: SourceIndex, needle: string): { lineStart: number; lineEnd: number }[] {
  const found = []
  for (let at = index.text.indexOf(needle); at >= 0; at = index.text.indexOf(needle, at + 1)) {
    found.push({ lineStart: index.lines[at], lineEnd: index.lines[at + needle.length - 1] })
  }
  return found
}

export interface SectionCommand {
  title: string
  lineStart: number
  lineEnd: number
}

export function findSections(tex: string): SectionCommand[] {
  const source = stripComments(tex)
  const command = /\\(?:part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\]\s*)?\{/g
  const lineAt = (offset: number) => source.slice(0, offset).split('\n').length
  const sections: SectionCommand[] = []
  for (let match = command.exec(source); match; match = command.exec(source)) {
    const start = command.lastIndex
    let depth = 1
    let end = start
    for (; end < source.length && depth > 0; end++) {
      if (source[end] === '\\') end++
      else if (source[end] === '{') depth++
      else if (source[end] === '}') depth--
    }
    const title = source.slice(start, end - 1).replace(SILENT, ' ').replace(COMMAND, ' ').replace(/[{}$~]/g, ' ')
    sections.push({ title: title.replace(/\s+/g, ' ').trim(), lineStart: lineAt(match.index), lineEnd: lineAt(end) })
  }
  return sections
}

/**
 * Joins printed lines back into a sentence. The source settles what the PDF cannot tell:
 * whether a hyphen at a line end belongs to the word, and whether Hangul was broken inside a word.
 */
export function joinLines(lines: string[], source: string): string {
  const haystack = source.toLowerCase()
  return lines
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .reduce((text, line) => {
      if (!text) return line
      const next = /^[\p{L}\p{N}-]+/u.exec(line)?.[0] ?? ''
      const hyphenated = /([\p{L}\p{N}][\p{L}\p{N}-]*)[-\u2010\u00ad]$/u.exec(text)
      if (hyphenated && next) {
        const keep = haystack.includes(`${hyphenated[1]}-${next}`.toLowerCase())
        return (keep ? text : text.slice(0, -1)) + line
      }
      const last = /[\p{L}\p{N}]+$/u.exec(text)?.[0] ?? ''
      const cjk = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
      if (cjk.test(last.slice(-1)) && cjk.test(next.slice(0, 1)) && haystack.includes(`${last}${next}`.toLowerCase())) {
        return text + line
      }
      return `${text} ${line}`
    }, '')
}
