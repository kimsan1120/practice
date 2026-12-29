import { expect, test } from 'vitest'
import { findRulers, isLineNumber, lineNumberAt, type TextBox } from '../src/lineNumbers.ts'

const box = (text: string, x: number, y: number, width = 12, height = 8): TextBox => ({ text, rect: [x, y, width, height] })
const rows = (count: number, make: (i: number) => TextBox) => Array.from({ length: count }, (_, i) => make(i))
const pad = (n: number) => String(n).padStart(3, '0')

const left = rows(50, (i) => box('left column text', 60, 50 + i * 12, 230))
const right = rows(50, (i) => box('right column text', 310, 50 + i * 12, 230))
const twoColumns = [
  ...left, ...right,
  ...rows(55, (i) => box(pad(i), 30, 50 + i * 11)),
  ...rows(55, (i) => box(pad(55 + i), 560, 50 + i * 11)),
]

test('reads the numbers next to each column', () => {
  const rulers = findRulers(twoColumns)
  expect(rulers).toHaveLength(2)
  expect(lineNumberAt(rulers, [60, 50 + 11 * 12, 100, 8])).toBe('012')
  expect(lineNumberAt(rulers, [310, 50 + 11 * 12, 100, 8])).toBe('067')
  expect(lineNumberAt(rulers, [60, 20, 100, 8])).toBe('000')
})

test('fills in the lines between when only every fifth is numbered', () => {
  const every5 = [box('1', 40, 50, 4), ...rows(8, (i) => box(String(5 * (i + 1)), 36, 50 + (5 * (i + 1) - 1) * 12, 8))]
  const rulers = findRulers([...left, ...every5])
  expect(lineNumberAt(rulers, [60, 50 + 6 * 12, 100, 8])).toBe('7')
  expect(lineNumberAt(rulers, [60, 50 + 42 * 12, 100, 8])).toBe('43')
  // A heading above line 8 takes up extra room, which must not shift the count.
  const uneven = every5.map((b) => (Number(b.text) > 5 ? box(b.text, b.rect[0], b.rect[1] + 20, 8) : b))
  expect(lineNumberAt(findRulers([...left, ...uneven]), [60, 50 + 7 * 12 + 20, 100, 8])).toBe('8')
})

test('is not fooled by table columns and section numbers', () => {
  const table = rows(6, (i) => box(String(i + 1), 60, 700 + i * 12, 6))
  const besideText = rows(6, (i) => box('cell', 100, 700 + i * 12))
  expect(findRulers([...left, ...right, ...table, ...besideText, ...rows(6, () => box('text', 60, 730, 230))])).toEqual([])
  expect(lineNumberAt([], [60, 50, 10, 8])).toBeNull()
})

test('tells line numbers from numbers in the text', () => {
  const rulers = findRulers(twoColumns)
  expect(isLineNumber(rulers, box('012', 30, 50 + 12 * 11))).toBe(true)
  expect(isLineNumber(rulers, box('012', 90, 50 + 12 * 11))).toBe(false)
})
