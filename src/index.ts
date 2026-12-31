/**
 * dsh-plugin-solution 宿主侧。
 *
 * 现在承担：面板数据的唯一读写点（表 + 迁移 + 补全产物路径 + 派工驱动）。
 * 后续接入：pre-execute 闸门（写路径越界拦截）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { mountRoutes } from './routes.js'
import { DEFAULT_ASR_TIMEOUT_MS, inspectCanonicalMono16kWav, type HostDeepSeekAuthAsrAuthorization, type HostDeepSeekAuthAsrBridge, type HostSpeechToTextBridge } from './asr.js'
import { readProjects, rememberProject } from './routes/dialogs.js'
import { invalidateStateSnapshot } from './routes/state.js'
import { createCloudSyncDaemon } from './cloudsync-daemon.js'
import { formatDraftLintFeedback, lintWrittenDraft } from './draft-lint.js'
import { initConfirmStore, registerSolutionHostTools, type HostToolsDeps, type HostToolsRegistryLike } from './host-tools.js'
import {
  SCOPED_CLEAN_PROMPT_SECTION_NAME,
  TRANSITIONAL_SUBAGENT_OUTPUT_TOOLS,
  clearAllPluginSessions,
  clearObservedHostTools,
  collectToolsFromService,
  createHostIsolationAssembleHandler,
  createHostIsolationPreStepHandler,
  getHostIsolationPolicy,
  hostIsolationToolDenialOf,
  inspectServicePublicMethods,
  isSessionScopedBuiltinTool,
  isSolutionHostTool,
  loadHostIsolationPolicyFromDisk,
  onHostIsolationPolicyChange,
  recordObservedHostTools,
  safeGetScopedService,
  sanitizePromptTemplateBraces,
  setGlobalSolutionToolsRegistered,
} from './host-isolation.js'
import type { HostIsolationPolicyPatch } from './api.js'
import { workspaceBridge } from './workspaces.js'
import { buildDshUserMessage, cleanupLegacySharedAnchorState, clearAllLiveAssistantStreams, disposeAnchors, disposeLiveSessions, isRunning, recordHostAssistantStream, recordHostSessionEvent, recordHostToolResult, recordReadscopeDenial, type DriverDeps } from './driver.js'
import { buildXlsxBuffer } from './xlsxgen.js'
import type { ExportPdfOpts } from './pdfexport.js'
import { resolveBoardScenario, type Scenario } from './scenario.js'
import type { Board } from './schema.js'
import { migrateDataRootLibraryOutputPrefixes } from './libraryedit.js'
import { withLock } from './store.js'
import { foldEvents } from './usage.js'
import { findSessionLog, readCatalog, readSessionLog } from './sessionlog.js'
import { denialOf, extractWriteToolPaths, imChatGuardDenialOf, imChatGuardOf, isScopeTargetMdPath, readScopeOf, tryConsumeDraftLintHint } from './readscope.js'
import {
  extractScopeChildId,
  getSharedPrefixForChild,
  setSharedPrefixHookActive,
  SHARED_PREFIX_SECTION_NAME,
} from './shared-prefix.js'

export const name = 'dsh-plugin-solution'

export interface Config {
  /** 注册表目录；空 = <DSH_HOME>/dsh-plugin-solution */
  stateDir: string
  /**
   * 两池：生成池（含返工）与审稿池，外加宿主名额。
   *
   * `host` 必须等于宿主的 `subagent.maxActiveSubagents`（Settings → 插件 → Subagent →
   * 子智能体并行数量上限，出厂 8）。DSH 按整棵子代理树共用一个名额池、根不计，
   * 满了 `startActivation` 直接抛 `ACTIVATION_LIMIT_REACHED`（不排队），
   * 本插件据此在**派工前**自己截断，避免把"名额满"伪装成"节点生成失败"。
   */
  slots: { write: number; review: number; host: number }
  /** 单元租约：超时未结算即回收，模拟崩溃恢复 */
  leaseMs: number
  /** 子代理用的 agent preset（必须给，否则子代理只有 2 个工具） */
  agentPreset: string
  /** 子代理的模型（必须给 agentOptions，否则首次请求报 model 未定义） */
  llmProvider: string
  model: string
  /** 单元超时 */
  maxUnitMs: number
  /** 节卡目录（章节内容卡/*.md） */
  cardDir: string
  /** 锚点会话的 cwd：填一个已注册的工作区目录（如 <WORKSPACES_DIR>），会话才会出现在该工作区下 */
  sessionCwd: string
  /** 模板片段目录（脚本段 `snippet:<id>` 用）；空 = 场景 units.snippetDir，再空 = 从卡目录逐级上找「模板片段」 */
  snippetDir: string
  /** 场景包根目录列表：每个子目录里有 scenario.json 才算一个场景 */
  scenarioRoots: string[]
  /** 对话目录根：新对话建在 <dialogsRoot>/<日期>_<名称>；空 = <stateDir>/dialogs */
  dialogsRoot: string
  /**
   * 新建工作区时项目目录的父目录（v0.26.0）：新建项目默认建在 `<projectRoot>/<项目名>`，
   * 并把这个目录注册成工作区；空 = <stateDir>/projects。
   */
  projectRoot: string
  /** 是否开 LLM 初审（只给意见不拦；每节多起一个子代理） */
  reviewEnabled: boolean
  /** 审稿子代理的 preset；空 = 与写手同 preset */
  reviewerPreset: string
  /**
   * 数据根（v0.60.1）：场景包、节点库、派工外壳/文档模板/样式母版这些**数据资产**的根目录，
   * 与代码仓库分离。空 = 默认 `~/DSH/方案工作台`。约定布局：
   * `<dataRoot>/scenarios/`、`<dataRoot>/library/`、`<dataRoot>/shared/`。
   */
  dataRoot: string
  /** 可选静态宿主工具权限隔离基线覆盖（优先级：默认基线 < hostIsolation < host-isolation.json） */
  hostIsolation?: HostIsolationPolicyPatch
}

const DEFAULTS: Config = {
  stateDir: '',
  // 与 cordis.patch.yml 保持一致（写 8 / 审 2 / 宿主 16）；host 必须等于宿主「子智能体并行数量上限」。
  // 没装配 yml 时才用这里，正常加载以 yml 为准。
  slots: { write: 8, review: 2, host: 16 },
  leaseMs: 600_000,
  agentPreset: 'standard',
  llmProvider: 'deepseek-account',
  model: 'deepseek-flash',
  maxUnitMs: 600_000,
  cardDir: '',
  sessionCwd: '',
  snippetDir: '',
  scenarioRoots: [],
  dialogsRoot: '',
  projectRoot: '',
  // 初审默认开：只给意见不拦，且不吃写池额度；配置里可关
  reviewEnabled: true,
  reviewerPreset: '',
  dataRoot: '',
  hostIsolation: undefined,
}

type HostCtx = Context & {
  logger?: { info?(msg: string): void }
  get?(name: string): unknown
  webServer?: {
    register(route: { kind: 'exact' | 'prefix'; path: string; handler: (req: never, res: never) => void | Promise<void> }): () => void
  }
}

type HostToolExecuteResult = {
  isError?: boolean
  error?: unknown
  value?: unknown
}

type HostToolsRegistry = {
  get?: (name: string) => unknown
  execute?: (req: {
    callId: string
    name: string
    arguments: Record<string, unknown>
    signal?: AbortSignal
  }) => Promise<HostToolExecuteResult>
}

type HostOfficeKitConvertRequest = {
  extension: string
  format: string
  source: {
    key: string
    version: string
    bytes: number
    read: (signal: AbortSignal, maxBytes: number) => Promise<{ bytes: Uint8Array; version: string }>
  }
  output: {
    owner: string
    name: string
  }
}

type HostOfficeKitConvertResult = {
  path?: unknown
  bytes?: unknown
  pageCount?: unknown
  missingFonts?: unknown
}

type HostOfficeKitService = {
  convertTo?: (request: HostOfficeKitConvertRequest, signal?: AbortSignal) => Promise<HostOfficeKitConvertResult>
}

interface HostSpeechProviderSnapshotLike {
  id?: unknown
  languages?: unknown
  preparation?: { phase?: unknown } | null
}

interface HostSpeechToTextService {
  resolve?: (input: { audio: Uint8Array; language?: string; providerId?: string }) => unknown
  transcribe?: (spec: unknown, signal: AbortSignal) => Promise<{
    text?: unknown
    audioSeconds?: unknown
    inferenceSeconds?: unknown
    language?: unknown
  } | null | undefined>
  listProviders?: () => unknown[]
  snapshot?: () => {
    providers?: readonly HostSpeechProviderSnapshotLike[]
    selection?: { providerId?: unknown; language?: unknown }
  }
}

function isNonEmptyFile(p: string): boolean {
  try { return p !== '' && existsSync(p) && statSync(p).size > 0 } catch { return false }
}

function extractMissingFonts(val: unknown): string[] | undefined {
  if (val == null || typeof val !== 'object') return undefined
  const raw = (val as { missingFonts?: unknown }).missingFonts
  if (!Array.isArray(raw)) return undefined
  const list = raw.filter((f): f is string => typeof f === 'string' && f.trim() !== '')
  return list.length > 0 ? list : undefined
}

const HOST_CONVERT_OOM_RE = /worker exited|out of memory|\bENOMEM\b|WebAssembly\.Memory/i
const HOST_CONVERT_OOM_HINT = '（移动端内置转换引擎内存/算力受限，较大整册文档建议在电脑端导出 PDF，或先导出 Word 后用 WPS 另存为 PDF）'

function errorCodeOf(err: unknown): string {
  if (err == null || typeof err !== 'object') return ''
  const raw = (err as { code?: unknown }).code
  return typeof raw === 'string' ? raw.trim() : ''
}

/**
 * 递归展开宿主转换错误（`err` → `err.cause`，最多 5 层，防环引用），
 * 完整透出每层的 `code` / `name` / `message` 与 fs `syscall`/`path`，
 * 命中 worker 崩溃或 OOM 时在末尾附加温和提示（同时保留原始底层 cause 原文）。
 */
export function formatHostConvertError(err: unknown): { summary: string; causes: string[] } {
  const causes: string[] = []
  const seen = new Set<unknown>()
  let cur: unknown = err
  for (let depth = 0; depth < 5 && cur != null; depth += 1) {
    if (typeof cur === 'string') {
      const s = cur.trim()
      if (s !== '' && causes[causes.length - 1] !== s) causes.push(s)
      break
    }
    if (typeof cur !== 'object') {
      const s = String(cur).trim()
      if (s !== '' && causes[causes.length - 1] !== s) causes.push(s)
      break
    }
    if (seen.has(cur)) break
    seen.add(cur)

    const obj = cur as {
      code?: unknown
      name?: unknown
      message?: unknown
      syscall?: unknown
      path?: unknown
      cause?: unknown
    }
    const code = typeof obj.code === 'string' ? obj.code.trim() : ''
    const name = typeof obj.name === 'string' ? obj.name.trim() : ''
    const message = typeof obj.message === 'string' ? obj.message.trim() : ''
    const syscall = typeof obj.syscall === 'string' ? obj.syscall.trim() : ''
    const fsPath = typeof obj.path === 'string' ? obj.path.trim() : ''

    let line = message
    if (code !== '') {
      if (/^[A-Z][A-Z0-9_]+$/.test(code)) {
        if (!line.includes(code)) line = line === '' ? code : `${code}: ${line}`
      } else if (!line.includes(`[${code}]`)) {
        line = line === '' ? `[${code}]` : `${line} [${code}]`
      }
    }
    const fsMeta: string[] = []
    if (syscall !== '' && !line.includes(syscall)) fsMeta.push(syscall)
    if (fsPath !== '' && !line.includes(fsPath)) fsMeta.push(fsPath)
    if (fsMeta.length > 0) {
      line = line !== '' ? `${line} (${fsMeta.join(' ')})` : fsMeta.join(' ')
    }
    if (line === '' && name !== '') line = name

    if (line !== '' && causes[causes.length - 1] !== line) {
      causes.push(line)
    }
    cur = obj.cause
  }

  let summary = causes.join(' ← ')
  if (summary !== '' && HOST_CONVERT_OOM_RE.test(summary)) {
    summary += HOST_CONVERT_OOM_HINT
  }
  return { summary, causes }
}

function extractHostError(res: HostToolExecuteResult | undefined): string {
  if (res == null) return ''
  if (res.error != null) {
    const formatted = formatHostConvertError(res.error)
    if (formatted.summary !== '') return formatted.summary
  }
  const val = res.value
  if (typeof val === 'string' && val.trim() !== '') return val.trim()
  if (val != null && typeof val === 'object') {
    const obj = val as { message?: unknown; error?: unknown }
    if (obj.error != null) {
      const formatted = formatHostConvertError(obj.error)
      if (formatted.summary !== '') return formatted.summary
    }
    if (typeof obj.message === 'string' && obj.message.trim() !== '') {
      const formatted = formatHostConvertError(val)
      return formatted.summary || obj.message.trim()
    }
  }
  return ''
}

/**
 * 构造宿主内置 PDF 转换桥接：
 *  - 路径 1：优先直接调用 Cordis `officeKit` 服务的 `convertTo(request, signal)`（无需 agent 上下文与 office skill）；
 *  - 路径 2：仅当宿主未提供 `officeKit.convertTo` 或其显式抛出 `code === 'unavailable'` 时，回退尝试 `tools` 服务注册的 `document_convert` 工具；
 *  - 均不存在时返回 `{ ok: false, unavailable: true }`，交由 `pdfexport` 优雅回退桌面 LibreOffice。
 */
export function createHostConvertPdf(
  resolveSvc: (name: string) => unknown,
  log: (msg: string, data?: Record<string, unknown>) => void,
): NonNullable<ExportPdfOpts['hostConvert']> {
  return async (input) => {
    let path1Attempted = false
    let path1Error = ''

    const officeKit = resolveSvc('officeKit') as HostOfficeKitService | undefined
    if (officeKit != null && typeof officeKit.convertTo === 'function') {
      path1Attempted = true
      const ac = new AbortController()
      let timedOut = false
      let docxBytes: number | undefined
      const timer = setTimeout(() => { timedOut = true; ac.abort() }, input.timeoutMs)
      const onOuterAbort = (): void => { ac.abort() }
      if (input.signal != null) {
        if (input.signal.aborted) ac.abort()
        else input.signal.addEventListener('abort', onOuterAbort, { once: true })
      }
      try {
        const st = statSync(input.docxAbs)
        docxBytes = st.size
        const version = `${st.size}:${Math.trunc(st.mtimeMs)}`
        const stem = basename(input.docxAbs).replace(/\.[^.]*$/u, '') || 'document'
        const ext = extname(input.docxAbs).replace(/^\./, '').toLowerCase() || 'docx'
        const request: HostOfficeKitConvertRequest = {
          extension: ext,
          format: 'pdf',
          source: {
            key: `sol:${input.docxAbs}`,
            version,
            bytes: st.size,
            read: async (sig, maxBytes) => {
              if (sig?.aborted) throw new Error('已取消 PDF 转换')
              const buf = readFileSync(input.docxAbs)
              if (sig?.aborted) throw new Error('已取消 PDF 转换')
              if (typeof maxBytes === 'number' && maxBytes > 0 && buf.byteLength > maxBytes) {
                throw new Error(`源文档超过大小限制（${buf.byteLength} > ${maxBytes} 字节）`)
              }
              return {
                bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
                version,
              }
            },
          },
          output: {
            owner: 'dsh-plugin-solution',
            name: `${stem}.pdf`,
          },
        }
        const result = await officeKit.convertTo(request, ac.signal)
        const outPath = typeof result?.path === 'string' ? result.path.trim() : ''
        if (isNonEmptyFile(outPath)) {
          const missingFonts = extractMissingFonts(result)
          return {
            ok: true,
            file: outPath,
            ...(missingFonts != null ? { missingFonts } : {}),
          }
        }
        path1Error = timedOut
          ? `officeKit.convertTo 超时（${Math.round(input.timeoutMs / 1000)}s）`
          : 'officeKit.convertTo 未返回有效 PDF 文件'
        log('hostConvertPdf officeKit.convertTo 未返回有效文件', { error: path1Error, causes: [path1Error], docxBytes })
        return { ok: false, message: path1Error }
      } catch (e) {
        const code = errorCodeOf(e)
        const formatted = formatHostConvertError(e)
        path1Error = timedOut
          ? `officeKit.convertTo 超时（${Math.round(input.timeoutMs / 1000)}s）`
          : (formatted.summary || 'officeKit.convertTo 转换失败')
        if (!timedOut && code === 'unavailable') {
          log('hostConvertPdf officeKit.convertTo 不可用，尝试回退 document_convert', {
            error: path1Error,
            causes: formatted.causes,
            docxBytes,
          })
        } else {
          log('hostConvertPdf officeKit.convertTo 失败', {
            error: path1Error,
            causes: formatted.causes,
            docxBytes,
          })
          return { ok: false, message: path1Error }
        }
      } finally {
        clearTimeout(timer)
        if (input.signal != null) input.signal.removeEventListener('abort', onOuterAbort)
      }
    }

    if (input.signal?.aborted) {
      return { ok: false, message: '已取消 PDF 转换' }
    }

    const tools = resolveSvc('tools') as HostToolsRegistry | undefined
    if (tools?.get?.('document_convert') != null && typeof tools.execute === 'function') {
      const ac = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; ac.abort() }, input.timeoutMs)
      const onOuterAbort = (): void => { ac.abort() }
      if (input.signal != null) {
        if (input.signal.aborted) ac.abort()
        else input.signal.addEventListener('abort', onOuterAbort, { once: true })
      }
      try {
        const res = await tools.execute({
          callId: 'sol-pdf-' + randomBytes(4).toString('hex'),
          name: 'document_convert',
          arguments: { input: input.docxAbs, format: 'pdf' },
          signal: ac.signal,
        })
        const valObj = res?.value != null && typeof res.value === 'object'
          ? res.value as { file?: unknown; missingFonts?: unknown }
          : undefined
        const outFile = typeof valObj?.file === 'string' ? valObj.file.trim() : ''
        if (res != null && res.isError !== true && isNonEmptyFile(outFile)) {
          const missingFonts = extractMissingFonts(valObj)
          return {
            ok: true,
            file: outFile,
            ...(missingFonts != null ? { missingFonts } : {}),
          }
        }
        const detail = extractHostError(res)
        return {
          ok: false,
          message: timedOut
            ? `document_convert 超时（${Math.round(input.timeoutMs / 1000)}s）`
            : (detail || 'document_convert 未返回有效 PDF 文件'),
        }
      } catch (e) {
        const formatted = formatHostConvertError(e)
        return {
          ok: false,
          message: timedOut
            ? `document_convert 超时（${Math.round(input.timeoutMs / 1000)}s）`
            : (formatted.summary || 'document_convert 转换失败'),
        }
      } finally {
        clearTimeout(timer)
        if (input.signal != null) input.signal.removeEventListener('abort', onOuterAbort)
      }
    }

    if (path1Attempted) {
      return { ok: false, message: path1Error || 'officeKit.convertTo 转换失败' }
    }
    return { ok: false, unavailable: true, message: '当前宿主未提供 officeKit / document_convert 服务' }
  }
}

const HOST_STT_UNAVAILABLE_RE = /无可用\s*provider|no\s+.*provider|provider\s+is\s+no\s+longer\s+registered|not\s+registered|not\s+available|\bunavailable\b|未注册|不可用/i
const HOST_STT_LANGUAGE_UNSUPPORTED_RE = /supports?\s+language/i
const HOST_STT_RECORDABLE_PHASES = new Set(['ready', 'standby', 'waking'])

function countProvidersFromList(raw: unknown): { known: boolean; count: number; items: unknown[] } {
  if (raw == null) return { known: true, count: 0, items: [] }
  if (Array.isArray(raw)) return { known: true, count: raw.length, items: raw }
  if (typeof (raw as { then?: unknown }).then === 'function') {
    return { known: false, count: -1, items: [] }
  }
  if (typeof (raw as Iterable<unknown>)[Symbol.iterator] === 'function') {
    const items = [...(raw as Iterable<unknown>)]
    return { known: true, count: items.length, items }
  }
  if (typeof (raw as { size?: unknown }).size === 'number') {
    return { known: true, count: (raw as { size: number }).size, items: [] }
  }
  return { known: false, count: -1, items: [] }
}

/**
 * 针对 DSH 0.4.0-rc.2 `SpeechToText.resolve` 做语言提示协商：
 *  - 若注册 provider 声明了 `languages: string[]`（0.4.0-rc.2 `deepseek-asr` / `sensevoice-local`），
 *    依次按精确值（如 `zh-CN`）→ 主语种（`zh`）→ `auto` → 省略语言参数 协商，避免 `knownLanguage('zh-CN')` 抛错；
 *  - 若 provider 未声明 `languages`（如鸿蒙 DSHM `hms-core-speech` 或旧版宿主），原样透传请求语言以保持 100% 兼容。
 */
function negotiateHostSpeechLanguage(
  svc: HostSpeechToTextService,
  requested: string,
): { passLanguage: boolean; language?: string } {
  const req = requested.trim() || 'zh-CN'
  let providers: readonly HostSpeechProviderSnapshotLike[] = []
  try {
    if (typeof svc.snapshot === 'function') {
      const snap = svc.snapshot()
      if (Array.isArray(snap?.providers) && snap.providers.length > 0) {
        providers = snap.providers
      }
    }
  } catch { /* 退回 listProviders */ }
  if (providers.length === 0 && typeof svc.listProviders === 'function') {
    try {
      const listed = countProvidersFromList(svc.listProviders())
      providers = listed.items.filter((x): x is HostSpeechProviderSnapshotLike => x != null && typeof x === 'object')
    } catch { /* 忽略 */ }
  }

  const known = new Set<string>()
  for (const p of providers) {
    if (!Array.isArray(p?.languages)) continue
    for (const lang of p.languages) {
      if (typeof lang === 'string' && lang.trim() !== '') known.add(lang.trim())
    }
  }
  if (known.size === 0) {
    return { passLanguage: true, language: req }
  }
  if (known.has(req)) return { passLanguage: true, language: req }
  const base = req.split(/[-_]/)[0]?.toLowerCase() ?? ''
  if (base !== '' && known.has(base)) return { passLanguage: true, language: base }
  if (known.has('auto')) return { passLanguage: true, language: 'auto' }
  return { passLanguage: false }
}

/**
 * 构造宿主系统级免费语音识别桥接（兼容鸿蒙 DSHM 与桌面 0.4.0-rc.2 `ctx.speechToText`）：
 *  - `isAvailable()` 每次实时探测服务、`listProviders` 与 0.4.0-rc.2 `snapshot().providers` 就绪阶段；
 *  - `transcribe()` 先以 `inspectCanonicalMono16kWav` 规整为 44 字节头 16kHz 单声道 PCM16 WAV，
 *    按 provider 声明语种做兼容协商后再 `resolve()` → `transcribe(spec, signal)`。
 */
export function createHostSpeechToText(
  resolveSvc: (name: string) => unknown,
  log: (msg: string, data?: Record<string, unknown>) => void,
): HostSpeechToTextBridge {
  const resolveService = (): HostSpeechToTextService | undefined => {
    try {
      const svc = resolveSvc('speechToText')
      return svc != null && (typeof svc === 'object' || typeof svc === 'function')
        ? (svc as HostSpeechToTextService)
        : undefined
    } catch {
      return undefined
    }
  }

  const probe = (): { available: boolean; reason: string } => {
    const svc = resolveService()
    if (svc == null) {
      return { available: false, reason: '宿主未提供 speechToText 服务' }
    }
    const hasResolve = typeof svc.resolve === 'function'
    const hasTranscribe = typeof svc.transcribe === 'function'
    if (!hasResolve || !hasTranscribe) {
      const missing = [!hasResolve ? 'resolve' : '', !hasTranscribe ? 'transcribe' : ''].filter(Boolean).join('/')
      const keys = Object.keys(svc as object).slice(0, 8).join(',')
      return {
        available: false,
        reason: `speechToText 缺少 ${missing} 方法${keys !== '' ? `（成员：${keys}）` : ''}`,
      }
    }
    if (typeof svc.listProviders === 'function') {
      try {
        const info = countProvidersFromList(svc.listProviders())
        if (info.known && info.count === 0) {
          return { available: false, reason: '宿主已提供 speechToText，但未注册可用识别引擎（listProviders 为空）' }
        }
      } catch (e) {
        return {
          available: false,
          reason: 'speechToText.listProviders 异常：' + (e instanceof Error ? e.message : String(e)),
        }
      }
    }
    // DSH 0.4.0-rc.2：检查 snapshot().providers 就绪阶段（ready / standby / waking 方可直接录音转写）
    if (typeof svc.snapshot === 'function') {
      try {
        const snap = svc.snapshot()
        const providers = Array.isArray(snap?.providers) ? snap.providers : []
        if (providers.length > 0) {
          const anyRecordable = providers.some((p) => {
            const phase = typeof p?.preparation?.phase === 'string' ? p.preparation.phase.trim() : ''
            return phase === '' || HOST_STT_RECORDABLE_PHASES.has(phase)
          })
          if (!anyRecordable) {
            const phases = providers
              .map((p) => `${String(p?.id ?? 'unknown')}:${String(p?.preparation?.phase ?? 'unknown')}`)
              .join(', ')
            return { available: false, reason: `宿主语音识别引擎尚未就绪（${phases}）` }
          }
        }
      } catch { /* snapshot 异常时不阻断旧版可用判定 */ }
    }
    return { available: true, reason: 'ok' }
  }

  return {
    isAvailable: () => probe().available,
    diagnose: () => probe().reason,
    transcribe: async (input) => {
      const svc = resolveService()
      if (svc == null || typeof svc.resolve !== 'function' || typeof svc.transcribe !== 'function') {
        return { ok: false, unavailable: true, message: '当前宿主未提供 speechToText 服务' }
      }
      const checked = inspectCanonicalMono16kWav(input.audio)
      if (!checked.ok) {
        return { ok: false, message: checked.reason }
      }
      const timeoutMs = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
        ? Math.round(input.timeoutMs)
        : DEFAULT_ASR_TIMEOUT_MS
      const ac = new AbortController()
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; ac.abort() }, timeoutMs)
      const onOuterAbort = (): void => { ac.abort() }
      if (input.signal != null) {
        if (input.signal.aborted) ac.abort()
        else input.signal.addEventListener('abort', onOuterAbort, { once: true })
      }
      try {
        const negotiated = negotiateHostSpeechLanguage(svc, input.language || 'zh-CN')
        let spec: unknown
        try {
          spec = svc.resolve(
            negotiated.passLanguage && negotiated.language != null
              ? { audio: checked.wav, language: negotiated.language }
              : { audio: checked.wav },
          )
        } catch (firstErr) {
          const firstFormatted = formatHostConvertError(firstErr)
          if (negotiated.passLanguage && HOST_STT_LANGUAGE_UNSUPPORTED_RE.test(firstFormatted.summary)) {
            try {
              spec = svc.resolve({ audio: checked.wav })
            } catch (retryErr) {
              const formatted = formatHostConvertError(retryErr)
              const msg = formatted.summary || '当前宿主暂无可用语音识别引擎'
              log('hostSpeechToText resolve 不可用', { error: msg })
              return { ok: false, unavailable: true, message: msg }
            }
          } else {
            const msg = firstFormatted.summary || '当前宿主暂无可用语音识别引擎'
            log('hostSpeechToText resolve 不可用', { error: msg })
            return { ok: false, unavailable: true, message: msg }
          }
        }
        const raw = await svc.transcribe(spec, ac.signal)
        if (timedOut) {
          return { ok: false, message: '系统语音识别超时，请缩短录音或重试' }
        }
        const text = typeof raw?.text === 'string' ? raw.text.trim() : ''
        const durationMs = typeof raw?.audioSeconds === 'number' && Number.isFinite(raw.audioSeconds) && raw.audioSeconds > 0
          ? Math.round(raw.audioSeconds * 1000)
          : checked.durationMs
        const language = typeof raw?.language === 'string' && raw.language.trim() !== ''
          ? raw.language.trim()
          : 'zh-CN'
        return { ok: true, text, durationMs, language }
      } catch (e) {
        if (timedOut) {
          log('hostSpeechToText 超时', { timeoutMs })
          return { ok: false, message: '系统语音识别超时，请缩短录音或重试' }
        }
        if (input.signal?.aborted) {
          return { ok: false, message: '已取消系统语音识别' }
        }
        const code = errorCodeOf(e)
        const formatted = formatHostConvertError(e)
        const msg = formatted.summary || '系统语音识别失败'
        if (code === 'unavailable' || HOST_STT_UNAVAILABLE_RE.test(msg)) {
          log('hostSpeechToText 不可用', { error: msg })
          return { ok: false, unavailable: true, message: msg }
        }
        log('hostSpeechToText 失败', { error: msg })
        return { ok: false, message: msg }
      } finally {
        clearTimeout(timer)
        if (input.signal != null) input.signal.removeEventListener('abort', onOuterAbort)
      }
    },
  }
}

/**
 * DSH 0.4.0-rc.2 `ctx.deepseekAuth` 零密钥 ASR 鉴权桥接：
 * 按 `account` → `api-key` 顺序向宿主请求 `/v1/tools/asr` 授权头，免手动复制 API Key。
 */
export function createHostDeepSeekAuthAsr(
  resolveSvc: (name: string) => unknown,
  log: (msg: string, data?: Record<string, unknown>) => void,
): HostDeepSeekAuthAsrBridge {
  type AuthCandidateLike = {
    unresolved?: unknown
    configured?: () => Promise<boolean>
    resolve?: (signal?: AbortSignal) => Promise<HostDeepSeekAuthAsrAuthorization | undefined>
  }
  type DeepSeekAuthSvcLike = {
    candidates?: (req: {
      consumer: string
      accepts: readonly ('account' | 'api-key')[]
      billing?: 'account' | 'api-key' | 'auto'
      destination: { path: string }
    }) => readonly AuthCandidateLike[]
  }

  const getCandidates = (): readonly AuthCandidateLike[] => {
    let svc: DeepSeekAuthSvcLike | undefined
    try {
      const raw = resolveSvc('deepseekAuth')
      if (raw != null && typeof raw === 'object') svc = raw as DeepSeekAuthSvcLike
    } catch { return [] }
    if (svc == null || typeof svc.candidates !== 'function') return []
    const out: AuthCandidateLike[] = []
    for (const billing of ['account', 'api-key'] as const) {
      try {
        const list = svc.candidates({
          consumer: name,
          accepts: ['account', 'api-key'],
          billing,
          destination: { path: '/v1/tools/asr' },
        })
        if (Array.isArray(list)) out.push(...list)
      } catch { /* 单个 billing 类型失败继续尝试下一个 */ }
    }
    return out
  }

  return {
    isConfigured: async (): Promise<boolean> => {
      for (const cand of getCandidates()) {
        if (cand == null || 'unresolved' in cand && cand.unresolved !== undefined) continue
        if (typeof cand.configured !== 'function') continue
        try {
          if (await cand.configured()) return true
        } catch { /* 跳过不可用候选 */ }
      }
      return false
    },
    resolve: async (signal?: AbortSignal): Promise<HostDeepSeekAuthAsrAuthorization | null> => {
      for (const cand of getCandidates()) {
        if (cand == null || ('unresolved' in cand && cand.unresolved !== undefined)) continue
        if (typeof cand.resolve !== 'function') continue
        try {
          const auth = await cand.resolve(signal)
          if (auth != null && typeof auth.endpoint === 'string' && auth.endpoint.trim() !== '' && auth.headers != null) {
            return auth
          }
        } catch (e) {
          log('hostDeepSeekAuthAsr candidate resolve skipped', { error: formatHostConvertError(e).summary })
        }
      }
      return null
    },
  }
}

/** DSH 0.4.0-rc.2 `ctx.sessionSearch` 跨会话冷盘预筛桥接（仅在索引完整且未截断时返回命中集合） */
export function createHostSessionSearch(
  resolveSvc: (name: string) => unknown,
): {
  filterMatchingSessionIds: (
    query: string,
    sessionIds: readonly string[],
    timeoutMs?: number,
  ) => Promise<Set<string> | null>
} {
  return {
    filterMatchingSessionIds: async (query, sessionIds, timeoutMs = 1500) => {
      const cleanQ = String(query ?? '').trim()
      if (cleanQ === '' || sessionIds.length === 0) return null
      let svc: {
        capabilities?: () => { enabled?: unknown; indexedFields?: unknown; maxLimit?: unknown }
        search?: (
          q: { query: string; includeSessionIds: readonly string[]; fields: readonly string[]; limit: number },
          opts?: { signal?: AbortSignal },
        ) => Promise<{ items?: ReadonlyArray<{ sessionId?: unknown }>; hasMore?: unknown; complete?: unknown }>
      } | undefined
      try {
        const raw = resolveSvc('sessionSearch')
        if (raw != null && typeof raw === 'object') svc = raw as typeof svc
      } catch { return null }
      if (svc == null || typeof svc.capabilities !== 'function' || typeof svc.search !== 'function') return null
      try {
        const cap = svc.capabilities()
        if (cap?.enabled !== true) return null
        const fields = Array.isArray(cap.indexedFields) ? cap.indexedFields : []
        if (!fields.includes('prompt') || !fields.includes('response')) return null
        const maxLimit = typeof cap.maxLimit === 'number' && Number.isFinite(cap.maxLimit) ? cap.maxLimit : 0
        if (maxLimit > 0 && sessionIds.length > maxLimit) return null

        const ac = new AbortController()
        const timer = setTimeout(() => ac.abort(), Math.max(200, Math.floor(timeoutMs)))
        timer.unref?.()
        try {
          const res = await svc.search(
            {
              query: cleanQ,
              includeSessionIds: sessionIds,
              fields: ['title', 'prompt', 'response'],
              limit: sessionIds.length,
            },
            { signal: ac.signal },
          )
          if (res?.complete !== true || res?.hasMore === true || !Array.isArray(res.items)) {
            return null
          }
          const matched = new Set<string>()
          for (const item of res.items) {
            if (typeof item?.sessionId === 'string' && item.sessionId.trim() !== '') {
              matched.add(item.sessionId.trim())
            }
          }
          return matched
        } finally {
          clearTimeout(timer)
        }
      } catch {
        return null
      }
    },
  }
}

const DRAFT_LINT_WRITE_TOOLS = new Set(['write', 'write_file', 'edit', 'edit_file', 'apply_patch'])

export interface PostExecuteDecisionLike {
  kind: 'accept' | 'block'
  additionalContexts?: unknown[]
  [key: string]: unknown
}

/**
 * Prompt 189：构造 `tools/post-execute` 写后即时自检瀑布钩子。
 * 仅对本插件在飞的非只读写手子代理、成功写入本节主/附属 `.md` 时同步执行 `lintWrittenDraft`；
 * 命中确定性质量问题且未超过单会话 2 次提示上限时，通过 `PostToolDecision.additionalContexts`
 * 注入 `[工作台写后自检提示]`，引导模型在当前会话原地修好。
 */
export function createDraftPostExecuteHandler(
  log?: (msg: string, data?: Record<string, unknown>) => void,
): (
  exec: unknown,
  result: unknown,
  next: () => Promise<PostExecuteDecisionLike>,
) => Promise<PostExecuteDecisionLike> {
  return async (exec, result, next) => {
    const decision = await next()
    try {
      if (decision != null && decision.kind !== 'accept') return decision
      const resObj = result != null && typeof result === 'object' ? (result as { isError?: unknown }) : null
      if (resObj?.isError === true) return decision
      const execObj = exec != null && typeof exec === 'object'
        ? (exec as { name?: unknown; arguments?: unknown; agent?: { id?: unknown } })
        : null
      if (execObj == null) return decision
      const toolName = String(execObj.name ?? '').trim().toLowerCase()
      if (!DRAFT_LINT_WRITE_TOOLS.has(toolName)) return decision
      const cid = String(execObj.agent?.id ?? '').trim()
      if (cid === '') return decision
      const scope = readScopeOf(cid)
      if (scope == null || scope.spec.readOnly === true) return decision

      const rawArgs = execObj.arguments != null && typeof execObj.arguments === 'object' && !Array.isArray(execObj.arguments)
        ? execObj.arguments as Record<string, unknown>
        : null
      if (rawArgs == null) return decision
      const rawTargets = extractWriteToolPaths(toolName, rawArgs)
      if (rawTargets.length === 0) return decision

      const seenTargets = new Set<string>()
      const issues: ReturnType<typeof lintWrittenDraft> = []
      const seenIssueKeys = new Set<string>()
      for (const rawTarget of rawTargets) {
        const absTarget = isAbsolute(rawTarget) ? rawTarget : resolvePath(scope.project, rawTarget)
        const targetKey = absTarget.replace(/\\/g, '/').toLowerCase()
        if (seenTargets.has(targetKey)) continue
        seenTargets.add(targetKey)
        if (!isScopeTargetMdPath(scope, absTarget)) continue
        if (!existsSync(absTarget)) continue
        const md = readFileSync(absTarget, 'utf8')
        for (const item of lintWrittenDraft(md)) {
          const ik = `${item.code}\n${item.message}`
          if (seenIssueKeys.has(ik)) continue
          seenIssueKeys.add(ik)
          issues.push(item)
        }
      }
      if (issues.length === 0) return decision
      if (!tryConsumeDraftLintHint(cid)) return decision

      const feedback = formatDraftLintFeedback(issues)
      log?.('draft post-execute lint hint injected', {
        childId: cid,
        unitId: scope.unitId,
        codes: issues.map((i) => i.code),
      })
      const base: PostExecuteDecisionLike = decision ?? { kind: 'accept' }
      const prevCtxs = Array.isArray(base.additionalContexts) ? base.additionalContexts : []
      return {
        ...base,
        additionalContexts: [...prevCtxs, buildDshUserMessage(feedback, 'plugin')],
      }
    } catch {
      return decision
    }
  }
}

export interface PromptAssemblyLike {
  sections: Array<{ name: string; text: string; order?: number; interpolate?: boolean }>
  contexts: Array<{ name: string; text: string; interpolate?: boolean }>
  tools?: unknown[]
  variables: Record<string, string | undefined>
  [key: string]: unknown
}

/**
 * Prompt 190：构造 `system-prompt/assemble` 瀑布钩子。
 * 仅通过 `context.scope` 精准命中已登记在 `sharedPrefixByChild` 中的在飞写手子代理，
 * 在 `assembly.sections` 固定位置注入字节级稳定的项目公共底座前置段；绝不污染宿主普通聊天、
 * 其他插件或未依赖公共底座的节点。
 */
export function createSharedPrefixAssembleHandler(
  log?: (msg: string, data?: Record<string, unknown>) => void,
): (
  assembly: PromptAssemblyLike,
  context: unknown,
  next: () => Promise<PromptAssemblyLike>,
) => Promise<PromptAssemblyLike> {
  return async (_assembly, context, next) => {
    const assembled = await next()
    try {
      const cid = extractScopeChildId(context)
      if (cid === '') return assembled
      const binding = getSharedPrefixForChild(cid)
      if (binding == null || binding.text === '') return assembled
      const sections = Array.isArray(assembled.sections) ? assembled.sections : []
      const sanitizedPrefix = sanitizePromptTemplateBraces(binding.text)
      if (sections.some((s) => s?.name === SCOPED_CLEAN_PROMPT_SECTION_NAME && typeof s.text === 'string' && s.text.includes(sanitizedPrefix))) {
        return assembled
      }
      const existingIdx = sections.findIndex((s) => s?.name === SHARED_PREFIX_SECTION_NAME)
      if (existingIdx >= 0 && sections[existingIdx]?.text === binding.text) {
        return assembled
      }
      const nextSection = { name: SHARED_PREFIX_SECTION_NAME, order: 9500, interpolate: false, text: binding.text }
      const nextSections = existingIdx >= 0
        ? sections.map((s, idx) => (idx === existingIdx ? nextSection : s))
        : [...sections, nextSection]
      log?.('shared prefix injected into system prompt', {
        childId: cid,
        prefixHash: binding.prefixHash,
        nodes: binding.includedNodeIds.size,
        chars: binding.text.length,
      })
      return {
        ...assembled,
        sections: nextSections,
      }
    } catch {
      return assembled
    }
  }
}

export function apply(ctx: HostCtx, raw: Partial<Config> = {}): () => void {
  const cfg: Config = { ...DEFAULTS, ...raw, slots: { ...DEFAULTS.slots, ...(raw.slots ?? {}) } }
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const stateDir = cfg.stateDir !== '' ? cfg.stateDir : join(dshHome, 'dsh-plugin-solution')
  /**
   * 仓库根：`lib/index.js` 与 `src/index.ts` 都只比仓库根低一级。
   * 用途只有一个——让 `scenarioRoots` 之类的路径配置可以写相对路径（`scenarios`），
   * clone 下来不改配置就能跑；写绝对路径仍然照旧。
   */
  const repoRoot = resolvePath(dirname(fileURLToPath(import.meta.url)), '..')
  /**
   * 路径配置统一收口：`~` 展开成主目录、相对路径按仓库根解析、空串原样返回（调用方走默认）。
   * 为什么收口在 apply 而不是各路由：路由只认绝对路径，配置里的写法差异必须在这里消掉。
   */
  const expandPath = (v: string): string => {
    const p = v.trim()
    if (p === '') return ''
    if (p === '~') return homedir()
    if (p.startsWith('~/') || p.startsWith('~\\')) return join(homedir(), p.slice(2))
    return isAbsolute(p) ? p : resolvePath(repoRoot, p)
  }
  const scenarioRoots = cfg.scenarioRoots.map(expandPath).filter((p) => p !== '')
  /**
   * 数据根（v0.61.0）：场景/节点库/模板/封面库/格式库/默认项目目录统一住在 dataRoot。
   * 默认 `~/DSH/方案工作台`；配置了就以配置为准。启动时自动维护 `<dataRoot>/data.manifest.json`。
   */
  const dataRoot = cfg.dataRoot !== '' ? expandPath(cfg.dataRoot) : join(homedir(), 'DSH', '方案工作台')
  /** 启动时自动维护 `<dataRoot>/data.manifest.json`（记录 schemaVersion、updatedAt 与一次性迁移标记 migrations） */
  try {
    mkdirSync(dataRoot, { recursive: true })
    const manifestFile = join(dataRoot, 'data.manifest.json')
    let existingVersion = 0
    let existingObj: Record<string, unknown> = {}
    if (existsSync(manifestFile)) {
      try {
        const parsed = JSON.parse(readFileSync(manifestFile, 'utf8')) as unknown
        if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existingObj = parsed as Record<string, unknown>
          existingVersion = typeof existingObj.schemaVersion === 'number' ? existingObj.schemaVersion : 0
        }
      } catch { existingVersion = 0 }
    }
    if (existingVersion !== 1 || !existsSync(manifestFile)) {
      writeFileSync(
        manifestFile,
        JSON.stringify({ ...existingObj, schemaVersion: 1, updatedAt: new Date().toISOString() }, null, 2) + '\n',
        'utf8',
      )
    }
  } catch { /* 数据根不可写时不阻断装配 */ }
  /** 数据根下的 shared/：存在就用，不存在返回空串（调用方退回插件自带兜底） */
  const dataShared = join(dataRoot, 'shared')
  const sharedRoot = existsSync(dataShared) ? dataShared : ''
  /** 没显式配场景根时，默认扫 `<dataRoot>/scenarios` */
  const effectiveScenarioRoots = scenarioRoots.length > 0 ? scenarioRoots : [join(dataRoot, 'scenarios')]
  const dialogsRoot = cfg.dialogsRoot !== '' ? expandPath(cfg.dialogsRoot) : ''
  /**
   * 默认项目目录（v0.61.0）：默认 `<dataRoot>/projects`，支持 `projectRoot` 显式覆盖与外部挂接。
   */
  const projectRoot = cfg.projectRoot !== '' ? expandPath(cfg.projectRoot) : join(dataRoot, 'projects')
  try { mkdirSync(projectRoot, { recursive: true }) } catch { /* 建失败不阻断装配 */ }
  /**
   * Prompt 399：默认会话工作目录收口至 `projectRoot`（不再向宿主自动创建假「方案工作台」工作区）；
   * 若配置里显式给了 `sessionCwd` 则尊重外部覆盖。
   */
  const anchorCwd = cfg.sessionCwd !== '' ? expandPath(cfg.sessionCwd) : projectRoot

  const log = (msg: string, data?: Record<string, unknown>): void => {
    try { ctx.logger?.info?.('[dsh-plugin-solution] ' + msg + (data == null ? '' : ' ' + JSON.stringify(data))) } catch { /* ignore */ }
  }

  // 启动一次性幂等迁移：自动剥离存量节点库主产物 ID 前缀；单测未显式指定 dataRoot 时跳过默认真实数据目录
  const runningUnderNodeTest = process.env.NODE_TEST_CONTEXT != null || process.execArgv.includes('--test')
  if (!runningUnderNodeTest || cfg.dataRoot !== '') {
    void migrateDataRootLibraryOutputPrefixes({
      dataRoot,
      scenarioRoots: effectiveScenarioRoots,
      lockFn: (dir, fn) => withLock(dir, fn),
      log,
    }).then((res) => {
      if (!res.alreadyDone && res.migratedTotal > 0) {
        log('migrated legacy library output prefixes', {
          libraries: res.librariesProcessed,
          migrated: res.migratedTotal,
        })
      }
    }).catch((e: unknown) => {
      log('legacy library output prefix migration skipped', {
        error: e instanceof Error ? e.message : String(e),
      })
    })
  }

  try { mkdirSync(stateDir, { recursive: true }) } catch { /* 建目录失败不阻断装配 */ }
  cleanupLegacySharedAnchorState(stateDir)
  const initialIsolationPolicy = loadHostIsolationPolicyFromDisk(stateDir, cfg.hostIsolation)

  const tryGetSvc = (target: unknown, name: string): unknown => {
    if (target == null || typeof target !== 'object') return undefined
    const rec = target as { get?: (n: string, strict?: boolean) => unknown; [k: string]: unknown }
    if (typeof rec.get === 'function') {
      try { const v = rec.get(name); if (v != null) return v } catch { /* 继续 */ }
      try { const v = rec.get(name, false); if (v != null) return v } catch { /* 继续 */ }
    }
    try { const v = rec[name]; if (v != null) return v } catch { /* 退回 */ }
    return undefined
  }

  let injectedSpeechToText: unknown
  let injectedAgents: unknown
  let injectedAgentPresets: unknown
  let injectedSessionData: unknown
  let injectedDeepSeekAuth: unknown
  let injectedOfficeKit: unknown
  let injectedSessionSearch: unknown
  let injectedAuxiliaryModel: unknown
  try {
    ctx.inject(['speechToText'], (sttSub) => {
      const found = tryGetSvc(sttSub, 'speechToText')
      injectedSpeechToText = found
      log('speechToText service injected', { available: found != null })
      return () => {
        if (injectedSpeechToText === found) injectedSpeechToText = undefined
      }
    })
  } catch { /* 旧宿主未提供 speechToText 注入时静默降级 */ }
  try {
    ctx.inject(['agentPresets'], (apSub) => {
      const found = tryGetSvc(apSub, 'agentPresets')
      injectedAgentPresets = found
      log('agentPresets service injected', { available: found != null })
      return () => {
        if (injectedAgentPresets === found) injectedAgentPresets = undefined
      }
    })
  } catch { /* 旧宿主未提供 agentPresets 注入时静默降级 */ }
  try {
    ctx.inject(['sessionData'], (sdSub) => {
      const found = tryGetSvc(sdSub, 'sessionData')
      injectedSessionData = found
      return () => {
        if (injectedSessionData === found) injectedSessionData = undefined
      }
    })
  } catch { /* 旧宿主未提供 sessionData 注入时静默降级 */ }
  try {
    ctx.inject(['deepseekAuth'], (daSub) => {
      const found = tryGetSvc(daSub, 'deepseekAuth')
      injectedDeepSeekAuth = found
      return () => {
        if (injectedDeepSeekAuth === found) injectedDeepSeekAuth = undefined
      }
    })
  } catch { /* 旧宿主未提供 deepseekAuth 注入时静默降级 */ }
  try {
    ctx.inject(['officeKit'], (okSub) => {
      const found = tryGetSvc(okSub, 'officeKit')
      injectedOfficeKit = found
      return () => {
        if (injectedOfficeKit === found) injectedOfficeKit = undefined
      }
    })
  } catch { /* 旧宿主未提供 officeKit 注入时静默降级 */ }
  try {
    ctx.inject(['sessionSearch'], (ssSub) => {
      const found = tryGetSvc(ssSub, 'sessionSearch')
      injectedSessionSearch = found
      return () => {
        if (injectedSessionSearch === found) injectedSessionSearch = undefined
      }
    })
  } catch { /* 旧宿主未提供 sessionSearch 注入时静默降级 */ }
  try {
    ctx.inject(['auxiliaryModel'], (amSub) => {
      const found = tryGetSvc(amSub, 'auxiliaryModel')
      injectedAuxiliaryModel = found
      return () => {
        if (injectedAuxiliaryModel === found) injectedAuxiliaryModel = undefined
      }
    })
  } catch { /* 旧宿主未提供 auxiliaryModel 注入时静默降级 */ }

  const resolve = (name: string): unknown => {
    if (name === 'speechToText' && injectedSpeechToText != null) return injectedSpeechToText
    if (name === 'agents' && injectedAgents != null) return injectedAgents
    if (name === 'agentPresets' && injectedAgentPresets != null) return injectedAgentPresets
    if (name === 'sessionData' && injectedSessionData != null) return injectedSessionData
    if (name === 'deepseekAuth' && injectedDeepSeekAuth != null) return injectedDeepSeekAuth
    if (name === 'officeKit' && injectedOfficeKit != null) return injectedOfficeKit
    if (name === 'sessionSearch' && injectedSessionSearch != null) return injectedSessionSearch
    if (name === 'auxiliaryModel' && injectedAuxiliaryModel != null) return injectedAuxiliaryModel
    const direct = tryGetSvc(ctx, name)
    if (direct != null) return direct
    const root = (ctx as unknown as { root?: unknown }).root
    if (root != null && root !== ctx) {
      const fromRoot = tryGetSvc(root, name)
      if (fromRoot != null) return fromRoot
    }
    return undefined
  }

  /**
   * 子代理取材范围闸门（2026-11-22）+ Prompt 188 / Prompt 196 / Prompt 197 / Prompt 404：
   *  - driver 派工时登记 childId → 允许的路径，在 read / glob / grep / write / edit / pwsh 及跨项目聊天工具上拦截；
   *  - 默认仅在工作台 IM 助手 `setup(agentCtx)` 局部注册 22 个 `solution_*` 工具，宿主普通聊天与写手/审稿天生 0 个；
   *  - 支持通过「插件配置 → 仅在工作台内提供工作台工具」开关热切换全局注册/注销。
   */
  let cloudDaemonRef: ReturnType<typeof createCloudSyncDaemon> | null = null
  let driverDepsRef: DriverDeps | null = null
  let hostConvertPdfRef: ReturnType<typeof createHostConvertPdf> | undefined
  const solutionHostToolsDeps: HostToolsDeps = {
    stateDir,
    dataRoot,
    sharedRoot,
    dialogsRoot,
    projectRoot,
    scenarioRoots: effectiveScenarioRoots,
    workspaces: workspaceBridge(resolve),
    get spawn() {
      return spawnCommand
    },
    get hostConvertPdf() {
      return hostConvertPdfRef
    },
    get driver() {
      return driverDepsRef ?? undefined
    },
    usage: {
      read: async (sessionId: string) => {
        const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
        const events = readSessionLog(dshHome, sessionId)
        if (events.length === 0) return null
        return foldEvents(events, Date.now())
      },
    },
    cloudDaemon: {
      notifyLocalProjectWrite: (projectDir: string) => {
        cloudDaemonRef?.notifyLocalProjectWrite(projectDir)
      },
      notifyLocalAssetsWrite: () => {
        cloudDaemonRef?.notifyLocalAssetsWrite()
      },
      onProjectRenamedLocally: (oldDir: string, oldName: string, newDir: string, newName: string) => {
        cloudDaemonRef?.onProjectRenamedLocally(oldDir, oldName, newDir, newName)
      },
    },
    resolveScenario: (board: Board): Scenario | null => resolveBoardScenario(board, effectiveScenarioRoots),
    log,
  }
  initConfirmStore(solutionHostToolsDeps)

  let globalToolsRef: HostToolsRegistryLike | null = null
  let offGlobalSolutionTools: (() => void) | null = null
  const disposeGlobalSolutionTools = (): void => {
    if (offGlobalSolutionTools != null) {
      const off = offGlobalSolutionTools
      offGlobalSolutionTools = null
      try { off() } catch { /* 卸载幂等 */ }
    }
    setGlobalSolutionToolsRegistered(false)
  }
  const syncGlobalSolutionTools = (hideInHostChat: boolean): void => {
    if (hideInHostChat) {
      disposeGlobalSolutionTools()
      return
    }
    if (offGlobalSolutionTools != null) {
      setGlobalSolutionToolsRegistered(true)
      return
    }
    const targetTools = globalToolsRef ?? (resolve('tools') as HostToolsRegistryLike | undefined)
    if (targetTools == null || typeof targetTools.register !== 'function') {
      setGlobalSolutionToolsRegistered(false)
      return
    }
    offGlobalSolutionTools = registerSolutionHostTools(targetTools, solutionHostToolsDeps)
    setGlobalSolutionToolsRegistered(true)
  }
  const offPolicyChange = onHostIsolationPolicyChange((nextPolicy) => {
    syncGlobalSolutionTools(nextPolicy.hideSolutionToolsInHostChat)
  })

  try {
    ctx.inject(['tools'], (tsub) => {
      const tools = (tsub as unknown as {
        tools?: HostToolsRegistryLike & { guard?: (fn: (exec: unknown) => string | undefined) => () => void }
      }).tools
      globalToolsRef = tools ?? null
      const disposers: Array<() => void> = []

      if (tools?.guard == null) {
        log('tools 服务没有 guard()：取材范围闸门未注册（读限制不生效）')
      } else {
        const offGuard = tools.guard((exec) => {
          const e = exec as { name?: unknown; arguments?: unknown; agent?: { id?: unknown; cwd?: unknown }; cwd?: unknown }
          const cid = String(e.agent?.id ?? '')
          const toolName = String(e.name ?? '')
          if (toolName.trim() !== '') {
            recordObservedHostTools([{ name: toolName }])
          }
          const isoReason = hostIsolationToolDenialOf({ sessionId: cid, agent: e.agent, toolName, args: e.arguments })
          if (isoReason != null) {
            log('host-isolation guard blocked', { sessionId: cid, tool: toolName, reason: isoReason })
            if (readScopeOf(cid) != null && cid !== '') {
              try { recordReadscopeDenial(cid, toolName, isoReason, e.arguments) } catch { /* 静默降级 */ }
            }
            return isoReason
          }
          const scope = readScopeOf(cid)
          if (scope != null) {
            const reason = denialOf(scope, { name: toolName, args: e.arguments })
            if (reason != null && cid !== '') {
              try { recordReadscopeDenial(cid, toolName, reason, e.arguments) } catch { /* 静默降级 */ }
            }
            return reason
          }
          const imGuard = imChatGuardOf(cid)
          if (imGuard != null) {
            const rawCwd = typeof e.cwd === 'string' && e.cwd.trim() !== ''
              ? e.cwd.trim()
              : (typeof e.agent?.cwd === 'string' ? e.agent.cwd.trim() : '')
            const reason = imChatGuardDenialOf(imGuard, {
              name: toolName,
              args: e.arguments,
              ...(rawCwd !== '' ? { cwd: rawCwd } : {}),
            })
            if (reason != null) {
              log('im-chat-guard blocked', { sessionId: cid, tool: toolName, reason })
            }
            return reason
          }
          return undefined
        })
        if (typeof offGuard === 'function') disposers.push(offGuard)
        log('read-scope guard registered（read/glob/grep 按派工范围放行）')
      }

      syncGlobalSolutionTools(getHostIsolationPolicy().hideSolutionToolsInHostChat)

      return () => {
        disposeGlobalSolutionTools()
        if (globalToolsRef === tools) globalToolsRef = null
        for (let i = disposers.length - 1; i >= 0; i -= 1) {
          try { disposers[i]() } catch { /* 卸载幂等 */ }
        }
      }
    })
  } catch (e) {
    log('tools 注入注册失败', { error: e instanceof Error ? e.message : String(e) })
  }
  syncGlobalSolutionTools(initialIsolationPolicy.hideSolutionToolsInHostChat)

  /**
   * Prompt 174：按能力探测优雅订阅宿主 `tools/result` 与 `session/event` 事件，
   * 实时驱动内存态进度追踪与 `[工作台/沙箱]` 熔断哨兵；旧宿主未暴露时静默降级。
   */
  const imEventOffs: Array<() => void> = []
  const mountedSessionEventBuses = new WeakSet<object>()
  const mountSessionEventBus = (targetBus: unknown): (() => void) | null => {
    if (targetBus == null || typeof targetBus !== 'object') return null
    if (mountedSessionEventBuses.has(targetBus)) return null
    const subBus = targetBus as {
      on?: (event: string, listener: (...args: unknown[]) => void) => (() => void) | void
    }
    if (typeof subBus.on !== 'function') return null
    mountedSessionEventBuses.add(targetBus)
    const off = subBus.on('session/event', (...args: unknown[]) => {
      try { recordHostSessionEvent(args[0], args[1]) } catch { /* 静默降级 */ }
    })
    let released = false
    return () => {
      if (released) return
      released = true
      mountedSessionEventBuses.delete(targetBus)
      if (typeof off === 'function') {
        try { off() } catch { /* 卸载幂等 */ }
      }
    }
  }
  try {
    const bus = ctx as unknown as {
      on?: (event: string, listener: (...args: unknown[]) => void) => (() => void) | void
    }
    if (typeof bus.on === 'function') {
      const offToolResult = bus.on('tools/result', (...args: unknown[]) => {
        try { recordHostToolResult(args[0], args[1]) } catch { /* 静默降级 */ }
      })
      if (typeof offToolResult === 'function') imEventOffs.push(offToolResult)
      const offSessionEvent = mountSessionEventBus(ctx)
      if (offSessionEvent != null) imEventOffs.push(offSessionEvent)
      // Prompt 189：订阅 tools/post-execute 瀑布钩子，写手落盘后零 Token 即时自检引导原地自修
      const offPostExec = bus.on('tools/post-execute', createDraftPostExecuteHandler(log) as (...args: unknown[]) => unknown)
      if (typeof offPostExec === 'function') imEventOffs.push(offPostExec)
    }
  } catch {
    /* 旧宿主未暴露事件总线时静默降级，不影响既有功能 */
  }
  try {
    ctx.inject(['sessions'], (sessSub) => {
      const offSub = mountSessionEventBus(sessSub)
      if (offSub == null) return
      imEventOffs.push(offSub)
      return offSub
    })
  } catch { /* 旧宿主未暴露 sessions 服务时静默降级 */ }

  // DSH 0.4.0-rc.2：订阅 `workspace/session-stop`（携带 `{ sessionIds }`），归档或永久删除时及时释放插件侧活体代理句柄
  const mountedSessionStopBuses = new WeakSet<object>()
  const handleWorkspaceSessionStop = async (req: unknown): Promise<void> => {
    try {
      if (req == null || typeof req !== 'object') return
      const rec = req as { sessionIds?: unknown; sessionId?: unknown }
      const ids: string[] = []
      if (Array.isArray(rec.sessionIds)) {
        for (const x of rec.sessionIds) {
          if (typeof x === 'string' && x.trim() !== '') ids.push(x.trim())
        }
      } else if (typeof rec.sessionId === 'string' && rec.sessionId.trim() !== '') {
        ids.push(rec.sessionId.trim())
      }
      if (ids.length === 0) return
      const released = await disposeLiveSessions(ids)
      if (released > 0) {
        log('workspace/session-stop released live handles', { count: released, sessionIds: ids })
      }
    } catch { /* 静默降级，不阻断宿主删除/归档流程 */ }
  }
  const mountSessionStopBus = (targetBus: unknown): (() => void) | null => {
    if (targetBus == null || typeof targetBus !== 'object') return null
    if (mountedSessionStopBuses.has(targetBus)) return null
    const subBus = targetBus as {
      on?: (event: string, listener: (...args: unknown[]) => unknown) => (() => void) | void
    }
    if (typeof subBus.on !== 'function') return null
    mountedSessionStopBuses.add(targetBus)
    const off = subBus.on('workspace/session-stop', handleWorkspaceSessionStop)
    let released = false
    return () => {
      if (released) return
      released = true
      mountedSessionStopBuses.delete(targetBus)
      if (typeof off === 'function') {
        try { off() } catch { /* 卸载幂等 */ }
      }
    }
  }
  let injectedSessionStopMounted = false
  let fallbackSessionStopOff: (() => void) | null = null
  const disposeFallbackSessionStop = (): void => {
    if (fallbackSessionStopOff == null) return
    const fn = fallbackSessionStopOff
    fallbackSessionStopOff = null
    fn()
  }
  try {
    ctx.inject(['workspaceRegistry'], (wsSub) => {
      disposeFallbackSessionStop()
      const offSub = mountSessionStopBus(wsSub)
      if (offSub == null) return
      injectedSessionStopMounted = true
      const cleanup = (): void => {
        injectedSessionStopMounted = false
        offSub()
      }
      imEventOffs.push(cleanup)
      return cleanup
    })
  } catch { /* 注入异常时走下方 ctx.on 兜底 */ }
  if (!injectedSessionStopMounted) {
    try {
      const offFallback = mountSessionStopBus(ctx)
      if (offFallback != null) {
        fallbackSessionStopOff = offFallback
        imEventOffs.push(disposeFallbackSessionStop)
      }
    } catch { /* 旧宿主无 on 时静默降级 */ }
  }

  /**
   * Prompt 190 + Prompt 397 + Prompt 401：
   *  - 优先通过 `ctx.inject(['systemPrompt'], ...)` 与 `ctx.inject(['agents'], ...)` 在对应服务 Cordis 域内
   *    挂载 `system-prompt/assemble` 与 `agent/pre-step` 全局瀑布钩子，确保宿主普通聊天与外部会话稳定命中；
   *  - 若 `ctx.inject` 同步阶段未回调（旧宿主或极简单测替身），先在 `ctx.on` 挂载兜底，待服务注入完成后
   *    平滑移交且保证唯一挂载与卸载幂等。
   */
  const sharedPrefixAssemble = createSharedPrefixAssembleHandler(log)
  const hostIsolationAssemble = createHostIsolationAssembleHandler(log)
  const combinedSysPromptAssemble = (async (
    assembly: PromptAssemblyLike,
    context: unknown,
    next: () => Promise<PromptAssemblyLike>,
  ) => (
    await hostIsolationAssemble(assembly, context, () => sharedPrefixAssemble(assembly, context, next))
  )) as (...args: unknown[]) => unknown

  const mountedSysPromptBuses = new WeakSet<object>()
  let sysPromptActiveCount = 0
  let sysPromptActiveFlag = false
  const bumpSysPromptActive = (delta: number): void => {
    sysPromptActiveCount = Math.max(0, sysPromptActiveCount + delta)
    if (sysPromptActiveCount > 0 && !sysPromptActiveFlag) {
      sysPromptActiveFlag = true
      setSharedPrefixHookActive(true)
    } else if (sysPromptActiveCount === 0 && sysPromptActiveFlag) {
      sysPromptActiveFlag = false
      setSharedPrefixHookActive(false)
    }
  }

  const mountSysPromptHook = (targetBus: unknown): (() => void) | null => {
    if (targetBus == null || typeof targetBus !== 'object') return null
    if (mountedSysPromptBuses.has(targetBus)) return null
    const bus = targetBus as {
      on?: (event: string, listener: (...args: unknown[]) => unknown) => (() => void) | void
    }
    if (typeof bus.on !== 'function') return null
    const off = bus.on('system-prompt/assemble', combinedSysPromptAssemble)
    mountedSysPromptBuses.add(targetBus)
    bumpSysPromptActive(1)
    let released = false
    return () => {
      if (released) return
      released = true
      mountedSysPromptBuses.delete(targetBus)
      bumpSysPromptActive(-1)
      if (typeof off === 'function') {
        try { off() } catch { /* 卸载幂等 */ }
      }
    }
  }

  let injectedSysPromptMounted = false
  let fallbackSysPromptOff: (() => void) | null = null
  const disposeFallbackSysPrompt = (): void => {
    if (fallbackSysPromptOff == null) return
    const fn = fallbackSysPromptOff
    fallbackSysPromptOff = null
    fn()
  }

  try {
    ctx.inject(['systemPrompt'], (spSub) => {
      disposeFallbackSysPrompt()
      const offSub = mountSysPromptHook(spSub)
      if (offSub == null) return
      injectedSysPromptMounted = true
      const cleanup = (): void => {
        injectedSysPromptMounted = false
        offSub()
      }
      imEventOffs.push(cleanup)
      return cleanup
    })
  } catch { /* 注入异常时走下方 ctx.on 兜底 */ }

  if (!injectedSysPromptMounted) {
    try {
      const offFallback = mountSysPromptHook(ctx)
      if (offFallback != null) {
        fallbackSysPromptOff = offFallback
        imEventOffs.push(disposeFallbackSysPrompt)
      }
    } catch { /* 旧宿主无 on 时静默降级 */ }
  }

  const hostIsolationPreStep = createHostIsolationPreStepHandler(log) as (...args: unknown[]) => unknown
  const mountedPreStepBuses = new WeakSet<object>()
  const mountPreStepHook = (targetBus: unknown): (() => void) | null => {
    if (targetBus == null || typeof targetBus !== 'object') return null
    if (mountedPreStepBuses.has(targetBus)) return null
    const bus = targetBus as {
      on?: (event: string, listener: (...args: unknown[]) => unknown) => (() => void) | void
    }
    if (typeof bus.on !== 'function') return null
    const offPreStep = bus.on('agent/pre-step', hostIsolationPreStep)
    // DSH 0.4.0-rc.2：订阅 agent/assistant-stream 恢复 V4 实时流式预览与 tok/s 测速
    const offStream = bus.on('agent/assistant-stream', (payload: unknown) => {
      try { recordHostAssistantStream(payload) } catch { /* 静默降级 */ }
    })
    mountedPreStepBuses.add(targetBus)
    let released = false
    return () => {
      if (released) return
      released = true
      mountedPreStepBuses.delete(targetBus)
      if (typeof offPreStep === 'function') {
        try { offPreStep() } catch { /* 卸载幂等 */ }
      }
      if (typeof offStream === 'function') {
        try { offStream() } catch { /* 卸载幂等 */ }
      }
    }
  }

  let injectedPreStepMounted = false
  let fallbackPreStepOff: (() => void) | null = null
  const disposeFallbackPreStep = (): void => {
    if (fallbackPreStepOff == null) return
    const fn = fallbackPreStepOff
    fallbackPreStepOff = null
    fn()
  }

  try {
    ctx.inject(['agents'], (agSub) => {
      const foundAgents = tryGetSvc(agSub, 'agents')
      if (foundAgents != null) injectedAgents = foundAgents
      disposeFallbackPreStep()
      const offSub = mountPreStepHook(agSub)
      if (offSub != null) injectedPreStepMounted = true
      const cleanup = (): void => {
        if (foundAgents != null && injectedAgents === foundAgents) injectedAgents = undefined
        if (offSub != null) {
          injectedPreStepMounted = false
          offSub()
        }
      }
      imEventOffs.push(cleanup)
      return cleanup
    })
  } catch { /* 注入异常时走下方 ctx.on 兜底 */ }

  if (!injectedPreStepMounted) {
    try {
      const offFallback = mountPreStepHook(ctx)
      if (offFallback != null) {
        fallbackPreStepOff = offFallback
        imEventOffs.push(disposeFallbackPreStep)
      }
    } catch { /* 旧宿主无 on 时静默降级 */ }
  }

  /**
   * 合稿用起子进程：走宿主 subprocess 服务，不碰 node:child_process
   * （沙箱下管道受限，且宿主服务承担 terminate/配额/落盘）。
   */
  const spawnCommand = async (command: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> => {
    type ReadChunk = {
      text: string
      truncated?: boolean
      dropped?: number
      droppedBytes?: number
      startOffset?: number
      totalBytes?: number
    }
    type Handle = {
      done: Promise<{ exitCode: number | null }>
      collected: {
        stdout?: { readFrom(n: number): ReadChunk }
        stderr?: { readFrom(n: number): ReadChunk }
      }
    }
    const sp = resolve('subprocess') as { spawn(spec: unknown): Handle } | undefined
    if (sp == null) throw new Error('宿主未提供 subprocess 服务，无法合稿')
    const h = sp.spawn({
      argv: [command, ...args],
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 32 * 1024 * 1024 },
        stderr: { maxBytes: 2 * 1024 * 1024 },
      },
      graceMs: 5000,
    })
    const outcome = await h.done
    const outChunk = h.collected.stdout?.readFrom(0)
    const errChunk = h.collected.stderr?.readFrom(0)
    const isTruncated = (c: ReadChunk | undefined): boolean => (
      c != null && (
        c.truncated === true
        || (typeof c.dropped === 'number' && c.dropped > 0)
        || (typeof c.droppedBytes === 'number' && c.droppedBytes > 0)
        || (typeof c.startOffset === 'number' && c.startOffset > 0)
      )
    )
    if (isTruncated(outChunk) || isTruncated(errChunk)) {
      log('spawnCommand 子进程输出被截断', {
        command,
        args: args.slice(0, 4),
        stdoutTruncated: isTruncated(outChunk),
        stderrTruncated: isTruncated(errChunk),
        stdoutLen: outChunk?.text.length ?? 0,
        ...(outChunk?.dropped != null ? { stdoutDropped: outChunk.dropped } : {}),
        ...(outChunk?.droppedBytes != null ? { stdoutDroppedBytes: outChunk.droppedBytes } : {}),
        ...(outChunk?.startOffset != null ? { stdoutStartOffset: outChunk.startOffset } : {}),
      })
    }
    return {
      code: outcome.exitCode ?? -1,
      stdout: outChunk?.text ?? '',
      stderr: errChunk?.text ?? '',
    }
  }

  const cloudDaemon = createCloudSyncDaemon({
    stateDir,
    dataRoot,
    projectRoot,
    isProjectRunning: (dir) => isRunning(dir),
    isManualSyncBusy: () => false,
    onProjectPulled: (projectDir, projectName) => {
      try { rememberProject(stateDir, projectDir, projectName) } catch { /* ignore */ }
      invalidateStateSnapshot(projectDir)
    },
    log: (m) => log(m),
    autoStart: true,
  })
  cloudDaemonRef = cloudDaemon
  try {
    const lifecycle = ctx as unknown as { on?: (event: string, listener: () => void) => void }
    lifecycle.on?.('dispose', () => {
      try { cloudDaemon.stop() } catch { /* 卸载幂等 */ }
    })
  } catch { /* 极简测试 ctx 无 on 时由返回值清理 */ }

  ctx.inject(['webServer'], (sub) => {
    const ws = (sub as unknown as HostCtx).webServer
    if (ws == null) throw new Error('dsh-plugin-solution 需要 webServer 服务（web profile 才提供）')
    const resolveFromSub = (n: string): unknown => {
      if (n === 'speechToText' && injectedSpeechToText != null) return injectedSpeechToText
      if (n === 'agentPresets' && injectedAgentPresets != null) return injectedAgentPresets
      const fromSub = tryGetSvc(sub, n)
      if (fromSub != null) return fromSub
      return resolve(n)
    }
    const hostConvertPdf = createHostConvertPdf(resolveFromSub, log)
    hostConvertPdfRef = hostConvertPdf
    const hostSpeechToText = createHostSpeechToText(resolveFromSub, log)
    const hostDeepSeekAuthAsr = createHostDeepSeekAuthAsr(resolveFromSub, log)
    const hostSessionSearch = createHostSessionSearch(resolveFromSub)
    log('hostSpeechToText initial probe', {
      available: hostSpeechToText.isAvailable(),
      diag: hostSpeechToText.diagnose?.() ?? '',
    })
    const hostDriverDeps: DriverDeps = {
      resolve: (n) => {
        if (n === 'agentPresets' && injectedAgentPresets != null) return injectedAgentPresets
        const s = sub as unknown as { get?: (x: string) => unknown }
        if (typeof s.get === 'function') {
          try { const v = s.get(n); if (v != null) return v } catch { /* 继续 */ }
        }
        return resolve(n)
      },
      log,
      agentPreset: cfg.agentPreset,
      llmProvider: cfg.llmProvider,
      model: cfg.model,
      leaseMs: cfg.leaseMs,
      maxUnitMs: cfg.maxUnitMs,
      cardDir: cfg.cardDir,
      dataRoot,
      stateDir,
      scenarioRoots: effectiveScenarioRoots,
      sharedRoot,
      anchorCwd,
      snippetDir: cfg.snippetDir,
      spawn: spawnCommand,
      dialogsRoot,
      slots: cfg.slots,
      reviewEnabled: cfg.reviewEnabled,
      reviewerPreset: cfg.reviewerPreset,

      // 板子绑了场景就按逻辑引用（id → name）实时解析；解析失败退回内置文案
      resolveScenario: (board: Board): Scenario | null => {
        return resolveBoardScenario(board, effectiveScenarioRoots)
      },
      cloudDaemon: {
        notifyLocalProjectWrite: (projectDir: string) => {
          cloudDaemonRef?.notifyLocalProjectWrite(projectDir)
        },
        notifyLocalAssetsWrite: () => {
          cloudDaemonRef?.notifyLocalAssetsWrite()
        },
      },
      listProtectedProjects: () => readProjects(stateDir).map((p) => p.path),
      directAgent: true,
      registerImSessionTools: (agentCtx: unknown) => {
        const t = safeGetScopedService<HostToolsRegistryLike>(agentCtx, 'tools')
        if (t != null) registerSolutionHostTools(t, solutionHostToolsDeps)
      },
      buildXlsxBuffer,
    }
    driverDepsRef = hostDriverDeps
    const off = mountRoutes(ws as never, {
      stateDir,
      dataRoot,
      dshHome: process.env.DSH_HOME ?? join(homedir(), '.dsh'),
      scenarioRoots: effectiveScenarioRoots,
      sharedRoot,
      dialogsRoot,
      projectRoot,
      cloudDaemon,
      hostIsolationDefaultsOverride: cfg.hostIsolation,
      listToolsServiceMethods: () => inspectServicePublicMethods(resolveFromSub('tools')),
      listHostTools: async () => {
        try {
          const t = resolveFromSub('tools')
          if (t == null || typeof t !== 'object') return []
          const byName = new Map<string, { name: string; description?: string }>()
          const absorb = (
            entries: ReadonlyArray<{ name: string; description?: string }>,
            agentLike?: unknown,
          ): void => {
            for (const item of entries) {
              const toolName = item.name.trim()
              if (toolName === '') continue
              const lower = toolName.toLowerCase()
              if (isSolutionHostTool(lower) || TRANSITIONAL_SUBAGENT_OUTPUT_TOOLS.has(lower)) continue
              if (agentLike != null && isSessionScopedBuiltinTool(undefined, lower, agentLike)) continue
              const desc = typeof item.description === 'string' && item.description.trim() !== ''
                ? item.description.trim()
                : undefined
              const prev = byName.get(lower)
              if (prev != null) {
                if (prev.description == null && desc != null) {
                  byName.set(lower, { name: prev.name, description: desc })
                }
                continue
              }
              byName.set(lower, desc != null ? { name: toolName, description: desc } : { name: toolName })
            }
          }
          try { absorb(collectToolsFromService(t)) } catch { /* 忽略全局枚举异常 */ }
          const agentsSvc = resolveFromSub('agents') as { list?: () => unknown } | undefined
          if (agentsSvc != null && typeof agentsSvc.list === 'function') {
            try {
              const liveAgents = agentsSvc.list()
              const iterable = Array.isArray(liveAgents)
                ? liveAgents
                : (liveAgents instanceof Map
                  ? [...liveAgents.values()]
                  : (liveAgents != null
                    && typeof liveAgents === 'object'
                    && typeof (liveAgents as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
                    ? [...(liveAgents as Iterable<unknown>)]
                    : []))
              for (const ag of iterable) {
                if (ag == null) continue
                try { absorb(collectToolsFromService(t, ag), ag) } catch { /* 单个活体 agent 探测失败不阻断其余 */ }
              }
            } catch { /* 忽略 agents.list 异常 */ }
          }
          const presetsSvc = resolveFromSub('agentPresets') as {
            acquireScope?: (id?: string) => Promise<unknown> | unknown
          } | undefined
          if (presetsSvc != null && typeof presetsSvc.acquireScope === 'function') {
            let lease: unknown = null
            const cleanPreset = String(cfg.agentPreset ?? '').trim()
            try {
              if (cleanPreset !== '') {
                try {
                  lease = await presetsSvc.acquireScope(cleanPreset)
                } catch {
                  lease = await presetsSvc.acquireScope()
                }
              } else {
                lease = await presetsSvc.acquireScope()
              }
              if (lease != null && typeof lease === 'object') {
                const leaseKey = (lease as { key?: unknown }).key
                if (leaseKey != null) {
                  try {
                    absorb(collectToolsFromService(t, leaseKey))
                  } catch { /* 忽略预设作用域工具枚举异常 */ }
                }
              }
            } catch { /* 忽略 acquireScope 失败，不影响其余工具探测来源 */ } finally {
              if (lease != null && typeof lease === 'object') {
                const asyncDisp = (lease as { [Symbol.asyncDispose]?: unknown })[Symbol.asyncDispose]
                const syncDisp = (lease as { dispose?: unknown }).dispose
                if (typeof asyncDisp === 'function') {
                  try {
                    await (asyncDisp as () => Promise<unknown> | unknown).call(lease)
                  } catch { /* 忽略租约异步释放异常 */ }
                } else if (typeof syncDisp === 'function') {
                  try {
                    await (syncDisp as () => Promise<unknown> | unknown).call(lease)
                  } catch { /* 忽略租约释放异常 */ }
                }
              }
            }
          }
          return [...byName.values()]
        } catch {
          return []
        }
      },
      /**
       * 工作区桥（v0.26.0）：新建项目时注册工作区 / 关联已有工作区时按 id 找路径。
       * 懒解析：apply 阶段 registry 未必已挂载，请求到来时再取（见 workspaces.ts）。
       */
      workspaces: workspaceBridge(resolve),
      spawn: spawnCommand,
      hostConvertPdf,
      hostSpeechToText,
      hostDeepSeekAuthAsr,
      hostSessionSearch,
      log: (m) => log(m),
      /**
       * 逐节 token 消耗：直读子代理会话日志（~10ms 级），折出 provider 回报的 usage。
       * 不退回 `sessionQuery.readSession`（实测单会话 ~16s，148 个节会把宿主拖死）；
       * 读不到（格式变了/会话被清）就当"没有用量"，面板不显示数字。
       */
      usage: {
        read: async (sessionId: string) => {
          const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
          const events = readSessionLog(dshHome, sessionId)
          if (events.length === 0) return null
          return foldEvents(events, Date.now())
        },
        /**
         * 历史补账：锚点会话（`wb-run-<runId>`）日志里的 `subagent/catalog` 事件
         * 记着「子会话 → `wb-/rv-<节点>`」。老项目重新生成过之后，只有这里还能认出
         * 那些被换掉的会话属于哪一节（台账 2026-11-24 才有）。
         */
        catalog: async (anchorId: string) => {
          const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
          return readCatalog(dshHome, anchorId)
        },
        /** F-21：查锚点会话日志当前字节数，用于判断常驻锚点是否有新增派工记录 */
        anchorSize: (anchorId: string) => {
          const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh')
          const file = findSessionLog(dshHome, anchorId)
          if (file == null) return -1
          try { return statSync(file).size } catch { return -1 }
        },
      },
      driver: hostDriverDeps,
    })
    log('routes ready · slots=' + cfg.slots.write + '/' + cfg.slots.review + ' · host=' + cfg.slots.host + ' · preset=' + cfg.agentPreset + ' · model=' + cfg.model + ' · stateDir=' + stateDir + ' · scenarioRoots=' + effectiveScenarioRoots.length + ' · dataRoot=' + dataRoot + ' · dialogsRoot=' + dialogsRoot + ' · projectRoot=' + projectRoot + ' · snippetDir=' + (cfg.snippetDir === '' ? '(场景/技能目录)' : cfg.snippetDir))
    return () => {
      try { off() } catch { /* 卸载幂等 */ }
      try { cloudDaemon.stop() } catch { /* 卸载幂等 */ }
      void disposeAnchors()   // 常驻锚点在这里统一释放
    }
  })

  return () => {
    try { offPolicyChange() } catch { /* 卸载幂等 */ }
    disposeGlobalSolutionTools()
    for (const offEv of imEventOffs) {
      try { offEv() } catch { /* 卸载幂等 */ }
    }
    try { cloudDaemon.stop() } catch { /* 卸载幂等 */ }
    clearAllPluginSessions()
    clearObservedHostTools()
    clearAllLiveAssistantStreams()
  }
}
