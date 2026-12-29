import { spawn } from 'node:child_process'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { getRawAsset, isSea } from 'node:sea'
import { text } from 'node:stream/consumers'
import type { RequestHandler } from 'express'

/** True inside PaperReview.exe, where the server and the web page are packed into one file. */
export const isDesktop = isSea()

/** An unusual port, so that the app does not collide with development servers. */
export const DESKTOP_PORT = 47318

export const desktopDataDir = () =>
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Paper Review') : path.join(os.homedir(), '.paper-review')

/** Serves the web page from the files packed into the executable. */
export const packedFiles: RequestHandler = (req, res, next) => {
  const name = req.path === '/' ? 'index.html' : req.path.slice(1)
  try {
    res.type(path.extname(name)).send(Buffer.from(getRawAsset(name)))
  } catch {
    next()
  }
}

export function openBrowser(url: string) {
  spawn('rundll32', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', detached: true })
    .on('error', () => console.log(`브라우저에서 ${url} 을 열어 주세요.`))
    .unref()
}

/** Double-clicking the app again should only bring up the page, not fail because the port is taken. */
export function isAlreadyRunning(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const request = http.get(`${url}/api/projects`, { timeout: 3000 }, async (response) => {
      const body = await text(response).catch(() => '')
      resolve(response.statusCode === 200 && body.startsWith('['))
    })
    request.on('timeout', () => request.destroy())
    request.on('error', () => resolve(false))
  })
}
