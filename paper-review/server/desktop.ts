import { spawn } from 'node:child_process'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { getRawAsset, isSea } from 'node:sea'
import { text } from 'node:stream/consumers'
import express, { type RequestHandler } from 'express'

/** Where PaperReview.command keeps the web page. */
const { WEB_DIR } = process.env

/** True when started with a double click: from PaperReview.exe, which is a single file, or PaperReview.command. */
export const isDesktop = isSea() || !!WEB_DIR

/** An unusual port, so that the app does not collide with development servers. */
export const DESKTOP_PORT = 47318

export const desktopDataDir = () =>
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Paper Review') : path.join(os.homedir(), '.paper-review')

/**
 * Lets `docker` be found where Docker Desktop installs it, for one user or for all. Its installer does not always put
 * that folder on the PATH, and programs that were already open do not see the change when it does.
 */
export function addDockerToPath() {
  const { LOCALAPPDATA, ProgramFiles, PATH } = process.env
  const folders = [
    LOCALAPPDATA && path.join(LOCALAPPDATA, 'Programs/DockerDesktop/resources/bin'),
    ProgramFiles && path.join(ProgramFiles, 'Docker/Docker/resources/bin'),
  ]
  process.env.PATH = [PATH, ...folders].filter(Boolean).join(path.delimiter)
}

/** Serves the web page that comes with the app. */
export const packedFiles: RequestHandler = WEB_DIR ? express.static(WEB_DIR) : (req, res, next) => {
  const name = req.path === '/' ? 'index.html' : req.path.slice(1)
  try {
    res.type(path.extname(name)).send(Buffer.from(getRawAsset(name)))
  } catch {
    next()
  }
}

export function openBrowser(url: string) {
  const ask = () => console.log(`Chrome에서 ${url} 을 열어 주세요.`)
  if (process.platform === 'darwin') {
    // Paper folders need Chrome, which is often not the default browser of a Mac.
    spawn('open', ['-a', 'Google Chrome', url], { stdio: 'ignore' }).on('error', ask).on('exit', (code) => code && ask())
    return
  }
  spawn('rundll32', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', detached: true }).on('error', ask).unref()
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
