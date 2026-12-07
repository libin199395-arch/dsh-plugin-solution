/**
 * 项目级池子配置（V1.0 §8）：`<项目>/.plan-board/slots.json` 的 write/review/host。
 *
 * 首页「池子」按钮改这里，driver 每波现读；缺省跟随插件配置（deps.slots）。
 * 只认三个整数（1–64）；坏文件按未设置处理，不让一个坏 JSON 把开工打挂。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileSyncRetry } from './fsretry.js'

export interface SlotsConf { write: number; review: number; host: number }

const FILE = 'slots.json'
const LIMIT = 64

const clamp = (n: unknown): number | undefined => {
  const v = Math.trunc(Number(n))
  if (!Number.isFinite(v) || v < 1 || v > LIMIT) return undefined
  return v
}

export function readSlotsConf(project: string): Partial<SlotsConf> {
  const p = join(project, '.plan-board', FILE)
  if (!existsSync(p)) return {}
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
    const out: Partial<SlotsConf> = {}
    const w = clamp(raw.write)
    const r = clamp(raw.review)
    const h = clamp(raw.host)
    if (w !== undefined) out.write = w
    if (r !== undefined) out.review = r
    if (h !== undefined) out.host = h
    return out
  } catch { return {} }
}

/** 合并式写入：没传的键保持原值；null = 删掉该键（回到插件配置）。 */
export function writeSlotsConf(project: string, patch: Partial<Record<keyof SlotsConf, number | null>>): Partial<SlotsConf> {
  const cur = readSlotsConf(project)
  const next: Partial<SlotsConf> = { ...cur }
  for (const key of ['write', 'review', 'host'] as const) {
    if (!(key in patch)) continue
    const v = patch[key]
    if (v == null) delete next[key]
    else {
      const c = clamp(v)
      if (c === undefined) throw new Error(key + ' 必须是 1–' + String(LIMIT) + ' 的整数')
      next[key] = c
    }
  }
  writeFileSyncRetry(join(project, '.plan-board', FILE), JSON.stringify(next, null, 2) + '\n', 'utf8')
  return next
}
