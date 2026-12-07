/**
 * 意见修订中心（MVP）核心管线（隶属 `docout` 层）。
 *
 * 职责：
 *  1. 多格式意见文本提取（粘贴文本 / .md / .txt / .docx（含批注模式）/ .pdf）；
 *  2. AI 结构化拆解（严格 JSON Schema，输入仅含目录表 + 意见原文，不读 200 节正文）；
 *  3. 代码侧 4 层确定性纠偏（纯函数，全量单测）：
 *     - 章节区间展开 + headingNumbersOf 编号硬反查；
 *     - 过滤幻觉 unitId / preNodeIds；
 *     - 全文关键词补漏扫描（复用 searchProjectCurrentContent）；
 *     - DAG 拓扑排序与分层波次计算；
 *  4. AI 现状诊断与口径草拟（只读）；
 *  5. 按 DAG 依赖顺序逐波定向修订（最小改动原则 + 版本链归档 + 锁保护）。
 *
 * 边界：本模块不直接 import `driver.ts`（避免跨层依赖 `schedule`），
 *       子代理执行通过 `SubagentRunner` 回调由路由层注入。
 */
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { outputAbs } from './artifact.js'
import { parseDocx, type ParsedImport } from './docimport.js'
import { buildOutline, headingNumbersOf } from './outline.js'
import {
  readRoundItems,
  roundDir,
  roundFile,
  writeRoundItems,
  type RevisionItem,
  type RevisionMode,
  type RevisionSourceKind,
  type RevisionTarget,
} from './revisionstore.js'
import { isDeliverableNode, type Board, type Unit } from './schema.js'
import { searchProjectCurrentContent } from './search.js'
import type { SpawnFn } from './spawn.js'
import { appendEvent, load, save, withLock } from './store.js'
import { archiveVersion, ensureFirstVersion } from './versions.js'

/* ---------------- 子代理注入契约 ---------------- */

export interface SubagentRunRequest {
  label: string
  prompt: string
  readOnly: boolean
  /** 只读模式下允许子代理读取的额外绝对路径（如 PDF 意见原件、各关联节当前产物） */
  allowReadPaths?: string[]
  /** 写入模式下允许子代理编辑的目标节点（仅限该节点产物） */
  writeUnit?: Unit
  outputSchema?: Record<string, unknown>
  timeoutMs?: number
}

export interface SubagentRunResult {
  ok: boolean
  structured?: unknown
  text?: string
  error?: string
}

export type SubagentRunner = (req: SubagentRunRequest) => Promise<SubagentRunResult>

/* ---------------- JSON Schemas ---------------- */

export const REVISION_PARSE_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          code: { type: 'string' },
          category: { type: 'string' },
          title: { type: 'string' },
          currentState: { type: 'string' },
          problem: { type: 'string' },
          suggestion: { type: 'string' },
          anchorQuote: { type: 'string' },
          chapterRefs: { type: 'array', items: { type: 'string' } },
          watchKeywords: { type: 'array', items: { type: 'string' } },
          mode: { type: 'string', enum: ['simple_replace', 'single_node', 'cross_section'] },
          preNodeIds: { type: 'array', items: { type: 'string' } },
          targetUnitIds: { type: 'array', items: { type: 'string' } },
        },
        required: ['code', 'title', 'problem', 'suggestion', 'chapterRefs', 'watchKeywords', 'mode'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
} as const

export const REVISION_DIAGNOSE_SCHEMA = {
  type: 'object',
  properties: {
    diagnosis: { type: 'string' },
    suggestedDecision: { type: 'string' },
  },
  required: ['diagnosis'],
  additionalProperties: false,
} as const

export const REVISION_APPLY_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
  },
  required: ['summary'],
  additionalProperties: false,
} as const

/* ---------------- 一、多格式意见提取 ---------------- */

export interface ExtractResult {
  ok: boolean
  sourceKind: RevisionSourceKind
  rawText: string
  readFromFile: boolean
  warnings: string[]
  error?: string
}

/** 将 parseDocx 结果转为文本：有未解决批注优先输出批注清单，否则按章节顺序输出 Markdown */
export function formatDocxForRevision(parsed: ParsedImport): { sourceKind: 'docx' | 'docx_comments'; rawText: string } {
  const unresolvedComments: Array<{ section: string; author: string; date: string; anchor: string; text: string }> = []
  for (const sec of parsed.sections) {
    const secLabel = sec.rawTitle.trim() !== '' ? sec.rawTitle.trim() : sec.title.trim()
    for (const c of sec.comments) {
      if (c.done === true) continue
      const text = c.text.trim()
      if (text === '') continue
      unresolvedComments.push({
        section: secLabel,
        author: c.author.trim() || '未知批注人',
        date: c.date.trim(),
        anchor: c.anchorText.trim(),
        text,
      })
    }
  }

  if (unresolvedComments.length > 0) {
    const lines: string[] = [
      '【Word 批注意见清单】（共 ' + String(unresolvedComments.length) + ' 条未解决批注）',
      '',
    ]
    unresolvedComments.forEach((c, idx) => {
      lines.push('### 批注 ' + String(idx + 1))
      if (c.section !== '') lines.push('- 所在章节：' + c.section)
      lines.push('- 批注人：' + c.author + (c.date !== '' ? '（' + c.date + '）' : ''))
      if (c.anchor !== '') lines.push('- 锚定原句：' + c.anchor)
      lines.push('- 批注正文：' + c.text)
      lines.push('')
    })
    return { sourceKind: 'docx_comments', rawText: lines.join('\n').trim() }
  }

  const parts: string[] = []
  for (const sec of parsed.sections) {
    const lv = Math.max(1, Math.min(6, sec.level || 1))
    const heading = sec.rawTitle.trim() !== '' ? sec.rawTitle.trim() : sec.title.trim()
    if (heading !== '') parts.push('#'.repeat(lv) + ' ' + heading)
    const body = sec.bodyMd.trim()
    if (body !== '') parts.push(body)
  }
  return { sourceKind: 'docx', rawText: parts.join('\n\n').trim() }
}

/** PDF 意见提取：不再调用本机 Python，交由 AI 直接读取 PDF 原文件 */
export async function extractPdfText(
  _pdfPath: string,
  _cwd: string,
  _spawnFn?: SpawnFn,
): Promise<{ text: string; warning?: string }> {
  return { text: '', warning: '纯 Node/TS 模式不调用外部 Python PDF 解析器，将由 AI 直接读取 PDF 原文件' }
}

/** 统一多格式意见文本提取入口 */
export async function extractRevisionSource(opts: {
  dialog: string
  roundId: string
  ext: string
  sourceAbs?: string
  pastedText?: string
  spawnFn?: SpawnFn
}): Promise<ExtractResult> {
  const ext = opts.ext.replace(/^\.+/, '').toLowerCase()
  const warnings: string[] = []

  if (ext === 'txt' || ext === 'md' || ext === 'markdown' || ext === '') {
    const rawText = String(opts.pastedText ?? '').replace(/\r\n/g, '\n').trim()
    if (rawText === '') return { ok: false, sourceKind: 'text', rawText: '', readFromFile: false, warnings, error: '意见文本为空' }
    return { ok: true, sourceKind: 'text', rawText, readFromFile: false, warnings }
  }

  if (ext === 'docx') {
    if (opts.sourceAbs == null || !existsSync(opts.sourceAbs)) {
      return { ok: false, sourceKind: 'docx', rawText: '', readFromFile: false, warnings, error: 'docx 源文件不存在' }
    }
    const mediaDir = join(roundDir(opts.dialog, opts.roundId), 'media')
    mkdirSync(mediaDir, { recursive: true })
    const parsed = await parseDocx({
      docxPath: opts.sourceAbs,
      mediaDir,
      mediaRel: '_源/意见修订/' + opts.roundId + '/media',
      ...(opts.spawnFn != null ? { spawn: opts.spawnFn } : {}),
    })
    if (!parsed.ok) {
      return { ok: false, sourceKind: 'docx', rawText: '', readFromFile: false, warnings, error: '解析 docx 失败：' + parsed.error }
    }
    if (parsed.parsed.warnings.length > 0) warnings.push(...parsed.parsed.warnings)
    const fmt = formatDocxForRevision(parsed.parsed)
    if (fmt.rawText === '') {
      return { ok: false, sourceKind: fmt.sourceKind, rawText: '', readFromFile: false, warnings, error: 'docx 中未提取到有效文本或批注' }
    }
    return { ok: true, sourceKind: fmt.sourceKind, rawText: fmt.rawText, readFromFile: false, warnings }
  }

  if (ext === 'pdf') {
    if (opts.sourceAbs == null || !existsSync(opts.sourceAbs)) {
      return { ok: false, sourceKind: 'pdf', rawText: '', readFromFile: false, warnings, error: 'pdf 源文件不存在' }
    }
    const res = await extractPdfText(opts.sourceAbs, opts.dialog, opts.spawnFn)
    if (res.warning != null) warnings.push(res.warning)
    const denseLen = res.text.replace(/\s+/g, '').length
    if (denseLen < 40) {
      warnings.push('PDF 提取文本过短（疑似扫描件），将标记为由 AI 直接读取原文件拆解')
      return { ok: true, sourceKind: 'pdf', rawText: '', readFromFile: true, warnings }
    }
    return { ok: true, sourceKind: 'pdf', rawText: res.text, readFromFile: false, warnings }
  }

  return { ok: false, sourceKind: 'text', rawText: '', readFromFile: false, warnings, error: '不支持的文件格式：.' + ext }
}

/* ---------------- 二、目录表构建与分批切分 ---------------- */

/** 生成极简高效目录表（前置表单/清单节点置顶 + 正文大纲章节） */
export function buildCatalogTable(board: Board): string {
  const nums = headingNumbersOf(board)
  const preLines: string[] = []
  for (const n of board.nodes) {
    if (n.status === 'canceled') continue
    if (n.type !== 'task') continue
    if (n.doc === false || n.form != null) {
      const kind = n.form != null ? '前置表单' : '前置清单/非正文'
      preLines.push(`(前置) | ${n.id} | ${n.title} | ${kind}`)
    }
  }

  const outline = buildOutline(board)
  const docLines: string[] = []
  for (const it of outline) {
    if (it.kind === 'figure') continue
    const num = nums.detail[it.id] ?? ''
    const kind = it.kind === 'module' ? '章节标题' : '正文节'
    docLines.push(`${num || '-'} | ${it.id} | ${it.title} | ${kind}`)
  }

  const parts: string[] = []
  if (preLines.length > 0) {
    parts.push('【前置表单 / 清单节点】（格式：编号 | unitId | 标题 | 类型）', ...preLines, '')
  }
  parts.push('【项目正文目录】（格式：真实章节号 | unitId | 标题 | 类型）', ...docLines)
  return parts.join('\n')
}

/** 超长意见原文按段落粗切（每批上限 maxChars，默认 18000 字） */
export function splitTextChunks(text: string, maxChars = 18000): string[] {
  const clean = text.trim()
  if (clean === '') return []
  if (clean.length <= maxChars) return [clean]
  const paras = clean.split(/\n{2,}/)
  const chunks: string[] = []
  let cur = ''
  for (const p of paras) {
    if (cur.length > 0 && cur.length + p.length + 2 > maxChars) {
      chunks.push(cur)
      cur = p
    } else {
      cur = cur === '' ? p : cur + '\n\n' + p
    }
    if (cur.length > maxChars) {
      // 单段超长按行切
      const lines = cur.split('\n')
      let buf = ''
      for (const line of lines) {
        if (buf.length > 0 && buf.length + line.length + 1 > maxChars) {
          chunks.push(buf)
          buf = line
        } else {
          buf = buf === '' ? line : buf + '\n' + line
        }
      }
      cur = buf
    }
  }
  if (cur.trim() !== '') chunks.push(cur)
  return chunks
}

/* ---------------- 三、代码侧 4 层确定性纠偏（纯函数） ---------------- */

const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

/** 中文数字转正整数（支持 1–99，如「七」→7、「十一」→11、「二十三」→23） */
export function parseCnInt(s: string): number | null {
  const t = s.trim()
  if (/^\d+$/.test(t)) return Number(t)
  if (t === '十') return 10
  if (t.length === 1 && CN_DIGIT[t] != null) return CN_DIGIT[t]
  const idx = t.indexOf('十')
  if (idx >= 0) {
    const left = t.slice(0, idx)
    const right = t.slice(idx + 1)
    const tens = left === '' ? 1 : CN_DIGIT[left]
    const ones = right === '' ? 0 : CN_DIGIT[right]
    if (tens != null && ones != null) return tens * 10 + ones
  }
  return null
}

/**
 * 展开单条章节引用为规范化编号列表。
 * 支持：
 *  - 区间：`4.8.1—4.8.7`、`4.8.1~4.8.7`、`4.8.1-4.8.7`、`4.8.1至4.8.7`、`4.8.1—7`、`4.1~4.3`
 *  - 章节描述：`第7章`、`第七章`、`第4.8节`
 *  - 单个编号：`4.2.5`、`1.5.1`、`4.8`
 */
export function expandChapterRef(rawRef: string): string[] {
  const s = rawRef
    .replace(/（[^）]*）|\([^)]*\)/g, '')
    .replace(/[，,、；;]/g, ' ')
    .trim()
  if (s === '') return []

  const out: string[] = []
  const push = (num: string): void => {
    const clean = num.replace(/\.+$/, '').trim()
    if (clean !== '' && !out.includes(clean)) out.push(clean)
  }

  // 1. 区间：如 4.8.1—4.8.7 / 4.8.1~4.8.7 / 4.8.1-4.8.7 / 4.8.1至4.8.7 / 4.8.1-7
  const rangeRe = /(\d+(?:\.\d+)*)\s*(?:—|–|－|-|~|～|至|到)\s*(\d+(?:\.\d+)*)/g
  let matchedAny = false
  for (const m of s.matchAll(rangeRe)) {
    matchedAny = true
    const startParts = m[1].split('.').map(Number)
    const endRaw = m[2].split('.').map(Number)
    let endParts: number[]
    if (endRaw.length === 1 && startParts.length > 1) {
      // 简写：4.8.1—7 → 4.8.1..4.8.7
      endParts = [...startParts.slice(0, -1), endRaw[0]]
    } else {
      endParts = endRaw
    }
    if (
      startParts.length === endParts.length
      && startParts.slice(0, -1).every((v, idx) => v === endParts[idx])
    ) {
      const prefix = startParts.slice(0, -1).join('.')
      const lo = startParts[startParts.length - 1]
      const hi = endParts[endParts.length - 1]
      if (Number.isInteger(lo) && Number.isInteger(hi) && hi >= lo && hi - lo <= 100) {
        for (let k = lo; k <= hi; k += 1) {
          push(prefix === '' ? String(k) : prefix + '.' + String(k))
        }
        continue
      }
    }
    push(m[1])
    push(m[2])
  }

  // 2. 中文「第X章 / 第X节」
  const cnChapRe = /第\s*([零〇一二两三四五六七八九十\d]+)\s*[章篇]/g
  for (const m of s.matchAll(cnChapRe)) {
    const n = parseCnInt(m[1])
    if (n != null && n >= 1) {
      matchedAny = true
      push(String(n))
    }
  }

  // 3. 单个点分编号（若上面未命中区间，或同一串里有额外编号如 "4.2.5 及 1.5.1"）
  const stripped = s.replace(rangeRe, ' ')
  const singleRe = /(?<![\d.])\d+(?:\.\d+)+(?![\d.])/g
  for (const m of stripped.matchAll(singleRe)) {
    matchedAny = true
    push(m[0])
  }

  // 4. 纯数字章号（如 "7"）
  if (!matchedAny && /^\d+$/.test(s)) {
    push(s)
  }

  return out
}

/**
 * 确定性纠偏第 1 层：根据 `chapterRefs` 对照 `headingNumbersOf(board)` 反查所有真实 task unitId。
 * 规则：
 *  - 只返回有效且未取消的 `type === 'task'` 节点；
 *  - 若引用的是章节前缀（如 `4.8` 或 `7`），自动包含该编号本身及所有 `4.8.*` / `7.*` 下的正文 task 节点；
 *  - 结果按大纲顺序去重返回。
 */
export function resolveChapterRefUnitIds(board: Board, chapterRefs: readonly string[]): string[] {
  const nums = headingNumbersOf(board).detail
  const taskById = new Map<string, Unit>()
  for (const n of board.nodes) {
    if (n.type === 'task' && n.status !== 'canceled' && !isDeliverableNode(board.nodes, n)) taskById.set(n.id, n)
  }

  const expanded: string[] = []
  for (const ref of chapterRefs) {
    for (const num of expandChapterRef(ref)) {
      if (!expanded.includes(num)) expanded.push(num)
    }
  }
  if (expanded.length === 0) return []

  // 按大纲顺序排列全部带编号的 task
  const outlineTasks: Array<{ id: string; num: string }> = []
  const seenOutline = new Set<string>()
  for (const it of buildOutline(board)) {
    if (it.kind !== 'task') continue
    const num = nums[it.id]
    if (num == null || num === '' || !taskById.has(it.id)) continue
    seenOutline.add(it.id)
    outlineTasks.push({ id: it.id, num })
  }
  for (const [id, num] of Object.entries(nums)) {
    if (seenOutline.has(id) || !taskById.has(id)) continue
    outlineTasks.push({ id, num })
  }

  const hit = new Set<string>()
  for (const refNum of expanded) {
    const prefix = refNum + '.'
    for (const t of outlineTasks) {
      if (t.num === refNum || t.num.startsWith(prefix)) {
        hit.add(t.id)
      }
    }
  }

  // 保持大纲顺序输出
  return outlineTasks.filter((t) => hit.has(t.id)).map((t) => t.id)
}

/**
 * 计算每个节点在项目 DAG 中的依赖深度（上游深度小，下游深度大；环安全）。
 */
export function computeDagDepths(board: Board): Map<string, number> {
  const byId = new Map<string, Unit>()
  for (const n of board.nodes) byId.set(n.id, n)
  const memo = new Map<string, number>()
  const visiting = new Set<string>()

  const depthOf = (id: string): number => {
    const cached = memo.get(id)
    if (cached != null) return cached
    if (visiting.has(id)) return 0
    visiting.add(id)
    const u = byId.get(id)
    let best = 0
    if (u != null && Array.isArray(u.deps)) {
      for (const dep of u.deps) {
        if (!byId.has(dep) || dep === id) continue
        const d = depthOf(dep) + 1
        if (d > best) best = d
      }
    }
    visiting.delete(id)
    memo.set(id, best)
    return best
  }

  for (const n of board.nodes) depthOf(n.id)
  return memo
}

/**
 * 确定性纠偏第 4 层：按项目 DAG 依赖顺序对 `targets` 排序（上游在前、下游在后；同层按大纲/板子序）。
 */
export function sortTargetsByDag(targets: readonly RevisionTarget[], board: Board): RevisionTarget[] {
  if (targets.length <= 1) return targets.map((t) => ({ ...t }))
  const depths = computeDagDepths(board)
  const boardOrder = new Map<string, number>()
  board.nodes.forEach((n, idx) => boardOrder.set(n.id, idx))

  // 计算所选子图内的传递依赖，确保只要 B 直接或间接依赖 A，A 一定排在 B 前面
  const byId = new Map<string, Unit>()
  for (const n of board.nodes) byId.set(n.id, n)
  const idSet = new Set(targets.map((t) => t.unitId))
  const inDeg = new Map<string, number>()
  const adj = new Map<string, Set<string>>()
  for (const id of idSet) {
    inDeg.set(id, 0)
    adj.set(id, new Set())
  }

  // 对每个目标节点求其在全图中的所有上游祖先，若祖先也在 idSet 内则连边 ancestor → id
  const ancestorsOf = (startId: string): Set<string> => {
    const res = new Set<string>()
    const stack = [...(byId.get(startId)?.deps ?? [])]
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (cur === startId || res.has(cur)) continue
      res.add(cur)
      const u = byId.get(cur)
      if (u != null && Array.isArray(u.deps)) {
        for (const d of u.deps) {
          if (!res.has(d)) stack.push(d)
        }
      }
    }
    return res
  }

  for (const id of idSet) {
    const ancs = ancestorsOf(id)
    for (const anc of ancs) {
      if (!idSet.has(anc)) continue
      const set = adj.get(anc)!
      if (!set.has(id)) {
        set.add(id)
        inDeg.set(id, (inDeg.get(id) ?? 0) + 1)
      }
    }
  }

  const cmp = (a: string, b: string): number => {
    const da = depths.get(a) ?? 0
    const db = depths.get(b) ?? 0
    if (da !== db) return da - db
    return (boardOrder.get(a) ?? 999999) - (boardOrder.get(b) ?? 999999)
  }

  const targetMap = new Map<string, RevisionTarget>()
  for (const t of targets) targetMap.set(t.unitId, { ...t })

  const ready = [...idSet].filter((id) => (inDeg.get(id) ?? 0) === 0).sort(cmp)
  const orderedIds: string[] = []
  while (ready.length > 0) {
    const cur = ready.shift()!
    orderedIds.push(cur)
    for (const next of adj.get(cur) ?? []) {
      const d = (inDeg.get(next) ?? 1) - 1
      inDeg.set(next, d)
      if (d === 0) {
        ready.push(next)
        ready.sort(cmp)
      }
    }
  }

  // 若存在环，补齐剩余节点
  if (orderedIds.length < idSet.size) {
    const placed = new Set(orderedIds)
    const rest = [...idSet].filter((id) => !placed.has(id)).sort(cmp)
    orderedIds.push(...rest)
  }

  return orderedIds.map((id) => targetMap.get(id)!).filter(Boolean)
}

/**
 * 将需要修订的节点按 DAG 拓扑分层为逐波队列（同一波内无相互依赖，上游波先完成再启动下一波）。
 */
export function groupTargetsByDagWaves(unitIds: readonly string[], board: Board): string[][] {
  const uniqueIds = [...new Set(unitIds)]
  if (uniqueIds.length === 0) return []
  const byId = new Map<string, Unit>()
  for (const n of board.nodes) byId.set(n.id, n)
  const boardOrder = new Map<string, number>()
  board.nodes.forEach((n, idx) => boardOrder.set(n.id, idx))

  const idSet = new Set(uniqueIds)
  const inDeg = new Map<string, number>()
  const adj = new Map<string, Set<string>>()
  for (const id of idSet) {
    inDeg.set(id, 0)
    adj.set(id, new Set())
  }

  const ancestorsOf = (startId: string): Set<string> => {
    const res = new Set<string>()
    const stack = [...(byId.get(startId)?.deps ?? [])]
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (cur === startId || res.has(cur)) continue
      res.add(cur)
      const u = byId.get(cur)
      if (u != null && Array.isArray(u.deps)) {
        for (const d of u.deps) {
          if (!res.has(d)) stack.push(d)
        }
      }
    }
    return res
  }

  for (const id of idSet) {
    for (const anc of ancestorsOf(id)) {
      if (!idSet.has(anc)) continue
      const set = adj.get(anc)!
      if (!set.has(id)) {
        set.add(id)
        inDeg.set(id, (inDeg.get(id) ?? 0) + 1)
      }
    }
  }

  const waves: string[][] = []
  const placed = new Set<string>()
  let frontier = [...idSet]
    .filter((id) => (inDeg.get(id) ?? 0) === 0)
    .sort((a, b) => (boardOrder.get(a) ?? 999999) - (boardOrder.get(b) ?? 999999))

  while (frontier.length > 0) {
    waves.push(frontier)
    const nextFrontier: string[] = []
    for (const cur of frontier) {
      placed.add(cur)
      for (const nxt of adj.get(cur) ?? []) {
        const d = (inDeg.get(nxt) ?? 1) - 1
        inDeg.set(nxt, d)
        if (d === 0) nextFrontier.push(nxt)
      }
    }
    frontier = nextFrontier.sort((a, b) => (boardOrder.get(a) ?? 999999) - (boardOrder.get(b) ?? 999999))
  }

  // 环兜底
  const remaining = [...idSet]
    .filter((id) => !placed.has(id))
    .sort((a, b) => (boardOrder.get(a) ?? 999999) - (boardOrder.get(b) ?? 999999))
  if (remaining.length > 0) waves.push(remaining)

  return waves
}

export interface RawParsedRevisionItem {
  code?: string
  category?: string
  title?: string
  currentState?: string
  problem?: string
  suggestion?: string
  anchorQuote?: string
  chapterRefs?: string[]
  watchKeywords?: string[]
  mode?: RevisionMode
  preNodeIds?: string[]
  targetUnitIds?: string[]
}

/**
 * 代码侧 4 层确定性纠偏总入口（纯函数，不调用 AI，不写盘）：
 *  1. 章节区间展开 + headingNumbersOf 编号硬反查（source: 'chapter_ref', selected: true）；
 *  2. 过滤幻觉 ID（仅保留 board.nodes 中存在的有效 task 节点，source: 'ai', selected: true）；
 *  3. 全文关键词补漏扫描（命中但未在 targets 中的节点追加为 source: 'keyword_hit', selected: false）；
 *  4. DAG 拓扑排序（从上游到下游）。
 */
export function reconcileRevisionItems(
  rawItems: readonly RawParsedRevisionItem[],
  board: Board,
  projectDir?: string,
): RevisionItem[] {
  const validTasks = new Set<string>()
  const validAll = new Set<string>()
  for (const n of board.nodes) {
    if (n.status === 'canceled' || isDeliverableNode(board.nodes, n)) continue
    validAll.add(n.id)
    if (n.type === 'task') validTasks.add(n.id)
  }

  return rawItems.map((raw, idx) => {
    const chapterRefs = Array.isArray(raw.chapterRefs)
      ? [...new Set(raw.chapterRefs.map((s) => String(s ?? '').trim()).filter(Boolean))]
      : []
    const watchKeywords = Array.isArray(raw.watchKeywords)
      ? [...new Set(raw.watchKeywords.map((s) => String(s ?? '').trim()).filter(Boolean))]
      : []

    const targetMap = new Map<string, RevisionTarget>()

    // 第 1 层：章节区间展开 + 编号硬反查
    for (const uid of resolveChapterRefUnitIds(board, chapterRefs)) {
      if (!validTasks.has(uid)) continue
      targetMap.set(uid, {
        unitId: uid,
        source: 'chapter_ref',
        selected: true,
        status: 'pending',
      })
    }

    // 第 2 层：过滤幻觉 ID，保留合法 AI 映射
    if (Array.isArray(raw.targetUnitIds)) {
      for (const rawUid of raw.targetUnitIds) {
        const uid = String(rawUid ?? '').trim()
        if (!validTasks.has(uid) || targetMap.has(uid)) continue
        targetMap.set(uid, {
          unitId: uid,
          source: 'ai',
          selected: true,
          status: 'pending',
        })
      }
    }

    // 第 3 层：全文关键词补漏扫描（仅在提供了 projectDir 时扫描磁盘当前版本）
    if (projectDir != null && projectDir !== '' && watchKeywords.length > 0) {
      for (const kw of watchKeywords) {
        if (kw.length < 2) continue
        const sr = searchProjectCurrentContent(projectDir, board, {
          query: kw,
          contentOnly: true,
          maxNodes: 50,
          maxSnippetsPerNode: 1,
        })
        for (const hit of sr.items) {
          if (!validTasks.has(hit.id) || targetMap.has(hit.id)) continue
          targetMap.set(hit.id, {
            unitId: hit.id,
            source: 'keyword_hit',
            selected: false,
            status: 'pending',
          })
        }
      }
    }

    // 过滤幻觉 preNodeIds
    const preNodeIds = Array.isArray(raw.preNodeIds)
      ? [...new Set(raw.preNodeIds.map((s) => String(s ?? '').trim()).filter((id) => validAll.has(id)))]
      : []

    // 第 4 层：DAG 拓扑排序
    const sortedTargets = sortTargetsByDag([...targetMap.values()], board)

    const validMode: RevisionMode = raw.mode === 'simple_replace' || raw.mode === 'single_node' || raw.mode === 'cross_section'
      ? raw.mode
      : (sortedTargets.filter((t) => t.selected).length > 1 ? 'cross_section' : 'single_node')

    const code = String(raw.code ?? '').trim() || ('意见' + String(idx + 1))
    const item: RevisionItem = {
      id: 'rev-' + String(idx + 1),
      code,
      category: String(raw.category ?? '').trim(),
      title: String(raw.title ?? '').trim() || code,
      currentState: String(raw.currentState ?? '').trim(),
      problem: String(raw.problem ?? '').trim(),
      suggestion: String(raw.suggestion ?? '').trim(),
      chapterRefs,
      watchKeywords,
      mode: validMode,
      preNodeIds,
      targets: sortedTargets,
      decision: '',
      status: 'open',
    }
    if (typeof raw.anchorQuote === 'string' && raw.anchorQuote.trim() !== '') {
      item.anchorQuote = raw.anchorQuote.trim()
    }
    return item
  })
}

/* ---------------- 四、AI 拆解提示词与执行 ---------------- */

export function buildParsePrompt(opts: {
  catalog: string
  chunkText?: string
  sourceFileAbs?: string
  chunkIndex?: number
  totalChunks?: number
}): string {
  const lines: string[] = [
    '你是方案评审意见结构化拆解助手（只读模式，不修改任何文件）。',
    '请根据下方「项目目录表」与「评审意见原文」，忠实拆解每一条独立修改意见。',
    '',
    '【硬约束】',
    '1. 严禁编造、合并遗漏或篡改业主/专家意见原话；忠实提取每条意见的初设现状、存在问题、修改建议。',
    '2. `chapterRefs` 必须保留原文中提及的所有章节号或范围（如 "4.8.1—4.8.7"、"4.2.5"、"1.5.1"、"第7章"）。',
    '3. `watchKeywords` 提取该意见涉及的关键旧口径数字、指标、单位或专有名词（如 "52万"、"21.7万"、"12000条"），用于后续全文补漏扫描。',
    '4. `targetUnitIds` 从下方项目目录表中挑选受影响的正文 `unitId`（只填目录表里存在的 `unitId`，宁缺毋滥，不要编造）。',
    '5. `preNodeIds` 若该意见涉及需先调整的前置表单/清单节点，填入目录表顶部对应的 `unitId`。',
    '6. `mode` 自动分流：`simple_replace`（纯措辞/名称/单一数字全局替换即可）、`single_node`（仅改单节）、`cross_section`（跨节数据/口径联动）。',
    '7. 若原文来自 Word 批注，把「批注人 + 锚定原句」填入 `anchorQuote`。',
    '8. 仅通过 structured_output 返回符合 schema 的 JSON `{ "items": [...] }`。',
    '',
    opts.catalog,
    '',
  ]

  if (opts.sourceFileAbs != null && opts.sourceFileAbs !== '') {
    lines.push(
      '【评审意见原文件（请先读取该文件内容再拆解）】',
      opts.sourceFileAbs,
    )
  } else {
    const hdr = opts.totalChunks != null && opts.totalChunks > 1
      ? `【评审意见原文（第 ${String((opts.chunkIndex ?? 0) + 1)}/${String(opts.totalChunks)} 段）】`
      : '【评审意见原文】'
    lines.push(hdr, opts.chunkText ?? '')
  }

  return lines.join('\n')
}

function extractParsedItems(structured: unknown): RawParsedRevisionItem[] | null {
  if (structured == null || typeof structured !== 'object' || Array.isArray(structured)) return null
  const rec = structured as Record<string, unknown>
  if (!Array.isArray(rec.items)) return null
  return rec.items.filter((x): x is RawParsedRevisionItem => x != null && typeof x === 'object' && !Array.isArray(x))
}

/** 执行「AI 拆解 + 4 层确定性纠偏」 */
export async function parseAndReconcileRevision(opts: {
  projectDir: string
  board: Board
  rawText: string
  readFromFile: boolean
  sourceFileAbs?: string
  runSubagent: SubagentRunner
}): Promise<{ ok: true; items: RevisionItem[] } | { ok: false; error: string }> {
  const catalog = buildCatalogTable(opts.board)
  const rawItems: RawParsedRevisionItem[] = []

  if (opts.readFromFile) {
    if (opts.sourceFileAbs == null || opts.sourceFileAbs === '') {
      return { ok: false, error: '标记为读原文件但缺少源文件路径' }
    }
    const prompt = buildParsePrompt({ catalog, sourceFileAbs: opts.sourceFileAbs })
    const r = await opts.runSubagent({
      label: 'rev-parse-file',
      prompt,
      readOnly: true,
      allowReadPaths: [opts.sourceFileAbs],
      outputSchema: REVISION_PARSE_SCHEMA as unknown as Record<string, unknown>,
      timeoutMs: 240000,
    })
    if (!r.ok) return { ok: false, error: r.error ?? 'AI 拆解失败' }
    const parsed = extractParsedItems(r.structured)
    if (parsed == null) return { ok: false, error: 'AI 拆解回执结构无效' }
    rawItems.push(...parsed)
  } else {
    const chunks = splitTextChunks(opts.rawText, 18000)
    if (chunks.length === 0) return { ok: false, error: '无可拆解的意见文本' }
    for (let i = 0; i < chunks.length; i += 1) {
      const prompt = buildParsePrompt({
        catalog,
        chunkText: chunks[i],
        chunkIndex: i,
        totalChunks: chunks.length,
      })
      const r = await opts.runSubagent({
        label: 'rev-parse-' + String(i + 1),
        prompt,
        readOnly: true,
        outputSchema: REVISION_PARSE_SCHEMA as unknown as Record<string, unknown>,
        timeoutMs: 240000,
      })
      if (!r.ok) return { ok: false, error: r.error ?? ('AI 拆解第 ' + String(i + 1) + ' 段失败') }
      const parsed = extractParsedItems(r.structured)
      if (parsed == null) return { ok: false, error: 'AI 拆解第 ' + String(i + 1) + ' 段回执结构无效' }
      rawItems.push(...parsed)
    }
  }

  const items = reconcileRevisionItems(rawItems, opts.board, opts.projectDir)
  return { ok: true, items }
}

/* ---------------- 五、AI 现状诊断与口径草拟 ---------------- */

export function buildDiagnosePrompt(opts: {
  item: RevisionItem
  targetPaths: Array<{ num: string; unitId: string; title: string; absPath: string }>
  prePaths: Array<{ unitId: string; title: string; absPath: string }>
}): string {
  const it = opts.item
  const lines: string[] = [
    '你是方案修订现状核对与口径顾问（只读模式，严禁修改任何文件）。',
    '请读取下方各关联节点的当前正文文件，核对与业主意见相关的真实数字、指标、表格与口径冲突，给出 1–2 个清晰可执行的统一修订口径方案。',
    '',
    '【评审意见】',
    `- 编号：${it.code}${it.category ? '（' + it.category + '）' : ''}`,
    `- 摘要：${it.title}`,
  ]
  if (it.anchorQuote) lines.push('- 批注锚点：' + it.anchorQuote)
  if (it.currentState) lines.push('- 初设现状：' + it.currentState)
  if (it.problem) lines.push('- 存在问题：' + it.problem)
  if (it.suggestion) lines.push('- 修改建议：' + it.suggestion)
  if (it.chapterRefs.length > 0) lines.push('- 提及章节：' + it.chapterRefs.join('、'))
  if (it.watchKeywords.length > 0) lines.push('- 关注关键词：' + it.watchKeywords.join('、'))

  if (opts.prePaths.length > 0) {
    lines.push('', '【相关前置表单 / 清单文件（只读）】')
    for (const p of opts.prePaths) lines.push(`- ${p.unitId} ${p.title}：${p.absPath}`)
  }

  lines.push('', '【已勾选关联节点当前产物（请逐一读取核对）】')
  if (opts.targetPaths.length === 0) {
    lines.push('（当前尚无已勾选且已生成的关联节点文件）')
  } else {
    for (const t of opts.targetPaths) {
      lines.push(`- ${t.num ? t.num + ' ' : ''}${t.title}（${t.unitId}）：${t.absPath}`)
    }
  }

  lines.push(
    '',
    '【输出要求】',
    '通过 structured_output 返回 `{ "diagnosis": "...", "suggestedDecision": "..." }`：',
    '1. `diagnosis`：用清晰的分点列出：① 当前各节现状与真实数字/口径差异对照；② 1–2 个可选统一修订方案及利弊；③ 若需先调前置表单/清单请明确指出。',
    '2. `suggestedDecision`：给出最推荐的一段「拍板修订口径指令」（可直接填入拍板框供下游 AI 执行，写清统一后的具体数字、口径、保留/删改范围）。',
  )
  return lines.join('\n')
}

export async function diagnoseRevisionItem(opts: {
  projectDir: string
  board: Board
  item: RevisionItem
  runSubagent: SubagentRunner
}): Promise<{ ok: true; diagnosis: string; suggestedDecision?: string } | { ok: false; error: string }> {
  const nums = headingNumbersOf(opts.board).detail
  const byId = new Map<string, Unit>()
  for (const n of opts.board.nodes) byId.set(n.id, n)

  const allowReadPaths: string[] = []
  const targetPaths: Array<{ num: string; unitId: string; title: string; absPath: string }> = []
  for (const t of opts.item.targets) {
    if (!t.selected) continue
    const u = byId.get(t.unitId)
    if (u == null || !u.output) continue
    const abs = outputAbs(opts.projectDir, u.output)
    if (abs !== '' && existsSync(abs)) {
      allowReadPaths.push(abs)
      targetPaths.push({ num: nums[u.id] ?? '', unitId: u.id, title: u.title, absPath: abs })
    }
  }

  const prePaths: Array<{ unitId: string; title: string; absPath: string }> = []
  for (const pid of opts.item.preNodeIds) {
    const u = byId.get(pid)
    if (u == null || !u.output) continue
    const abs = outputAbs(opts.projectDir, u.output)
    if (abs !== '' && existsSync(abs)) {
      allowReadPaths.push(abs)
      prePaths.push({ unitId: u.id, title: u.title, absPath: abs })
    }
  }

  const prompt = buildDiagnosePrompt({ item: opts.item, targetPaths, prePaths })
  const r = await opts.runSubagent({
    label: 'rev-diag-' + opts.item.id,
    prompt,
    readOnly: true,
    allowReadPaths,
    outputSchema: REVISION_DIAGNOSE_SCHEMA as unknown as Record<string, unknown>,
    timeoutMs: 180000,
  })
  if (!r.ok) return { ok: false, error: r.error ?? 'AI 现状诊断失败' }
  const rec = r.structured != null && typeof r.structured === 'object' && !Array.isArray(r.structured)
    ? (r.structured as Record<string, unknown>)
    : null
  const diagnosis = rec != null && typeof rec.diagnosis === 'string' && rec.diagnosis.trim() !== ''
    ? rec.diagnosis.trim()
    : (typeof r.text === 'string' ? r.text.trim() : '')
  if (diagnosis === '') return { ok: false, error: 'AI 未返回有效诊断内容' }
  const suggestedDecision = rec != null && typeof rec.suggestedDecision === 'string' && rec.suggestedDecision.trim() !== ''
    ? rec.suggestedDecision.trim()
    : undefined
  return { ok: true, diagnosis, suggestedDecision }
}

/* ---------------- 六、按 DAG 依赖顺序定向修订（最小改动） ---------------- */

export function buildTargetedRevisePrompt(opts: {
  item: RevisionItem
  unit: Unit
  headingNum: string
  outputPathAbs: string
  upstreamSummaries: Array<{ headingNum: string; unitId: string; title: string; summary: string; absPath?: string }>
}): string {
  const it = opts.item
  const lines: string[] = [
    '你是方案定向修订写手，正在执行【最小改动定向修订】（绝不是推倒重写）。',
    '',
    '【目标文件（仅允许编辑此文件）】',
    `- 节点：${opts.headingNum ? opts.headingNum + ' ' : ''}${opts.unit.title}（${opts.unit.id}）`,
    `- 文件路径：${opts.outputPathAbs}`,
    '',
    '【最高优先级硬约束：用户拍板的统一修订口径】',
    it.decision.trim(),
    '',
    '【对应评审意见原文】',
    `- 编号：${it.code}${it.category ? '（' + it.category + '）' : ''}`,
    `- 摘要：${it.title}`,
  ]
  if (it.anchorQuote) lines.push('- 批注锚点：' + it.anchorQuote)
  if (it.currentState) lines.push('- 初设现状：' + it.currentState)
  if (it.problem) lines.push('- 存在问题：' + it.problem)
  if (it.suggestion) lines.push('- 修改建议：' + it.suggestion)

  if (opts.upstreamSummaries.length > 0) {
    lines.push('', '【本轮同条意见上游已改节点的改动摘要（请严格与上游最新口径/数据保持一致）】')
    for (const u of opts.upstreamSummaries) {
      lines.push(`- ${u.headingNum ? u.headingNum + ' ' : ''}${u.title}（${u.unitId}）：${u.summary}${u.absPath ? '（最新正文：' + u.absPath + '）' : ''}`)
    }
  }

  lines.push(
    '',
    '【最小改动原则（必须严格遵守）】',
    '1. 先读取目标文件的完整当前正文。',
    '2. 仅修改与本条评审意见及用户拍板口径直接相关的数据、测算、表格行/列和表述。',
    '3. 与本条意见无关的段落、标题层级、表格结构和格式必须尽量逐字保留，禁止大段重写或无故删改。',
    '4. 写回目标文件后，通过 structured_output 返回 `{ "summary": "..." }`，用 50–150 字简明说明本节具体改了哪些位置与数值。',
  )
  return lines.join('\n')
}

/** 原子更新 items.json 中的某条意见并持久化 */
function patchRoundItem(
  dialog: string,
  roundId: string,
  itemId: string,
  mutator: (item: RevisionItem) => void,
): RevisionItem | null {
  const items = readRoundItems(dialog, roundId)
  const hit = items.find((x) => x.id === itemId)
  if (hit == null) return null
  mutator(hit)
  writeRoundItems(dialog, roundId, items)
  return hit
}

export interface ApplyRevisionResult {
  ok: boolean
  waves: string[][]
  doneCount: number
  failedCount: number
  error?: string
}

/**
 * 对单条意见中 `selected === true` 的关联节点执行按 DAG 拓扑分层的逐波最小改动修订。
 * 每完成一节立即落盘归档新版本并更新 items.json，供前端轮询展示实时进度。
 */
export async function applyRevisionItem(opts: {
  projectDir: string
  roundId: string
  itemId: string
  board?: Board
  runSubagent: SubagentRunner
  onProgress?: () => void
}): Promise<ApplyRevisionResult> {
  const { projectDir, roundId, itemId } = opts
  const items = readRoundItems(projectDir, roundId)
  const item = items.find((x) => x.id === itemId)
  if (item == null) {
    return { ok: false, waves: [], doneCount: 0, failedCount: 0, error: '未找到指定意见：' + itemId }
  }
  if (item.decision.trim() === '') {
    return { ok: false, waves: [], doneCount: 0, failedCount: 0, error: '请先填写「修订口径拍板」指令再执行修订' }
  }

  const selectedIds = item.targets.filter((t) => t.selected).map((t) => t.unitId)
  if (selectedIds.length === 0) {
    return { ok: false, waves: [], doneCount: 0, failedCount: 0, error: '未勾选任何关联节点' }
  }

  const initialBoard = opts.board ?? load(projectDir).board
  const waves = groupTargetsByDagWaves(selectedIds, initialBoard)
  const nums = headingNumbersOf(initialBoard).detail

  // 标记本条意见进入 revising，重置选中目标为 pending
  patchRoundItem(projectDir, roundId, itemId, (it) => {
    it.status = 'revising'
    for (const t of it.targets) {
      if (!t.selected) continue
      t.status = 'pending'
      delete t.error
    }
  })
  opts.onProgress?.()

  const completedSummaries: Array<{ headingNum: string; unitId: string; title: string; summary: string; absPath?: string }> = []
  let doneCount = 0
  let failedCount = 0

  for (const wave of waves) {
    // 同一波内的节点可依次或并发执行；为了确保读盘/归档/状态写入稳定无竞争，逐波内顺序执行（波次严格遵守 DAG 上游优先）
    for (const uid of wave) {
      const boardNow = load(projectDir).board
      const unit = boardNow.nodes.find((n) => n.id === uid)
      if (unit == null || unit.type !== 'task') {
        failedCount += 1
        patchRoundItem(projectDir, roundId, itemId, (it) => {
          const t = it.targets.find((x) => x.unitId === uid)
          if (t != null) {
            t.status = 'failed'
            t.error = '节点不存在或非正文节点'
          }
        })
        continue
      }
      if (unit.status === 'doing') {
        failedCount += 1
        patchRoundItem(projectDir, roundId, itemId, (it) => {
          const t = it.targets.find((x) => x.unitId === uid)
          if (t != null) {
            t.status = 'failed'
            t.error = '节点正在生成中（doing），已跳过以避免冲突'
          }
        })
        continue
      }

      const relOut = (unit.output ?? '').trim()
      const absOut = relOut === '' ? '' : outputAbs(projectDir, relOut)
      if (absOut === '' || !existsSync(absOut)) {
        failedCount += 1
        patchRoundItem(projectDir, roundId, itemId, (it) => {
          const t = it.targets.find((x) => x.unitId === uid)
          if (t != null) {
            t.status = 'failed'
            t.error = '该节点尚未生成正文文件，无法定向修订'
          }
        })
        continue
      }

      // 修订前确保基线版本存在并记录 fromVer
      let fromVer = unit.outputVersion?.n ?? 0
      try {
        await withLock(projectDir, () => {
          const cur = load(projectDir).board
          const node = cur.nodes.find((n) => n.id === uid)
          if (node == null) return
          if (node.outputVersion == null || node.outputVersion.n < 1) {
            const ensured = ensureFirstVersion(projectDir, node)
            if (ensured != null && ensured.ok) {
              fromVer = ensured.n
              save(projectDir, cur, { actor: 'solution:revision' })
            }
          } else {
            fromVer = node.outputVersion.n
          }
        })
      } catch { /* 基线补齐失败不阻塞 */ }

      patchRoundItem(projectDir, roundId, itemId, (it) => {
        const t = it.targets.find((x) => x.unitId === uid)
        if (t != null) {
          t.status = 'running'
          if (fromVer >= 1) t.fromVer = fromVer
          delete t.error
        }
      })
      opts.onProgress?.()

      const latestItem = readRoundItems(projectDir, roundId).find((x) => x.id === itemId) ?? item
      const prompt = buildTargetedRevisePrompt({
        item: latestItem,
        unit,
        headingNum: nums[uid] ?? '',
        outputPathAbs: absOut,
        upstreamSummaries: completedSummaries,
      })

      const allowReadPaths = [
        absOut,
        ...completedSummaries.map((s) => s.absPath).filter((p): p is string => Boolean(p)),
      ]

      const r = await opts.runSubagent({
        label: 'rev-apply-' + uid,
        prompt,
        readOnly: false,
        writeUnit: unit,
        allowReadPaths,
        outputSchema: REVISION_APPLY_SCHEMA as unknown as Record<string, unknown>,
        timeoutMs: 240000,
      })

      if (!r.ok) {
        failedCount += 1
        patchRoundItem(projectDir, roundId, itemId, (it) => {
          const t = it.targets.find((x) => x.unitId === uid)
          if (t != null) {
            t.status = 'failed'
            t.error = r.error ?? '定向修订执行失败'
          }
        })
        continue
      }

      const rec = r.structured != null && typeof r.structured === 'object' && !Array.isArray(r.structured)
        ? (r.structured as Record<string, unknown>)
        : null
      const summary = rec != null && typeof rec.summary === 'string' && rec.summary.trim() !== ''
        ? rec.summary.trim()
        : '已完成定向修订'

      // 归档新版本并落盘
      let toVer = fromVer
      let archiveErr = ''
      try {
        await withLock(projectDir, () => {
          const cur = load(projectDir).board
          const node = cur.nodes.find((n) => n.id === uid)
          if (node == null) { archiveErr = '节点在归档时已不存在'; return }
          if (node.status === 'doing') { archiveErr = '节点已被其他任务占用（doing）'; return }
          const noteSummary = (summary || latestItem.title || '').trim().slice(0, 60)
          const revNote = '意见修订 · ' + latestItem.code + (noteSummary !== '' ? '：' + noteSummary : '')
          const arch = archiveVersion(projectDir, node, 'manual', node.attempts ?? 0, { note: revNote })
          if (!arch.ok) {
            archiveErr = arch.error ?? '归档新版本失败'
            return
          }
          toVer = arch.n
          save(projectDir, cur, { actor: 'solution:revision' })
          appendEvent(projectDir, {
            kind: 'revision_apply',
            roundId,
            itemId,
            id: uid,
            fromVer,
            toVer,
            unchanged: arch.unchanged,
          })
        })
      } catch (e) {
        archiveErr = e instanceof Error ? e.message : String(e)
      }

      if (archiveErr !== '') {
        failedCount += 1
        patchRoundItem(projectDir, roundId, itemId, (it) => {
          const t = it.targets.find((x) => x.unitId === uid)
          if (t != null) {
            t.status = 'failed'
            t.error = archiveErr
          }
        })
        continue
      }

      doneCount += 1
      completedSummaries.push({
        headingNum: nums[uid] ?? '',
        unitId: uid,
        title: unit.title,
        summary,
        absPath: absOut,
      })

      patchRoundItem(projectDir, roundId, itemId, (it) => {
        const t = it.targets.find((x) => x.unitId === uid)
        if (t != null) {
          t.status = 'done'
          if (fromVer >= 1) t.fromVer = fromVer
          if (toVer >= 1) t.toVer = toVer
          t.summary = summary
          delete t.error
        }
      })
      opts.onProgress?.()
    }
  }

  // 收尾：更新该条意见状态
  patchRoundItem(projectDir, roundId, itemId, (it) => {
    it.status = doneCount > 0 ? 'reviewing' : 'open'
  })
  opts.onProgress?.()

  return {
    ok: doneCount > 0 || failedCount === 0,
    waves,
    doneCount,
    failedCount,
  }
}

export { roundFile }
