/**
 * 路由层共用件（v0.26.3 拆分 routes.ts 时抽出，纯搬运）。
 *
 * 这里只放**原本就定义在 routes.ts 里、拆分后两个文件都要用**的类型与纯辅助函数；
 * 业务逻辑仍留在各自的路由文件里。文件放在 src/routes/ 下（与 routes.ts 同属 adapter 层，
 * layer-audit 只扫 src/*.ts 顶层，不把它们单列为一层）。
 */
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve as resolvePath, sep as pathSep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { shareLibraryInputs } from '../materials.js'
import { parseScenario, resolveBoardScenario, resolveFrom, scanScenarioRoots, type Scenario } from '../scenario.js'
import { openLibrary, readNodeIndexBindings } from '../briefkit.js'
import { libraryKeySha1 } from '../contentlink.js'
import { docHiddenIds, loadFrameworkLibrary, parseFramework, type Framework } from '../framework.js'
import { CANONICAL_PRELUDE_MODULE_TITLE, normalizePreludeModuleTitle } from '../headingnum.js'
import { parseLibraryManifest, type LibraryManifest } from '../lock.js'
import { cardDirAbs } from '../packet.js'
import { SNIPPET_DIR_NAME, listTemplateVars, resolveSnippetDir, type TemplateVarItem } from '../snippet.js'
import { MATERIAL_HINTS, type HostIsolationPolicyPatch } from '../api.js'
import type { DriverDeps, WaveResult } from '../driver.js'
import type { ExportPdfOpts } from '../pdfexport.js'
import type { Board, Unit } from '../schema.js'
import type { SpawnFn } from '../spawn.js'
import type { FetchFn } from '../cloudsync.js'
import type { CloudSyncDaemon } from '../cloudsync-daemon.js'
import type { UsageEntry } from '../usage.js'
import { appendBillingRecord, type BillingCategory } from '../billing.js'
import type { HostDeepSeekAuthAsrBridge, HostSpeechToTextBridge } from '../asr.js'
import type { WorkspaceBridge } from '../workspaces.js'

export const ROUTE_PREFIX = '/_dsh/dsh-plugin-solution'

export type Req = {
  method?: string
  url?: string
  headers: Record<string, unknown>
  socket?: { remoteAddress?: string }
  on?(event: string, fn: (...args: unknown[]) => void): void
}
export type Res = {
  writeHead(code: number, headers: Record<string, string>): void
  write?(chunk: string | Buffer): unknown
  flushHeaders?(): void
  on?(event: string, fn: (...args: unknown[]) => void): void
  end(body?: string | Buffer): void
}

/** 路由组通用处理器（供 src/routes/*.ts 统一复用） */
export interface RouteHandler {
  match: (method: string, sub: string) => boolean
  run: (req: Req, res: Res, u: URL) => Promise<void> | void
}

/** 最近一轮的运行状态（内存，面板轮询用） */
export interface RunState {
  runId?: string
  startedAt: string
  finishedAt?: string
  result?: WaveResult
  error?: string
}

/** 最近一次合稿的状态（内存，面板轮询 /state 看） */
export interface AssembleState {
  startedAt: string
  finishedAt?: string
  ok?: boolean
  code?: number
  error?: string
  output?: string
  stdout?: string
  stderr?: string
  /** 合稿时的"只提醒不拦"问题（缺图/表退化…），T-31 起上浮到面板 */
  warnings?: string[]
  /** 同时生成的 PDF 相对路径（与 output 同目录同名，扩展名 .pdf） */
  pdfOutput?: string
  /** PDF 转换阶段状态：running = 正在转 PDF，ok = 成功，failed = 失败（不影响 Word 合稿成功） */
  pdfStatus?: 'running' | 'ok' | 'failed'
  /** PDF 实时阶段提示（纯阶段名称，如「打开 Word 文档」「更新目录与图表目录页码」「导出 PDF」） */
  pdfStage?: string
  /** PDF 转换分段耗时（秒）：create / open / toc / save / export / close */
  pdfTimings?: Record<string, number>
  /** PDF 转换失败原因（仅提醒，不把 Word 合稿判为失败） */
  pdfError?: string
}

export const sendJson = (res: Res, code: number, obj: unknown): void => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(obj))
}

/**
 * HTTP 状态码 → 机器码（T-22，2026-11-17 加）。
 *
 * 以前错误体只有中文 `error`，前端只能拿文案做字符串匹配 —— 改一句文案，分流就静默失效。
 * 现在每条错误都带 `code`：调用方需要更精确的语义时，在 extra 里显式给（如 `GATED` / `BOARD_INVALID` /
 * `BOARD_CONFLICT`），显式值覆盖默认值。
 */
export function codeOfStatus(code: number): string {
  if (code === 400) return 'INVALID'
  if (code === 401) return 'UNAUTHORIZED'
  if (code === 403) return 'FORBIDDEN'
  if (code === 404) return 'NOT_FOUND'
  if (code === 409) return 'CONFLICT'
  if (code === 413) return 'TOO_LARGE'
  if (code >= 500) return 'INTERNAL'
  return 'ERROR'
}

export const sendErr = (res: Res, code: number, error: string, extra: Record<string, unknown> = {}): void =>
  sendJson(res, code, { ok: false, error, code: codeOfStatus(code), ...extra })

/**
 * F-07：校验 Host 头的主机名仅限本机（localhost / 127.0.0.1 / [::1]），防 DNS Rebinding。
 * 极简内存单测可能省略 host 头（真实 HTTP/1.1 请求均带 Host），故空 host 放行、非空则严格校验。
 */
export const isLocalHost = (req: Req): boolean => {
  const raw = typeof req.headers.host === 'string' ? req.headers.host.trim().toLowerCase() : ''
  if (raw === '') return true
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    if (end < 0) return false
    const host = raw.slice(0, end + 1)
    const rest = raw.slice(end + 1)
    return host === '[::1]' && (rest === '' || /^:\d+$/.test(rest))
  }
  const colon = raw.lastIndexOf(':')
  const host = colon >= 0 ? raw.slice(0, colon) : raw
  const port = colon >= 0 ? raw.slice(colon + 1) : ''
  if (port !== '' && !/^\d+$/.test(port)) return false
  return host === 'localhost' || host === '127.0.0.1'
}

export const sameOrigin = (req: Req, opts?: { allowBinary?: boolean }): boolean => {
  if (!isLocalHost(req)) return false
  const fetchSite = typeof req.headers['sec-fetch-site'] === 'string'
    ? req.headers['sec-fetch-site'].trim().toLowerCase()
    : ''
  if (fetchSite === 'cross-site') return false
  const method = String(req.method ?? '').toUpperCase()
  if (method === 'POST' || method === 'DELETE') {
    const ct = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].trim().toLowerCase() : ''
    const okCt = ct === ''
      || ct.includes('application/json')
      || (opts?.allowBinary === true && (
        ct.includes('application/zip')
        || ct.includes('application/octet-stream')
        || ct.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      ))
    if (!okCt) return false
  }
  const origin = req.headers.origin
  if (origin == null || origin === '') return true
  const host = req.headers.host
  if (host == null || host === '') return false
  try { return new URL(String(origin)).host.toLowerCase() === String(host).toLowerCase() } catch { return false }
}

/**
 * 场景声明的材料分发（2026-11-16）：`materials.from` 那节收的材料，自动登记给 `materials.to` 里的节。
 * 只在 source 命中规则时动手；场景读不出来 / 没写规则 → 什么都不做（上传照常成功，不因分发失败挡人）。
 */
export function shareMaterialsOf(board: Board, sourceId: string, now: string, scenarioRoots: string[] = []): string[] {
  const sc = resolveBoardScenario(board, scenarioRoots)
  const rule = sc?.materials
  if (rule == null || rule.from !== sourceId) return []
  return shareLibraryInputs(board, sourceId, rule.to, now)
}

/**
 * 读 JSON 请求体。默认放宽到 30MB —— 材料上传走 base64，1MB 的老上限不够用；
 * 具体单个文件大小由 /unit/upload 自己再卡（8MB）。
 *
 * 2026-11-17（T-16）补两个口子：
 *  - `error` / `aborted`：客户端半开连接时，以前只挂 data/end → Promise 永不 resolve，
 *    请求就那么挂着（41 个调用方全中）。这两种事件一律按"没有可用请求体"收尾（调用方本来就会回 400）；
 *  - 超限：以前只是不再 push，等 end 才报"JSON 体非法"；现在立刻 reject `BODY_TOO_LARGE`
 *    并断开连接，由顶层 catch 统一回 413（不用改 41 个调用点）。
 */
const parsedBodies = new WeakMap<Req, Record<string, unknown>>()

/** 供 routes.ts 写拦截层只读复用已解析过的 POST JSON 体（零重复读流） */
export function lastParsedBodyOf(req: Req): Record<string, unknown> | undefined {
  return parsedBodies.get(req)
}

export const readBody = (req: Req, limit = 30e6): Promise<Record<string, unknown> | null> => new Promise((resolve, reject) => {
  const chunks: Buffer[] = []
  let size = 0
  let done = false
  const anyReq = req as unknown as { on(e: string, fn: (x?: unknown) => void): void; destroy?(): void }
  const ok = (v: Record<string, unknown> | null): void => {
    if (!done) {
      done = true
      if (v != null) parsedBodies.set(req, v)
      resolve(v)
    }
  }
  const fail = (e: unknown): void => { if (!done) { done = true; reject(e) } }
  anyReq.on('data', (c?: unknown) => {
    if (done) return
    const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c))
    size += buf.length
    if (size > limit) {
      fail(Object.assign(new Error('请求体超过上限（' + limit + ' 字节）'), { code: 'BODY_TOO_LARGE' }))
      try { anyReq.destroy?.() } catch { /* 断不开也要把 413 回上去 */ }
      return
    }
    chunks.push(buf)
  })
  anyReq.on('end', () => {
    if (done) return
    try {
      const s = Buffer.concat(chunks).toString('utf8')
      if (s !== '') {
        const method = String(req.method ?? '').toUpperCase()
        if (method === 'POST' || method === 'DELETE') {
          const ct = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].trim().toLowerCase() : ''
          if (ct !== '' && !ct.includes('application/json')) { ok(null); return }
        }
      }
      ok(s === '' ? {} : JSON.parse(s) as Record<string, unknown>)
    } catch { ok(null) }
  })
  // 连接被中断（对端 RST / 自行关闭）：按"没有可用请求体"收尾，别让 Promise 悬着
  anyReq.on('error', () => ok(null))
  anyReq.on('aborted', () => ok(null))
})

/** F-08：拒 UNC / 网络共享路径（`\\server\share` / `//server/share`），防 NTLM 凭据泄露与跨机读盘 */
export function isUncPath(p: string): boolean {
  const s = p.trim()
  return s.startsWith('\\\\') || s.startsWith('//')
}

export function projectOf(url: URL): string {
  const p = url.searchParams.get('dialog') ?? url.searchParams.get('project') ?? ''
  return p !== '' && !isUncPath(p) && isAbsolute(p) ? p : ''
}

/** POST 体里的目标目录：新调用方用 dialog，旧调用方用 project（同一含义，保留兼容） */
export function targetOf(body: Record<string, unknown>): string {
  const a = typeof body.dialog === 'string' ? body.dialog : ''
  const b = typeof body.project === 'string' ? body.project : ''
  const p = a !== '' ? a : b
  return p !== '' && !isUncPath(p) && isAbsolute(p) ? p : ''
}

/**
 * 素材文件名越界校验（C5）：返回非空 = 400 理由。
 *
 * 允许的只有"一个文件名"：素材库里的中文名、子目录引用一律走 /unit/dir，不走这里。
 * `../`、绝对路径、`C:`、Windows 非法字符与控制字符全部拒掉；调用方解析后还要再验一次
 * 解析结果仍在目标目录内（双重保险，见 /unit/material）。
 */
export function materialNameIssue(name: string): string {
  if (name !== name.trim()) return '文件名首尾不能有空白：' + JSON.stringify(name)
  if (/[\\/]/.test(name)) return '文件名不能带路径分隔符：' + name
  if (name === '.' || name === '..' || name.includes('..')) return '文件名非法（不许含 ..）：' + name
  if (/[<>:"|?*]/.test(name)) return '文件名含 Windows 非法字符：' + name
  if (/[\u0000-\u001f]/.test(name)) return '文件名含控制字符：' + JSON.stringify(name)
  if (isAbsolute(name)) return '文件名不能是绝对路径：' + name
  return ''
}

export interface RouteDeps {
  stateDir: string
  /** 业务数据根（v0.61.0：scenarios/library/shared/covers/formats/projects）；未传时退回 stateDir（兼容旧单测） */
  dataRoot?: string
  /** 宿主 DSH 技能目录覆盖（默认 SKILLS_ROOT，单测隔离用） */
  hostSkillsRoot?: string
  /** 数据根下的 shared/（派工外壳、doc、样式母版）；空 = 退回插件自带 shared/ */
  sharedRoot?: string
  /** 场景包根目录列表；扫出来的子目录里有 scenario.json 才算场景 */
  scenarioRoots: string[]
  /** 旧版对话目录根（可选，保留兼容） */
  dialogsRoot: string
  /** 新建工作区时项目目录的父目录；空 = <dataRoot>/projects */
  projectRoot: string
  /** 工作区桥（宿主 dsh-workspace）；没装配时关联/新建工作区端点回 503 */
  workspaces: WorkspaceBridge
  /** 起子进程（合稿脚本用）：统一走宿主的 subprocess 服务，不用 node:child_process */
  spawn: SpawnFn
  /** 宿主内置文档转换器桥接（DSHM 的 document_convert 工具 / officeKit 服务） */
  hostConvertPdf?: ExportPdfOpts['hostConvert']
  /** 宿主系统级免费语音识别桥接（DSHM / 0.4.0-rc.2 的 ctx.speechToText 服务） */
  hostSpeechToText?: HostSpeechToTextBridge
  /** DSH 0.4.0-rc.2 `ctx.deepseekAuth` 零密钥语音转写鉴权桥接 */
  hostDeepSeekAuthAsr?: HostDeepSeekAuthAsrBridge
  /** DSH 0.4.0-rc.2 `ctx.sessionSearch` FTS5 跨会话预筛选加速桥接 */
  hostSessionSearch?: {
    filterMatchingSessionIds: (
      query: string,
      sessionIds: readonly string[],
      timeoutMs?: number,
    ) => Promise<Set<string> | null>
  }
  /** 平台覆写（可选，默认 process.platform，供单测模拟 HarmonyOS / Linux 移动端） */
  platform?: NodeJS.Platform
  log: (msg: string) => void
  driver: DriverDeps
  /** 云同步 HTTP 请求注入（单测离线 Mock 用，默认 globalThis.fetch） */
  cloudFetch?: FetchFn
  /** DeepSeek ASR HTTP 请求注入（单测离线 Mock 用，默认 globalThis.fetch） */
  asrFetch?: (input: string, init?: RequestInit) => Promise<Response>
  /** 后端常驻 OneDrive 自动同步服务（由 index.ts 挂载或由 mountRoutes 兜底创建） */
  cloudDaemon?: CloudSyncDaemon
  /** 宿主 DSH_HOME 目录（可选：用于全域账单带 mtime/size 缓存直读会话日志） */
  dshHome?: string
  /** 读取单个会话的原始 JSONL 事件数组（供 IM 消息中心读取历史对话与指标；单测可注入替身） */
  readSessionEvents?: (sessionId: string) => unknown[]
  /** 实时探测宿主注册表与预设作用域中的工具清单（供 GET/POST /host-isolation 展示可用宿主工具） */
  listHostTools?: () =>
    | Array<{ name: string; description?: string }>
    | Promise<Array<{ name: string; description?: string }>>
  /** 安全探测宿主 tools 服务公开方法名列表（供 GET/POST /host-isolation 附带脱敏运行诊断） */
  listToolsServiceMethods?: () => string[]
  /** 插件静态配置传入的宿主工具权限默认基线覆盖 */
  hostIsolationDefaultsOverride?: HostIsolationPolicyPatch
  /**
   * 读一个子代理会话的 token 用量（宿主 sessionQuery）；宿主没给就不显示数字，接口照样回 ok。
   * `catalog`：从锚点会话（`wb-run-<runId>`）的日志里读「子会话 → 派工标签」，历史补账用。
   */
  usage?: {
    read: (sessionId: string) => Promise<UsageEntry | null>
    catalog?: (anchorId: string) => Promise<Array<{ childId: string; label: string }>>
    /** F-21：查锚点会话日志当前字节数（-1 表示不存在/读不到），用于驻留锚点变更检测 */
    anchorSize?: (anchorId: string) => number
  }
}

/**
 * 目录规范化（2026-11-23，老板：明明只有一个项目，列表里出现两条；删一条另一条也没了）。
 *
 * `projects.json` 是按**原始字符串**记路径的：同一个目录被用 `C:/x/y` 和 `C:\x\y` 两种写法各记一条，
 * 列表就重复两行；两行其实是同一个目录，删哪一个都是删它。
 * 这里统一成 `resolve()` 后的绝对路径（`/` 收敛成 Windows 的 `\`、去掉 `.`/`..`/尾斜杠）。
 */
export function normDir(p: string): string {
  const r = resolvePath(p)
  return r.length > 1 ? r.replace(/[\\/]+$/, '') : r
}

/** 去重键：规范化 + Windows 下忽略大小写（只用于判重，不改用户可见的写法） */
export function dirKey(p: string): string {
  const n = normDir(p)
  return process.platform === 'win32' ? n.toLowerCase() : n
}

/** 业务资产根目录（covers / formats / 默认 projects）：优先 dataRoot，未传时退回 stateDir 兼容单测 */
export function assetRootOf(deps: Pick<RouteDeps, 'dataRoot' | 'stateDir'>): string {
  const d = typeof deps.dataRoot === 'string' ? deps.dataRoot.trim() : ''
  return d !== '' ? d : deps.stateDir
}

/** 轻量异步把独立辅助子代理（润色回退、配套材料 AI 块等）的会话用量补充写入 `ai-billing.jsonl`（失败静默降级） */
export function recordSubagentBillingAsync(
  deps: Pick<RouteDeps, 'stateDir' | 'usage'>,
  meta: { childId?: string; category: BillingCategory; project?: string; projectName?: string; label: string },
): void {
  const childId = typeof meta.childId === 'string' ? meta.childId.trim() : ''
  const read = deps.usage?.read
  if (childId === '' || typeof read !== 'function' || deps.stateDir.trim() === '') return
  void Promise.resolve()
    .then(() => read(childId))
    .then((entry) => {
      if (entry == null) return
      if (entry.total <= 0 && entry.searches <= 0 && entry.fetches <= 0) return
      const at = entry.at > 0 ? entry.at : Date.now()
      if (Array.isArray(entry.byModel) && entry.byModel.length > 0) {
        for (const sl of entry.byModel) {
          appendBillingRecord(deps.stateDir, {
            at,
            category: meta.category,
            project: meta.project,
            projectName: meta.projectName,
            label: meta.label,
            provider: sl.provider,
            model: sl.model,
            in: sl.in,
            cacheRead: sl.cacheRead,
            cacheWrite: sl.cacheWrite,
            out: sl.out,
            total: sl.total,
            cost: sl.cost,
            searches: sl.searches ?? 0,
            fetches: sl.fetches ?? 0,
            toolCost: sl.toolCost ?? 0,
          })
        }
        return
      }
      const model = entry.models.find((m) => m.toLowerCase().includes('pro')) ?? entry.models[0] ?? ''
      appendBillingRecord(deps.stateDir, {
        at,
        category: meta.category,
        project: meta.project,
        projectName: meta.projectName,
        label: meta.label,
        model,
        in: entry.in,
        cacheRead: entry.cacheRead,
        cacheWrite: entry.cacheWrite,
        out: entry.out,
        total: entry.total,
        cost: entry.cost,
        searches: entry.searches,
        fetches: entry.fetches,
        toolCost: entry.toolCost,
      })
    })
    .catch(() => { /* 账单补录失败静默降级 */ })
}

/**
 * 从当前模块 `import.meta.url` 向上查找插件根目录（首个包含 `package.json` 的目录，最多向上 3 层）。
 * 兼容未打包的 `lib/routes/*.js`（向上 2 层）与单文件打包后的 `lib/index.js`（向上 1 层）。
 */
export function resolvePluginRootFrom(metaUrl: string): string {
  const start = dirname(fileURLToPath(metaUrl))
  let cur = start
  for (let i = 0; i <= 3; i += 1) {
    if (existsSync(join(cur, 'package.json'))) return cur
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  return resolvePath(start, '..')
}

/** 场景解析失败不该拖垮冻结：拿不到卡目录就用插件默认 cardDir（ring 判定退化为空集是可见的） */
export function safeScenario(dir: string): Scenario | null {
  try { return parseScenario(dir) } catch { return null }
}

/** 对话名里不能进文件名的字符，替换成下划线 */
export function safeDialogName(name: string): string {
  return String(name).replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim()
}

/** 错误对象 → 单行文案（新路由的失败原因都要能原样显示） */
export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 场景名 → 目录名：非法字符换下划线，去掉首尾的点与空白（Windows 目录名规则） */
export function scenarioSlug(name: string): string {
  return safeDialogName(name).replace(/^[.\s]+|[.\s]+$/g, '')
}

/** 按场景名在 scenarioRoots 里找场景；找不到返回 null */
export function resolveScenarioByName(deps: RouteDeps, name: string): Scenario | null {
  if (name === '') return null
  const scanned = scanScenarioRoots(deps.scenarioRoots)
  for (const s of scanned.scenarios) {
    if (s.name !== name) continue
    try { return parseScenario(s.dir) } catch { return null }
  }
  return null
}

export function snippetDirFor(deps: RouteDeps, sc: Scenario | null, nodesDirHint = ''): string {
  const cardDir = sc != null ? cardDirAbs(sc) : deps.driver.cardDir
  const loc = resolveSnippetDir({ scenario: sc, cardDir, configured: deps.driver.snippetDir })
  if (loc.dir !== '') return loc.dir
  if (nodesDirHint !== '') {
    const sib = resolvePath(nodesDirHint, '..', SNIPPET_DIR_NAME)
    if (existsSync(sib)) return sib
  }
  return ''
}

export function scenarioTemplateVarsOf(nodesDir: string, sc: Scenario | null): TemplateVarItem[] {
  const extraFormFields: Array<{ key: string; label: string }> = []
  try {
    const flib = loadFrameworkLibrary(nodesDir)
    for (const d of flib.defs.values()) {
      if (d.form?.fields == null) continue
      for (const f of d.form.fields) extraFormFields.push({ key: f.key, label: f.label })
    }
  } catch { /* ignore */ }
  const dummyBoard: Board = { formatVersion: 2, version: 1, plan: { name: '示例项目', goal: '项目建设目标' }, nodes: [] }
  const dummyUnit: Unit = { id: 's001', type: 'task', parent: null, title: '示例节点', status: 'planned', deps: [], acceptance: [], scope: [] }
  const vars = listTemplateVars({ project: '', board: dummyBoard, unit: dummyUnit, scenario: sc, extraFormFields })
  return vars.map((v) => ({
    ...v,
    currentValue: v.currentValue !== '' ? v.currentValue : ('示例' + v.label),
  }))
}

/**
 * 定位节点库清单（`nodes.manifest.json`）。
 *  - 显式给了路径：绝对路径直接用；相对路径依次按 场景目录 → 对话目录 → 进程 cwd 解析，
 *    第一个存在的赢（lock 里记的路径由 `logicalManifestPath` 归一，不落绝对路径）。
 *  - 没给：用 `<场景目录>/nodes.manifest.json`。
 * 找不到返回 null（调用方自己拼 400 文案）。**不抛**：库是外部资产，缺清单不该把端点打成 500。
 */
export function locateManifest(raw: string, scenarioDir: string, project: string): { file: string } | null {
  const candidates: string[] = []
  if (raw !== '') {
    if (isAbsolute(raw)) candidates.push(raw)
    else {
      for (const base of [scenarioDir, project, process.cwd()]) {
        if (base === '') continue
        candidates.push(resolvePath(base, raw))
      }
    }
  } else if (scenarioDir !== '') {
    candidates.push(join(scenarioDir, 'nodes.manifest.json'))
  }
  const seen = new Set<string>()
  for (const file of candidates) {
    if (seen.has(file)) continue
    seen.add(file)
    if (existsSync(file)) return { file }
  }
  return null
}

/** 读 + 严格解析节点库清单；失败返回 null + 原因（不抛） */
export function readLibraryManifest(file: string): { manifest: LibraryManifest | null; error: string } {
  try {
    return { manifest: parseLibraryManifest(JSON.parse(readFileSync(file, 'utf8')), '节点库清单 ' + file), error: '' }
  } catch (e) {
    return { manifest: null, error: errText(e) }
  }
}

/**
 * 清单里没带 `bindings`（老 manifest）时，退回**节点库 `_index.json`** 的 id→key ——
 * 那是 `/unit/brief` 派工用的同一份映射，lock 记的必须和实际派工一致。
 * 库没配/读不到就什么都不做（lock 里的 nodes 会是空，由调用方 warning 说明）。
 */
export function attachBindings(manifest: LibraryManifest, scenario: Scenario | null): void {
  if (Object.keys(manifest.bindings).length > 0) return
  if (scenario == null || scenario.units.nodesDir.trim() === '') return
  const dir = isAbsolute(scenario.units.nodesDir)
    ? scenario.units.nodesDir
    : resolveFrom(scenario.dir, scenario.units.nodesDir)
  const index = readNodeIndexBindings(dir)
  if (index.bindings != null) manifest.bindings = index.bindings
}

/**
 * 升级目标框架：**板内 lock 记的名字**优先（它才是这份板子吃的那版框架名），
 * 其次板型名（旧板 `scenario.preset` / `board.preset.name`），最后场景第一个框架。
 * 场景没有 `board.frameworks` → 返回 null（走旧预设整表口径，不再整包覆盖但只能比结构）。
 * 读文件/解析失败不抛，回 `error` 让端点 400 说清。
 */
export function upgradeFrameworkOf(scenario: Scenario | null, board: Board): { framework: Framework | null; file: string; error: string } {
  const list = scenario == null ? [] : (scenario.board.frameworks ?? [])
  if (scenario == null || list.length === 0) return { framework: null, file: '', error: '' }
  const lockName = board.lock != null && board.lock.framework.kind === 'framework' ? board.lock.framework.name : ''
  const preset = board.preset != null && typeof board.preset === 'object' && !Array.isArray(board.preset)
    ? board.preset as Record<string, unknown>
    : null
  const want = lockName !== ''
    ? lockName
    : (board.scenario?.preset ?? (typeof preset?.name === 'string' ? preset.name : ''))
  const ref = (want !== '' ? list.find((p) => p.name === want) : null) ?? list[0]
  if (ref == null) return { framework: null, file: '', error: '' }
  const file = resolveFrom(scenario.dir, ref.file)
  if (!existsSync(file)) return { framework: null, file, error: '框架文件不存在：' + file }
  try {
    return { framework: parseFramework(JSON.parse(readFileSync(file, 'utf8')), '框架文件 ' + file), file, error: '' }
  } catch (e) {
    return { framework: null, file, error: '框架文件读不出来：' + file + '：' + errText(e) }
  }
}

/** 按 filePath + mtimeMs + size 缓存框架的 doc:false 节点集合，避免 /state 轮询反复读盘解析 */
interface DocHiddenCacheEntry {
  mtimeMs: number
  size: number
  hidden: Set<string>
}
const docHiddenCache = new Map<string, DocHiddenCacheEntry>()

/** 清除框架 docHiddenIds 内存缓存（框架保存后立即生效；不传路径时清全表） */
export function invalidateDocHiddenCache(file?: string): void {
  if (file == null || file.trim() === '') {
    docHiddenCache.clear()
    return
  }
  docHiddenCache.delete(normPathOf(resolvePath(file)))
}

/** 解析板子对应的场景框架文件绝对路径（多框架且 preset 对不上时返回 null，宁可不猜） */
export function resolveBoardFrameworkFile(board: Board, scenario: Scenario | null): string | null {
  const refs = scenario?.board.frameworks ?? []
  if (scenario == null || refs.length === 0) return null
  const want = board.scenario?.preset ?? ''
  const ref = refs.find((r) => r.name === want) ?? (refs.length === 1 ? refs[0] : null)
  if (ref == null) return null
  return resolveFrom(scenario.dir, ref.file)
}

function readDocHiddenIdsCached(file: string): Set<string> {
  const st = statSync(file)
  const key = normPathOf(resolvePath(file))
  const hit = docHiddenCache.get(key)
  if (hit != null && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
    return hit.hidden
  }
  const fw = parseFramework(JSON.parse(readFileSync(file, 'utf8')), '框架文件 ' + file)
  const hidden = docHiddenIds(fw)
  if (docHiddenCache.size > 128) docHiddenCache.clear()
  docHiddenCache.set(key, { mtimeMs: st.mtimeMs, size: st.size, hidden })
  return hidden
}

/**
 * 读时按场景框架在内存中补齐存量板子缺失的 `doc:false`（不落盘、不动板子版本）。
 *
 * 供合稿、/state、配套材料章节候选与意见修订 4 处大纲/编号消费入口共用，保证
 * 「UI 编号 = Word 合稿编号」单一真相：
 *  - 命中场景框架时：按框架 `docHiddenIds(fw)` 补齐（带 `filePath + mtimeMs` 轻量缓存）；
 *  - 孤立/无场景存量项目或框架未命中时：对历史前置模块 `p0`（「方案编写前置环节」）且
 *    `doc === undefined` 的节点兜底补 `doc = false`（不覆盖显式 `doc: true`）。
 */
export function stampDocHidden(board: Board, scenario: Scenario | null, log?: (msg: string) => void): string[] {
  const changed: string[] = []
  const file = resolveBoardFrameworkFile(board, scenario)
  if (file != null) {
    try {
      const hidden = readDocHiddenIdsCached(file)
      if (hidden.size > 0) {
        for (const node of board.nodes) {
          if (hidden.has(node.id) && node.doc !== false) {
            node.doc = false
            changed.push(node.id)
          }
        }
        if (changed.length > 0) log?.('合稿：板子里缺 doc:false，按框架补齐：' + changed.join('、'))
      }
      return changed
    } catch (e) {
      docHiddenCache.delete(normPathOf(resolvePath(file)))
      log?.('合稿：按框架补 doc 标记失败（不影响出稿）：' + errText(e))
    }
  }
  for (const node of board.nodes) {
    if (
      node.type === 'module'
      && node.id === 'p0'
      && (node.title === '方案编写前置环节' || normalizePreludeModuleTitle(node.title) === CANONICAL_PRELUDE_MODULE_TITLE)
      && node.doc === undefined
    ) {
      node.doc = false
      changed.push(node.id)
    }
  }
  if (changed.length > 0) log?.('合稿：无场景/框架未命中，兜底补齐 doc:false：' + changed.join('、'))
  return changed
}

/** F-25：场景级框架库/指纹缓存，供 GET /scenario/projects 与 POST /scenario/sync 跨项目复用 */
export interface ScenarioUpgradeAssets {
  lib: ReturnType<typeof loadFrameworkLibrary>
  mdSha1ByKey: Record<string, string>
  jsonSha1ByKey: Record<string, string>
  defaultManifest: LibraryManifest | null
  defaultManifestFile: string
}

export function buildScenarioUpgradeAssets(
  scenario: Scenario,
  framework: Framework,
): { assets: ScenarioUpgradeAssets | null; error: string } {
  const nodesDir = scenario.units.nodesDir.trim()
  if (nodesDir === '') {
    return { assets: null, error: '场景没有配置节点库目录（units.nodesDir），无法按 lock 升级' }
  }
  const nodesAbs = resolveFrom(scenario.dir, nodesDir)
  const lib = loadFrameworkLibrary(nodesAbs)
  const found = locateManifest('', scenario.dir, '')
  let defaultManifest: LibraryManifest | null = null
  let defaultManifestFile = ''
  if (found != null) {
    defaultManifestFile = found.file
    defaultManifest = readLibraryManifest(found.file).manifest
    if (defaultManifest != null) attachBindings(defaultManifest, scenario)
  }
  const view = openLibrary(scenario)
  const mdSha1ByKey: Record<string, string> = {}
  const jsonSha1ByKey: Record<string, string> = {}
  for (const slot of framework.slots) {
    if (slot.type !== 'task') continue
    const got = libraryKeySha1(view, slot.key)
    if (got.sha1 !== '') mdSha1ByKey[slot.key] = got.sha1
    try {
      const jsonAbs = join(nodesAbs, slot.key + '.json')
      if (existsSync(jsonAbs)) jsonSha1ByKey[slot.key] = createHash('sha1').update(readFileSync(jsonAbs)).digest('hex')
    } catch { /* 读不到就不记，回落到清单 */ }
  }
  return {
    assets: { lib, mdSha1ByKey, jsonSha1ByKey, defaultManifest, defaultManifestFile },
    error: '',
  }
}

/**
 * 场景结构编辑（v0.45.0）：路径/解析/槽位规范化与校验的共用小工具。
 *
 * 边界：只改**框架关系层**（章/节/父子/依赖/可选），不碰节点库正文、doc.json、checks…
 * 保存一律 fail-closed：parseFramework + assertFrameworkCoverage + expandFramework 全过才落盘。
 */
export function withinDir(p: string, root: string): boolean {
  const a = normPathOf(resolvePath(p))
  const r = normPathOf(resolvePath(root))
  return a === r || a.startsWith(r.endsWith(pathSep) ? r : r + pathSep)
}

/** 路径归一（Windows 不分大小写）：只在比较时用，不写盘（改图回填按 output 反查节点） */
export function normPathOf(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p
}

/** 校验场景目录：必须在场景根内、是场景包、scenario.json 能解析。失败给 HTTP 状态。 */
export function scenarioEditTarget(rawDir: string, rootsRaw: string[]):
  | { ok: true; scenario: Scenario; dir: string }
  | { ok: false; code: number; error: string } {
  const roots = rootsRaw.map((r) => resolvePath(r))
  if (roots.length === 0) return { ok: false, code: 400, error: '插件没有配置场景根目录（scenarioRoots 为空）' }
  const dir = resolvePath(rawDir)
  if (!roots.some((r) => withinDir(dir, r))) {
    return { ok: false, code: 403, error: '只能编辑场景根目录内的场景包：' + dir + '；允许的根：' + roots.join('、') }
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return { ok: false, code: 404, error: '场景目录不存在：' + dir }
  if (!existsSync(join(dir, 'scenario.json'))) return { ok: false, code: 404, error: '不是场景包（目录里没有 scenario.json）：' + dir }
  try {
    return { ok: true, scenario: parseScenario(dir), dir }
  } catch (e) {
    return { ok: false, code: 400, error: '场景解析失败：' + errText(e) }
  }
}

/**
 * 场景 `units.nodesDir` → 绝对路径；没配返回空串。
 * 节点库现在在仓内 `library/nodes`（2026-11-22 从 `50_技能/初设技能v2` 并入），这里**不**要求落在场景目录内；
 * 但场景目录本身已经过 `scenarioEditTarget` 的根内校验，写盘点只由它给出。
 */
export function scenarioNodesDir(scenario: Scenario): string {
  const raw = scenario.units.nodesDir.trim()
  if (raw === '') return ''
  return isAbsolute(raw) ? resolvePath(raw) : resolveFrom(scenario.dir, raw)
}

/** 这次同步的请求体：projects 必须是绝对路径；includeOptional = 连可选章/节一起生成（默认跳过）。 */
export function parseSyncTargets(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('需要 projects（要同步到哪些项目目录，非空数组）')
  const out: string[] = []
  for (const item of raw) {
    const s = String(item ?? '').trim()
    if (s === '' || !isAbsolute(s)) throw new Error('projects 里的目录必须是绝对路径：' + String(item ?? ''))
    if (!out.includes(s)) out.push(s)
  }
  if (out.length > 50) throw new Error('一次最多同步 50 个项目（避免一口气写几十块板子）')
  return out
}

export const loopback = (req: Req): boolean => {
  const a = req.socket?.remoteAddress ?? ''
  if (a !== '127.0.0.1' && a !== '::1' && a !== '::ffff:127.0.0.1') return false
  return isLocalHost(req)
}

/**
 * 存储层错误码 → HTTP 码。
 *  - BOARD_NOT_FOUND：板子文件不在 → 404；
 *  - BOARD_CONFLICT（T-11）：跨进程并发写，磁盘版本已变 → 409，前端据此提示"刷新后再试"；
 *  - 其余：500。
 */
export function storeStatus(e: unknown): number {
  const code = (e as { code?: string }).code
  if (code === 'BOARD_NOT_FOUND') return 404
  if (code === 'BOARD_CONFLICT') return 409
  return 500
}

/** 允许通过系统默认程序直接打开的扩展名白名单（/unit/open-file 与 /unit/version/open 共用） */
export const SAFE_OPEN_EXTS = new Set([
  '.md', '.markdown', '.txt', '.docx', '.doc', '.xlsx', '.xls', '.csv',
  '.pptx', '.ppt', '.pdf', '.rtf', '.json', '.yaml', '.yml', '.xml',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.svg',
  '.vsdx', '.drawio',
])

const OPEN_FILE_COOLDOWN_MS = 2500
const recentOpenFiles = new Map<string, number>()

/** 仅供单测重置进程内打开冷却表 */
export function resetOpenFileCooldownForTest(): void {
  recentOpenFiles.clear()
}

/**
 * 是否命中移动端 DSHM 客户端原生桥握手：
 * 仅在当前进程平台非 `win32`/`darwin` 且请求显式声明 `clientBridge: true` 时生效，
 * 桌面端与未声明 `clientBridge: true` 的请求保持既有行为与 501 契约不变。
 */
export function shouldUseClientBridge(
  body: Record<string, unknown>,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return body.clientBridge === true && platform !== 'win32' && platform !== 'darwin'
}

/**
 * HarmonyOS DSHM 预览/分享路径解析与公开目录自动转存：
 *  - 若目标文件已位于公开存储目录（`/storage/Users/currentUser/...`），原样返回；
 *  - 若 `forShare === true` 且宿主配置了 `DSHM_PUBLIC_DOWNLOAD`（如 `/storage/Users/currentUser/Download/<包名>`），
 *    自动将沙箱私有文件复制到 `<DSHM_PUBLIC_DOWNLOAD>/方案工作台/<文件名>` 并返回该公开绝对路径，避免 PreviewKit/ShareKit 因沙箱路径报 `nouri`；
 *  - 未配置 `DSHM_PUBLIC_DOWNLOAD` 或复制异常时优雅回退原绝对路径，不影响既有预览桥契约。
 */
export function resolveDshmBridgeFilePath(
  absPath: string,
  opts?: { forShare?: boolean; publicDownloadDir?: string; log?: (s: string) => void },
): { path: string; published: boolean } {
  const normPosix = absPath.trim().replace(/\\/g, '/').replace(/\/+/g, '/')
  if (normPosix === '/storage/Users/currentUser' || normPosix.startsWith('/storage/Users/currentUser/')) {
    return { path: absPath, published: false }
  }
  if (opts?.forShare !== true) {
    return { path: absPath, published: false }
  }
  const pubRaw = typeof opts?.publicDownloadDir === 'string'
    ? opts.publicDownloadDir.trim()
    : String(process.env.DSHM_PUBLIC_DOWNLOAD ?? '').trim()
  if (pubRaw === '' || isUncPath(pubRaw) || !isAbsolute(pubRaw)) {
    return { path: absPath, published: false }
  }
  const fileName = basename(absPath).trim()
  if (fileName === '' || fileName === '.' || fileName === '..') {
    return { path: absPath, published: false }
  }
  try {
    const pubRoot = resolvePath(pubRaw)
    const destDir = resolvePath(join(pubRoot, '方案工作台'))
    const destAbs = resolvePath(join(destDir, fileName))
    const normCmp = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)
    if (!normCmp(destAbs).startsWith(normCmp(pubRoot) + pathSep)) {
      return { path: absPath, published: false }
    }
    mkdirSync(destDir, { recursive: true })
    try {
      copyFileSync(absPath, destAbs)
      return { path: destAbs, published: true }
    } catch (copyErr) {
      const ext = extname(fileName)
      const stem = ext !== '' ? fileName.slice(0, -ext.length) : fileName
      const altAbs = resolvePath(join(destDir, stem + '_' + Date.now().toString(36) + ext))
      if (!normCmp(altAbs).startsWith(normCmp(pubRoot) + pathSep)) throw copyErr
      copyFileSync(absPath, altAbs)
      return { path: altAbs, published: true }
    }
  } catch (e) {
    opts?.log?.('dshm-share stage to DSHM_PUBLIC_DOWNLOAD failed: ' + (e instanceof Error ? e.message : String(e)))
    return { path: absPath, published: false }
  }
}

/**
 * 调用系统默认程序打开文件：
 * - Windows：UTF-8 Base64 + PowerShell Start-Process（失败回退 explorer /select，绝不经 cmd.exe）；
 * - macOS：直接调用 `open <target>`；
 * - 其他平台（Linux/平板容器等）：返回 501 友好提示，引导点击「下载」。
 * 内置同路径 2500ms 冷却防重入，避免大文档启动慢时连点拉起多个窗口。
 */
export function openFileWithSystem(
  target: string,
  cwd: string,
  deps: { spawn?: SpawnFn; log: (s: string) => void; now?: () => number },
  tag = 'open-file',
  platform: NodeJS.Platform = process.platform,
): { ok: true } | { ok: false; code: number; error: string } {
  if (platform !== 'win32' && platform !== 'darwin') {
    return { ok: false, code: 501, error: '当前设备不支持直接调起桌面程序打开，请点击旁边的「下载」按钮保存到本地查看' }
  }
  if (typeof deps.spawn !== 'function') {
    return { ok: false, code: 501, error: MATERIAL_HINTS.openDirUnavailable }
  }
  const now = typeof deps.now === 'function' ? deps.now() : Date.now()
  for (const [k, ts] of recentOpenFiles) {
    if (now - ts >= OPEN_FILE_COOLDOWN_MS) recentOpenFiles.delete(k)
  }
  const normKey = platform === 'win32' ? resolvePath(target).toLowerCase() : resolvePath(target)
  const prevTs = recentOpenFiles.get(normKey)
  if (prevTs != null && now - prevTs < OPEN_FILE_COOLDOWN_MS) {
    deps.log(tag + ' deduped (cooldown ' + String(OPEN_FILE_COOLDOWN_MS) + 'ms): ' + target)
    return { ok: true }
  }
  recentOpenFiles.set(normKey, now)

  const spawnFn = deps.spawn
  if (platform === 'darwin') {
    try {
      void Promise.resolve(spawnFn('open', [target], cwd))
        .catch((e: unknown) => { deps.log(tag + ' open failed: ' + (e instanceof Error ? e.message : String(e))) })
    } catch (e) {
      deps.log(tag + ' open threw: ' + (e instanceof Error ? e.message : String(e)))
    }
    deps.log(tag + ' ' + target)
    return { ok: true }
  }
  // 不 await：Word/Excel 起来后可能一直不退出；失败/异常只记日志 + 退回 explorer 选中
  const selectFallback = (why: string): void => {
    deps.log(tag + ' start failed (' + why + ')，退回 explorer /select')
    try {
      void Promise.resolve(spawnFn('explorer.exe', ['/select,' + target], cwd))
        .catch((e: unknown) => { deps.log(tag + ' explorer failed: ' + (e instanceof Error ? e.message : String(e))) })
    } catch (e) {
      deps.log(tag + ' explorer threw: ' + (e instanceof Error ? e.message : String(e)))
    }
  }
  // F-05：同 clipboard.ts 安全模式 —— 路径经 UTF-8 Base64 传进 PowerShell，再用 Start-Process 打开，绝不经 cmd.exe
  const b64 = Buffer.from(target, 'utf8').toString('base64')
  const psCmd = "$ErrorActionPreference='Stop';$p=[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('" + b64 + "'));Start-Process -FilePath $p"
  try {
    void Promise.resolve(spawnFn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', psCmd], cwd))
      .catch((e: unknown) => { selectFallback(e instanceof Error ? e.message : String(e)) })
  } catch (e) {
    deps.log(tag + ' powershell start threw: ' + (e instanceof Error ? e.message : String(e)))
    selectFallback(e instanceof Error ? e.message : String(e))
  }
  deps.log(tag + ' ' + target)
  return { ok: true }
}

const OPEN_DIR_TIMEOUT_MS = 5000

async function runSpawnWithTimeout(
  spawnFn: SpawnFn,
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ status: 'ok' } | { status: 'timeout' } | { status: 'fail'; reason: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const p = Promise.resolve(spawnFn(cmd, args, cwd))
    const race = await Promise.race([
      p.then((r) => ({ kind: 'done' as const, r })),
      new Promise<{ kind: 'timeout' }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
        if (typeof timer.unref === 'function') timer.unref()
      }),
    ])
    if (race.kind === 'timeout') {
      p.catch(() => {})
      return { status: 'timeout' }
    }
    const r = race.r
    if (r == null || r.code === 0) return { status: 'ok' }
    const detail = (r.stderr || r.stdout || '').trim()
    return {
      status: 'fail',
      reason: detail !== '' ? 'exit=' + String(r.code) + ': ' + detail.slice(0, 300) : 'exit=' + String(r.code),
    }
  } catch (e) {
    return { status: 'fail', reason: e instanceof Error ? e.message : String(e) }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * 在系统文件管理器中打开目录或高亮选中文件：
 * - Windows：UTF-8 Base64 + PowerShell Start-Process（失败回退 explorer /select，绝不经 cmd.exe）；
 * - macOS：`open -R <target>`（select）或 `open <target>`（dir）；
 * - 其他平台（Linux/平板容器等）：返回 501 友好提示，引导使用界面上传/下载功能。
 */
export async function openDirWithSystem(
  target: string,
  cwd: string,
  mode: 'dir' | 'select',
  deps: { spawn?: SpawnFn; log: (s: string) => void },
  timeoutMs = OPEN_DIR_TIMEOUT_MS,
  platform: NodeJS.Platform = process.platform,
): Promise<{ ok: true } | { ok: false; code: number; error: string }> {
  if (platform !== 'win32' && platform !== 'darwin') {
    return { ok: false, code: 501, error: '当前设备不支持直接打开本地文件夹，请使用界面中的「上传 / 下载」功能管理文件' }
  }
  if (typeof deps.spawn !== 'function') {
    return { ok: false, code: 501, error: MATERIAL_HINTS.openDirUnavailable }
  }
  const spawnFn = deps.spawn
  const tag = mode === 'select' ? 'open-dir /select' : 'open-dir'
  if (platform === 'darwin') {
    const args = mode === 'select' ? ['-R', target] : [target]
    const r = await runSpawnWithTimeout(spawnFn, 'open', args, cwd, timeoutMs)
    if (r.status === 'ok' || r.status === 'timeout') {
      deps.log(tag + ' ' + target + (r.status === 'timeout' ? ' (timeout fallback ok)' : ''))
      return { ok: true }
    }
    deps.log(tag + ' macOS open failed: ' + r.reason)
    return { ok: false, code: 500, error: '无法打开访达：' + r.reason }
  }
  const b64 = Buffer.from(target, 'utf8').toString('base64')
  const decodePrefix = "$ErrorActionPreference='Stop';$p=[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('" + b64 + "'));"

  const primary: { cmd: string; args: string[]; label: string } = mode === 'select'
    ? {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-Command', decodePrefix + "Start-Process -FilePath 'explorer.exe' -ArgumentList ('/select,\"' + $p + '\"')"],
      label: 'powershell Start-Process explorer /select',
    }
    : {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-Command', decodePrefix + 'Start-Process -FilePath $p'],
      label: 'powershell Start-Process dir',
    }

  const fallback: { cmd: string; args: string[]; label: string } = mode === 'select'
    ? {
      cmd: 'explorer.exe',
      args: ['/select,' + target],
      label: 'explorer.exe /select',
    }
    : {
      cmd: 'powershell.exe',
      args: ['-NoProfile', '-Command', decodePrefix + "Start-Process -FilePath 'explorer.exe' -ArgumentList ('\"' + $p + '\"')"],
      label: 'powershell Start-Process explorer.exe',
    }

  const r1 = await runSpawnWithTimeout(spawnFn, primary.cmd, primary.args, cwd, timeoutMs)
  if (r1.status === 'ok' || r1.status === 'timeout') {
    deps.log(tag + ' ' + target + (r1.status === 'timeout' ? ' (timeout fallback ok)' : ''))
    return { ok: true }
  }
  deps.log(tag + ' primary failed (' + primary.label + ': ' + r1.reason + ')，回退尝试 ' + fallback.label)

  const r2 = await runSpawnWithTimeout(spawnFn, fallback.cmd, fallback.args, cwd, timeoutMs)
  if (r2.status === 'ok' || r2.status === 'timeout') {
    deps.log(tag + ' fallback ok (' + fallback.label + ') ' + target)
    return { ok: true }
  }
  deps.log(tag + ' fallback failed (' + fallback.label + ': ' + r2.reason + ')')
  return {
    ok: false,
    code: 500,
    error: '无法打开资源管理器：' + r1.reason + '（回退也失败：' + r2.reason + '）',
  }
}

export interface DeleteOutputFilesResult {
  status: number
  ok: boolean
  deleted: string[]
  failed: Array<{ file: string; error: string }>
  error?: string
}

/**
 * 安全删除成品目录一级 `.docx` / `.pdf` 普通文件（供 `/assemble/files/delete` 与 `/deliverable/files/delete` 共用）。
 * - 兼容 bare 文件名或带 `relPrefix/` 前缀的相对路径；
 * - 解析后严格要求 `dirname(targetAbs) === resolve(outDir)`，阻断 `../` 越界与子目录误删；
 * - 仅允许 `.docx` / `.pdf` 普通文件；
 * - 对 Windows 文件占用（EBUSY / EPERM / EACCES）返回友好提示，批量场景单条失败不影响其余文件。
 */
export function deleteOutputFiles(opts: {
  project: string
  outDir: string
  relPrefix: string
  rawFiles: unknown[]
  allowedExts?: ReadonlyArray<string>
}): DeleteOutputFilesResult {
  const outDirAbs = resolvePath(opts.outDir)
  const relPrefix = opts.relPrefix.replace(/\\/g, '/').replace(/\/+$/, '')
  const allowedExtList = opts.allowedExts != null && opts.allowedExts.length > 0
    ? opts.allowedExts.map((e) => e.toLowerCase())
    : ['.docx', '.pdf']
  const allowedExtSet = new Set(allowedExtList)
  const sameDir = (a: string, b: string): boolean => (
    process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  )
  const normKey = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)

  if (opts.rawFiles.length === 0) {
    return { status: 400, ok: false, deleted: [], failed: [], error: '请指定要删除的成品文件' }
  }

  const deleted: string[] = []
  const failed: Array<{ file: string; error: string }> = []
  const seenAbs = new Set<string>()
  let firstFailStatus = 0
  const recordFail = (file: string, status: number, error: string): void => {
    failed.push({ file, error })
    if (firstFailStatus === 0) firstFailStatus = status
  }

  for (const item of opts.rawFiles) {
    const raw = typeof item === 'string' ? item.trim() : ''
    if (raw === '') {
      recordFail(String(item ?? ''), 400, '文件名不能为空')
      continue
    }
    if (isUncPath(raw)) {
      recordFail(raw, 403, '不支持网络共享路径')
      continue
    }
    const norm = raw.replace(/\\/g, '/')
    const targetAbs = isAbsolute(raw)
      ? resolvePath(raw)
      : (norm.startsWith(relPrefix + '/') ? resolvePath(opts.project, norm) : resolvePath(outDirAbs, norm))

    if (!sameDir(dirname(targetAbs), outDirAbs)) {
      recordFail(raw, 403, '仅允许删除成品目录内的一级文件，禁止越界路径')
      continue
    }
    const ext = extname(targetAbs).toLowerCase()
    if (!allowedExtSet.has(ext)) {
      recordFail(raw, 400, '仅允许删除 ' + allowedExtList.join(' / ') + ' 成品文件')
      continue
    }
    const key = normKey(targetAbs)
    if (seenAbs.has(key)) continue
    seenAbs.add(key)

    if (!existsSync(targetAbs)) {
      recordFail(raw, 404, '文件不存在或已被删除')
      continue
    }
    let isFile = false
    try { isFile = statSync(targetAbs).isFile() } catch { isFile = false }
    if (!isFile) {
      recordFail(raw, 400, '目标不是普通文件，无法删除')
      continue
    }
    try {
      unlinkSync(targetAbs)
      deleted.push(relPrefix + '/' + basename(targetAbs))
    } catch (e) {
      const code = (e as NodeJS.ErrnoException | null)?.code
      if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
        recordFail(raw, 409, '文件正被其它程序占用，请先关闭 Word / PDF 阅读器后重试')
      } else if (code === 'ENOENT') {
        recordFail(raw, 404, '文件不存在或已被删除')
      } else {
        recordFail(raw, 500, '删除失败：' + errText(e))
      }
    }
  }

  if (deleted.length === 0 && failed.length > 0) {
    return { status: firstFailStatus || 409, ok: false, deleted, failed, error: failed[0].error }
  }
  return { status: 200, ok: true, deleted, failed }
}

export const OUTPUT_FILE_STEM_MAX_LEN = 160
const OUTPUT_FILE_ILLEGAL_CHARS_RE = /[\\/:*?"<>|\u0000-\u001f]/
const OUTPUT_FILE_OTHER_EXT_RE = /\.([A-Za-z][A-Za-z0-9]{0,9})$/
const WIN_RESERVED_DEVICE_NAME_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i

export type ValidateOutputFileNewNameResult =
  | { ok: true; stem: string; fileName: string }
  | { ok: false; status: number; error: string }

/**
 * 校验成品重命名的新文件名（锁死原扩展名，拦截非法字符、越界点号、超长名与 Windows 保留设备名）。
 */
export function validateOutputFileNewName(
  rawNewName: string,
  origExt: string,
): ValidateOutputFileNewNameResult {
  const trimmed = typeof rawNewName === 'string' ? rawNewName.trim() : ''
  if (trimmed === '') {
    return { ok: false, status: 400, error: '新文件名不能为空' }
  }
  if (OUTPUT_FILE_ILLEGAL_CHARS_RE.test(trimmed)) {
    return { ok: false, status: 400, error: '文件名不能包含 \\ / : * ? " < > | 或控制字符' }
  }
  if (trimmed.includes('..')) {
    return { ok: false, status: 400, error: '文件名不能包含连续点号 ".."' }
  }
  const origExtLower = origExt.toLowerCase()
  if (origExtLower !== '' && trimmed.toLowerCase() === origExtLower) {
    return { ok: false, status: 400, error: '主文件名不能为空' }
  }
  if (trimmed.startsWith('.') || trimmed.endsWith('.')) {
    return { ok: false, status: 400, error: '文件名不能以点号 "." 开头或结尾' }
  }

  let stem: string
  if (origExtLower !== '' && trimmed.toLowerCase().endsWith(origExtLower)) {
    stem = trimmed.slice(0, trimmed.length - origExtLower.length)
  } else {
    const otherExtMatch = OUTPUT_FILE_OTHER_EXT_RE.exec(trimmed)
    if (otherExtMatch != null) {
      return { ok: false, status: 400, error: '不允许修改文件扩展名，请保持原扩展名 ' + origExt }
    }
    stem = trimmed
  }

  stem = stem.trim()
  if (stem === '') {
    return { ok: false, status: 400, error: '主文件名不能为空' }
  }
  if (stem.startsWith('.') || stem.endsWith('.')) {
    return { ok: false, status: 400, error: '主文件名不能以点号 "." 开头或结尾' }
  }
  if (stem.length > OUTPUT_FILE_STEM_MAX_LEN) {
    return {
      ok: false,
      status: 400,
      error: '文件名过长，主文件名不能超过 ' + String(OUTPUT_FILE_STEM_MAX_LEN) + ' 个字符',
    }
  }
  const baseHead = stem.split('.')[0].trim()
  if (WIN_RESERVED_DEVICE_NAME_RE.test(baseHead)) {
    return { ok: false, status: 400, error: '不能使用系统保留文件名：' + baseHead.toUpperCase() }
  }
  return { ok: true, stem, fileName: stem + origExt }
}

export interface RenameOutputFileResult {
  status: number
  ok: boolean
  unchanged?: boolean
  oldName?: string
  newName?: string
  oldRel?: string
  newRel?: string
  newAbs?: string
  error?: string
}

/**
 * 安全重命名成品目录一级 `.docx` / `.pdf` / `.xlsx` 普通文件（供 `/assemble/files/rename` 与工作台助手同源复用）。
 * - 兼容 bare 文件名或带 `relPrefix/` 前缀的相对路径；
 * - 拒绝空串、UNC 路径、越界路径与逃逸出 `outDir` 的符号链接；
 * - 锁死原扩展名，严禁跨类型改名或覆盖已有成稿（409）；
 * - 大小写仅变化场景走同目录临时名两步中转，避免 Windows / APFS 下 `EEXIST` 或无操作；
 * - `dryRun: true` 仅执行全部安全与冲突校验，绝不落盘。
 */
export function renameOutputFile(opts: {
  project: string
  outDir: string
  relPrefix: string
  rawFile: string
  newName: string
  allowedExts?: ReadonlyArray<string>
  dryRun?: boolean
}): RenameOutputFileResult {
  const outDirAbs = resolvePath(opts.outDir)
  const relPrefix = opts.relPrefix.replace(/\\/g, '/').replace(/\/+$/, '')
  const allowedExtList = opts.allowedExts != null && opts.allowedExts.length > 0
    ? opts.allowedExts.map((e) => e.toLowerCase())
    : ['.docx', '.pdf', '.xlsx']
  const allowedExtSet = new Set(allowedExtList)
  const sameDir = (a: string, b: string): boolean => (
    process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  )

  const raw = typeof opts.rawFile === 'string' ? opts.rawFile.trim() : ''
  if (raw === '') {
    return { status: 400, ok: false, error: '请指定要重命名的成品文件' }
  }
  if (isUncPath(raw)) {
    return { status: 403, ok: false, error: '不支持网络共享路径' }
  }

  const norm = raw.replace(/\\/g, '/')
  const srcAbs = isAbsolute(raw)
    ? resolvePath(raw)
    : (norm.startsWith(relPrefix + '/') ? resolvePath(opts.project, norm) : resolvePath(outDirAbs, norm))

  if (!sameDir(dirname(srcAbs), outDirAbs)) {
    return { status: 403, ok: false, error: '仅允许重命名成品目录内的一级文件，禁止越界路径' }
  }

  const origExt = extname(srcAbs)
  const origExtLower = origExt.toLowerCase()
  if (!allowedExtSet.has(origExtLower)) {
    return { status: 400, ok: false, error: '仅允许重命名 ' + allowedExtList.join(' / ') + ' 成品文件' }
  }

  if (!existsSync(srcAbs)) {
    return { status: 404, ok: false, error: '源文件不存在或已被删除' }
  }
  let srcStat: ReturnType<typeof statSync>
  try {
    srcStat = statSync(srcAbs)
  } catch {
    return { status: 404, ok: false, error: '源文件不存在或无法读取' }
  }
  if (!srcStat.isFile()) {
    return { status: 400, ok: false, error: '目标不是普通文件，无法重命名' }
  }

  let oldName = basename(srcAbs)
  try {
    const outDirReal = realpathSync(outDirAbs)
    const srcReal = realpathSync(srcAbs)
    if (!sameDir(dirname(srcReal), outDirReal)) {
      return { status: 403, ok: false, error: '源文件符号链接指向成品目录之外，禁止重命名' }
    }
    const nativeReal = typeof realpathSync.native === 'function' ? realpathSync.native(srcAbs) : srcReal
    const nativeBase = basename(nativeReal)
    if (nativeBase !== '' && (process.platform !== 'win32' || nativeBase.toLowerCase() === oldName.toLowerCase())) {
      oldName = nativeBase
    }
  } catch {
    return { status: 403, ok: false, error: '无法验证源文件真实路径，禁止重命名' }
  }

  const actualOrigExt = extname(oldName) || origExt
  const checked = validateOutputFileNewName(opts.newName, actualOrigExt)
  if (!checked.ok) {
    return { status: checked.status, ok: false, error: checked.error }
  }

  const targetName = checked.fileName
  const oldRel = relPrefix + '/' + oldName
  const newRel = relPrefix + '/' + targetName
  const destAbs = resolvePath(outDirAbs, targetName)
  if (!sameDir(dirname(destAbs), outDirAbs)) {
    return { status: 403, ok: false, error: '目标文件名越界，禁止重命名' }
  }

  if (oldName === targetName) {
    return {
      status: 200,
      ok: true,
      unchanged: true,
      oldName,
      newName: targetName,
      oldRel,
      newRel,
      newAbs: destAbs,
    }
  }

  const isCaseOnlyRename = oldName.toLowerCase() === targetName.toLowerCase()
  let useTwoStepCaseRename = false
  if (existsSync(destAbs)) {
    if (!isCaseOnlyRename) {
      return { status: 409, ok: false, error: '目标文件名已存在，请换一个名称' }
    }
    if (process.platform === 'win32') {
      useTwoStepCaseRename = true
    } else {
      let sameInode = false
      try {
        const dstStat = statSync(destAbs)
        sameInode = dstStat.ino === srcStat.ino && dstStat.dev === srcStat.dev
      } catch {
        sameInode = false
      }
      if (!sameInode) {
        return { status: 409, ok: false, error: '目标文件名已存在，请换一个名称' }
      }
      useTwoStepCaseRename = true
    }
  }

  if (opts.dryRun === true) {
    return {
      status: 200,
      ok: true,
      unchanged: false,
      oldName,
      newName: targetName,
      oldRel,
      newRel,
      newAbs: destAbs,
    }
  }

  try {
    if (useTwoStepCaseRename) {
      const tmpName = `.sw-rename-${process.pid}-${randomBytes(4).toString('hex')}${actualOrigExt}`
      const tmpAbs = resolvePath(outDirAbs, tmpName)
      renameSync(srcAbs, tmpAbs)
      try {
        renameSync(tmpAbs, destAbs)
      } catch (e2) {
        try { renameSync(tmpAbs, srcAbs) } catch { /* best-effort rollback */ }
        throw e2
      }
    } else {
      renameSync(srcAbs, destAbs)
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | null)?.code
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      return {
        status: 409,
        ok: false,
        error: '文件可能正在 Word / WPS / Excel 中打开，请先关闭后再重命名',
      }
    }
    if (code === 'ENOENT') {
      return { status: 404, ok: false, error: '源文件不存在或已被删除' }
    }
    if (code === 'EEXIST') {
      return { status: 409, ok: false, error: '目标文件名已存在，请换一个名称' }
    }
    return { status: 500, ok: false, error: '重命名失败：' + errText(e) }
  }

  return {
    status: 200,
    ok: true,
    unchanged: false,
    oldName,
    newName: targetName,
    oldRel,
    newRel,
    newAbs: destAbs,
  }
}
