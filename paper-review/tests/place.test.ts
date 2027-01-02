import { expect, test } from 'vitest'
import { findPrinted, follow } from '../shared/place.ts'

const TEX = [
  '\\section{Introduction}',
  '% Language models are in a comment.',
  '\\textbf{Language models} have become a standard tool~\\cite{one,two} for writing. We argue that $n$ systems overlook the structure.',
  'The structure matters.',
  '\\begin{equation}',
  '  x = y',
  '\\end{equation}',
  '이 문장은 한글입니다. 다음 문장입니다.',
].join('\n')
const at = (lineStart: number, lineEnd = lineStart) => ({ file: 'a.tex', lineStart, lineEnd })
const found = (printed: string, lineStart: number, lineEnd?: number) => TEX.slice(...findPrinted(TEX, printed, at(lineStart, lineEnd)))

test('finds the sentence inside a long line', () => {
  expect(found('systems overlook the structure.', 3)).toBe('systems overlook the structure.')
  expect(found('한글입니다.', 8)).toBe('한글입니다.')
  expect(found('Language models', 3)).toBe('Language models')
})

test('prefers the lines it is known to be on', () => {
  expect(findPrinted(TEX, 'structure', at(4))[0]).toBe(TEX.indexOf('structure matters'))
  expect(findPrinted(TEX, 'structure', at(3))[0]).toBe(TEX.indexOf('structure.'))
})

test('finds text that is printed differently from how it is written', () => {
  expect(found('Language models have become a standard tool (Kim, 2020; Lee, 2021) for writing. We argue', 3)).toBe(
    'Language models} have become a standard tool~\\cite{one,two} for writing. We argue',
  )
  expect(found('x = y (1)', 5, 7)).toBe('\\begin{equation}\n  x = y\n\\end{equation}')
})

test('follows a place through edits', () => {
  const range = findPrinted(TEX, 'We argue that n systems overlook the structure.', at(3))
  const moved = `\\newcommand{\\a}{b}\n\n${TEX}`
  expect(moved.slice(...follow(TEX, moved, range)!)).toBe('We argue that $n$ systems overlook the structure')
  const edited = TEX.replace('argue that $n$ systems overlook', 'show that tools ignore')
  expect(edited.slice(...follow(TEX, edited, range)!)).toContain('show that tools ignore')
  expect(follow(TEX, 'Something else entirely.', range)).toBeNull()
})
