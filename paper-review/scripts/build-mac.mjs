// Packs the server and the web page into release/PaperReview-mac.zip. Runs on any OS, after `vite build`.
import fs from 'node:fs'
import path from 'node:path'
import { zipSync } from 'fflate'
import { bundleServer, nodeChecksum, root, webFiles } from './bundle.mjs'

const work = path.join(root, 'release/build')
const zip = path.join(root, 'release/PaperReview-mac.zip')
fs.mkdirSync(work, { recursive: true })

const main = path.join(work, 'server.cjs')
await bundleServer(main)

const checksum = await nodeChecksum()
const command = fs
  .readFileSync(path.join(root, 'mac/PaperReview.command'), 'utf8')
  .replace('@VERSION@', process.version)
  .replace('@ARM64@', checksum(`node-${process.version}-darwin-arm64.tar.gz`))
  .replace('@X64@', checksum(`node-${process.version}-darwin-x64.tar.gz`))

const files = {
  // Only a file that says it can be run opens with a double click.
  'PaperReview.command': [Buffer.from(command), { os: 3, attrs: (0o100755 << 16) >>> 0 }],
  'app/setup.pl': fs.readFileSync(path.join(root, 'mac/setup.pl')),
  'app/server.cjs': fs.readFileSync(main),
}
for (const [name, file] of Object.entries(webFiles())) files[`app/web/${name}`] = fs.readFileSync(file)
fs.writeFileSync(zip, zipSync(Object.fromEntries(Object.entries(files).map(([name, file]) => [`PaperReview/${name}`, file]))))
console.log(`${path.relative(root, zip)}: ${(fs.statSync(zip).size / 1024 / 1024).toFixed(0)} MB`)
