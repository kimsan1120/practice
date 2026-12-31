import { COLORS, type Feedback, type Labels, type Legend } from './types.ts'
import { parseFeedback, parseLegend } from './validate.ts'

/** What the reviewer has written. */
export interface Review extends Legend {
  feedbacks: Feedback[]
}

/** The version of the paper that the places of all feedback refer to. */
export interface Version {
  /** Id of the compiled paper on the server. Other computers have their own. */
  build: string
  digest: string
  /** Counts up whenever the sources have changed. */
  number: number
  compiledAt: string
  /** Hash of every source file, by path. */
  sources: Record<string, string>
}

/** Contents of review/paper-review.json in the paper folder. */
export interface ReviewFile extends Review {
  version: Version
}

const FORMAT = 1

/** The same review always gives the same text, so that unchanged files are not written again. */
export const writeReview = ({ version, labels, colors, feedbacks }: ReviewFile): string =>
  JSON.stringify({ format: FORMAT, version, labels, colors, feedbacks }) + '\n'

export function readReview(text: string): ReviewFile | null {
  try {
    const { format, version, feedbacks, ...legend } = JSON.parse(text)
    const usable =
      format === FORMAT && typeof version.build === 'string' && typeof version.digest === 'string' &&
      typeof version.number === 'number' && typeof version.compiledAt === 'string' && typeof version.sources === 'object'
    const parsed = (feedbacks as unknown[]).map(parseFeedback)
    if (!usable || parsed.includes(null)) return null
    return { version, ...parseLegend(legend), feedbacks: parsed as Feedback[] }
  } catch {
    return null
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Brings together changes that were made in two places since `base`. Where both changed the same thing, `ours` wins. */
export function mergeReviews(base: Review, ours: Review, theirs: Review): Review {
  const pick = <T>(from: T, our: T, their: T) => (same(our, from) ? their : our)
  const find = ({ feedbacks }: Review, id: string) => feedbacks.find((f) => f.id === id)
  const ids = new Set([...theirs.feedbacks, ...ours.feedbacks].map((f) => f.id))
  return {
    labels: Object.fromEntries(
      COLORS.map((c) => [c, pick(base.labels[c], ours.labels[c], theirs.labels[c])]),
    ) as Labels,
    colors: pick(base.colors, ours.colors, theirs.colors),
    feedbacks: [...ids].map((id) => pick(find(base, id), find(ours, id), find(theirs, id))).filter((f) => f !== undefined),
  }
}
