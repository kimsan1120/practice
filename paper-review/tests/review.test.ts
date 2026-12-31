import { expect, test } from 'vitest'
import { mergeReviews, readReview, writeReview, type ReviewFile } from '../shared/review.ts'
import { DEFAULT_COLORS, DEFAULT_LABELS, type Feedback } from '../shared/types.ts'

const feedback = (id: string, comment = ''): Feedback => ({
  id, mark: 'yellow', text: 't', comment, highlightDeleted: false,
  anchor: { page: 1, offset: 0, areas: [{ page: 1, rects: [[0, 0, 1, 1]] }] },
  source: { file: 'main.tex', lineStart: 1, lineEnd: 1 },
})
const review = (...feedbacks: Feedback[]): ReviewFile => ({
  version: { build: 'b', digest: 'd', number: 1, compiledAt: '2026-01-01T00:00:00Z', sources: { 'main.tex': 'h' } },
  labels: DEFAULT_LABELS, colors: DEFAULT_COLORS, feedbacks,
})

test('reads back what it wrote, and refuses anything else', () => {
  const written = review({ ...feedback('a'), context: { before: 'x', after: 'y' } }, { ...feedback('b'), outdated: { now: null } })
  expect(readReview(writeReview(written))).toEqual(written)
  for (const text of ['', '{', '{"format":1}', '{"format":2}', writeReview(written).slice(0, -20)]) expect(readReview(text)).toBeNull()
})

test('brings together changes made on two computers', () => {
  const base = review(feedback('kept'), feedback('here'), feedback('there'), feedback('gone here'), feedback('gone there'))
  const ours = review(feedback('kept'), feedback('here', 'ours'), feedback('there'), feedback('gone there'), feedback('new here'))
  const theirs = {
    ...review(feedback('kept'), feedback('here'), feedback('there', 'theirs'), feedback('gone here'), feedback('new there')),
    labels: { ...DEFAULT_LABELS, red: '근거 필요' },
  }
  const merged = mergeReviews(base, ours, theirs)
  expect(merged.feedbacks.map(({ id, comment }) => id + (comment && `: ${comment}`)).sort()).toEqual(
    ['here: ours', 'kept', 'new here', 'new there', 'there: theirs'],
  )
  expect(merged.labels.red).toBe('근거 필요')
})
