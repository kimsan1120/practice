import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

export const root = path.resolve(import.meta.dirname, '..')

/** The server as a single script. */
export const bundleServer = (outfile) =>
  build({
    entryPoints: [path.join(root, 'server/index.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    logOverride: { 'empty-import-meta': 'silent' }, // only read when running from the source folder
  })

/** Everything the browser loads, after `vite build`: where it is, by the name it is asked for. */
export function webFiles() {
  const files = {}
  const collect = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const file = path.join(entry.parentPath, entry.name)
      files[prefix + path.relative(dir, file).split(path.sep).join('/')] = file
    }
  }
  collect(path.join(root, 'dist'), '')
  for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    collect(path.join(root, 'node_modules/pdfjs-dist', folder), `pdfjs/${folder}/`)
  }
  return files
}

export async function download(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/** Published checksums of the Node.js files, in the same version that is running now. */
export const NODE_RELEASE = `https://nodejs.org/dist/${process.version}`
export async function nodeChecksum() {
  const sums = (await download(`${NODE_RELEASE}/SHASUMS256.txt`)).toString()
  return (file) => {
    const line = sums.split('\n').find((line) => line.endsWith(`  ${file}`))
    if (!line) throw new Error(`No checksum for ${file}`)
    return line.slice(0, 64)
  }
}
