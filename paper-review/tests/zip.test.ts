import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { extractZip, safeEntryPath, ZipError } from '../server/zip.ts'

let dir: string
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-review-'))))
afterEach(() => fs.rmSync(dir, { recursive: true }))

/** A minimal ZIP with stored (uncompressed) entries. */
function zip(entries: Record<string, string>): Buffer {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name)
    const data = Buffer.from(content)
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0)
    common.writeUInt16LE(0x800, 2) // names are UTF-8
    common.writeUInt32LE(crc32(data), 10)
    common.writeUInt32LE(data.length, 14)
    common.writeUInt32LE(data.length, 18)
    common.writeUInt16LE(nameBytes.length, 22)
    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, nameBytes, data])
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, nameBytes]))
    parts.push(local)
    offset += local.length
  }
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.writeUInt16LE(directory.length, 8)
  end.writeUInt16LE(directory.length, 10)
  end.writeUInt32LE(Buffer.concat(directory).length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, ...directory, end])
}

function crc32(data: Buffer): number {
  let crc = ~0
  for (const byte of data) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return ~crc >>> 0
}

test('unpacks a project, composing Hangul names and skipping macOS files', async () => {
  await extractZip(zip({ 'main.tex': 'x', ['장/서론.tex'.normalize('NFD')]: 'y', '__MACOSX/._main.tex': 'z' }), dir)
  expect(fs.readFileSync(path.join(dir, '장/서론.tex'), 'utf8')).toBe('y')
  expect(fs.readdirSync(dir).sort()).toEqual(['main.tex', '장'])
})

test('refuses paths that leave the project folder', async () => {
  expect(['../x', 'a/../../x', '/etc/x', 'C:\\x', 'a\\..\\..\\x'].map(safeEntryPath)).toEqual([null, null, null, null, null])
  expect(safeEntryPath('./a//b.tex')).toBe('a/b.tex')
  await expect(extractZip(zip({ '../escape.tex': 'x' }), dir)).rejects.toThrow(ZipError)
  expect(fs.existsSync(path.join(dir, '../escape.tex'))).toBe(false)
})

test('refuses files that are not archives', async () => {
  await expect(extractZip(Buffer.from('hello'), dir)).rejects.toThrow(ZipError)
})
