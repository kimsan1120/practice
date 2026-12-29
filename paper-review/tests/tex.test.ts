import { expect, test } from 'vitest'
import { findInSource, findSections, indexSource, joinLines } from '../server/tex.ts'
import { condense, isHeadingText } from '../shared/text.ts'

test('joins printed lines the way the source spells them', () => {
  const source = 'a state-of-the-art implementation of 제안한다 및 연구 배경'
  expect(joinLines(['a state-of-the-', 'art imple-', 'mentation'], source)).toBe('a state-of-the-art implementation')
  expect(joinLines(['방법을 제안', '한다. 연구', '배경'], source)).toBe('방법을 제안한다. 연구 배경')
})

test('finds printed text in the source despite markup', () => {
  const index = indexSource('% Not this one.\n\nA \\emph{caf\\\'e} near~\\cite{key} \\textbf{the\nstation}, 50\\% off.')
  expect(findInSource(index, condense('A café near the station, 50% off.'))).toEqual([{ lineStart: 3, lineEnd: 4 }])
  expect(findInSource(index, condense('Not this one'))).toEqual([])
})

test('reads section commands with nested braces and several lines', () => {
  expect(findSections('\\section{A \\textbf{bold} title}\n% \\section{No}\n\\subsection*[s]{Over two\nlines}')).toEqual([
    { title: 'A bold title', lineStart: 1, lineEnd: 1 },
    { title: 'Over two lines', lineStart: 3, lineEnd: 4 },
  ])
})

test('recognises printed section titles and nothing else', () => {
  expect(isHeadingText('Introduction', 'I. I NTRODUCTION')).toBe(true)
  expect(isHeadingText('서론', '1 서론')).toBe(true)
  expect(isHeadingText('Related Work and a Rather Long Heading', '2 Related Work and a')).toBe(true)
  expect(isHeadingText(': A Framework', '3 PaperTrail: A Framework')).toBe(true)
  expect(isHeadingText('Introduction', '3')).toBe(false)
  expect(isHeadingText('Contextual Methods', 'text.')).toBe(false)
  expect(isHeadingText('Results', 'We report the results of every experiment in the next part')).toBe(false)
})
