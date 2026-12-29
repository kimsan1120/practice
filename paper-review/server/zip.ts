import { createWriteStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'

export const MAX_ZIP_BYTES = 200 * 1024 * 1024
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024
const MAX_ENTRIES = 10_000

export class ZipError extends Error {}

const isJunk = (name: string) => /(^|\/)(__MACOSX\/|\.DS_Store$|\.git\/)/.test(name)

/** The path an entry may be written to, relative to the target folder, or null if it would escape it. */
export function safeEntryPath(name: string): string | null {
  // macOS archives store Hangul decomposed; \input{서론} in the source is composed.
  const clean = name.replaceAll('\\', '/').normalize('NFC')
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.includes('\0')) return null
  if (clean.split('/').includes('..')) return null
  return path.posix.normalize(clean)
}

export async function extractZip(zip: Buffer, target: string): Promise<void> {
  try {
    await extractEntries(zip, target)
  } catch (error) {
    if (error instanceof ZipError) throw error
    console.error(error)
    throw new ZipError('ZIP 파일을 열 수 없습니다. Overleaf에서 받은 Source ZIP인지 확인해 주세요.')
  }
}

async function extractEntries(zip: Buffer, target: string): Promise<void> {
  const archive = await yauzl.fromBufferPromise(zip, { lazyEntries: true })
  let entries = 0
  let unpacked = 0
  for await (const entry of archive.eachEntry()) {
    if (++entries > MAX_ENTRIES) throw new ZipError('ZIP에 파일이 너무 많습니다.')
    if (isJunk(entry.fileName) || entry.fileName.endsWith('/')) continue

    const relative = safeEntryPath(entry.fileName)
    if (!relative) throw new ZipError(`허용되지 않는 경로가 ZIP에 들어 있습니다: ${entry.fileName}`)

    // Count what is really inflated: the size an archive declares can be a lie.
    const meter = new Transform({
      transform(chunk, _encoding, done) {
        unpacked += chunk.length
        done(unpacked > MAX_UNPACKED_BYTES ? new ZipError('압축을 푼 크기가 1GB를 넘습니다.') : null, chunk)
      },
    })
    const file = path.join(target, relative)
    await mkdir(path.dirname(file), { recursive: true, mode: 0o755 })
    // Entries are always written as plain files, so a symlink in the archive never becomes one on disk.
    await pipeline(await archive.openReadStreamPromise(entry), meter, createWriteStream(file, { mode: 0o644 }))
  }
}
