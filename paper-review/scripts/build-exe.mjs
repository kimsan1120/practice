// Packs the server, the web page and Node.js into release/PaperReview.exe. Runs on any OS, after `vite build`.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { inject } from 'postject'
import { bundleServer, download, NODE_RELEASE, nodeChecksum, root, webFiles } from './bundle.mjs'

const work = path.join(root, 'release/build')
const exe = path.join(root, 'release/PaperReview.exe')
fs.mkdirSync(work, { recursive: true })

const main = path.join(work, 'server.cjs')
await bundleServer(main)

const blob = path.join(work, 'app.blob')
const config = path.join(work, 'sea.json')
fs.writeFileSync(config, JSON.stringify({ main, output: blob, assets: webFiles(), disableExperimentalSEAWarning: true }))
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' })

// Node.js for Windows, in the same version that made the blob.
const node = path.join(work, `node-${process.version}.exe`)
if (!fs.existsSync(node)) {
  const [binary, checksum] = await Promise.all([download(`${NODE_RELEASE}/win-x64/node.exe`), nodeChecksum()])
  if (createHash('sha256').update(binary).digest('hex') !== checksum('win-x64/node.exe')) throw new Error('node.exe checksum mismatch')
  fs.writeFileSync(node, binary)
}

// Put them together. Node's own signature no longer matches the changed file, so it is taken off first.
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
