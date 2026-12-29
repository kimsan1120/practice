export const COLORS = ['yellow', 'blue', 'green', 'red', 'purple'] as const
export type Color = (typeof COLORS)[number]
export type Mark = Color | 'strike'
export type Labels = Record<Color, string>
export type Colors = Record<Color, string>

/** What each highlight means and looks like. `Color` only names a slot: both can be changed at any time. */
export interface Legend {
  labels: Labels
  colors: Colors
}

export const DEFAULT_LABELS: Labels = {
  yellow: '내용 수정',
  blue: '설명 보완',
  green: '문법 및 표현 수정',
  red: '논리적 오류',
  purple: 'Reference 추가',
}

/** Light enough for the text underneath to stay readable, and different enough to tell apart. */
export const PALETTE = [
  { value: '#ffe15a', name: '노란색' },
  { value: '#ffc078', name: '주황색' },
  { value: '#ffa8a1', name: '빨간색' },
  { value: '#ffb0dc', name: '분홍색' },
  { value: '#d3b5ff', name: '보라색' },
  { value: '#93cbff', name: '파란색' },
  { value: '#7fe0dc', name: '청록색' },
  { value: '#9be5a4', name: '초록색' },
  { value: '#d3ee6e', name: '연두색' },
  { value: '#e0c9a0', name: '갈색' },
]

export const DEFAULT_COLORS: Colors = {
  yellow: '#ffe15a',
  blue: '#93cbff',
  green: '#9be5a4',
  red: '#ffa8a1',
  purple: '#d3b5ff',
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

export interface Project extends Legend {
  id: string
  name: string
  updatedAt: string
  status: Status
  error: string | null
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
