import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

const APPS_PATH = '/open-in-app/apps'
const ICON_PREFIX = '/open-in-app/icon'
const OPEN_PATH = '/open-in-app/open'
const DEFAULT_EXE = 'D:\\APP\\资源管理器\\资源管理器.exe'
const MAX_BODY_BYTES = 64 * 1024

export const name = 'explorer-open-local'
export const inject = ['webServer', 'connection']

function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

function methodNotAllowed(res, allow) {
  res.statusCode = 405
  res.setHeader('allow', allow)
  res.end()
}

async function readBoundedBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

function parseOpenBody(text) {
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof body !== 'object' || body === null) return null
  const { app, path } = body
  return typeof app === 'string' && typeof path === 'string' ? { app, path } : null
}

function rejected(ctx, req, res) {
  const connection = Reflect.get(ctx, 'connection')
  if (!connection || typeof connection.requestRejection !== 'function') return false
  const rejection = connection.requestRejection(req)
  if (rejection === undefined) return false
  res.statusCode = rejection
  res.end()
  return true
}

function launchExplorer(exe, directory) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    // 避免父进程的 Node 模式影响 Electron 应用
    delete env.ELECTRON_RUN_AS_NODE
    let done = false
    let child
    try {
      child = spawn(exe, [directory], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        env,
      })
    } catch (error) {
      reject(error)
      return
    }
    child.once('error', error => {
      if (done) return
      done = true
      reject(error)
    })
    child.once('spawn', () => {
      if (done) return
      done = true
      child.unref()
      resolve()
    })
  })
}

export function apply(ctx, config) {
  const configuredExe = config && typeof config.exe === 'string' ? config.exe.trim() : ''
  const exe = configuredExe || DEFAULT_EXE

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: APPS_PATH,
    handler: async (req, res) => {
      if (rejected(ctx, req, res)) return
      if (req.method !== 'GET') {
        methodNotAllowed(res, 'GET')
        return
      }
      // 客户端只认识内置目录里的 id；这里只暴露 explorer，
      // 界面上的文案仍是「在本地打开」，图标会回退为通用占位。
      sendJson(res, 200, { apps: ['explorer'] })
    },
  }), `explorer-open-local: GET ${APPS_PATH}`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ICON_PREFIX,
    handler: async (req, res) => {
      if (rejected(ctx, req, res)) return
      if (req.method !== 'GET') {
        methodNotAllowed(res, 'GET')
        return
      }
      sendJson(res, 404, { code: 'not-found', message: 'no icon' })
    },
  }), `explorer-open-local: GET ${ICON_PREFIX}/<id>`)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: OPEN_PATH,
    handler: async (req, res) => {
      if (rejected(ctx, req, res)) return
      if (req.method !== 'POST') {
        methodNotAllowed(res, 'POST')
        return
      }
      const essence = String(req.headers['content-type']).split(';', 1)[0]?.trim().toLowerCase()
      if (essence !== 'application/json') {
        sendJson(res, 415, { code: 'unsupported-media-type', message: 'content-type must be application/json' })
        return
      }
      let text
      try {
        text = await readBoundedBody(req)
      } catch {
        sendJson(res, 400, { code: 'bad-request', message: 'request body unreadable' })
        return
      }
      if (text === null) {
        sendJson(res, 413, { code: 'payload-too-large', message: 'request body is too large' })
        return
      }
      const parsed = parseOpenBody(text)
      if (parsed === null) {
        sendJson(res, 400, { code: 'bad-request', message: 'request body must be JSON with string "app" and "path"' })
        return
      }
      if (parsed.app !== 'explorer') {
        sendJson(res, 400, { code: 'bad-request', message: `unknown or unavailable app: ${parsed.app}` })
        return
      }
      if (parsed.path === '' || !isAbsolute(parsed.path)) {
        sendJson(res, 400, { code: 'bad-request', message: 'path must be an absolute directory path' })
        return
      }
      let directory = false
      try {
        directory = (await stat(parsed.path)).isDirectory()
      } catch {
        directory = false
      }
      if (!directory) {
        sendJson(res, 404, { code: 'not-found', message: `directory does not exist: ${parsed.path}` })
        return
      }
      try {
        await launchExplorer(exe, parsed.path)
        sendJson(res, 200, { ok: true })
      } catch {
        sendJson(res, 502, { code: 'launch-failed', message: 'failed to launch explorer app' })
      }
    },
  }), `explorer-open-local: POST ${OPEN_PATH}`)
}
