import { expect, test } from 'vitest'
import { contextOf, findAgain } from '../shared/sentences.ts'
import { condense } from '../shared/text.ts'

const PAPER = [
  'Language models have become a standard tool for scientific writing.',
  'Reviewers still exchange comments through annotated files that lose their connection to the source.',
  'This disconnect forces authors to search for every sentence by hand.',
  'We argue that annotation systems overlook the structure of the manuscript.',
  'Our tool links each comment to the exact line it was written about.',
]
const text = (sentences: string[]) => condense(sentences.join(' '))
const SENTENCE = condense(PAPER[2])

/** Looks for the third sentence of PAPER in another version of it, and returns what stands there. */
function search(version: string[], needle = SENTENCE) {
  const before = text(PAPER)
  const start = before.indexOf(needle)
  const now = text(version)
  const range = findAgain(now, [needle], contextOf(before, start, start + needle.length))
  return range && now.slice(...range)
}
const edited = (change: (sentences: string[]) => void) => {
  const version = [...PAPER]
  change(version)
  return version
}

test('finds a sentence that has moved', () => {
  expect(search(['A new opening paragraph.', ...PAPER])).toBe(SENTENCE)
})

test('finds what has replaced a sentence, also when its neighbours were edited', () => {
  const rewritten = 'Authors therefore have to locate each passage themselves.'
  expect(search(edited((s) => (s[2] = rewritten)))).toBe(condense(rewritten))
  const both = search(edited((s) => ((s[2] = rewritten), (s[3] = 'Existing systems ignore how a paper is organised.'))))
  expect(both).toBe(condense(rewritten + 'Existing systems ignore how a paper is organised.'))
})

test('sees that a sentence was taken out', () => {
  expect(search(edited((s) => s.splice(2, 1)))).toBe('')
})

test('prefers the place over the same words elsewhere', () => {
  const twice = [...PAPER, 'As said before.', PAPER[2]]
  const now = text(twice)
  const context = contextOf(now, now.lastIndexOf(SENTENCE), now.length)
  expect(findAgain(now, [SENTENCE], context)![0]).toBe(now.lastIndexOf(SENTENCE))
  expect(search(edited((s) => ((s[2] = 'Something else entirely.'), s.push('As said before.', PAPER[2]))))).toBe('somethingelseentirely')
})

test('is not misled by a copy of the sentence with one of the same neighbours', () => {
  const version = edited((s) => ((s[2] = 'Something else entirely.'), s.push('As said before.', PAPER[2], PAPER[3], 'The end.')))
  expect(search(version)).toBe(condense('Something else entirely.'))
})

test('is not misled by a copy of the whole paragraph', () => {
  const paper = [...PAPER, 'In the appendix we repeat this.', ...PAPER.slice(1, 4), 'The end.']
  const before = text(paper)
  const start = before.indexOf(SENTENCE)
  const now = text(paper.with(2, 'Authors have to locate each passage themselves.'))
  const range = findAgain(now, [SENTENCE], contextOf(before, start, start + SENTENCE.length))!
  expect(now.slice(...range)).toBe(condense('Authors have to locate each passage themselves.'))
})

test('follows a single sentence that was moved to another place', () => {
  expect(search(edited((s) => s.push(...s.splice(2, 1))))).toBe(SENTENCE)
})

test('does not take unrelated text for the new wording when a whole section is gone', () => {
  const section = 'An unrelated section goes on for quite a while and has nothing to do with the feedback at all.'
  const version = edited((s) => s.splice(2, 3, ...Array(9).fill(section).map((line, i) => `${i} ${line}`), PAPER[3]))
  expect(search(version)).toBeNull()
})

test('does not guess', () => {
  expect(search(['A completely different paper about something else.'])).toBeNull()
  expect(findAgain(text(PAPER), ['the'])).toBeNull()
})
