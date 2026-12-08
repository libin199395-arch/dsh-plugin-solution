/**
 * 纯 Node/TS SVG 预光栅化引擎（docout 层，复用系统 Edge/Chrome Headless + SHA-1 持久化缓存）。
 *
 * 用途：
 *  - 为 `ooxml.ts` 的 OOXML 双轨 SVG 嵌入（`asvg:svgBlip` + 高清 PNG 兜底）提前将 `.svg` 渲染为 2× 高清 PNG；
 *  - 命中 `<项目>/.plan-board/svg-cache/<sha1>.png` 时 0ms 直接读取返回；
 *  - 未命中时优先以单浏览器实例 + CDP（独立临时 `--user-data-dir` + Node 内置 `WebSocket`）批量渲染并落盘缓存；
 *  - 当环境不支持 CDP、CDP 连接失败或注入自定义 `spawn` 时，回退至带独立临时 `--user-data-dir` 的单张截屏并发池；
 *  - 本机无 Chromium 或单张渲染失败时绝不抛异常，仅记日志并优雅回退到 `ooxml.ts` 原生矢量 `asvg:svgBlip` + 1×1 PNG 兜底。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFileSyncRetry } from './fsretry.js'
import { parseImageInfo, type ImageInfo, type OoxmlCoverLineSpec, type OoxmlDocSpec } from './ooxml.js'
import type { DocSpec } from './docgen.js'
import type { SpawnFn, SpawnResult } from './spawn.js'

/**
 * 探测本机可用的 Chromium 内核浏览器（Edge / Chrome / Chromium）。
 * Windows 优先检查标准安装路径的 msedge.exe → chrome.exe；非 Windows 检查常见绝对路径。
 */
export function detectChromiumBrowser(opts: {
  browserPath?: string
  existsFn?: (p: string) => boolean
  platform?: NodeJS.Platform
} = {}): string | null {
  const exists = opts.existsFn ?? existsSync
  if (opts.browserPath != null && opts.browserPath.trim() !== '') {
    return exists(opts.browserPath.trim()) ? opts.browserPath.trim() : null
  }
  const plat = opts.platform ?? process.platform
  if (plat === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? ''
    const candidates = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      ...(localAppData ? [join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe')] : []),
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      ...(localAppData ? [join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
    ]
    for (const c of candidates) {
      if (exists(c)) return c
    }
    return null
  }
  if (plat === 'darwin') {
    const macCandidates = [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]
    for (const c of macCandidates) {
      if (exists(c)) return c
    }
    return null
  }
  const linuxCandidates = [
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  for (const c of linuxCandidates) {
    if (exists(c)) return c
  }
  return null
}

export interface PreRasterizeSvgOpts {
  /** SHA-1 缓存目录（如 `<项目>/.plan-board/svg-cache`） */
  cacheDir?: string
  /** 并发池大小（默认 4） */
  concurrency?: number
  /** 单张 SVG 渲染超时毫秒数（默认 30000） */
  timeoutMs?: number
  /** 覆盖探测到的浏览器路径（供测试或自定义路径注入） */
  browserPath?: string
  /** 可选自定义子进程执行器（供测试注入） */
  spawn?: SpawnFn
  /** 可选日志回调 */
  log?: (msg: string) => void
}

interface SvgTask {
  sha1: string
  bytes: Uint8Array
  info: ImageInfo
  keys: string[]
}

interface CdpWebSocketLike {
  readyState: number
  send(data: string): void
  close(): void
  addEventListener(type: 'open' | 'close' | 'error' | 'message', listener: (ev: { data?: unknown }) => void): void
}

type CdpWebSocketCtor = new (url: string) => CdpWebSocketLike

export const MAX_RENDER_SIDE_PX = 1000
const MAX_CACHED_PNG_SIDE_PX = 2200
const DEFAULT_CONCURRENCY = 4
const DEFAULT_TIMEOUT_MS = 30_000
const UTF8_DEC = new TextDecoder('utf-8', { fatal: false })

async function rmDirBestEffort(dir: string): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    try {
      if (!existsSync(dir)) return
      rmSync(dir, { recursive: true, force: true })
      return
    } catch {
      if (i < 5) await new Promise((r) => setTimeout(r, 80))
    }
  }
}

function isValidPngBytes(bytes: Uint8Array | null | undefined): bytes is Uint8Array {
  if (bytes == null || bytes.byteLength < 24) return false
  return parseImageInfo(bytes)?.ext === 'png'
}

function readCachedPng(cachePath: string): Uint8Array | null {
  try {
    if (!existsSync(cachePath)) return null
    if (statSync(cachePath).size <= 0) return null
    const buf = readFileSync(cachePath)
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    if (bytes.byteLength < 24) return null
    const info = parseImageInfo(bytes)
    if (info?.ext !== 'png') return null
    if (Math.max(info.widthPx, info.heightPx) > MAX_CACHED_PNG_SIDE_PX) return null
    return bytes
  } catch {
    return null
  }
}

export function computeRenderSize(widthPx: number, heightPx: number): { w: number; h: number } {
  const safeW = Number.isFinite(widthPx) && widthPx > 0 ? widthPx : 1200
  const safeH = Number.isFinite(heightPx) && heightPx > 0 ? heightPx : 800
  const maxSide = Math.max(safeW, safeH)
  if (maxSide <= MAX_RENDER_SIDE_PX) {
    return { w: Math.max(1, Math.round(safeW)), h: Math.max(1, Math.round(safeH)) }
  }
  const scale = MAX_RENDER_SIDE_PX / maxSide
  return {
    w: Math.max(1, Math.round(safeW * scale)),
    h: Math.max(1, Math.round(safeH * scale)),
  }
}

function buildSvgHtmlWrapper(svgBytes: Uint8Array, info: ImageInfo, renderW: number, renderH: number): string {
  let svgText = UTF8_DEC.decode(svgBytes)
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[\s\S]*?\?>/i, '')
    .replace(/<!DOCTYPE[\s\S]*?>/i, '')
    .trim()

  // 若原 <svg> 缺少 viewBox，补齐 viewBox 确保按 100% 缩放时不裁切
  const openTagMatch = /<svg\b((?:"[^"]*"|'[^']*'|[^'">])*)>/i.exec(svgText)
  if (openTagMatch != null && !/(?:^|\s)viewBox\s*=/i.test(openTagMatch[1] ?? '')) {
    const idx = openTagMatch.index + 4
    svgText = svgText.slice(0, idx) + ` viewBox="0 0 ${info.widthPx} ${info.heightPx}"` + svgText.slice(idx)
  }

  return (
    `<!DOCTYPE html>\n` +
    `<html><head><meta charset="utf-8"><style>` +
    `*{margin:0;padding:0;box-sizing:border-box;}` +
    `html,body{width:${renderW}px;height:${renderH}px;overflow:hidden;background:#ffffff;}` +
    `svg{width:100%;height:100%;display:block;}` +
    `</style></head><body>${svgText}</body></html>`
  )
}

async function runChromiumScreenshot(
  browser: string,
  args: string[],
  timeoutMs: number,
  spawnFn?: SpawnFn,
): Promise<{ ok: boolean; error?: string }> {
  const cwd = tmpdir()
  if (spawnFn != null) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const res = await Promise.race<
        { timedOut: true } | { timedOut: false; result: SpawnResult } | { timedOut: false; threw: unknown }
      >([
        Promise.resolve()
          .then(() => spawnFn(browser, args, cwd))
          .then(
            (result) => ({ timedOut: false as const, result }),
            (threw: unknown) => ({ timedOut: false as const, threw }),
          ),
        new Promise<{ timedOut: true }>((resolveTimeout) => {
          timer = setTimeout(() => resolveTimeout({ timedOut: true }), timeoutMs)
        }),
      ])
      if (res.timedOut) return { ok: false, error: 'timeout' }
      if ('threw' in res) return { ok: false, error: res.threw instanceof Error ? res.threw.message : String(res.threw) }
      return res.result.code === 0 ? { ok: true } : { ok: false, error: res.result.stderr.trim() || `exit ${res.result.code}` }
    } finally {
      if (timer != null) clearTimeout(timer)
    }
  }

  const { spawn } = await import('node:child_process')
  return await new Promise((resolveDone) => {
    let settled = false
    let child: ReturnType<typeof spawn> | null = null
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child?.kill() } catch { /* ignore */ }
      resolveDone({ ok: false, error: 'timeout' })
    }, timeoutMs)

    try {
      child = spawn(browser, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      clearTimeout(timer)
      settled = true
      resolveDone({ ok: false, error: e instanceof Error ? e.message : String(e) })
      return
    }
    const errChunks: Buffer[] = []
    child.stderr?.on('data', (c: Buffer) => errChunks.push(c))
    child.on('error', (e) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveDone({ ok: false, error: e.message })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) {
        resolveDone({ ok: true })
      } else {
        const stderr = Buffer.concat(errChunks).toString('utf8').trim()
        resolveDone({ ok: false, error: stderr.slice(0, 300) || `exit ${String(code)}` })
      }
    })
  })
}

async function resolvePageWsUrl(port: number, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + Math.min(timeoutMs, 10_000)
  let lastErr = 'no page target found'
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(2000),
      })
      if (resp.ok) {
        const list = (await resp.json()) as Array<{ type?: string; url?: string; webSocketDebuggerUrl?: string }>
        if (Array.isArray(list)) {
          const page = list.find((t) => t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string' && t.url === 'about:blank')
            ?? list.find((t) => t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string')
          if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
        }
      }
      const created = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {
        method: 'PUT',
        signal: AbortSignal.timeout(2000),
      }).catch(() => null)
      if (created != null && created.ok) {
        const target = (await created.json()) as { webSocketDebuggerUrl?: string }
        if (typeof target?.webSocketDebuggerUrl === 'string' && target.webSocketDebuggerUrl !== '') {
          return target.webSocketDebuggerUrl
        }
      }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e)
    }
    await new Promise((r) => setTimeout(r, 80))
  }
  throw new Error(`CDP target lookup failed: ${lastErr}`)
}

interface CdpSession {
  send(method: string, params?: Record<string, unknown>, cmdTimeoutMs?: number): Promise<unknown>
  isClosed(): boolean
  close(): void
}

async function openCdpSession(wsUrl: string, timeoutMs: number): Promise<CdpSession> {
  const WsCtor = (globalThis as unknown as { WebSocket?: CdpWebSocketCtor }).WebSocket
  if (typeof WsCtor !== 'function') {
    throw new Error('globalThis.WebSocket unavailable')
  }
  return await new Promise<CdpSession>((resolveOpen, rejectOpen) => {
    let opened = false
    let closed = false
    let nextId = 1
    const pending = new Map<number, {
      resolve: (v: unknown) => void
      reject: (e: Error) => void
      timer: ReturnType<typeof setTimeout>
    }>()

    const ws = new WsCtor(wsUrl)
    const openTimer = setTimeout(() => {
      if (opened) return
      closed = true
      try { ws.close() } catch { /* ignore */ }
      rejectOpen(new Error('CDP WebSocket open timeout'))
    }, Math.min(timeoutMs, 10_000))

    const failAll = (reason: string): void => {
      closed = true
      for (const [, p] of pending) {
        clearTimeout(p.timer)
        p.reject(new Error(reason))
      }
      pending.clear()
    }

    ws.addEventListener('open', () => {
      if (closed) return
      opened = true
      clearTimeout(openTimer)
      resolveOpen({
        send(method: string, params?: Record<string, unknown>, cmdTimeoutMs = timeoutMs): Promise<unknown> {
          if (closed) return Promise.reject(new Error('CDP WebSocket closed'))
          const id = nextId
          nextId += 1
          return new Promise<unknown>((resolveCmd, rejectCmd) => {
            const timer = setTimeout(() => {
              pending.delete(id)
              rejectCmd(new Error(`CDP timeout: ${method}`))
            }, cmdTimeoutMs)
            pending.set(id, { resolve: resolveCmd, reject: rejectCmd, timer })
            try {
              ws.send(JSON.stringify(params != null ? { id, method, params } : { id, method }))
            } catch (e) {
              clearTimeout(timer)
              pending.delete(id)
              rejectCmd(e instanceof Error ? e : new Error(String(e)))
            }
          })
        },
        isClosed(): boolean {
          return closed
        },
        close(): void {
          if (closed) return
          closed = true
          failAll('CDP session closed')
          try { ws.close() } catch { /* ignore */ }
        },
      })
    })

    ws.addEventListener('message', (ev) => {
      try {
        const raw = typeof ev.data === 'string'
          ? ev.data
          : (ev.data instanceof ArrayBuffer
            ? UTF8_DEC.decode(new Uint8Array(ev.data))
            : String(ev.data ?? ''))
        const msg = JSON.parse(raw) as { id?: number; result?: unknown; error?: { message?: string } }
        if (typeof msg.id !== 'number') return
        const req = pending.get(msg.id)
        if (req == null) return
        pending.delete(msg.id)
        clearTimeout(req.timer)
        if (msg.error != null) {
          req.reject(new Error(msg.error.message ?? 'CDP protocol error'))
        } else {
          req.resolve(msg.result)
        }
      } catch {
        /* 忽略非 JSON 或事件帧 */
      }
    })

    ws.addEventListener('error', () => {
      clearTimeout(openTimer)
      if (!opened) {
        closed = true
        rejectOpen(new Error('CDP WebSocket error'))
      } else {
        failAll('CDP WebSocket error')
      }
    })

    ws.addEventListener('close', () => {
      clearTimeout(openTimer)
      if (!opened) {
        closed = true
        rejectOpen(new Error('CDP WebSocket closed before open'))
      } else {
        failAll('CDP WebSocket closed')
      }
    })
  })
}

/**
 * 单浏览器实例 + CDP 批量渲染：
 * 启动单个隔离 Profile 的 Headless Edge/Chrome，通过 Node 内置 WebSocket 复用同一页面连续渲染全部待处理 SVG。
 */
async function renderBatchWithCdp(
  browser: string,
  tasks: SvgTask[],
  timeoutMs: number,
): Promise<{ ok: boolean; results: Map<string, Uint8Array>; error?: string }> {
  const results = new Map<string, Uint8Array>()
  if (tasks.length === 0) return { ok: true, results }

  const tag = randomBytes(6).toString('hex')
  const userDataDir = join(tmpdir(), `dsh-svg-prof-${tag}`)
  const procRef: { child: ReturnType<(typeof import('node:child_process'))['spawn']> | null; closed: boolean } = {
    child: null,
    closed: false,
  }
  let cdp: CdpSession | null = null

  try {
    mkdirSync(userDataDir, { recursive: true })
    const { spawn } = await import('node:child_process')
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--hide-scrollbars',
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0',
      'about:blank',
    ]

    const port = await new Promise<number>((resolvePort, rejectPort) => {
      let settled = false
      let stderrBuf = ''
      const startTimer = setTimeout(() => {
        if (settled) return
        settled = true
        rejectPort(new Error('browser startup timeout waiting for DevTools port'))
      }, Math.min(timeoutMs, 15_000))

      try {
        procRef.child = spawn(browser, args, { cwd: tmpdir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (e) {
        clearTimeout(startTimer)
        settled = true
        rejectPort(e instanceof Error ? e : new Error(String(e)))
        return
      }

      procRef.child.stderr?.on('data', (chunk: Buffer) => {
        if (settled) return
        stderrBuf += chunk.toString('utf8')
        const m = /DevTools listening on ws:\/\/[^:/\s]+:(\d+)\//i.exec(stderrBuf)
        if (m != null) {
          settled = true
          clearTimeout(startTimer)
          resolvePort(Number(m[1]))
        }
      })
      procRef.child.on('error', (e) => {
        procRef.closed = true
        if (settled) return
        settled = true
        clearTimeout(startTimer)
        rejectPort(e)
      })
      procRef.child.on('close', (code) => {
        procRef.closed = true
        if (settled) return
        settled = true
        clearTimeout(startTimer)
        rejectPort(new Error(`browser exited before DevTools ready (code=${String(code)}): ${stderrBuf.trim().slice(0, 200)}`))
      })
    })

    const wsUrl = await resolvePageWsUrl(port, timeoutMs)
    cdp = await openCdpSession(wsUrl, timeoutMs)
    await cdp.send('Page.enable', undefined, timeoutMs)
    const tree = (await cdp.send('Page.getFrameTree', undefined, timeoutMs)) as {
      frameTree?: { frame?: { id?: string } }
    } | undefined
    const frameId = tree?.frameTree?.frame?.id
    if (typeof frameId !== 'string' || frameId === '') {
      throw new Error('CDP Page.getFrameTree returned empty frameId')
    }

    for (const task of tasks) {
      if (cdp.isClosed()) break
      try {
        const { w, h } = computeRenderSize(task.info.widthPx, task.info.heightPx)
        const html = buildSvgHtmlWrapper(task.bytes, task.info, w, h)
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: w,
          height: h,
          deviceScaleFactor: 2,
          mobile: false,
        }, timeoutMs)
        await cdp.send('Page.setDocumentContent', { frameId, html }, timeoutMs)
        const shot = (await cdp.send('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
        }, timeoutMs)) as { data?: string } | undefined
        const b64 = typeof shot?.data === 'string' ? shot.data : ''
        if (b64 !== '') {
          const buf = Buffer.from(b64, 'base64')
          const png = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
          if (isValidPngBytes(png)) {
            results.set(task.sha1, png)
          }
        }
      } catch {
        if (cdp.isClosed()) break
      }
    }

    return { ok: true, results }
  } catch (e) {
    return {
      ok: false,
      results,
      error: e instanceof Error ? e.message : String(e),
    }
  } finally {
    try { cdp?.close() } catch { /* ignore */ }
    const proc = procRef.child
    if (proc != null && !procRef.closed) {
      await new Promise<void>((resolveExit) => {
        const killTimer = setTimeout(() => resolveExit(), 1500)
        proc.once('close', () => {
          clearTimeout(killTimer)
          resolveExit()
        })
        try { proc.kill() } catch {
          clearTimeout(killTimer)
          resolveExit()
        }
      })
    }
    await rmDirBestEffort(userDataDir)
  }
}

async function renderOneSvgToPng(
  browser: string,
  svgBytes: Uint8Array,
  info: ImageInfo,
  timeoutMs: number,
  spawnFn?: SpawnFn,
): Promise<{ png: Uint8Array | null; error?: string }> {
  const { w, h } = computeRenderSize(info.widthPx, info.heightPx)
  const tag = randomBytes(6).toString('hex')
  const tmpHtml = join(tmpdir(), `dsh-svg-${tag}.html`)
  const tmpPng = join(tmpdir(), `dsh-svg-${tag}.png`)
  const userDataDir = join(tmpdir(), `dsh-svg-prof-${tag}`)
  try {
    mkdirSync(userDataDir, { recursive: true })
    writeFileSync(tmpHtml, buildSvgHtmlWrapper(svgBytes, info, w, h), 'utf8')
    const fileUrl = pathToFileURL(tmpHtml).href
    const args = [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--hide-scrollbars',
      `--user-data-dir=${userDataDir}`,
      '--force-device-scale-factor=2',
      `--window-size=${w},${h}`,
      `--screenshot=${tmpPng}`,
      fileUrl,
    ]
    const res = await runChromiumScreenshot(browser, args, timeoutMs, spawnFn)
    if (!res.ok) {
      return { png: null, error: res.error }
    }
    if (!existsSync(tmpPng) || statSync(tmpPng).size <= 0) {
      return { png: null, error: 'screenshot output missing or empty' }
    }
    const buf = readFileSync(tmpPng)
    const png = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    if (!isValidPngBytes(png)) {
      return { png: null, error: 'screenshot output is not valid PNG' }
    }
    return { png }
  } catch (e) {
    return { png: null, error: e instanceof Error ? e.message : String(e) }
  } finally {
    try { if (existsSync(tmpHtml)) rmSync(tmpHtml, { force: true }) } catch { /* ignore */ }
    try { if (existsSync(tmpPng)) rmSync(tmpPng, { force: true }) } catch { /* ignore */ }
    await rmDirBestEffort(userDataDir)
  }
}

/**
 * 预光栅化一组指定路径中的 `.svg` 图片（供 `ooxml.ts` 与 `pptxgen.ts` 共用）：
 * - 按路径去重，并按内容 SHA-1 命中持久化缓存；
 * - 未命中项经系统 Edge/Chrome Headless 并发渲染为 2× 高清 PNG 并回写缓存；
 * - 本机无 Chromium 时自动返回空/部分 Map，绝不抛错。
 */
export async function preRasterizeSvgPaths(
  paths: Iterable<string>,
  loadImage: (p: string) => Uint8Array | null | undefined,
  opts: PreRasterizeSvgOpts = {},
): Promise<Map<string, Uint8Array>> {
  const startMs = Date.now()
  const result = new Map<string, Uint8Array>()
  const uniquePaths = new Set<string>()
  for (const p of paths) {
    const clean = typeof p === 'string' ? p.trim() : ''
    if (clean !== '') uniquePaths.add(clean)
  }
  if (uniquePaths.size === 0) return result

  const tasksBySha1 = new Map<string, SvgTask>()
  const cacheDir = opts.cacheDir != null && opts.cacheDir.trim() !== '' ? opts.cacheDir.trim() : undefined
  let totalSvgs = 0
  let cachedCount = 0

  for (const key of uniquePaths) {
    let imgBytes: Uint8Array | null | undefined
    try {
      imgBytes = loadImage(key)
    } catch {
      imgBytes = null
    }
    if (imgBytes == null || imgBytes.byteLength === 0) continue
    const info = parseImageInfo(imgBytes)
    if (info == null || info.ext !== 'svg') continue

    totalSvgs += 1
    const sha1 = createHash('sha1').update(imgBytes).digest('hex')
    if (cacheDir != null) {
      const cached = readCachedPng(join(cacheDir, `${sha1}.png`))
      if (cached != null) {
        result.set(key, cached)
        cachedCount += 1
        continue
      }
    }
    const existing = tasksBySha1.get(sha1)
    if (existing != null) {
      existing.keys.push(key)
    } else {
      tasksBySha1.set(sha1, { sha1, bytes: imgBytes, info, keys: [key] })
    }
  }

  if (totalSvgs === 0) return result

  const logDone = (renderedCount: number, mode: string): void => {
    const elapsed = ((Date.now() - startMs) / 1000).toFixed(1)
    opts.log?.(`svgraster done total=${totalSvgs} cached=${cachedCount} rendered=${renderedCount} mode=${mode} elapsed=${elapsed}s`)
  }

  const pending = [...tasksBySha1.values()]
  if (pending.length === 0) {
    logDone(0, 'cache')
    return result
  }

  const browser = detectChromiumBrowser({ browserPath: opts.browserPath })
  if (browser == null) {
    opts.log?.(`svgraster: 未检测到系统 Edge/Chrome 浏览器，${pending.length} 张 SVG 将仅使用原生矢量 asvg:svgBlip 嵌入`)
    logDone(0, 'none')
    return result
  }

  const concurrency = Math.max(1, Math.min(8, Math.floor(opts.concurrency ?? DEFAULT_CONCURRENCY)))
  const timeoutMs = Math.max(3000, Math.floor(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS))
  let renderedCount = 0

  const saveTaskPng = (task: SvgTask, png: Uint8Array): void => {
    for (const k of task.keys) {
      result.set(k, png)
    }
    renderedCount += task.keys.length
    if (cacheDir != null) {
      try {
        mkdirSync(cacheDir, { recursive: true })
        writeFileSyncRetry(join(cacheDir, `${task.sha1}.png`), Buffer.from(png))
      } catch (e) {
        opts.log?.(`svgraster: 写入缓存失败 (${task.sha1}.png): ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }

  const canUseCdp = opts.spawn == null
    && typeof (globalThis as unknown as { WebSocket?: unknown }).WebSocket === 'function'
    && typeof globalThis.fetch === 'function'

  let remaining: SvgTask[] = pending
  let usedCdp = false
  let usedCli = false

  if (canUseCdp) {
    usedCdp = true
    const cdpRes = await renderBatchWithCdp(browser, pending, timeoutMs)
    const nextRemaining: SvgTask[] = []
    for (const task of pending) {
      const png = cdpRes.results.get(task.sha1)
      if (png != null) {
        saveTaskPng(task, png)
      } else {
        nextRemaining.push(task)
      }
    }
    remaining = nextRemaining
    if (!cdpRes.ok && remaining.length > 0) {
      opts.log?.(`svgraster: CDP 批量渲染失败 (${cdpRes.error ?? 'unknown'})，回退单张截屏模式`)
    }
  }

  if (remaining.length > 0) {
    usedCli = true
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < remaining.length) {
        const task = remaining[cursor]
        cursor += 1
        const rendered = await renderOneSvgToPng(browser, task.bytes, task.info, timeoutMs, opts.spawn)
        if (rendered.png != null) {
          saveTaskPng(task, rendered.png)
        } else {
          opts.log?.(`svgraster: 渲染 SVG 失败 (${task.keys[0]}): ${rendered.error ?? 'unknown'}，已回退为原生矢量 asvg:svgBlip`)
        }
      }
    }

    const workers: Promise<void>[] = []
    const workerCount = Math.min(concurrency, remaining.length)
    for (let i = 0; i < workerCount; i += 1) {
      workers.push(worker())
    }
    await Promise.all(workers)
  }

  const mode = usedCdp && usedCli ? 'cdp+cli' : (usedCdp ? 'cdp' : 'cli')
  logDone(renderedCount, mode)
  return result
}

/**
 * 预光栅化 `OoxmlDocSpec` 中的所有 `.svg` 图片（含正文与封面）：
 * - 按路径去重，并按内容 SHA-1 命中持久化缓存；
 * - 未命中项经系统 Edge/Chrome Headless 并发渲染为 2× 高清 PNG 并回写缓存；
 * - 返回 `Map<imagePath, pngBytes>`，可直接通过 `rasterizeSvg: (_b, _w, _h, key) => map.get(key) ?? null` 传给 `buildDocx`。
 */
export async function preRasterizeSpecSvgs(
  spec: OoxmlDocSpec | DocSpec,
  loadImage: (p: string) => Uint8Array | null | undefined,
  opts: PreRasterizeSvgOpts = {},
): Promise<Map<string, Uint8Array>> {
  const uniquePaths = new Set<string>()
  const ooxmlSpec = spec as OoxmlDocSpec
  if (ooxmlSpec.cover?.lines != null) {
    for (const rawLine of ooxmlSpec.cover.lines) {
      const line = rawLine as OoxmlCoverLineSpec
      if (line.image != null && line.image.trim() !== '') {
        uniquePaths.add(line.image)
      }
    }
  }
  if (Array.isArray(spec.blocks)) {
    for (const block of spec.blocks) {
      if (block.kind === 'image' && typeof block.path === 'string' && block.path.trim() !== '') {
        uniquePaths.add(block.path)
      }
    }
  }
  return preRasterizeSvgPaths(uniquePaths, loadImage, opts)
}
