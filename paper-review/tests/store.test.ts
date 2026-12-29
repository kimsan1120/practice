import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Store } from '../server/store.ts'
import { parseLegend } from '../server/validate.ts'
import { DEFAULT_COLORS, DEFAULT_LABELS, type Feedback } from '../shared/types.ts'

const ID = '11111111-2222-3333-4444-555555555555'
const feedback = (id: string): Feedback => ({
  id, mark: 'yellow', text: 't', comment: 'c', highlightDeleted: false,
  anchor: { page: 1, offset: 0, areas: [{ page: 1, rects: [[0, 0, 1, 1]] }] },
  source: { file: 'main.tex', lineStart: 1, lineEnd: 1 },
})
let root: string
let store: Store

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-review-'))
  store = new Store(root)
  // As written by the first version, which had no colours.
  fs.mkdirSync(path.join(root, ID, 'source'), { recursive: true })
  fs.writeFileSync(
    path.join(root, ID, 'project.json'),
    JSON.stringify({
      id: ID, name: 'old', mainFile: 'main.tex', updatedAt: '', status: 'ready', error: null,
      labels: DEFAULT_LABELS, files: [], headings: [], feedbacks: [feedback('a'), feedback('b')],
    }),
  )
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

test('opens projects saved before colours could be changed', () => {
  expect(store.get(ID)?.colors).toEqual(DEFAULT_COLORS)
  store.setLegend(ID, parseLegend({ labels: { yellow: '  톤  수정 ', blue: ' ' }, colors: { yellow: '#ffc078', blue: 'url(x)' } }))
  expect(store.get(ID)).toMatchObject({
    labels: { ...DEFAULT_LABELS, yellow: '톤 수정' },
    colors: { ...DEFAULT_COLORS, yellow: '#ffc078' },
  })
})

test('deletes one feedback, also when asked twice', () => {
  store.deleteFeedback(ID, 'a')
  store.deleteFeedback(ID, 'a')
  expect(store.get(ID)?.feedbacks.map((f) => f.id)).toEqual(['b'])
})

test('deletes a project with everything in it and nothing else', () => {
  fs.cpSync(path.join(root, ID), path.join(root, ID.replace('1', '9')), { recursive: true })
  expect(store.delete('..')).toBe(true)
  expect(store.delete(ID)).toBe(true)
  expect(fs.readdirSync(root)).toEqual([ID.replace('1', '9')])
})
