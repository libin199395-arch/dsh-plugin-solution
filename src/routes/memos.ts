/**
 * 首页备忘便签（Memo）HTTP 路由：
 *  - `GET /memos`：读取 `<dataRoot>/shared/memos.json` 全部便签；
 *  - `POST /memos`：执行新增（add）、修改/配色/置顶（update）、删除（delete）与一键转为待办（to-todo）；
 *  - `GET /memos/audio?file=<name>`：安全读取 `<dataRoot>/shared/memo-audio/<name>`（严格防穿越 + nosniff）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'
import {
  detectAsrAudioFormat,
  inspectCanonicalMono16kWav,
  normalizeQuickCaptureMode,
  readAsrConfigStatus,
  resolveAsrCredentials,
  saveAsrConfig,
  transcribeWithDeepSeekAsr,
} from '../asr.js'
import {
  addHomeMemo,
  deleteHomeMemo,
  homeMemosFile,
  isSafeMemoAudioFileName,
  readHomeMemos,
  resolveMemoAudioPath,
  saveMemoAudioFile,
  updateHomeMemo,
  withMemoWriteLock,
} from '../memos.js'
import {
  HOME_BILLING_PROJECT,
  HOME_BILLING_PROJECT_NAME,
  appendBillingRecord,
  asrCostOf,
} from '../billing.js'
import { addHomeTodo, homeTodosFile } from '../todos.js'
import {
  assetRootOf,
  errText,
  readBody,
  sameOrigin,
  sendErr,
  sendJson,
  targetOf,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'

const MAX_VOICE_JSON_BYTES = 12 * 1024 * 1024
const VOICE_PENDING_TEXT = '语音便签（待转写）'

function recordAsrBilling(
  stateDir: string,
  meta: { projectDir?: string; projectName?: string; audioMs: number },
): void {
  const safeMs = Math.max(100, Math.round(meta.audioMs))
  const secText = (safeMs / 1000).toFixed(1)
  const pDir = typeof meta.projectDir === 'string' ? meta.projectDir.trim() : ''
  const pName = typeof meta.projectName === 'string' ? meta.projectName.trim() : ''
  appendBillingRecord(stateDir, {
    category: 'asr',
    project: pDir !== '' ? pDir : HOME_BILLING_PROJECT,
    projectName: pDir !== '' ? (pName || undefined) : HOME_BILLING_PROJECT_NAME,
    provider: 'deepseek',
    model: 'deepseek-asr',
    label: `语音便签转写（${secText}s）`,
    audioMs: safeMs,
    toolCost: asrCostOf(safeMs),
  })
}

function decodeAudioBase64(raw: unknown): Buffer {
  if (typeof raw !== 'string') throw new Error('缺少录音音频数据')
  const trimmed = raw.trim()
  if (trimmed === '') throw new Error('录音音频数据为空')
  const comma = trimmed.startsWith('data:') ? trimmed.indexOf(',') : -1
  const b64 = comma >= 0 ? trimmed.slice(comma + 1).trim() : trimmed
  if (b64 === '') throw new Error('录音音频数据为空')
  return Buffer.from(b64, 'base64')
}

type TranscribeMemoAudioOutcome =
  | {
    ok: true
    engine: 'host-stt' | 'deepseek-asr'
    text: string
    durationMs: number
    reportedDurationMs?: number
  }
  | {
    ok: false
    needConfig?: true
    error?: string
  }

/**
 * 统一语音便签转写调度：
 *  1. 优先调用宿主免费 `ctx.speechToText`（需可用且音频为合法 16kHz 单声道 PCM16 WAV），成功时返回 `engine: 'host-stt'`（绝不计费）；
 *  2. 宿主不可用或失败且已配置 DeepSeek API Key 时，无缝回退 DeepSeek ASR（返回 `engine: 'deepseek-asr'`）；
 *  3. 未配置 DeepSeek Key 时：宿主 unavailable 走 `needConfig: true`，具体识别错误原样回传 `error`。
 */
async function transcribeMemoAudio(
  deps: RouteDeps,
  assetRoot: string,
  audioBuf: Buffer,
  fallbackDurationSec?: number,
): Promise<TranscribeMemoAudioOutcome> {
  const creds = resolveAsrCredentials(deps.stateDir, process.env, assetRoot)
  const hostStt = deps.hostSpeechToText
  let hostSttErrorMsg = ''
  let hostSttUnavailable = false
  if (hostStt?.isAvailable() === true && inspectCanonicalMono16kWav(audioBuf).ok === true) {
    let hostRes: Awaited<ReturnType<typeof hostStt.transcribe>>
    try {
      hostRes = await hostStt.transcribe({ audio: audioBuf, language: 'zh-CN' })
    } catch (e) {
      hostRes = { ok: false, message: errText(e) }
    }
    if (hostRes.ok) {
      return {
        ok: true,
        engine: 'host-stt',
        text: hostRes.text,
        durationMs: hostRes.durationMs,
        reportedDurationMs: hostRes.durationMs,
      }
    }
    if (hostRes.unavailable === true) {
      hostSttUnavailable = true
    } else {
      hostSttErrorMsg = hostRes.message || '系统语音识别失败'
    }
    if (creds.apiKey === '' && deps.hostDeepSeekAuthAsr == null) {
      if (hostSttUnavailable) {
        return { ok: false, needConfig: true }
      }
      return { ok: false, error: hostSttErrorMsg }
    }
  }

  if (creds.apiKey !== '') {
    try {
      const asr = await transcribeWithDeepSeekAsr({
        audio: audioBuf,
        apiKey: creds.apiKey,
        endpoint: creds.endpoint,
        fetchImpl: deps.asrFetch,
      })
      const durationMs = asr.durationMs != null && asr.durationMs > 0
        ? asr.durationMs
        : Math.max(500, Math.round((fallbackDurationSec ?? 1) * 1000))
      return {
        ok: true,
        engine: 'deepseek-asr',
        text: asr.text,
        durationMs,
        ...(asr.durationMs != null ? { reportedDurationMs: asr.durationMs } : {}),
      }
    } catch (asrErr) {
      return { ok: false, error: errText(asrErr) }
    }
  }

  // DSH 0.4.0-rc.2：未手动配置 API Key 时，尝试复用宿主 `ctx.deepseekAuth` 登录账号/托管凭据发起零密钥转写
  if (deps.hostDeepSeekAuthAsr != null) {
    try {
      const auth = await deps.hostDeepSeekAuthAsr.resolve()
      if (auth != null) {
        try {
          const asr = await transcribeWithDeepSeekAsr({
            audio: audioBuf,
            endpoint: auth.endpoint,
            authHeaders: auth.headers,
            signal: auth.revoked,
            fetchImpl: deps.asrFetch,
          })
          const durationMs = asr.durationMs != null && asr.durationMs > 0
            ? asr.durationMs
            : Math.max(500, Math.round((fallbackDurationSec ?? 1) * 1000))
          return {
            ok: true,
            engine: 'deepseek-asr',
            text: asr.text,
            durationMs,
            ...(asr.durationMs != null ? { reportedDurationMs: asr.durationMs } : {}),
          }
        } catch (authAsrErr) {
          if ((authAsrErr as { status?: unknown })?.status === 401 && typeof auth.reject === 'function') {
            try { await auth.reject() } catch { /* 失效通知异常静默忽略 */ }
          }
          return { ok: false, error: errText(authAsrErr) }
        }
      }
    } catch { /* 宿主凭据探测失败时静默回退至原有错误/配置引导 */ }
  }

  if (hostSttErrorMsg !== '') {
    return { ok: false, error: hostSttErrorMsg }
  }
  return { ok: false, needConfig: true }
}

const AUDIO_MIME_BY_EXT: Record<string, string> = {
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
}

function deriveTodoTextFromMemo(title?: string, content?: string): string {
  const cleanTitle = typeof title === 'string' ? title.replace(/[\r\n\t]+/g, ' ').trim() : ''
  if (cleanTitle !== '') return cleanTitle
  const lines = String(content ?? '').replace(/\r\n?/g, '\n').split('\n')
  for (const line of lines) {
    const cleaned = line
      .replace(/^\s*(?:(?:#{1,6}\s+|[-*•·]\s+|(?:\d+[.)、])\s+|\[[ xX]?\]\s+))+/, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned !== '') return cleaned
  }
  return ''
}

export function createMemosHandlers(deps: RouteDeps): RouteHandler[] {
  const assetRoot = assetRootOf(deps)
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/memos',
      run: async (_req, res) => {
        try {
          const items = readHomeMemos(assetRoot)
          sendJson(res, 200, { ok: true, items, file: homeMemosFile(assetRoot) })
        } catch (e) {
          sendErr(res, 500, '读取备忘便签失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/memos/audio',
      run: async (_req, res, u) => {
        const rawFile = (u.searchParams.get('file') ?? '').trim()
        if (!isSafeMemoAudioFileName(rawFile)) {
          return sendErr(res, 400, '非法的音频文件名（仅允许安全 .wav / .ogg 文件）')
        }
        const target = resolveMemoAudioPath(assetRoot, rawFile)
        if (target == null) {
          return sendErr(res, 400, '非法的音频文件路径')
        }
        if (!existsSync(target)) {
          return sendErr(res, 404, '便签音频文件不存在')
        }
        try {
          const buf = readFileSync(target)
          const ext = extname(target).toLowerCase()
          const mime = AUDIO_MIME_BY_EXT[ext] ?? 'application/octet-stream'
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': String(buf.byteLength),
            'Cache-Control': 'private, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
          })
          res.end(buf)
        } catch (e) {
          sendErr(res, 500, '读取便签音频失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/memos/asr-config',
      run: async (_req, res) => {
        try {
          const status = readAsrConfigStatus(deps.stateDir, process.env, assetRoot)
          const hostSttAvailable = deps.hostSpeechToText?.isAvailable() === true
          const hostSttDiag = hostSttAvailable
            ? 'ok'
            : (deps.hostSpeechToText?.diagnose?.() ?? '宿主未注入 speechToText 桥接')
          let hostAccountAsrAvailable = false
          if (deps.hostDeepSeekAuthAsr != null) {
            try { hostAccountAsrAvailable = await deps.hostDeepSeekAuthAsr.isConfigured() } catch { hostAccountAsrAvailable = false }
          }
          sendJson(res, 200, {
            ok: true,
            ...status,
            hostSttAvailable,
            hostSttDiag,
            ...(hostAccountAsrAvailable ? { hostAccountAsrAvailable: true } : {}),
          })
        } catch (e) {
          sendErr(res, 500, '读取语音转写配置失败：' + errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/memos/asr-config',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        let quickCaptureMode: 'ime' | 'asr' | undefined
        if (body.quickCaptureMode !== undefined) {
          quickCaptureMode = normalizeQuickCaptureMode(body.quickCaptureMode)
          if (quickCaptureMode === undefined) {
            return sendErr(res, 400, '速记模式非法（仅支持 ime 或 asr）')
          }
        }
        try {
          const status = saveAsrConfig(deps.stateDir, {
            ...(body.apiKey === null || typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
            ...(body.clearKey === true ? { clearKey: true } : {}),
            ...(body.endpoint === null || typeof body.endpoint === 'string' ? { endpoint: body.endpoint } : {}),
            ...(typeof body.syncToCloud === 'boolean' ? { syncToCloud: body.syncToCloud } : {}),
            ...(quickCaptureMode !== undefined ? { quickCaptureMode } : {}),
          }, process.env, assetRoot)
          const hostSttAvailable = deps.hostSpeechToText?.isAvailable() === true
          const hostSttDiag = hostSttAvailable
            ? 'ok'
            : (deps.hostSpeechToText?.diagnose?.() ?? '宿主未注入 speechToText 桥接')
          return sendJson(res, 200, {
            ok: true,
            ...status,
            hostSttAvailable,
            hostSttDiag,
          })
        } catch (e) {
          return sendErr(res, 400, errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/memos/voice',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        let body: Record<string, unknown> | null
        try {
          body = await readBody(req, MAX_VOICE_JSON_BYTES)
        } catch (e) {
          const code = (e as { code?: string }).code
          if (code === 'BODY_TOO_LARGE') return sendErr(res, 413, '录音请求体积超过 12 MiB 上限')
          return sendErr(res, 400, errText(e))
        }
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const file = homeMemosFile(assetRoot)
        try {
          const audioBuf = decodeAudioBase64(body.audioBase64)
          const fmt = detectAsrAudioFormat(audioBuf)
          const audioFileName = `vm_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}${fmt.ext}`
          const safeProjDir = targetOf({
            dialog: typeof body.dialog === 'string' ? body.dialog : '',
            project: typeof body.projectDir === 'string'
              ? body.projectDir
              : (typeof body.project === 'string' ? body.project : ''),
          })
          const projectName = safeProjDir !== '' && typeof body.projectName === 'string'
            ? body.projectName.trim().slice(0, 160)
            : ''
          const rawDuration = typeof body.durationSec === 'number' && Number.isFinite(body.durationSec) && body.durationSec >= 0
            ? Math.round(body.durationSec * 10) / 10
            : undefined
          const color = typeof body.color === 'string' ? body.color : 'paper'

          // 先落盘音频并创建语音便签保底，绝不丢录音
          const created = await withMemoWriteLock(assetRoot, () => {
            saveMemoAudioFile(assetRoot, audioFileName, audioBuf)
            return addHomeMemo(assetRoot, {
              content: VOICE_PENDING_TEXT,
              color,
              ...(safeProjDir !== '' ? { projectDir: safeProjDir } : {}),
              ...(projectName !== '' ? { projectName } : {}),
              source: 'voice',
              audioFile: audioFileName,
              ...(rawDuration !== undefined ? { audioDurationSec: rawDuration } : {}),
            })
          })

          const outcome = await transcribeMemoAudio(deps, assetRoot, audioBuf, rawDuration)
          if (!outcome.ok) {
            if (outcome.needConfig === true) {
              return sendJson(res, 200, {
                ok: true,
                item: created.item,
                items: created.items,
                transcribed: false,
                needConfig: true,
                file,
              })
            }
            const msg = outcome.error || '语音转写失败'
            const updated = await withMemoWriteLock(assetRoot, () => updateHomeMemo(assetRoot, created.item.id, {
              content: VOICE_PENDING_TEXT,
              transcribeError: msg,
            }))
            return sendJson(res, 200, {
              ok: true,
              item: updated.item,
              items: updated.items,
              transcribed: false,
              transcribeError: msg,
              file,
            })
          }

          const finalText = outcome.text !== '' ? outcome.text : '（未识别到清晰语音内容）'
          const finalDur = outcome.reportedDurationMs != null
            ? Math.round((outcome.reportedDurationMs / 1000) * 10) / 10
            : rawDuration
          if (outcome.engine === 'deepseek-asr') {
            recordAsrBilling(deps.stateDir, {
              projectDir: safeProjDir,
              projectName,
              audioMs: outcome.durationMs,
            })
          }
          const updated = await withMemoWriteLock(assetRoot, () => updateHomeMemo(assetRoot, created.item.id, {
            content: finalText,
            ...(finalDur !== undefined ? { audioDurationSec: finalDur } : {}),
            transcribeError: '',
          }))
          return sendJson(res, 200, {
            ok: true,
            item: updated.item,
            items: updated.items,
            transcribed: true,
            engine: outcome.engine,
            file,
          })
        } catch (e) {
          const msg = errText(e)
          const status = msg.includes('8 MiB') ? 413 : 400
          return sendErr(res, status, msg)
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/memos/transcribe',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const memoId = typeof body.memoId === 'string'
          ? body.memoId.trim()
          : (typeof body.id === 'string' ? body.id.trim() : '')
        if (memoId === '') return sendErr(res, 400, '缺少便签 ID')
        const file = homeMemosFile(assetRoot)
        const memos = readHomeMemos(assetRoot)
        const targetMemo = memos.find((m) => m.id === memoId)
        if (targetMemo == null) return sendErr(res, 404, '未找到对应的便签')
        if (!targetMemo.audioFile || !isSafeMemoAudioFileName(targetMemo.audioFile)) {
          return sendErr(res, 400, '该便签没有可转写的关联录音')
        }
        const audioPath = resolveMemoAudioPath(assetRoot, targetMemo.audioFile)
        if (audioPath == null || !existsSync(audioPath)) {
          return sendErr(res, 404, '关联录音文件不存在')
        }
        try {
          const audioBuf = readFileSync(audioPath)
          const outcome = await transcribeMemoAudio(deps, assetRoot, audioBuf, targetMemo.audioDurationSec)
          if (!outcome.ok) {
            if (outcome.needConfig === true) {
              return sendErr(res, 400, '尚未配置 DeepSeek 语音转文字 API Key', { needConfig: true })
            }
            const msg = outcome.error || '语音转写失败'
            const updated = await withMemoWriteLock(assetRoot, () => updateHomeMemo(assetRoot, memoId, {
              transcribeError: msg,
            }))
            return sendJson(res, 200, {
              ok: true,
              item: updated.item,
              items: updated.items,
              transcribed: false,
              transcribeError: msg,
              file,
            })
          }
          const finalText = outcome.text !== '' ? outcome.text : '（未识别到清晰语音内容）'
          const finalDur = outcome.reportedDurationMs != null
            ? Math.round((outcome.reportedDurationMs / 1000) * 10) / 10
            : targetMemo.audioDurationSec
          if (outcome.engine === 'deepseek-asr') {
            recordAsrBilling(deps.stateDir, {
              projectDir: targetMemo.projectDir,
              projectName: targetMemo.projectName,
              audioMs: outcome.durationMs,
            })
          }
          const updated = await withMemoWriteLock(assetRoot, () => updateHomeMemo(assetRoot, memoId, {
            content: finalText,
            ...(finalDur !== undefined ? { audioDurationSec: finalDur } : {}),
            transcribeError: '',
          }))
          return sendJson(res, 200, {
            ok: true,
            item: updated.item,
            items: updated.items,
            transcribed: true,
            engine: outcome.engine,
            file,
          })
        } catch (e) {
          const msg = errText(e)
          try {
            const updated = await withMemoWriteLock(assetRoot, () => updateHomeMemo(assetRoot, memoId, {
              transcribeError: msg,
            }))
            return sendJson(res, 200, {
              ok: true,
              item: updated.item,
              items: updated.items,
              transcribed: false,
              transcribeError: msg,
              file,
            })
          } catch {
            return sendErr(res, 400, msg)
          }
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/memos',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const action = typeof body.action === 'string' ? body.action.trim() : ''
        const file = homeMemosFile(assetRoot)
        try {
          const result = await withMemoWriteLock(assetRoot, () => {
            if (action === 'add') {
              const { item, items } = addHomeMemo(assetRoot, {
                title: typeof body.title === 'string' ? body.title : undefined,
                content: typeof body.content === 'string' ? body.content : '',
                color: typeof body.color === 'string' ? body.color : undefined,
                pinned: body.pinned === true,
                projectDir: typeof body.projectDir === 'string' ? body.projectDir : undefined,
                projectName: typeof body.projectName === 'string' ? body.projectName : undefined,
                source: body.source === 'voice' ? 'voice' : (body.source === 'text' ? 'text' : undefined),
                audioFile: typeof body.audioFile === 'string' ? body.audioFile : undefined,
                audioDurationSec: typeof body.audioDurationSec === 'number' ? body.audioDurationSec : undefined,
                transcribeError: typeof body.transcribeError === 'string' ? body.transcribeError : undefined,
              })
              return { ok: true, item, items, file }
            }
            if (action === 'update') {
              const id = typeof body.id === 'string' ? body.id : ''
              const { item, items } = updateHomeMemo(assetRoot, id, {
                ...(typeof body.title === 'string' ? { title: body.title } : {}),
                ...(typeof body.content === 'string' ? { content: body.content } : {}),
                ...(typeof body.color === 'string' ? { color: body.color } : {}),
                ...(typeof body.pinned === 'boolean' ? { pinned: body.pinned } : {}),
                ...(typeof body.projectDir === 'string' ? { projectDir: body.projectDir } : {}),
                ...(typeof body.projectName === 'string' ? { projectName: body.projectName } : {}),
                ...(body.source === 'voice' || body.source === 'text' ? { source: body.source } : {}),
                ...(typeof body.audioFile === 'string' ? { audioFile: body.audioFile } : {}),
                ...(typeof body.audioDurationSec === 'number' ? { audioDurationSec: body.audioDurationSec } : {}),
                ...(typeof body.transcribeError === 'string' ? { transcribeError: body.transcribeError } : {}),
              })
              return { ok: true, item, items, file }
            }
            if (action === 'delete') {
              const id = typeof body.id === 'string' ? body.id : ''
              const { removed, removedAudio, items } = deleteHomeMemo(assetRoot, id)
              return { ok: true, removed, ...(removedAudio !== undefined ? { removedAudio } : {}), items, file }
            }
            if (action === 'to-todo') {
              const id = typeof body.id === 'string' ? body.id.trim() : ''
              const memos = readHomeMemos(assetRoot)
              const memo = id !== '' ? memos.find((m) => m.id === id) : undefined
              if (id !== '' && memo == null) {
                throw new Error('未找到对应的便签')
              }
              const explicitText = typeof body.text === 'string' ? body.text.trim() : ''
              const todoText = explicitText !== ''
                ? explicitText
                : deriveTodoTextFromMemo(memo?.title, memo?.content)
              if (todoText === '') {
                throw new Error('待办内容不能为空')
              }
              const projectDir = typeof body.projectDir === 'string' ? body.projectDir : memo?.projectDir
              const projectName = typeof body.projectName === 'string' ? body.projectName : memo?.projectName
              const added = addHomeTodo(assetRoot, {
                text: todoText,
                projectDir,
                projectName,
                dueDate: typeof body.dueDate === 'string' ? body.dueDate : undefined,
                dueTime: typeof body.dueTime === 'string' ? body.dueTime : undefined,
                pinned: body.pinned === true,
              })
              return {
                ok: true,
                todoItem: added.item,
                todos: added.items,
                ...(memo != null ? { memoItem: memo } : {}),
                file: homeTodosFile(assetRoot),
              }
            }
            return null
          })
          if (result == null) {
            return sendErr(res, 400, '未知的便签操作类型：' + (action || '(空)'))
          }
          return sendJson(res, 200, result)
        } catch (e) {
          return sendErr(res, 400, errText(e))
        }
      },
    },
  ]
}
