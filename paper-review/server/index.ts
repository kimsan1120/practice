import path from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import { addDockerToPath, DESKTOP_PORT, desktopDataDir, isAlreadyRunning, isDesktop, openBrowser, packedFiles } from './desktop.ts'
import { Store } from './store.ts'
import { isFolderKey, parseFeedback, parseFolderBuild, parseLegend, parseSelection } from '../shared/validate.ts'
import { MAX_ZIP_BYTES, ZipError } from './zip.ts'

if (isDesktop) addDockerToPath()

const root = isDesktop ? '' : path.resolve(import.meta.dirname, '..')
const store = new Store(process.env.DATA_DIR ?? (isDesktop ? desktopDataDir() : path.join(root, 'data')))
const port = Number(process.env.PORT ?? (isDesktop ? DESKTOP_PORT : 3000))
const host = process.env.HOST ?? '127.0.0.1'
const url = `http://${['127.0.0.1', '0.0.0.0'].includes(host) ? 'localhost' : host}:${port}`

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '5mb' }))

app.param('id', (req, res, next, id) => {
  if (store.get(id)) next()
  else res.status(404).json({ error: '프로젝트를 찾을 수 없습니다.' })
})

app.get('/api/projects', (_req, res) => void res.json(store.list()))

app.post('/api/projects', express.raw({ type: 'application/zip', limit: MAX_ZIP_BYTES }), async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw new ZipError('ZIP 파일이 아닙니다.')
  const name = String(req.query.name ?? '').replace(/\.zip$/i, '').trim().slice(0, 200)
  res.status(201).json(await store.create(name || '제목 없는 프로젝트', req.body, parseFolderBuild(req.query)))
})

app.param('key', (_req, res, next, key) => {
  if (isFolderKey(key)) next()
  else res.sendStatus(404)
})

app.get('/api/folders/:key', (req, res) => void res.json(store.builds(req.params.key)))

app.delete('/api/folders/:key', (req, res) => {
  store.deleteBuilds(req.params.key)
  res.sendStatus(204)
})

app.get('/api/projects/:id', (req, res) => void res.json(store.get(req.params.id)))

app.delete('/api/projects/:id', (req, res) => {
  if (store.delete(req.params.id)) res.sendStatus(204)
  else res.status(409).json({ error: '컴파일이 끝난 뒤에 삭제할 수 있습니다.' })
})

app.put('/api/projects/:id/legend', (req, res) => {
  store.setLegend(req.params.id, parseLegend(req.body))
  res.sendStatus(204)
})

app.post('/api/projects/:id/compile', (req, res) => void res.status(202).json(store.compile(req.params.id)))

app.use('/api/projects/:id', (req, res, next) => {
  if (store.get(req.params.id)?.status === 'ready') next()
  else res.status(409).json({ error: '아직 컴파일되지 않은 프로젝트입니다.' })
})

app.get('/api/projects/:id/pdf', (req, res) => res.sendFile(store.pdfPath(req.params.id), { dotfiles: 'allow' }))

app.get('/api/projects/:id/source', (req, res) => {
  const source = store.paper(req.params.id).source(String(req.query.file))
  if (source === undefined) res.status(404).json({ error: 'TEX 파일을 찾을 수 없습니다.' })
  else res.set('X-Content-Type-Options', 'nosniff').type('text/plain').send(source)
})

app.post('/api/projects/:id/locate', (req, res) => {
  const lines = parseSelection(req.body)
  if (lines) res.json(store.paper(req.params.id).locate(lines))
  else res.status(400).json({ error: '선택 영역이 올바르지 않습니다.' })
})

app.put('/api/projects/:id/feedbacks/:feedbackId', (req, res) => {
  const feedback = parseFeedback(req.body)
  if (feedback?.id !== req.params.feedbackId) {
    res.status(400).json({ error: '피드백 형식이 올바르지 않습니다.' })
    return
  }
  store.saveFeedback(req.params.id, feedback)
  res.sendStatus(204)
})

app.delete('/api/projects/:id/feedbacks/:feedbackId', (req, res) => {
  store.deleteFeedback(req.params.id, req.params.feedbackId)
  res.sendStatus(204)
})

if (isDesktop) {
  app.use(packedFiles)
} else {
  for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    app.use(`/pdfjs/${folder}`, express.static(path.join(root, 'node_modules/pdfjs-dist', folder)))
  }
  app.use(express.static(path.join(root, 'dist')))
}

app.use((error: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof ZipError) return void res.status(400).json({ error: error.message })
  if (error.status === 413) return void res.status(413).json({ error: '파일이 너무 큽니다 (최대 200MB).' })
  if (error.status && error.status < 500) return void res.status(error.status).json({ error: '잘못된 요청입니다.' })
  console.error(error)
  res.status(500).json({ error: '서버 오류가 발생했습니다.' })
})

app.listen(port, host, async (error) => {
  if (error) {
    if (!isDesktop) throw error
    if (await isAlreadyRunning(url)) return openBrowser(url)
    console.error(`Paper Review를 시작하지 못했습니다. 다른 프로그램이 ${port}번 포트를 쓰고 있는지 확인해 주세요.\n${error.message}`)
    setInterval(() => {}, 60_000) // keeps the window open, so that the message can be read
    return
  }
  console.log(`Paper Review: ${url}`)
  if (isDesktop) {
    console.log('이 창을 닫으면 Paper Review가 종료됩니다.')
    openBrowser(url)
  }
})
