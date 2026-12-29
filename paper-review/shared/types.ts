export const COLORS = ['yellow', 'blue', 'green', 'red', 'purple'] as const
export type Color = (typeof COLORS)[number]
export type Mark = Color | 'strike'
export type Labels = Record<Color, string>

export const DEFAULT_LABELS: Labels = {
  yellow: '내용 수정',
  blue: '설명 보완',
  green: '문법 및 표현 수정',
  red: '논리적 오류',
  purple: 'Reference 추가',
}

export const STRIKE_LABEL = '내용 삭제 요청'

/** [x, y, width, height] in PDF points, measured from the top-left corner of the page. */
export type Rect = [number, number, number, number]

export interface PageRects {
  page: number
  rects: Rect[]
}

/** Where a selection sits in the compiled paper. `offset` counts characters in the page's reading order. */
export interface Anchor {
  page: number
  offset: number
  areas: PageRects[]
}

export interface Source {
  file: string
  lineStart: number
  lineEnd: number
}

export interface Feedback {
  id: string
  mark: Mark
  text: string
  comment: string
  anchor: Anchor
  source: Source
  highlightDeleted: boolean
}

export interface TexFile {
  path: string
  /** False for files that TeX read but that print nothing themselves, such as macro definitions. */
  printed: boolean
}

export interface Heading {
  file: string
  title: string
  page: number
  rect: Rect
}

/** `downloading`: the first compile is waiting for the LaTeX environment to arrive. */
export type Status = 'uploaded' | 'downloading' | 'compiling' | 'failed' | 'ready'

export const isBusy = (status?: Status) => status === 'downloading' || status === 'compiling'

export interface Project {
  id: string
  name: string
  updatedAt: string
  status: Status
  error: string | null
  labels: Labels
  /** Project TEX files in the order they appear in the paper. */
  files: TexFile[]
  headings: Heading[]
  feedbacks: Feedback[]
}

export type ProjectSummary = Pick<Project, 'id' | 'name' | 'updatedAt' | 'status'> & { feedbackCount: number }

/** The selected part of one printed line. */
export interface PrintedLine extends PageRects {
  text: string
}

export interface LocateResponse {
  text: string
  source: Source
  areas: PageRects[]
}
