// Packs the server, the web page and Node.js into release/PaperReview.exe. Runs on any OS, after `vite build`.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'
import { inject } from 'postject'

const root = path.resolve(import.meta.dirname, '..')
const work = path.join(root, 'release/build')
const exe = path.join(root, 'release/PaperReview.exe')
fs.mkdirSync(work, { recursive: true })

// 1. The server as a single script.
const main = path.join(work, 'server.cjs')
await build({
  entryPoints: [path.join(root, 'server/index.ts')],
  outfile: main,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  logOverride: { 'empty-import-meta': 'silent' }, // only read when running from the source folder
})

// 2. Everything the browser loads.
const assets = {}
const collect = (dir, prefix) => {
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    assets[prefix + path.relative(dir, file).split(path.sep).join('/')] = file
  }
}
collect(path.join(root, 'dist'), '')
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  collect(path.join(root, 'node_modules/pdfjs-dist', folder), `pdfjs/${folder}/`)
}

const blob = path.join(work, 'app.blob')
const config = path.join(work, 'sea.json')
fs.writeFileSync(config, JSON.stringify({ main, output: blob, assets, disableExperimentalSEAWarning: true }))
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' })

// 3. Node.js for Windows, in the same version that made the blob, checked against the published checksum.
const release = `https://nodejs.org/dist/${process.version}`
const node = path.join(work, `node-${process.version}.exe`)
const download = async (url) => {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}
if (!fs.existsSync(node)) {
  const [binary, sums] = await Promise.all([download(`${release}/win-x64/node.exe`), download(`${release}/SHASUMS256.txt`)])
  const expected = /^(\w{64})\s+win-x64\/node\.exe$/m.exec(sums.toString())?.[1]
  if (createHash('sha256').update(binary).digest('hex') !== expected) throw new Error('node.exe checksum mismatch')
  fs.writeFileSync(node, binary)
}

// 4. Put them together. Node's own signature no longer matches the changed file, so it is taken off first.
fs.writeFileSync(exe, withoutSignature(fs.readFileSync(node)))
await inject(exe, 'NODE_SEA_BLOB', fs.readFileSync(blob), {
  sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
})
console.log(`${path.relative(root, exe)}: ${(fs.statSync(exe).size / 1024 / 1024).toFixed(0)} MB`)

function withoutSignature(pe) {
  const optionalHeader = pe.readUInt32LE(0x3c) + 24
  const securityDirectory = optionalHeader + 112 + 4 * 8 // PE32+: fifth data directory
  const offset = pe.readUInt32LE(securityDirectory)
  pe.writeBigUInt64LE(0n, securityDirectory)
  return offset ? pe.subarray(0, offset) : pe
}
