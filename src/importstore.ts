/**
 * 导入批次落盘（v0.29.0 A3）。
 *
 * 目录：
 *   <项目>/_源/导入方案/index.json                 批次列表
 *   <项目>/_源/导入方案/<batchId>/原文件.docx       原件（只读留底）
 *   .../parsed.json                                解析结果
 *   .../mapping.json                               人工映射（只存覆盖，自动映射由 compare 重算）
 *   .../result.json                                采纳结果
 *
 * 约定：
 *  - 本模块只管读写这些文件，不碰板子/版本/路由；
 *  - batchId 只允许安全字符，且必须是 `YYYYMMDD-HHmmss-<sha8>` 形状（防手改路径）；
 *  - 索引坏一条就跳过，不让整页历史读不出。
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic, writeFileSyncRetry } from './fsretry.js'
import type { ParsedImport } from './docimport.js'

export const IMPORT_ROOT_REL = '_源/导入方案'

export const importRoot = (dialog: string): string => join(dialog, '_源', '导入方案')
export const importIndexPath = (dialog: string): string => join(importRoot(dialog), 'index.json')
export const batchDir = (dialog: string, batchId: string): string => join(importRoot(dialog), batchId)
export const batchFile = (dialog: string, batchId: string, name: string): string => join(batchDir(dialog, batchId), name)

const BATCH_RE = /^\d{8}-\d{6}-[0-9a-f]{8}(?:-\d+)?$/

export function isSafeBatchId(id: string): boolean {
  return BATCH_RE.test(id)
}

/** `YYYYMMDD-HHmmss-<sha8>`（本机时区，带毫秒冲突时由调用方加 `-2`） */
export function makeBatchId(sha1: string, now: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  const stamp = String(now.getFullYear()) + p(now.getMonth() + 1) + p(now.getDate()) + '-' +
    p(now.getHours()) + p(now.getMinutes()) + p(now.getSeconds())
  return stamp + '-' + sha1.slice(0, 8)
}

export interface ImportBatchEntry {
  batchId: string
  /** 原文件绝对路径（只记来源，重开批次不依赖它） */
  file: string
  fileName: string
  sha1: string
  bytes: number
  at: string
  sections: number
  /** 自动+人工能对上的节数 */
  mapped: number
  /** 人工选的合稿基线版本（缺省 = 当前产物） */
  baseline?: number
  appliedAt?: string
  applied?: string[]
}

export interface ImportIndex {
  imports: ImportBatchEntry[]
}

function parseBatch(raw: unknown): ImportBatchEntry | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const batchId = typeof r.batchId === 'string' ? r.batchId : ''
  if (!isSafeBatchId(batchId)) return null
  const sha1 = typeof r.sha1 === 'string' ? r.sha1 : ''
  if (!/^[0-9a-f]{8,40}$/.test(sha1)) return null
  const at = typeof r.at === 'string' ? r.at : ''
  if (at === '') return null
  const entry: ImportBatchEntry = {
    batchId,
    file: typeof r.file === 'string' ? r.file : '',
    fileName: typeof r.fileName === 'string' ? r.fileName : '',
    sha1,
    bytes: Number(r.bytes) || 0,
    at,
    sections: Number(r.sections) || 0,
    mapped: Number(r.mapped) || 0,
  }
  const baseline = Number(r.baseline)
  if (Number.isInteger(baseline) && baseline >= 1) entry.baseline = baseline
  if (typeof r.appliedAt === 'string' && r.appliedAt !== '') entry.appliedAt = r.appliedAt
  if (Array.isArray(r.applied)) entry.applied = r.applied.map((x) => String(x)).slice(0, 2000)
  return entry
}

export function readImportIndex(dialog: string): ImportIndex {
  const file = importIndexPath(dialog)
  if (!existsSync(file)) return { imports: [] }
  let raw: unknown
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch { return { imports: [] } }
  const list = raw != null && typeof raw === 'object' && Array.isArray((raw as { imports?: unknown }).imports)
    ? (raw as { imports: unknown[] }).imports
    : []
  const byId = new Map<string, ImportBatchEntry>()
  for (const item of list) {
    const e = parseBatch(item)
    if (e != null) byId.set(e.batchId, e)
  }
  return { imports: [...byId.values()].sort((a, b) => (a.at < b.at ? 1 : -1)) }
}

export function writeImportIndex(dialog: string, index: ImportIndex): void {
  mkdirSync(importRoot(dialog), { recursive: true })
  const file = importIndexPath(dialog)
  writeFileAtomic(file, JSON.stringify({ imports: index.imports }, null, 2), 'utf8')
}

/** 把一个批次写进索引（同 id 覆盖） */
export function upsertBatch(dialog: string, entry: ImportBatchEntry): void {
  const index = readImportIndex(dialog)
  const list = index.imports.filter((x) => x.batchId !== entry.batchId)
  list.push(entry)
  writeImportIndex(dialog, { imports: list })
}

export function makeBatchDir(dialog: string, baseId: string): string {
  let id = baseId
  let seq = 2
  while (existsSync(batchDir(dialog, id)) || readImportIndex(dialog).imports.some((x) => x.batchId === id)) {
    id = baseId + '-' + String(seq)
    seq += 1
    if (seq > 50) break
  }
  mkdirSync(batchDir(dialog, id), { recursive: true })
  return id
}

export function readParsed(dialog: string, batchId: string): ParsedImport | null {
  if (!isSafeBatchId(batchId)) return null
  const file = batchFile(dialog, batchId, 'parsed.json')
  if (!existsSync(file)) return null
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as ParsedImport
    return j != null && typeof j === 'object' && Array.isArray(j.sections) ? j : null
  } catch { return null }
}

export function writeParsed(dialog: string, batchId: string, parsed: ParsedImport): void {
  mkdirSync(batchDir(dialog, batchId), { recursive: true })
  writeFileSyncRetry(batchFile(dialog, batchId, 'parsed.json'), JSON.stringify(parsed, null, 2), 'utf8')
}

export interface SavedMapping {
  updatedAt: string
  /** 人工覆盖：只存用户动过的节（i → nodeId / null） */
  sections: Array<{ i: number; nodeId: string | null }>
  /** 比对基线：缺省 = 当前产物；数字 = 合稿版本号 */
  baseline?: number
}

export function readMapping(dialog: string, batchId: string): SavedMapping {
  const empty: SavedMapping = { updatedAt: '', sections: [] }
  if (!isSafeBatchId(batchId)) return empty
  const file = batchFile(dialog, batchId, 'mapping.json')
  if (!existsSync(file)) return empty
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    const sections: Array<{ i: number; nodeId: string | null }> = []
    for (const item of Array.isArray(raw.sections) ? raw.sections as unknown[] : []) {
      if (item == null || typeof item !== 'object') continue
      const r = item as Record<string, unknown>
      const i = Number(r.i)
      if (!Number.isInteger(i) || i < 0) continue
      const nodeId = r.nodeId == null ? null : String(r.nodeId)
      sections.push({ i, nodeId })
    }
    const out: SavedMapping = { updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '', sections }
    const baseline = Number(raw.baseline)
    if (Number.isInteger(baseline) && baseline >= 1) out.baseline = baseline
    return out
  } catch { return empty }
}

export function writeMapping(dialog: string, batchId: string, mapping: SavedMapping): void {
  mkdirSync(batchDir(dialog, batchId), { recursive: true })
  writeFileSyncRetry(batchFile(dialog, batchId, 'mapping.json'), JSON.stringify(mapping, null, 2), 'utf8')
}

export interface AppliedItem {
  id: string
  i: number
  n: number
  bytes: number
  titleChanged: boolean
}

export interface ImportResult {
  appliedAt: string
  items: AppliedItem[]
  skipped: Array<{ id: string; reason: string }>
}

export function writeResult(dialog: string, batchId: string, result: ImportResult): void {
  mkdirSync(batchDir(dialog, batchId), { recursive: true })
  writeFileSyncRetry(batchFile(dialog, batchId, 'result.json'), JSON.stringify(result, null, 2), 'utf8')
}

export function readResult(dialog: string, batchId: string): ImportResult | null {
  if (!isSafeBatchId(batchId)) return null
  const file = batchFile(dialog, batchId, 'result.json')
  if (!existsSync(file)) return null
  try { return JSON.parse(readFileSync(file, 'utf8')) as ImportResult } catch { return null }
}

/** 删批次（只删批次目录；已采纳的 `_源/媒体` 不动） */
export function removeBatch(dialog: string, batchId: string): void {
  if (!isSafeBatchId(batchId)) return
  try { rmSync(batchDir(dialog, batchId), { recursive: true, force: true }) } catch { /* 删不掉只多占空间 */ }
  const index = readImportIndex(dialog)
  writeImportIndex(dialog, { imports: index.imports.filter((x) => x.batchId !== batchId) })
}
