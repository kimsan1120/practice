import {
  COLORS, DEFAULT_COLORS, DEFAULT_LABELS, PALETTE,
  type Colors, type Context, type Feedback, type FolderBuild, type Labels, type Legend, type Mark, type PageRects, type PrintedLine, type Rect,
} from './types.ts'

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isRect = (value: unknown): value is Rect => Array.isArray(value) && value.length === 4 && value.every(isNumber)
const isArea = (value: unknown): value is PageRects & Json =>
  isObject(value) && isNumber(value.page) && Array.isArray(value.rects) && value.rects.length > 0 && value.rects.every(isRect)
const isAreas = (value: unknown): value is PageRects[] => Array.isArray(value) && value.length > 0 && value.every(isArea)

export function parseSelection(body: unknown): PrintedLine[] | null {
  if (!Array.isArray(body) || !body.length) return null
  const valid = body.every((line) => isArea(line) && typeof line.text === 'string')
  return valid ? body.map(({ page, rects, text }) => ({ page, rects, text })) : null
}

/** Anything missing or unusable falls back to the default. */
export function parseLegend(body: unknown): Legend {
  const { labels, colors } = isObject(body) ? body : {}
  const label = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 100) : '')
  const chosen = isObject(colors) ? colors : {}
  const named = isObject(labels) ? labels : {}
  return {
    labels: Object.fromEntries(COLORS.map((c) => [c, label(named[c]) || DEFAULT_LABELS[c]])) as Labels,
    colors: Object.fromEntries(
      COLORS.map((c) => [c, PALETTE.find(({ value }) => value === chosen[c])?.value ?? DEFAULT_COLORS[c]]),
    ) as Colors,
  }
}

export function parseFeedback(body: unknown): Feedback | null {
  if (!isObject(body) || !isObject(body.anchor) || !isObject(body.source)) return null
  const { id, mark, text, comment, highlightDeleted, context, outdated } = body
  const { page, offset, areas } = body.anchor
  const { file, lineStart, lineEnd } = body.source
  if (typeof id !== 'string' || typeof text !== 'string' || typeof comment !== 'string') return null
  if (typeof highlightDeleted !== 'boolean' || typeof file !== 'string') return null
  if (![...COLORS, 'strike'].includes(mark as Mark) || !isAreas(areas)) return null
  if (![page, offset, lineStart, lineEnd].every(isNumber)) return null
  return {
    id, mark: mark as Mark, text, comment, highlightDeleted,
    anchor: { page, offset, areas } as Feedback['anchor'],
    source: { file, lineStart, lineEnd } as Feedback['source'],
    ...(isContext(context) && { context: { before: context.before, after: context.after } }),
    ...(isObject(outdated) && { outdated: { now: typeof outdated.now === 'string' ? outdated.now : null } }),
  }
}

const isContext = (value: unknown): value is Context & Json =>
  isObject(value) && typeof value.before === 'string' && typeof value.after === 'string'

export const isFolderKey = (key: unknown): key is string => typeof key === 'string' && /^[0-9a-f-]{36}$/.test(key)

export const parseFolderBuild = ({ folder, digest }: Json): FolderBuild | null =>
  isFolderKey(folder) && typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest) ? { key: folder, digest } : null
