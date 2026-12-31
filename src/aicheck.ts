/**
 * AI审核（R3）：只出结论，不碰进程、不碰状态机。
 *
 * 边界（硬约束）：
 *  - **纯函数**：不 import 任何进程模块、不 spawn、不读盘、不写盘。
 *  - 输入：产物路径（含附加产物/图产物）、本节素材/上游依赖只读路径、用户补充交代、审核清单。
 *  - 裁决一律 fail-closed：回执坏 / pass 非布尔 / items 结构坏 / 不通过却没理由
 *    → `ok:false, pass:false, error`；脚本已失败而 AI 判通过 → 强制 `pass:false`。
 *  - 本模块不改 `status`、不阻塞人确认；AI 不可用只记 `pass:false` + error。
 */

/** AI审核回执的 structured_output schema：`{ pass, items[] }` */
export const AUDIT_VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    pass: { type: 'boolean' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { where: { type: 'string' }, issue: { type: 'string' }, fix: { type: 'string' } },
        required: ['issue'],
        additionalProperties: false,
      },
    },
  },
  required: ['pass', 'items'],
  additionalProperties: false,
} as const

/** 一条 AI审核意见 */
export interface AuditItem {
  where?: string
  issue: string
  fix?: string
}

/** 交给 AI 的脚本运行结果（旧链路 / 节点包脚本池共用） */
export interface AuditCheck {
  id: string
  ok: boolean
  reasons?: readonly string[]
  /** 异常说明（超时 / 起不来 / 退出码 / 回执坏） */
  error?: string
}

/** 参考依据条目（兼容纯路径字符串与携带标题/预解析侧车的结构化条目） */
export interface AuditRefItem {
  path: string
  /** 上游节点中文标题（可选，用于与审核清单中的章节/节点名直接对应） */
  title?: string
  /** .xlsx 等二进制表格对应的预解析 Markdown 侧车绝对路径（可选） */
  sidecar?: string
}

export interface AuditPromptInput {
  /** @deprecated 兼容旧签名，不再输出到 prompt */
  dialogName?: string
  /** @deprecated 兼容旧签名，不再输出到 prompt */
  unitId?: string
  /** @deprecated 兼容旧签名，不再输出到 prompt */
  unitTitle?: string
  /** 主产物绝对路径（AI 自己读） */
  outputAbs: string
  /** 附加产物 / 图产物绝对路径（products + figures） */
  extraOutputs?: readonly string[]
  /** 本节素材路径（只读参考，兼容 string 与 AuditRefItem） */
  materials?: ReadonlyArray<string | AuditRefItem>
  /** 上游依赖产物只读路径（兼容 string 与 AuditRefItem） */
  upstreams?: ReadonlyArray<string | AuditRefItem>
  /** 用户补充交代（优先级高于审核清单） */
  notes?: readonly string[]
  /** 审核清单（Unit.acceptance） */
  selfCheck: readonly string[]
  /** @deprecated 兼容旧签名，不再输出到 prompt */
  points?: readonly string[]
  /** @deprecated 兼容旧签名，不再输出到 prompt */
  checks?: readonly AuditCheck[]
  /** @deprecated 兼容旧签名，不再输出到 prompt */
  skipped?: boolean
}

export interface AuditVerdict {
  /** 回执本身是否可采信（结构合法 + 与脚本结论不矛盾） */
  ok: boolean
  pass: boolean
  items: AuditItem[]
  error?: string
}

function cleanList(items: readonly string[] | undefined): string[] {
  if (!Array.isArray(items)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of items) {
    const s = String(raw ?? '').trim()
    if (s === '' || seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return out
}

function cleanRefList(items: ReadonlyArray<string | AuditRefItem> | undefined): AuditRefItem[] {
  if (!Array.isArray(items)) return []
  const out: AuditRefItem[] = []
  const byPath = new Map<string, AuditRefItem>()
  for (const raw of items) {
    let path = ''
    let title = ''
    let sidecar = ''
    if (typeof raw === 'string') {
      path = raw.trim()
    } else if (raw != null && typeof raw === 'object') {
      path = String(raw.path ?? '').trim()
      title = typeof raw.title === 'string' ? raw.title.trim() : ''
      sidecar = typeof raw.sidecar === 'string' ? raw.sidecar.trim() : ''
    }
    if (path === '') continue
    const prev = byPath.get(path)
    if (prev != null) {
      if (prev.title == null && title !== '') prev.title = title
      if (prev.sidecar == null && sidecar !== '') prev.sidecar = sidecar
      continue
    }
    const entry: AuditRefItem = { path }
    if (title !== '') entry.title = title
    if (sidecar !== '') entry.sidecar = sidecar
    byPath.set(path, entry)
    out.push(entry)
  }
  return out
}

/**
 * 拼 AI审核 prompt：只读边界 + 产物 + 参考依据（按需）+ 用户补充交代（按需）+ 审核清单 + 输出要求。
 */
export function buildAuditPrompt(input: AuditPromptInput): string {
  const extraOutputs = cleanList(input.extraOutputs).filter((p) => p !== input.outputAbs)
  const materials = cleanRefList(input.materials)
  const upstreams = cleanRefList(input.upstreams)
  const notes = cleanList(input.notes)

  const lines: string[] = [
    '你是 AI审核员：只给只读结论，不修改任何文件、不修改节点状态。',
    '',
    '【边界】',
    '- 只读审核：不创建、不覆盖、不删除文件；不改节点状态；不执行写入或修改操作。',
    '- 严格只读下方已列出的产物与参考依据，禁止使用 glob/grep 试探或猜测未列出的路径；审核清单涉及未提供参考时直接标「无法核对（缺参考）」。',
    '',
  ]

  if (extraOutputs.length === 0) {
    lines.push('【产物】' + input.outputAbs + '（先读它，再审核）')
  } else {
    lines.push('【产物】')
    lines.push('- 主产物：' + input.outputAbs + '（先读它，再审核）')
    for (const p of extraOutputs) lines.push('- 附加产物：' + p)
  }

  if (materials.length > 0 || upstreams.length > 0) {
    lines.push('', '【参考依据（只读，按需核对）】')
    for (const m of materials) {
      lines.push('- 本节素材：' + m.path)
      if (m.sidecar != null && m.sidecar !== '') {
        lines.push('  └─ 表格预解析文本：' + m.sidecar + '（只读审稿优先直接 read 此预解析文本，兼容不支持直读 .xlsx 二进制的环境）')
      }
    }
    for (const u of upstreams) {
      lines.push(
        u.title != null && u.title !== ''
          ? `- 上游产物（${u.title}）：${u.path}`
          : '- 上游产物：' + u.path,
      )
      if (u.sidecar != null && u.sidecar !== '') {
        lines.push('  └─ 表格预解析文本：' + u.sidecar + '（只读审稿优先直接 read 此预解析文本，兼容不支持直读 .xlsx 二进制的环境）')
      }
    }
  }

  if (notes.length > 0) {
    lines.push('', '【用户补充交代（优先级高于审核清单，有冲突以补充为准）】')
    for (const n of notes) lines.push('- ' + n)
  }

  lines.push('', '【审核清单】')
  if (input.selfCheck.length === 0) lines.push('（没有审核清单）')
  else for (let i = 0; i < input.selfCheck.length; i++) lines.push(String(i + 1) + '. ' + input.selfCheck[i])

  lines.push(
    '',
    '【输出要求】',
    '调用 structured_output 给出 { "pass": true|false, "items": [{ "where": "<编号>. <要点简称>", "issue": "…", "fix": "…" }] }：',
    '- **审核清单逐条回复**：每一条都要有对应的一项，`where` 写「<编号>. <要点简称>」（例如「1. 总体结论」，方便面板一眼看懂）；',
    '- 通过的点：`issue` 写「通过：<一句话依据>」，`fix` 留空；',
    '- 不通过的点：`issue` 写具体问题，`fix` 写怎么改；',
    '- 若某条依赖未提供的外部章节，标「无法核对（缺参考）」且不凭空判错，`fix` 留空；',
    '- `pass=false` 当且仅当至少一条不通过；全部通过时也要把每条「通过」列出来；',
    '- 不要客套话，不要复述原文。',
  )
  return lines.join('\n')
}

/** 严格解析 items；任一条结构坏 → 整份回执不可采信 */
function parseItems(value: unknown[]): { items: AuditItem[]; error?: string } {
  const items: AuditItem[] = []
  for (let i = 0; i < value.length; i++) {
    const raw = value[i]
    const at = 'items[' + String(i) + ']'
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { items: [], error: at + ' 不是对象' }
    }
    const rec = raw as Record<string, unknown>
    if (typeof rec.issue !== 'string' || rec.issue.trim() === '') {
      return { items: [], error: at + '.issue 必须是非空字符串' }
    }
    if (rec.where !== undefined && typeof rec.where !== 'string') {
      return { items: [], error: at + '.where 必须是字符串' }
    }
    if (rec.fix !== undefined && typeof rec.fix !== 'string') {
      return { items: [], error: at + '.fix 必须是字符串' }
    }
    const item: AuditItem = { issue: rec.issue }
    if (typeof rec.where === 'string' && rec.where.trim() !== '') item.where = rec.where
    if (typeof rec.fix === 'string' && rec.fix.trim() !== '') item.fix = rec.fix
    items.push(item)
  }
  return { items }
}

/**
 * 解析 AI审核回执（fail-closed）。`checks` 用来保证「脚本失败时 AI 不得翻案」。
 *
 * 规则（文档 §3 表）：
 *  - 不是对象 / pass 非布尔 / items 非数组 / items 结构坏 → ok:false, pass:false, error；
 *  - pass:false 但 items 为空 → ok:false, pass:false, error='不通过但没给理由'；
 *  - 脚本已判不通过而 AI 回 pass:true → ok:false, **pass 强制 false**，
 *    error='脚本不通过但 AI 判通过'；
 *  - 合法 true/false + items → 原样收下。
 */
export function parseAuditVerdict(raw: unknown, checks: readonly AuditCheck[] = []): AuditVerdict {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, pass: false, items: [], error: '回执不是对象' }
  }
  const rec = raw as Record<string, unknown>
  if (typeof rec.pass !== 'boolean') {
    return { ok: false, pass: false, items: [], error: 'pass 不是布尔值' }
  }
  if (!Array.isArray(rec.items)) {
    return { ok: false, pass: false, items: [], error: 'items 不是数组' }
  }
  const parsed = parseItems(rec.items)
  if (parsed.error !== undefined) {
    return { ok: false, pass: false, items: [], error: parsed.error }
  }
  const items = parsed.items
  if (rec.pass === false && items.length === 0) {
    return { ok: false, pass: false, items, error: '不通过但没给理由' }
  }
  const checksFailed = checks.some((check) => !check.ok)
  if (checksFailed && rec.pass === true) {
    return { ok: false, pass: false, items, error: '脚本不通过但 AI 判通过' }
  }
  return { ok: true, pass: rec.pass, items }
}
