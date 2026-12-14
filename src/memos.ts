/**
 * 首页全局备忘便签（Memo）持久化读写与校验：
 *  - 数据文件：`<dataRoot>/shared/memos.json`（随全局资产库自动支持 OneDrive 云同步）；
 *  - 语音文件：`<dataRoot>/shared/memo-audio/`（仅允许安全文件名与 `.wav`/`.ogg`，单文件上限 8 MiB）；
 *  - 写路径支持进程内按 dataRoot 串行保护 + `writeFileAtomic`，防并发/连点丢更新。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { basename, dirname, extname, join, resolve as resolvePath, sep as pathSep } from 'node:path'
import type { HomeMemoItem, MemoColor } from './api.js'
import { writeFileAtomic } from './fsretry.js'

export const HOME_MEMOS_SCHEMA = 'dsh-home-memos/1'
export const MAX_HOME_MEMOS = 500
export const MAX_HOME_MEMO_CONTENT_LEN = 4000
export const MAX_HOME_MEMO_TITLE_LEN = 120
export const MAX_MEMO_AUDIO_BYTES = 8 * 1024 * 1024

export const MEMO_COLORS: readonly MemoColor[] = ['butter', 'mint', 'sky', 'peach', 'paper']
const MEMO_COLOR_SET = new Set<string>(MEMO_COLORS)
const SAFE_AUDIO_EXTS = new Set<string>(['.wav', '.ogg'])

export interface HomeMemosEnvelope {
  schema: typeof HOME_MEMOS_SCHEMA
  updatedAt: string
  items: HomeMemoItem[]
}

/** 备忘便签存储文件路径：`<dataRoot>/shared/memos.json` */
export function homeMemosFile(dataRoot: string): string {
  return join(dataRoot, 'shared', 'memos.json')
}

/** 语音便签音频存储目录：`<dataRoot>/shared/memo-audio` */
export function homeMemoAudioDir(dataRoot: string): string {
  return join(dataRoot, 'shared', 'memo-audio')
}

export function isValidMemoColor(raw: unknown): raw is MemoColor {
  return typeof raw === 'string' && MEMO_COLOR_SET.has(raw.trim())
}

export function normalizeMemoColor(raw: unknown): MemoColor {
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (MEMO_COLOR_SET.has(s)) return s as MemoColor
  }
  return 'paper'
}

/** 严格校验便签音频文件名：禁止路径穿越、路径分隔符及非 .wav/.ogg 扩展名 */
export function isSafeMemoAudioFileName(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const name = raw.trim()
  if (name === '' || name.length > 160) return false
  if (name.includes('..') || /[\\/\0]/.test(name)) return false
  if (basename(name) !== name) return false
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) return false
  const ext = extname(name).toLowerCase()
  return SAFE_AUDIO_EXTS.has(ext)
}

/** 将安全音频文件名解析到 `<dataRoot>/shared/memo-audio/<name>`，越界返回 null */
export function resolveMemoAudioPath(dataRoot: string, rawFileName: unknown): string | null {
  if (!isSafeMemoAudioFileName(rawFileName)) return null
  const name = rawFileName.trim()
  const baseDir = resolvePath(homeMemoAudioDir(dataRoot))
  const target = resolvePath(baseDir, name)
  if (target !== baseDir && target.startsWith(baseDir + pathSep)) {
    return target
  }
  return null
}

/** 进程内按 dataRoot 串行写锁，防止连续快点或异步写并发丢更新 */
const memoWriteChains = new Map<string, Promise<void>>()

export async function withMemoWriteLock<T>(dataRoot: string, fn: () => Promise<T> | T): Promise<T> {
  const key = resolvePath(dataRoot)
  const prev = memoWriteChains.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const tail = prev.then(() => gate, () => gate)
  memoWriteChains.set(key, tail)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (memoWriteChains.get(key) === tail) {
      memoWriteChains.delete(key)
    }
  }
}

function cleanMemoContent(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\r\n?/g, '\n').trim()
}

function cleanMemoTitle(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_HOME_MEMO_TITLE_LEN)
}

function cleanOptionalStr(raw: unknown, maxLen = 260): string {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, maxLen)
}

function cleanDurationSec(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined
  return Math.round(raw * 10) / 10
}

function newMemoId(): string {
  return 'mm_' + Date.now().toString(36) + '_' + randomBytes(3).toString('hex')
}

function safeUnlinkMemoAudio(dataRoot: string, fileName: string | undefined, keepItems: readonly HomeMemoItem[]): string | undefined {
  if (!isSafeMemoAudioFileName(fileName)) return undefined
  const clean = fileName.trim()
  if (keepItems.some((m) => m.audioFile === clean)) return undefined
  const abs = resolveMemoAudioPath(dataRoot, clean)
  if (abs == null || !existsSync(abs)) return undefined
  try {
    unlinkSync(abs)
    return clean
  } catch {
    return undefined
  }
}

export function normalizeHomeMemoItems(raw: unknown, fallbackNow = new Date().toISOString()): HomeMemoItem[] {
  const arr = Array.isArray(raw)
    ? raw
    : (raw != null && typeof raw === 'object' && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : [])
  const out: HomeMemoItem[] = []
  const seen = new Set<string>()
  for (let i = 0; i < arr.length && out.length < MAX_HOME_MEMOS; i += 1) {
    const entry = arr[i]
    if (entry == null || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const content = cleanMemoContent(rec.content).slice(0, MAX_HOME_MEMO_CONTENT_LEN)
    const audioFile = isSafeMemoAudioFileName(rec.audioFile) ? rec.audioFile.trim() : ''
    if (content === '' && audioFile === '') continue

    let id = cleanOptionalStr(rec.id, 64).replace(/[^\w-]/g, '')
    if (id === '' || seen.has(id)) {
      id = newMemoId() + '_' + String(i)
    }
    seen.add(id)

    const title = cleanMemoTitle(rec.title)
    const color = normalizeMemoColor(rec.color)
    const pinned = rec.pinned === true
    const projectDir = cleanOptionalStr(rec.projectDir, 520)
    const projectName = cleanOptionalStr(rec.projectName, 160)
    const source: 'text' | 'voice' | undefined = rec.source === 'voice'
      ? 'voice'
      : (rec.source === 'text' ? 'text' : (audioFile !== '' ? 'voice' : undefined))
    const audioDurationSec = audioFile !== '' ? cleanDurationSec(rec.audioDurationSec) : undefined
    const transcribeError = cleanOptionalStr(rec.transcribeError, 400)
    const createdAt = cleanOptionalStr(rec.createdAt, 40) || fallbackNow
    const updatedAt = cleanOptionalStr(rec.updatedAt, 40) || createdAt

    const item: HomeMemoItem = {
      id,
      ...(title !== '' ? { title } : {}),
      content,
      color,
      ...(pinned ? { pinned: true } : {}),
      ...(projectDir !== '' ? { projectDir } : {}),
      ...(projectName !== '' ? { projectName } : {}),
      ...(source != null ? { source } : {}),
      ...(audioFile !== '' ? { audioFile } : {}),
      ...(audioDurationSec !== undefined ? { audioDurationSec } : {}),
      ...(transcribeError !== '' ? { transcribeError } : {}),
      createdAt,
      updatedAt,
    }
    out.push(item)
  }
  return out
}

/** 读取便签列表（文件尚未创建时返回空数组，不写入假样本） */
export function readHomeMemos(dataRoot: string): HomeMemoItem[] {
  const file = homeMemosFile(dataRoot)
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return normalizeHomeMemoItems(parsed)
  } catch {
    return []
  }
}

/** 原子写入完整便签列表并返回规范化后的数组 */
export function writeHomeMemos(
  dataRoot: string,
  items: unknown,
  now = new Date().toISOString(),
): HomeMemoItem[] {
  const normalized = normalizeHomeMemoItems(items, now)
  const file = homeMemosFile(dataRoot)
  mkdirSync(dirname(file), { recursive: true })
  const payload: HomeMemosEnvelope = {
    schema: HOME_MEMOS_SCHEMA,
    updatedAt: now,
    items: normalized,
  }
  writeFileAtomic(file, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  return normalized
}

export interface AddHomeMemoInput {
  title?: string
  content: string
  color?: MemoColor | string
  pinned?: boolean
  projectDir?: string
  projectName?: string
  source?: 'text' | 'voice'
  audioFile?: string
  audioDurationSec?: number
  transcribeError?: string
}

export function addHomeMemo(
  dataRoot: string,
  input: AddHomeMemoInput,
  now = new Date().toISOString(),
): { item: HomeMemoItem; items: HomeMemoItem[] } {
  const rawContent = cleanMemoContent(input.content)
  if (rawContent.length > MAX_HOME_MEMO_CONTENT_LEN) {
    throw new Error(`便签正文超过上限（最多 ${MAX_HOME_MEMO_CONTENT_LEN} 字）`)
  }
  let audioFile = ''
  if (input.audioFile !== undefined && input.audioFile !== '') {
    if (!isSafeMemoAudioFileName(input.audioFile)) {
      throw new Error('便签音频文件名非法（仅支持 .wav / .ogg 安全文件名）')
    }
    audioFile = input.audioFile.trim()
  }
  if (rawContent === '' && audioFile === '') {
    throw new Error('便签内容不能为空')
  }
  if (input.color !== undefined && input.color !== '' && !isValidMemoColor(input.color)) {
    throw new Error('不支持的便签配色：' + String(input.color))
  }
  const color = normalizeMemoColor(input.color)
  const cur = readHomeMemos(dataRoot)
  if (cur.length >= MAX_HOME_MEMOS) {
    throw new Error(`便签数量已达上限（${MAX_HOME_MEMOS} 条），请先清理旧便签`)
  }

  const title = cleanMemoTitle(input.title)
  const projectDir = cleanOptionalStr(input.projectDir, 520)
  const projectName = cleanOptionalStr(input.projectName, 160)
  const source: 'text' | 'voice' = input.source === 'voice' || audioFile !== '' ? 'voice' : 'text'
  const audioDurationSec = audioFile !== '' ? cleanDurationSec(input.audioDurationSec) : undefined
  const transcribeError = cleanOptionalStr(input.transcribeError, 400)

  let id = newMemoId()
  const existingIds = new Set(cur.map((x) => x.id))
  while (existingIds.has(id)) id = newMemoId()

  const item: HomeMemoItem = {
    id,
    ...(title !== '' ? { title } : {}),
    content: rawContent,
    color,
    ...(input.pinned === true ? { pinned: true } : {}),
    ...(projectDir !== '' ? { projectDir } : {}),
    ...(projectName !== '' ? { projectName } : {}),
    source,
    ...(audioFile !== '' ? { audioFile } : {}),
    ...(audioDurationSec !== undefined ? { audioDurationSec } : {}),
    ...(transcribeError !== '' ? { transcribeError } : {}),
    createdAt: now,
    updatedAt: now,
  }
  const items = writeHomeMemos(dataRoot, [item, ...cur], now)
  return { item, items }
}

export interface UpdateHomeMemoPatch {
  title?: string
  content?: string
  color?: MemoColor | string
  pinned?: boolean
  projectDir?: string
  projectName?: string
  source?: 'text' | 'voice'
  audioFile?: string
  audioDurationSec?: number
  transcribeError?: string
}

export function updateHomeMemo(
  dataRoot: string,
  idRaw: string,
  patch: UpdateHomeMemoPatch,
  now = new Date().toISOString(),
): { item: HomeMemoItem; items: HomeMemoItem[] } {
  const id = cleanOptionalStr(idRaw, 64)
  if (id === '') throw new Error('缺少便签 ID')
  const cur = readHomeMemos(dataRoot)
  const idx = cur.findIndex((x) => x.id === id)
  if (idx < 0) throw new Error('未找到对应的便签')
  const prev = cur[idx]

  let nextAudioFile = prev.audioFile ?? ''
  if (patch.audioFile !== undefined) {
    if (patch.audioFile === '') {
      nextAudioFile = ''
    } else {
      if (!isSafeMemoAudioFileName(patch.audioFile)) {
        throw new Error('便签音频文件名非法（仅支持 .wav / .ogg 安全文件名）')
      }
      nextAudioFile = patch.audioFile.trim()
    }
  }

  let nextContent = prev.content
  if (patch.content !== undefined) {
    const cleaned = cleanMemoContent(patch.content)
    if (cleaned.length > MAX_HOME_MEMO_CONTENT_LEN) {
      throw new Error(`便签正文超过上限（最多 ${MAX_HOME_MEMO_CONTENT_LEN} 字）`)
    }
    if (cleaned === '' && nextAudioFile === '') {
      throw new Error('便签内容不能为空')
    }
    nextContent = cleaned
  }

  let nextColor = prev.color
  if (patch.color !== undefined) {
    if (!isValidMemoColor(patch.color)) {
      throw new Error('不支持的便签配色：' + String(patch.color))
    }
    nextColor = patch.color
  }

  const nextTitle = patch.title !== undefined ? cleanMemoTitle(patch.title) : (prev.title ?? '')
  const nextPinned = patch.pinned !== undefined ? Boolean(patch.pinned) : Boolean(prev.pinned)
  const nextProjectDir = patch.projectDir !== undefined ? cleanOptionalStr(patch.projectDir, 520) : (prev.projectDir ?? '')
  const nextProjectName = patch.projectName !== undefined
    ? cleanOptionalStr(patch.projectName, 160)
    : (nextProjectDir === '' ? '' : (prev.projectName ?? ''))
  const nextSource: 'text' | 'voice' | undefined = patch.source !== undefined
    ? (patch.source === 'voice' ? 'voice' : 'text')
    : (nextAudioFile !== '' ? 'voice' : prev.source)
  const nextDuration = nextAudioFile !== ''
    ? (patch.audioDurationSec !== undefined ? cleanDurationSec(patch.audioDurationSec) : prev.audioDurationSec)
    : undefined
  const nextErr = patch.transcribeError !== undefined
    ? cleanOptionalStr(patch.transcribeError, 400)
    : (prev.transcribeError ?? '')

  const updated: HomeMemoItem = {
    id: prev.id,
    ...(nextTitle !== '' ? { title: nextTitle } : {}),
    content: nextContent,
    color: nextColor,
    ...(nextPinned ? { pinned: true } : {}),
    ...(nextProjectDir !== '' ? { projectDir: nextProjectDir } : {}),
    ...(nextProjectName !== '' ? { projectName: nextProjectName } : {}),
    ...(nextSource != null ? { source: nextSource } : {}),
    ...(nextAudioFile !== '' ? { audioFile: nextAudioFile } : {}),
    ...(nextDuration !== undefined ? { audioDurationSec: nextDuration } : {}),
    ...(nextErr !== '' ? { transcribeError: nextErr } : {}),
    createdAt: prev.createdAt,
    updatedAt: now,
  }

  const nextList = [...cur]
  nextList[idx] = updated
  const items = writeHomeMemos(dataRoot, nextList, now)
  if (prev.audioFile != null && prev.audioFile !== '' && prev.audioFile !== nextAudioFile) {
    safeUnlinkMemoAudio(dataRoot, prev.audioFile, items)
  }
  return { item: updated, items }
}

export function deleteHomeMemo(
  dataRoot: string,
  idRaw: string,
  now = new Date().toISOString(),
): { removed: boolean; removedAudio?: string; items: HomeMemoItem[] } {
  const id = cleanOptionalStr(idRaw, 64)
  if (id === '') throw new Error('缺少便签 ID')
  const cur = readHomeMemos(dataRoot)
  const target = cur.find((x) => x.id === id)
  if (target == null) {
    return { removed: false, items: cur }
  }
  const filtered = cur.filter((x) => x.id !== id)
  const items = writeHomeMemos(dataRoot, filtered, now)
  const removedAudio = safeUnlinkMemoAudio(dataRoot, target.audioFile, items)
  return {
    removed: true,
    ...(removedAudio !== undefined ? { removedAudio } : {}),
    items,
  }
}

/** 安全保存便签语音文件至 `<dataRoot>/shared/memo-audio/<fileName>`（仅允许 .wav / .ogg，上限 8 MiB） */
export function saveMemoAudioFile(
  dataRoot: string,
  fileName: string,
  data: Buffer | Uint8Array,
): { fileName: string; filePath: string; bytes: number } {
  if (!isSafeMemoAudioFileName(fileName)) {
    throw new Error('音频文件名非法（仅允许安全字符且扩展名为 .wav 或 .ogg）')
  }
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data)
  if (buf.byteLength === 0) {
    throw new Error('音频文件内容不能为空')
  }
  if (buf.byteLength > MAX_MEMO_AUDIO_BYTES) {
    throw new Error('音频文件超过体积上限（最大 8 MiB）')
  }
  const cleanName = fileName.trim()
  const abs = resolveMemoAudioPath(dataRoot, cleanName)
  if (abs == null) {
    throw new Error('音频目标路径非法')
  }
  mkdirSync(dirname(abs), { recursive: true })
  writeFileAtomic(abs, buf)
  return { fileName: cleanName, filePath: abs, bytes: buf.byteLength }
}
