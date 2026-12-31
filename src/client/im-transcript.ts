/**
 * IM 会话消息归并与「复制记录」纯 Markdown 导出模块（零 React/DOM 依赖）。
 *
 * 职责：
 *  1. 维护 IM 消息/工具/实时进度基础视图契约与 `groupImMessagesForRender` 渲染归并；
 *  2. 提供 `formatImTranscriptMarkdown`：完整保留用户附件、过程步骤明细、运行中实时执行轨迹
 *     （`liveProgress.recentTools` / `toolCounts` / `livePhase`）与异常诊断明细。
 */

export interface ImToolSummaryView {
  callId?: string
  name: string
  phase: string
  doneLabel?: string
  target?: string
  step?: number
  at?: string
  ok: boolean
  brief?: string
  argsText?: string
  resultText?: string
  resultChars?: number
  resultTruncated?: boolean
  durationMs?: number
}

export interface ReadableToolArgRow {
  label: string
  value: string
  isMultiline?: boolean
}

export interface ReadableToolArgsResult {
  rows: ReadableToolArgRow[]
  rawJson?: string
}

const TOOL_ARG_MODE_LABELS: Record<string, string> = {
  patch: '增量修订 (patch)',
  replace: '全文替换 (replace)',
  full: '全文读取 (full)',
  outline: '大纲目录 (outline)',
}

const TOOL_ARG_KEY_LABELS: Record<string, { label: string; isPath?: boolean; isMultiline?: boolean }> = {
  file_path: { label: '文件', isPath: true },
  path: { label: '文件', isPath: true },
  filePath: { label: '文件', isPath: true },
  file: { label: '文件', isPath: true },
  unit: { label: '章节' },
  unitId: { label: '章节' },
  project: { label: '项目', isPath: true },
  mode: { label: '方式' },
  pattern: { label: '匹配' },
  query: { label: '关键词' },
  sectionQuery: { label: '关键词' },
  note: { label: '备注' },
  action: { label: '操作' },
  command: { label: '命令' },
  cmd: { label: '命令' },
  url: { label: '网址' },
  name: { label: '名称' },
  old_string: { label: '原内容', isMultiline: true },
  new_string: { label: '替换为', isMultiline: true },
  content: { label: '写入内容', isMultiline: true },
}

function cleanReadableSlash(raw: string): string {
  return raw.replace(/\\/g, '/')
}

function isReadableNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/**
 * 将工具入参 JSON 转为易读的中文键值对；
 * 简单平铺参数只返回干净 `rows` 不重复输出 `rawJson`，含复杂数组/嵌套对象时才附带 `rawJson` 供折叠查看；
 * 非 JSON 字符串安全降级为单行展示。
 */
export function formatToolArgsReadable(argsText?: string): ReadableToolArgsResult {
  const trimmed = String(argsText ?? '').trim()
  if (trimmed === '' || trimmed === '{}' || trimmed === '[]') {
    return { rows: [] }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return {
      rows: [{
        label: '参数',
        value: trimmed,
        ...(trimmed.includes('\n') ? { isMultiline: true } : {}),
      }],
    }
  }
  if (parsed == null) return { rows: [] }
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return { rows: [] }
    return {
      rows: [{ label: '参数列表', value: `共 ${parsed.length} 项` }],
      rawJson: JSON.stringify(parsed, null, 2),
    }
  }
  if (typeof parsed !== 'object') {
    return { rows: [{ label: '参数', value: String(parsed) }] }
  }

  const obj = parsed as Record<string, unknown>
  const entries = Object.entries(obj)
  if (entries.length === 0) return { rows: [] }

  const rows: ReadableToolArgRow[] = []
  let hasComplex = false
  const hasOffset = isReadableNum(obj.offset)
  const hasLimit = isReadableNum(obj.limit)
  let rangeEmitted = false

  for (const [key, val] of entries) {
    if (val === undefined) continue
    if (key === 'offset' || key === 'limit') {
      if (hasOffset && hasLimit) {
        if (!rangeEmitted) {
          rows.push({ label: '行范围', value: `第 ${obj.offset} 行起，最多 ${obj.limit} 行` })
          rangeEmitted = true
        }
        continue
      }
      if (key === 'offset' && hasOffset) {
        rows.push({ label: '起始行', value: `第 ${val} 行` })
        continue
      }
      if (key === 'limit' && hasLimit) {
        rows.push({ label: '行数上限', value: `${val} 行` })
        continue
      }
    }

    if (key === 'edits' && Array.isArray(val)) {
      hasComplex = true
      rows.push({ label: '修改项', value: `共 ${val.length} 处修订` })
      continue
    }

    const meta = TOOL_ARG_KEY_LABELS[key]
    const label = meta?.label ?? key

    if (key === 'content' && typeof val === 'string') {
      const normalized = val.replace(/\r\n?/g, '\n')
      const preview = normalized.length > 160
        ? normalized.slice(0, 160).trimEnd() + '...'
        : normalized
      rows.push({
        label,
        value: `共 ${normalized.length.toLocaleString('en-US')} 字\n${preview}`,
        isMultiline: true,
      })
      continue
    }

    if (key === 'mode' && typeof val === 'string') {
      const mapped = TOOL_ARG_MODE_LABELS[val.trim()]
      rows.push({ label, value: mapped ?? val })
      continue
    }

    if (Array.isArray(val)) {
      hasComplex = true
      const simpleScalars = val.length > 0 && val.length <= 5 && val.every((item) => typeof item === 'string' || typeof item === 'number')
      const text = simpleScalars
        ? val.map((item) => (meta?.isPath ? cleanReadableSlash(String(item)) : String(item))).join('、')
        : `共 ${val.length} 项`
      rows.push({ label, value: text })
      continue
    }

    if (val !== null && typeof val === 'object') {
      hasComplex = true
      const subKeys = Object.keys(val as Record<string, unknown>)
      rows.push({ label, value: `包含 ${subKeys.length} 项子配置` })
      continue
    }

    if (typeof val === 'boolean') {
      rows.push({ label, value: val ? '是' : '否' })
      continue
    }

    const strVal = val === null ? '空' : String(val)
    const finalVal = meta?.isPath ? cleanReadableSlash(strVal) : strVal
    const isMultiline = meta?.isMultiline === true || finalVal.includes('\n')
    rows.push({
      label,
      value: finalVal,
      ...(isMultiline ? { isMultiline: true } : {}),
    })
  }

  return {
    rows,
    ...(hasComplex ? { rawJson: JSON.stringify(parsed, null, 2) } : {}),
  }
}

export interface ImLiveProgressView {
  step?: number
  toolCalls?: number
  phaseText?: string
  lastTool?: string
  updatedAt?: number
  inputTokens?: number
  cachedTokens?: number
  cacheWriteTokens?: number
  outputTokens?: number
  contextTokens?: number
  cost?: number
  tokPerSec?: number
  turns?: number
  model?: string
  reasoningEffort?: string
  recentTools?: ImToolSummaryView[]
  toolCounts?: Record<string, number>
}

export interface ChatUiActionChangedUnitView {
  unitId: string
  fromVersion?: number
  toVersion?: number
}

export interface ChatUiActionView {
  kind: 'open_project' | 'open_deliverable' | 'open_unit' | 'open_xlsx' | 'open_view' | 'open_manager' | 'confirm_action'
  label?: string
  project?: string
  name?: string
  unitId?: string
  openDiff?: boolean
  fromVersion?: number
  toVersion?: number
  changedUnits?: ChatUiActionChangedUnitView[]
  fileRel?: string
  deliverableId?: string
  view?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history'
  manager?: 'scenarios' | 'nodes' | 'covers' | 'formats' | 'deliverables'
  scenario?: string
  nodeKey?: string
  coverId?: string
  templateId?: string
  confirmToken?: string
  confirmPreview?: string
  confirmSummary?: string
  confirmDetails?: string[]
  confirmStatus?: 'pending' | 'confirmed' | 'cancelled' | 'superseded' | 'expired'
  confirmResult?: string
  followUiAction?: ChatUiActionView
}

/**
 * 纯函数：按目标定位维度生成 `ChatUiActionView` 的统一去重键，
 * 供单条消息内联定位去重与跨确认回执去重共用。
 */
export function uiActionTargetKey(act: ChatUiActionView): string {
  return JSON.stringify([
    act.kind,
    act.project ?? '',
    act.unitId ?? '',
    act.openDiff === true ? 1 : 0,
    act.fromVersion ?? 0,
    act.toVersion ?? 0,
    Array.isArray(act.changedUnits) ? act.changedUnits.map((u) => `${u.unitId}:${u.fromVersion ?? 0}-${u.toVersion ?? 0}`).join(',') : '',
    act.fileRel ?? '',
    act.deliverableId ?? '',
    act.view ?? '',
    act.manager ?? '',
    act.scenario ?? '',
    act.nodeKey ?? '',
    act.coverId ?? '',
    act.templateId ?? '',
  ])
}

/**
 * 纯函数：按资源实体维度提取 `ChatUiActionView` 覆盖的全部去重键（忽略 `openDiff` / 版本号 / 按钮文案差异），
 * 防止同一节点、表格、配套材料或视图同时出现审批行内对比钮与底部重复快捷按钮。
 */
export function uiActionResourceKeys(act: ChatUiActionView): string[] {
  const keys = new Set<string>()
  const proj = (act.project ?? '').trim()
  const uid = (act.unitId ?? '').trim()
  const fRel = (act.fileRel ?? '').trim().replace(/\\/g, '/').toLowerCase()
  const deliv = (act.deliverableId ?? '').trim()
  if (uid !== '') {
    keys.add(`unit:${proj}:${uid}`)
  }
  if (Array.isArray(act.changedUnits)) {
    for (const u of act.changedUnits) {
      const cu = typeof u?.unitId === 'string' ? u.unitId.trim() : ''
      if (cu !== '') keys.add(`unit:${proj}:${cu}`)
    }
  }
  if (fRel !== '') {
    keys.add(`file:${proj}:${fRel}`)
  }
  if (deliv !== '') {
    keys.add(`deliv:${proj}:${deliv}`)
  }
  if (act.kind === 'open_view' && act.view) {
    keys.add(`view:${proj}:${act.view}`)
  }
  if (act.kind === 'open_manager' && act.manager) {
    keys.add(`mgr:${act.manager}:${act.scenario ?? ''}:${act.nodeKey ?? ''}:${act.coverId ?? ''}:${act.templateId ?? ''}`)
  }
  if (act.kind === 'open_project' && proj !== '') {
    keys.add(`proj:${proj}`)
  }
  return Array.from(keys)
}

/**
 * 纯函数：精准识别前端 `buildConfirmReceiptMessage` 自动生成的确认回执用户消息：
 *  - `已确认执行上述操作。`
 *  - `已确认执行：<摘要>`
 *  - `已确认执行以上 N 项操作[（展示前 M 项）]：\n- ...`
 */
export function isConfirmReceiptUserText(text: string): boolean {
  const trimmed = String(text ?? '').trim()
  if (trimmed === '') return false
  if (trimmed === '已确认执行上述操作。') return true
  if (/^已确认执行[：:]\s*\S/.test(trimmed)) return true
  if (/^已确认执行以上\s*\d+\s*项操作(?:（展示前\s*\d+\s*项）)?[：:]/.test(trimmed)) return true
  return false
}

const NON_DIFF_CONFIRM_DESC_RE = /前置依赖|直出脚本|按节点(?:库|预设)重置|新建章节|新增章节|创建节点|新增节点/
const EXCEL_CONFIRM_DESC_RE = /\bExcel\b|\.xlsx\b|原位修改表格|新建表格|重建覆盖表格/i
const SUBNODE_ATTR_LINE_RE = /^(?:关联|目标|绑定|所属|主|来源|参考|前置)节点\s*[：:]/
const SUBNODE_PAREN_LINE_RE = /^(?:\d+\.\s+|\d+、\s*|-\s+|•\s*)?(.+?)[（(](__cover__|[a-zA-Z][a-zA-Z0-9_-]{1,39})[）)]\s*[：:]\s*(.+)$/
const SUBNODE_BRACKET_LINE_RE = /^(?:\d+\.\s+|\d+、\s*|-\s+|•\s*)?\[(__cover__|[a-zA-Z][a-zA-Z0-9_-]{1,39})\]\s*(.+?)(?:[：:]\s*(.+))?$/
const SUBNODE_BULLET_ONLY_PAREN_RE = /^(?:\d+\.\s+|\d+、\s*|-\s+|•\s*)(.+?)[（(](__cover__|[a-zA-Z][a-zA-Z0-9_-]{1,39})[）)]\s*$/
const SUBNODE_ID_FORMAT_RE = /^[a-zA-Z][a-zA-Z0-9_-]{1,39}$/
const SUBNODE_VERSION_ONLY_RE = /^v\d+$/i

/**
 * 纯函数：判断候选标识是否为合法的批量审批子节点 ID。
 *  - 命中 `knownIds`（来自 `changedMap` / `catalogMap`）或为 `__cover__` 时直接放行；
 *  - 否则要求为 2–40 位字母开头的 ASCII 标识、至少含 1 位数字，且排除纯版本号（如 `v2`）与纯英文缩写（如 `PDF`、`AI`、`Word`）。
 */
export function isLikelyConfirmSubNodeId(
  candidate: string,
  knownIds?: ReadonlySet<string>,
): boolean {
  const id = String(candidate ?? '').trim()
  if (id === '') return false
  if (knownIds?.has(id)) return true
  if (id === '__cover__') return true
  return SUBNODE_ID_FORMAT_RE.test(id) && /\d/.test(id) && !SUBNODE_VERSION_ONLY_RE.test(id)
}

export interface ConfirmSubNodeLeafView {
  unitId: string
  title: string
  summary: string
  rawText: string
  fromVersion?: number
  toVersion?: number
  uiAction: ChatUiActionView
}

function unwrapOuterParens(text: string): string {
  let s = text.trim()
  while (s.length >= 2) {
    const open = s[0]
    const close = s[s.length - 1]
    const pair = (open === '（' && close === '）') || (open === '(' && close === ')')
    if (!pair) break
    let depth = 0
    let wrapsWhole = true
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      if (ch === '（' || ch === '(') depth += 1
      else if (ch === '）' || ch === ')') {
        depth -= 1
        if (depth === 0 && i < s.length - 1) {
          wrapsWhole = false
          break
        }
      }
    }
    if (!wrapsWhole || depth !== 0) break
    s = s.slice(1, -1).trim()
  }
  return s
}

function cleanConfirmSubNodeSummary(rawDesc: string): string {
  let s = String(rawDesc ?? '').trim()
  if (s === '') return ''
  s = s.replace(/\bv\d+\s*(?:→|->)\s*v\d+\s*[，,；;\s]*/gi, '')
  s = s.replace(/\d+\s*(?:→|->)\s*\d+\s*字\s*[，,；;\s]*/g, '')
  s = s.replace(/[（(]\s*已确认\s*(?:→|->)\s*待确认\s*[）)]/g, '')
  s = s.replace(/(\d+)\s*处修改/g, '改 $1 处')
  s = s.replace(/^[，,；;、\s]+|[，,；;、\s]+$/g, '')
  s = unwrapOuterParens(s)
  s = s.replace(/^[，,；;、\s]+|[，,；;、\s]+$/g, '')
  return s
}

function normalizeXlsxRelCandidate(raw: string | undefined): string {
  const cleaned = String(raw ?? '').trim().replace(/^["'「《（(]+|["'」》）)]+$/g, '').replace(/\\/g, '/')
  if (cleaned === '' || !/\.xlsx$/i.test(cleaned)) return ''
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned) || /(?:^|\/)\.\.(?:\/|$)/.test(cleaned)) return ''
  return cleaned
}

function extractExcelRelFromConfirm(
  act: Pick<ChatUiActionView, 'fileRel' | 'confirmSummary' | 'confirmPreview' | 'confirmResult' | 'confirmDetails'>,
  candFileRel?: string,
  blob?: string,
): string {
  const direct = normalizeXlsxRelCandidate(act.fileRel) || normalizeXlsxRelCandidate(candFileRel)
  if (direct !== '') return direct
  const text = blob ?? ''
  if (text === '') return ''
  const targetMatch = text.match(/目标路径[：:]\s*([^\r\n]+?\.xlsx)/i)
  if (targetMatch != null) {
    const rel = normalizeXlsxRelCandidate(targetMatch[1])
    if (rel !== '') return rel
  }
  const pathMatch = text.match(/((?:_源|成果|素材库)[\\/][^\s「」"'（）()]+?\.xlsx)/i)
  if (pathMatch != null) {
    const rel = normalizeXlsxRelCandidate(pathMatch[1])
    if (rel !== '') return rel
  }
  return ''
}

/**
 * 纯函数：从批量审批项解析第三层结构化章节叶子节点（兼容新老持久化历史消息，零领域硬编码）。
 * 仅当解析出的独立 `unitId` 叶子数 `>= 2` 时返回数组，否则返回 `[]`（单目标操作严格保持为叶子）。
 */
export function parseConfirmSubNodeLeaves(
  act: ChatUiActionView,
  followAct?: ChatUiActionView | null,
  nodeCatalog?: ReadonlyArray<{ id: string; title: string; headingNum?: string }>,
): ConfirmSubNodeLeafView[] {
  const changedMap = new Map<string, { fromVersion?: number; toVersion?: number }>()
  if (Array.isArray(followAct?.changedUnits)) {
    for (const u of followAct.changedUnits) {
      const uid = typeof u?.unitId === 'string' ? u.unitId.trim() : ''
      if (uid === '') continue
      const prev = changedMap.get(uid)
      const fv = typeof u.fromVersion === 'number' && Number.isInteger(u.fromVersion) && u.fromVersion >= 0 ? u.fromVersion : undefined
      const tv = typeof u.toVersion === 'number' && Number.isInteger(u.toVersion) && u.toVersion >= 0 ? u.toVersion : undefined
      if (prev == null) {
        changedMap.set(uid, { ...(fv != null ? { fromVersion: fv } : {}), ...(tv != null ? { toVersion: tv } : {}) })
      } else {
        if (fv != null && (prev.fromVersion == null || fv < prev.fromVersion)) prev.fromVersion = fv
        if (tv != null && (prev.toVersion == null || tv > prev.toVersion)) prev.toVersion = tv
      }
    }
  }

  const project = (followAct?.project ?? act.project ?? '').trim()
  const name = followAct?.name ?? act.name

  const catalogMap = new Map<string, { title: string; headingNum?: string }>()
  if (Array.isArray(nodeCatalog)) {
    for (const n of nodeCatalog) {
      const id = typeof n?.id === 'string' ? n.id.trim() : ''
      if (id === '') continue
      const t = typeof n.title === 'string' ? n.title.trim() : ''
      const hNum = typeof n.headingNum === 'string' && n.headingNum.trim() !== '' ? n.headingNum.trim() : undefined
      catalogMap.set(id, { title: t, ...(hNum != null ? { headingNum: hNum } : {}) })
    }
  }

  const knownIds = new Set<string>()
  for (const id of changedMap.keys()) knownIds.add(id)
  for (const id of catalogMap.keys()) knownIds.add(id)

  const actDesc = [act.confirmSummary, act.confirmPreview, act.label].filter(Boolean).join(' ')
  const isNonDiffAct = NON_DIFF_CONFIRM_DESC_RE.test(actDesc)
  const isConfirmed = followAct != null || act.confirmStatus === 'confirmed'
  const isExplicitUnconfirmed = followAct == null && act.confirmStatus != null && act.confirmStatus !== 'confirmed'

  const buildLeaf = (
    unitId: string,
    titleRaw: string,
    descRaw: string,
    rawText: string,
  ): ConfirmSubNodeLeafView => {
    const cleanTitle = titleRaw.trim() || (() => {
      const cat = catalogMap.get(unitId)
      if (cat != null && cat.title !== '') {
        return `${cat.headingNum ? cat.headingNum + ' ' : ''}${cat.title}`
      }
      return unitId
    })()

    const changed = changedMap.get(unitId)
    let fromVersion = changed?.fromVersion
    let toVersion = changed?.toVersion
    if (fromVersion == null || toVersion == null) {
      const vm = descRaw.match(/\bv(\d+)\s*(?:→|->)\s*v(\d+)\b/i)
      if (vm != null) {
        const parsedFrom = Number(vm[1])
        const parsedTo = Number(vm[2])
        if (fromVersion == null && Number.isInteger(parsedFrom) && parsedFrom >= 0) fromVersion = parsedFrom
        if (toVersion == null && Number.isInteger(parsedTo) && parsedTo >= 0) toVersion = parsedTo
      }
    }

    const summary = cleanConfirmSubNodeSummary(descRaw)
    const isNewNodeLeaf = fromVersion === 0
    const hasDiffVersions = fromVersion != null && fromVersion >= 1 && toVersion != null && toVersion > fromVersion
    const canOpenDiff = !isNonDiffAct && !isNewNodeLeaf && !isExplicitUnconfirmed && (hasDiffVersions || isConfirmed)
    const hasVerPair = fromVersion != null && fromVersion >= 1 && toVersion != null && toVersion >= 1

    const uiAction: ChatUiActionView = canOpenDiff
      ? {
        kind: 'open_unit',
        project,
        ...(name ? { name } : {}),
        unitId,
        openDiff: true,
        ...(hasVerPair ? { fromVersion, toVersion } : {}),
        label: hasVerPair
          ? `查看「${cleanTitle}」版本对比（v${fromVersion} → v${toVersion}）→`
          : `查看「${cleanTitle}」版本对比 →`,
      }
      : {
        kind: 'open_unit',
        project,
        ...(name ? { name } : {}),
        unitId,
        openDiff: false,
        label: `定位到「${cleanTitle}」→`,
      }

    return {
      unitId,
      title: cleanTitle,
      summary,
      rawText,
      ...(fromVersion != null ? { fromVersion } : {}),
      ...(toVersion != null ? { toVersion } : {}),
      uiAction,
    }
  }

  const leaves: ConfirmSubNodeLeafView[] = []
  const seenUnitIds = new Set<string>()
  const details = Array.isArray(act.confirmDetails) ? act.confirmDetails : []

  for (const rawLine of details) {
    if (typeof rawLine !== 'string') continue
    const line = rawLine.trim()
    if (line === '' || SUBNODE_ATTR_LINE_RE.test(line)) continue

    let unitId = ''
    let titlePart = ''
    let descPart = ''
    const mParen = line.match(SUBNODE_PAREN_LINE_RE)
    if (mParen != null) {
      titlePart = mParen[1].trim()
      unitId = mParen[2].trim()
      descPart = mParen[3].trim()
    } else {
      const mBracket = line.match(SUBNODE_BRACKET_LINE_RE)
      if (mBracket != null) {
        unitId = mBracket[1].trim()
        titlePart = mBracket[2].trim()
        descPart = (mBracket[3] ?? '').trim()
      } else {
        const mBullet = line.match(SUBNODE_BULLET_ONLY_PAREN_RE)
        if (mBullet != null) {
          titlePart = mBullet[1].trim()
          unitId = mBullet[2].trim()
          descPart = ''
        }
      }
    }

    if (unitId === '' || seenUnitIds.has(unitId) || !isLikelyConfirmSubNodeId(unitId, knownIds)) continue
    seenUnitIds.add(unitId)
    leaves.push(buildLeaf(unitId, titlePart, descPart, line))
  }

  if (Array.isArray(followAct?.changedUnits)) {
    for (const u of followAct.changedUnits) {
      const uid = typeof u?.unitId === 'string' ? u.unitId.trim() : ''
      if (uid === '' || seenUnitIds.has(uid)) continue
      seenUnitIds.add(uid)
      const cat = catalogMap.get(uid)
      const title = cat != null && cat.title !== ''
        ? `${cat.headingNum ? cat.headingNum + ' ' : ''}${cat.title}`
        : uid
      const changed = changedMap.get(uid)
      const fv = changed?.fromVersion ?? u.fromVersion
      const tv = changed?.toVersion ?? u.toVersion
      const verText = typeof fv === 'number' && typeof tv === 'number'
        ? `：v${fv} → v${tv}`
        : ''
      const rawText = `${title}（${uid}）${verText}`
      leaves.push(buildLeaf(uid, title, '', rawText))
    }
  }

  return leaves.length >= 2 ? leaves : []
}

/**
 * 纯函数：解析单条审批项确认落盘后的行内定位/查看动作。
 * 仅当有效状态为 `confirmed` 时返回非 `confirm_action` 的后续动作（优先 `localState.uiAction`，回退持久化的 `act.followUiAction`）；
 * 对于历史持久化的内容/SVG/表格修订确认卡（`open_unit` 且未显式声明 `openDiff`），自动升级补齐 `openDiff: true` 以渲染为 `版本对比 →`；
 * 对于历史 Excel `.xlsx` 审批卡误存为 `open_unit` 的记录，优先纠偏为 `open_xlsx`（`打开表格 →`），缺相对路径时降级为 `openDiff: false`（`定位节点 →`）。
 */
export function resolveConfirmFollowUiAction(
  act: Pick<ChatUiActionView, 'kind' | 'label' | 'project' | 'fileRel' | 'confirmPreview' | 'confirmSummary' | 'confirmDetails' | 'confirmStatus' | 'confirmResult' | 'followUiAction'>,
  localState?: { status?: string; uiAction?: ChatUiActionView } | null,
): ChatUiActionView | null {
  const status = localState?.status ?? act.confirmStatus ?? 'pending'
  if (status !== 'confirmed') return null
  const cand = localState?.uiAction ?? act.followUiAction
  if (cand == null || cand.kind === 'confirm_action') return null
  if (act.kind === 'confirm_action' && cand.kind === 'open_unit') {
    const blob = [
      act.confirmSummary,
      act.confirmPreview,
      act.confirmResult,
      ...(Array.isArray(act.confirmDetails) ? act.confirmDetails : []),
    ].filter(Boolean).join('\n')
    if (EXCEL_CONFIRM_DESC_RE.test(blob)) {
      const xlsxRel = extractExcelRelFromConfirm(act, cand.fileRel, blob)
      if (xlsxRel !== '') {
        return {
          kind: 'open_xlsx',
          project: cand.project ?? act.project,
          ...(cand.name != null ? { name: cand.name } : {}),
          fileRel: xlsxRel,
          ...(cand.unitId != null && cand.unitId.trim() !== '' ? { unitId: cand.unitId } : {}),
        }
      }
      return { ...cand, openDiff: false }
    }
  }
  if (
    act.kind === 'confirm_action'
    && cand.kind === 'open_unit'
    && (cand.unitId ?? '').trim() !== ''
    && cand.openDiff === undefined
  ) {
    const desc = [act.confirmSummary, act.confirmPreview, act.label].filter(Boolean).join(' ')
    if (!NON_DIFF_CONFIRM_DESC_RE.test(desc)) {
      return { ...cand, openDiff: true }
    }
  }
  if (
    act.kind === 'confirm_action'
    && cand.kind === 'open_project'
    && (cand.project ?? '').trim() !== ''
  ) {
    const detailsList = Array.isArray(act.confirmDetails) ? act.confirmDetails : []
    const desc = [act.confirmSummary, act.confirmPreview, ...detailsList].filter(Boolean).join('\n')
    if (/批量修订|章节节点|节点正文/.test(desc) && !/新建项目|创建项目|导入方案/.test(desc)) {
      const idSources = [...detailsList, act.confirmSummary, act.confirmPreview]
        .filter((s): s is string => typeof s === 'string' && s.trim() !== '')
      const ids: string[] = []
      const seenIds = new Set<string>()
      const idRe = /\b([a-z]{2,12}[-_]?\d{1,4})\b/g
      for (const src of idSources) {
        idRe.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = idRe.exec(src)) !== null) {
          const uid = m[1]
          if (!seenIds.has(uid)) {
            seenIds.add(uid)
            ids.push(uid)
          }
        }
      }
      if (ids.length >= 1) {
        return {
          kind: 'open_unit',
          project: cand.project,
          ...(cand.name != null ? { name: cand.name } : {}),
          unitId: ids[0],
          openDiff: true,
          ...(ids.length >= 2 ? { changedUnits: ids.map((unitId) => ({ unitId })) } : {}),
        }
      }
      return {
        kind: 'open_view',
        project: cand.project,
        ...(cand.name != null ? { name: cand.name } : {}),
        view: 'versions',
        label: '版本历史 →',
      }
    }
  }
  return cand
}

/** 纯函数：为审批行内定位按钮生成紧凑高辨识文案（完整标签仍保留在按钮 title 中） */
export function compactFollowActionLabel(act: ChatUiActionView): string {
  if (act.kind === 'open_unit') {
    if (act.openDiff === true) {
      if (Array.isArray(act.changedUnits) && act.changedUnits.length >= 2) {
        return `版本对比（${act.changedUnits.length}节）→`
      }
      if (
        typeof act.fromVersion === 'number' && Number.isInteger(act.fromVersion) && act.fromVersion >= 1
        && typeof act.toVersion === 'number' && Number.isInteger(act.toVersion) && act.toVersion >= 1
      ) {
        return `对比 v${act.fromVersion}→v${act.toVersion} →`
      }
      return '版本对比 →'
    }
    return '定位节点 →'
  }
  if (act.kind === 'open_xlsx') return '打开表格 →'
  if (act.kind === 'open_deliverable') return '打开材料 →'
  if (act.kind === 'open_project') return '进入项目 →'
  if (act.kind === 'open_view') {
    const viewMap: Record<string, string> = {
      assemble: '合稿预览 →',
      assemble_history: '历史成稿 →',
      versions: '版本历史 →',
      deliverables: '配套材料 →',
      project: '进入项目 →',
    }
    return viewMap[act.view ?? ''] ?? '打开视图 →'
  }
  if (act.kind === 'open_manager') {
    const mgrMap: Record<string, string> = {
      nodes: '节点库查看 →',
      scenarios: '场景管理 →',
      covers: '封面管理 →',
      formats: '格式管理 →',
      deliverables: '材料库 →',
    }
    return mgrMap[act.manager ?? ''] ?? '打开管理 →'
  }
  const raw = typeof act.label === 'string' ? act.label.trim() : ''
  if (raw !== '' && raw.length <= 12) return raw
  return '打开视图 →'
}

export interface ImAttachmentView {
  name: string
  bytes?: number
  ref?: string
  exists?: boolean
}

export interface ImMessageView {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  thinking?: string
  at: string
  turn?: number
  step?: number
  attachments?: ImAttachmentView[]
  tools?: ImToolSummaryView[]
  uiActions?: ChatUiActionView[]
  model?: string
  isNote?: boolean
}

export interface ImProcessStepView {
  id: string
  text: string
  thinking?: string
  tools: ImToolSummaryView[]
}

export interface ImProcessGroupView {
  key: string
  stepCount: number
  /** 工具调用总次数（当单步并行发起多个工具调用时会大于 stepCount） */
  toolCallCount?: number
  summaryText: string
  hasError: boolean
  steps: ImProcessStepView[]
}

export type ImRenderBlock =
  | { kind: 'user'; msg: ImMessageView }
  | { kind: 'assistant'; msg: ImMessageView; process?: ImProcessGroupView }
  | { kind: 'process_only'; process: ImProcessGroupView; uiActions?: ChatUiActionView[] }

/**
 * 纯函数：精准识别紧跟在「已确认卡片 → 自动回执用户消息」之后的 0 工具纯礼貌短确认收尾气泡
 * （例如「已落盘生效。」），供视图层静默折叠并把底栏与按需可选条稳定保留在前序卡片块下方。
 * 绝不误伤任何调用了工具、包含新审批动作、含结构化正文/列表/提问或非回执触发的正常回复。
 */
export function isPurePostReceiptAckBlock(
  blocks: readonly ImRenderBlock[],
  blockIdx: number,
  confirmLocalMap?: Readonly<Record<string, { status?: string } | undefined>>,
): boolean {
  if (!Array.isArray(blocks) || blockIdx < 2 || blockIdx >= blocks.length) return false
  const block = blocks[blockIdx]
  if (block == null || block.kind !== 'assistant') return false
  if (block.msg.id === 'im-streaming-live') return false
  if (block.process != null) return false
  if (Array.isArray(block.msg.uiActions) && block.msg.uiActions.some((a) => a.kind === 'confirm_action')) {
    return false
  }
  const txt = String(block.msg.text ?? '').trim()
  if (txt.length === 0 || txt.length > 60) return false
  if (/[#*`|\r\n?？]/.test(txt)) return false

  const prev = blocks[blockIdx - 1]
  if (prev == null || prev.kind !== 'user') return false
  if (Array.isArray(prev.msg.attachments) && prev.msg.attachments.length > 0) return false
  if (!isConfirmReceiptUserText(prev.msg.text)) return false

  for (let i = blockIdx - 2; i >= 0; i -= 1) {
    const earlier = blocks[i]
    if (earlier.kind === 'user') break
    const acts = earlier.kind === 'assistant' ? earlier.msg.uiActions : earlier.uiActions
    if (!Array.isArray(acts) || acts.length === 0) continue
    for (const act of acts) {
      if (act.kind !== 'confirm_action') continue
      const tok = typeof act.confirmToken === 'string' ? act.confirmToken.trim() : ''
      const effStatus = (tok !== '' ? confirmLocalMap?.[tok]?.status : undefined) ?? act.confirmStatus
      if (effStatus === 'confirmed') return true
    }
  }
  return false
}

/**
 * 纯函数：若当前渲染块紧跟在系统自动发出的确认回执（`isConfirmReceiptUserText`）之后，
 * 向前收集紧邻上一轮助手回复中所有已确认 `confirm_action` 的 `followUiAction` 目标去重键，
 * 供渲染层自动屏蔽与 `✓ 已确认执行` 同行按钮完全重复的独立跳转按钮。
 */
export function collectPrecedingReceiptFollowKeys(
  blocks: readonly ImRenderBlock[],
  blockIdx: number,
  confirmLocalMap?: Readonly<Record<string, { status?: string; uiAction?: ChatUiActionView } | undefined>>,
): Set<string> {
  const keys = new Set<string>()
  if (!Array.isArray(blocks) || blockIdx <= 0 || blockIdx >= blocks.length) return keys
  if (blocks[blockIdx].kind === 'user') return keys

  let uIdx = blockIdx - 1
  while (uIdx >= 0 && blocks[uIdx].kind !== 'user') {
    uIdx -= 1
  }
  if (uIdx < 0) return keys
  const userBlock = blocks[uIdx]
  if (userBlock.kind !== 'user' || !isConfirmReceiptUserText(userBlock.msg.text)) {
    return keys
  }

  for (let i = uIdx - 1; i >= 0; i -= 1) {
    const prev = blocks[i]
    if (prev.kind === 'user') break
    const acts = prev.kind === 'assistant' ? prev.msg.uiActions : prev.uiActions
    if (!Array.isArray(acts) || acts.length === 0) continue
    for (const act of acts) {
      if (act.kind !== 'confirm_action') continue
      const tok = typeof act.confirmToken === 'string' ? act.confirmToken.trim() : ''
      const localState = tok !== '' && confirmLocalMap != null ? confirmLocalMap[tok] : undefined
      const followAct = resolveConfirmFollowUiAction(act, localState)
      if (followAct != null) {
        keys.add(uiActionTargetKey(followAct))
        for (const rk of uiActionResourceKeys(followAct)) {
          keys.add(rk)
        }
      }
    }
  }
  return keys
}

/** 纯函数：提炼单行可展示的简明失败原因（保留完整报错在 title 悬浮查看） */
export function summarizeConfirmErrorMessage(raw: string | undefined, maxChars = 42): string {
  const s = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (s === '') return '执行失败，请重试'
  if (s.length <= maxChars) return s
  return s.slice(0, Math.max(8, maxChars - 1)) + '…'
}

/** 纯函数：拼装批量确认/取消的精确 Toast 文案，严格区分「执行失败」与「已过期」 */
export function formatBatchConfirmToast(
  decision: 'confirm' | 'cancel',
  summary: { confirmed: number; cancelled: number; superseded: number; expired: number; failed: number },
): string {
  const failCount = summary.failed + summary.expired
  if (decision === 'confirm') {
    if (failCount === 0 && summary.superseded === 0) {
      return `全部确认执行完成（共 ${summary.confirmed} 项）`
    }
    if (failCount === 0 && summary.superseded > 0) {
      return summary.confirmed > 0
        ? `批量确认完成：成功 ${summary.confirmed} 项，已由新方案替代 ${summary.superseded} 项`
        : `所选 ${summary.superseded} 项已由新方案替代，无需重复执行`
    }
    const parts: string[] = [`成功 ${summary.confirmed} 项`]
    if (summary.superseded > 0) parts.push(`已由新方案替代 ${summary.superseded} 项`)
    if (summary.failed > 0) parts.push(`执行失败 ${summary.failed} 项`)
    if (summary.expired > 0) parts.push(`已过期 ${summary.expired} 项`)
    return `批量确认完成：${parts.join('，')}，请查看各项状态`
  }
  if (failCount === 0 && summary.superseded === 0) {
    return `已全部取消（共 ${summary.cancelled} 项）`
  }
  if (failCount === 0 && summary.superseded > 0) {
    return summary.cancelled > 0
      ? `批量取消完成：已取消 ${summary.cancelled} 项，已由新方案替代 ${summary.superseded} 项`
      : `所选 ${summary.superseded} 项已由新方案替代`
  }
  const parts: string[] = [`已取消 ${summary.cancelled} 项`]
  if (summary.superseded > 0) parts.push(`已由新方案替代 ${summary.superseded} 项`)
  if (summary.failed > 0) parts.push(`取消失败 ${summary.failed} 项`)
  if (summary.expired > 0) parts.push(`已过期 ${summary.expired} 项`)
  return `批量取消完成：${parts.join('，')}，请查看各项状态`
}

/** 剥离 `_im/`、`<unitId>/`、`素材库/` 等相对前缀，仅保留展示用纯文件名 */
export function displayAttachFileName(raw: string): string {
  const s = String(raw ?? '').trim().replace(/\\/g, '/')
  if (s === '') return ''
  const parts = s.split('/').filter((p) => p !== '')
  return parts.length > 0 ? parts[parts.length - 1] : s
}

/** 将字节数格式化为人类可读体积（如 `248 KB`、`1.8 MB`） */
export function fmtAttachBytes(bytes?: number | null): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '')} GB`
}

/** 将单条工具调用转为已完成态中文短语（去掉历史消息中不合时宜的「正在」前缀） */
export function doneLabelOfImTool(tool: ImToolSummaryView): string {
  if (typeof tool.doneLabel === 'string' && tool.doneLabel.trim() !== '') {
    return tool.doneLabel.trim()
  }
  const p = String(tool.phase ?? '').trim()
  if (p.startsWith('正在')) return p.slice(2)
  return p || String(tool.name ?? '').trim() || '调用工具'
}

function parseImMessageAtMs(at?: string): number {
  const s = typeof at === 'string' ? at.trim() : ''
  return s !== '' ? Date.parse(s) : NaN
}

function mergeClientToolSummary(later: ImToolSummaryView, earlier: ImToolSummaryView): ImToolSummaryView {
  const pickStr = (a?: string, b?: string): string | undefined => {
    if (typeof a === 'string' && a.trim() !== '') return a
    if (typeof b === 'string' && b.trim() !== '') return b
    return undefined
  }
  const mergedResultText = pickStr(later.resultText, earlier.resultText)
  const laterHasResult = typeof later.resultText === 'string' && later.resultText.trim() !== ''
  const resultChars = laterHasResult
    ? (later.resultChars ?? earlier.resultChars)
    : (earlier.resultChars ?? later.resultChars)
  const resultTruncated = laterHasResult
    ? (later.resultTruncated === true ? true : undefined)
    : (earlier.resultTruncated === true ? true : undefined)
  const mergedOk = later.ok === false || earlier.ok === false ? false : (later.ok ?? earlier.ok)
  const doneLabel = pickStr(later.doneLabel, earlier.doneLabel)
  const target = pickStr(later.target, earlier.target)
  const argsText = pickStr(later.argsText, earlier.argsText)
  const at = pickStr(later.at, earlier.at)
  const brief = pickStr(later.brief, earlier.brief)
  const step = later.step != null ? later.step : earlier.step
  const durationMs = later.durationMs != null ? later.durationMs : earlier.durationMs
  return {
    ...earlier,
    ...later,
    name: pickStr(later.name, earlier.name) ?? later.name,
    phase: pickStr(later.phase, earlier.phase) ?? later.phase,
    ...(doneLabel !== undefined ? { doneLabel } : {}),
    ...(target !== undefined ? { target } : {}),
    ...(argsText !== undefined ? { argsText } : {}),
    ...(mergedResultText !== undefined ? { resultText: mergedResultText } : {}),
    ...(resultChars !== undefined ? { resultChars } : {}),
    ...(resultTruncated !== undefined ? { resultTruncated } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(step !== undefined ? { step } : {}),
    ...(at !== undefined ? { at } : {}),
    ...(brief !== undefined ? { brief } : {}),
    ok: mergedOk,
  }
}

function dedupeProcessStepsByCallId(steps: readonly ImProcessStepView[]): ImProcessStepView[] {
  if (steps.length === 0) return []
  const lastStepByCallId = new Map<string, number>()
  let hasDup = false
  const seen = new Set<string>()
  for (let sIdx = 0; sIdx < steps.length; sIdx += 1) {
    for (const t of steps[sIdx].tools) {
      const cid = typeof t?.callId === 'string' ? t.callId.trim() : ''
      if (cid === '') continue
      if (seen.has(cid)) hasDup = true
      seen.add(cid)
      lastStepByCallId.set(cid, sIdx)
    }
  }
  if (!hasDup) return [...steps]

  const earlierByCallId = new Map<string, ImToolSummaryView>()
  const out: ImProcessStepView[] = []
  for (let sIdx = 0; sIdx < steps.length; sIdx += 1) {
    const step = steps[sIdx]
    const keptTools: ImToolSummaryView[] = []
    const keptIdxByCid = new Map<string, number>()
    for (const t of step.tools) {
      const cid = typeof t?.callId === 'string' ? t.callId.trim() : ''
      if (cid === '') {
        keptTools.push(t)
        continue
      }
      if (lastStepByCallId.get(cid) !== sIdx) {
        const prevAcc = earlierByCallId.get(cid)
        earlierByCallId.set(cid, prevAcc != null ? mergeClientToolSummary(t, prevAcc) : t)
        continue
      }
      const earlierAcc = earlierByCallId.get(cid)
      const mergedTool = earlierAcc != null ? mergeClientToolSummary(t, earlierAcc) : t
      const prevIdx = keptIdxByCid.get(cid)
      if (prevIdx !== undefined) {
        keptTools[prevIdx] = mergeClientToolSummary(mergedTool, keptTools[prevIdx])
      } else {
        keptIdxByCid.set(cid, keptTools.length)
        keptTools.push(mergedTool)
      }
    }
    const hasThinking = typeof step.thinking === 'string' && step.thinking.trim() !== ''
    const hasText = step.text.trim() !== ''
    if (!hasThinking && !hasText && keptTools.length === 0) continue
    out.push({
      ...step,
      tools: keptTools,
    })
  }
  return out
}

/**
 * Prompt 193 / Prompt 209 / Prompt 239 / Prompt 510：将同一轮相邻连续 `role === 'assistant'` 消息中的中间工具步与过渡短句
 * 归并收拢为一条轻量可折叠的「执行过程」条，仅保留该轮最终回复正文承载底部操作栏。
 * 已完成轮次若末条附带前置 tools，将 `last.tools` 纳入上方执行过程，正文完整渲染在下方；
 * 运行中最后一轮若末条仍带 tools（尚未产出终答），留在 processSteps 中避免过渡句倒置；
 * 遇到不同 `turn` 或完整终答后出现时间倒挂（`nextMs < prevMs - 2000`）时主动断开，防止跨轮吞并终答。
 */
export function groupImMessagesForRender(messages: readonly ImMessageView[], isRunning = false): ImRenderBlock[] {
  const out: ImRenderBlock[] = []
  const hasTools = (m: ImMessageView): boolean => Array.isArray(m.tools) && m.tools.length > 0

  let i = 0
  let userOrdinal = 0
  let runOrdinalAfterUser = 0
  while (i < messages.length) {
    const cur = messages[i]
    if (cur.role !== 'assistant') {
      userOrdinal += 1
      runOrdinalAfterUser = 0
      out.push({ kind: 'user', msg: cur })
      i += 1
      continue
    }

    let currentTurn = typeof cur.turn === 'number' && Number.isFinite(cur.turn) && cur.turn > 0 ? cur.turn : 0
    let hasCompleteReply = cur.text.trim() !== ''
    let prevMs = parseImMessageAtMs(cur.at)
    let end = i + 1
    while (end < messages.length && messages[end].role === 'assistant') {
      const next = messages[end]
      const nextTurn = typeof next.turn === 'number' && Number.isFinite(next.turn) && next.turn > 0 ? next.turn : 0
      if (currentTurn > 0 && nextTurn > 0 && nextTurn !== currentTurn) break
      const nextMs = parseImMessageAtMs(next.at)
      if (hasCompleteReply && Number.isFinite(prevMs) && Number.isFinite(nextMs) && nextMs < prevMs - 2000) {
        break
      }
      if (currentTurn === 0 && nextTurn > 0) currentTurn = nextTurn
      if (next.text.trim() !== '') hasCompleteReply = true
      if (Number.isFinite(nextMs)) prevMs = nextMs
      end += 1
    }
    const run = messages.slice(i, end)
    i = end

    if (!run.some(hasTools)) {
      for (const m of run) out.push({ kind: 'assistant', msg: m })
      continue
    }

    const isLastRun = i === messages.length
    const last = run[run.length - 1]
    const lastHasTools = hasTools(last)
    const isLiveStreamingLast = last.id === 'im-streaming-live'
      && (last.text.trim() !== '' || (typeof last.thinking === 'string' && last.thinking.trim() !== ''))
    const hasFinalReply = (last.text.trim() !== '' && !(isRunning && isLastRun && lastHasTools)) || isLiveStreamingLast
    const hasToolsFrom: boolean[] = new Array(run.length).fill(false)
    for (let j = run.length - 1; j >= 0; j -= 1) {
      hasToolsFrom[j] = hasTools(run[j]) || (j + 1 < run.length && hasToolsFrom[j + 1])
    }

    const rawProcessSteps: ImProcessStepView[] = []
    const extraReplies: ImMessageView[] = []

    if (hasFinalReply) {
      for (let j = 0; j < run.length - 1; j += 1) {
        const m = run[j]
        if (hasTools(m) || (j + 1 < run.length && hasToolsFrom[j + 1])) {
          const stepThinking = typeof m.thinking === 'string' && m.thinking.trim() !== '' ? m.thinking.trim() : undefined
          rawProcessSteps.push({
            id: m.id,
            text: m.text.trim(),
            ...(stepThinking !== undefined ? { thinking: stepThinking } : {}),
            tools: hasTools(m) ? [...m.tools!] : [],
          })
        } else {
          extraReplies.push(m)
        }
      }
      if (lastHasTools) {
        rawProcessSteps.push({
          id: last.id + ':tools',
          text: '',
          tools: [...last.tools!],
        })
      }
    } else {
      for (const m of run) {
        const stepThinking = typeof m.thinking === 'string' && m.thinking.trim() !== '' ? m.thinking.trim() : undefined
        rawProcessSteps.push({
          id: m.id,
          text: m.text.trim(),
          ...(stepThinking !== undefined ? { thinking: stepThinking } : {}),
          tools: hasTools(m) ? [...m.tools!] : [],
        })
      }
    }

    const processSteps = dedupeProcessStepsByCallId(rawProcessSteps)
    const allTools = processSteps.flatMap((s) => s.tools)
    const distinctSteps = new Set<number>()
    let toolsWithoutStep = 0
    for (const t of allTools) {
      if (typeof t.step === 'number' && Number.isFinite(t.step) && t.step > 0) {
        distinctSteps.add(Math.floor(t.step))
      } else {
        toolsWithoutStep += 1
      }
    }
    const toolCallCount = allTools.length
    const stepCount = allTools.length > 0
      ? (distinctSteps.size > 0 ? distinctSteps.size + toolsWithoutStep : allTools.length)
      : processSteps.length
    const uniqueLabels = [...new Set(allTools.map((t) => doneLabelOfImTool(t)))]
    const labelPreview = uniqueLabels.length > 0
      ? uniqueLabels.slice(0, 5).join('、') + (uniqueLabels.length > 5 ? ' 等' : '')
      : ''
    const hasParallelCalls = toolCallCount > stepCount
    const summaryBase = hasParallelCalls
      ? `执行过程 · 共 ${stepCount} 步（${toolCallCount} 次工具调用）`
      : `执行过程 · 共 ${stepCount} 步`
    if (processSteps.length > 0) {
      runOrdinalAfterUser += 1
    }
    const process: ImProcessGroupView | undefined = processSteps.length > 0
      ? {
        key: `proc:u${userOrdinal}:r${runOrdinalAfterUser}`,
        stepCount,
        toolCallCount,
        summaryText: labelPreview !== ''
          ? (hasParallelCalls ? `${summaryBase}：${labelPreview}` : `${summaryBase}（${labelPreview}）`)
          : summaryBase,
        hasError: allTools.some((t) => t.ok === false),
        steps: processSteps,
      }
      : undefined

    const runActions: ChatUiActionView[] = []
    const actSeen = new Set<string>()
    for (const m of run) {
      if (!Array.isArray(m.uiActions)) continue
      for (const a of m.uiActions) {
        const k = JSON.stringify([
          a.kind,
          a.project ?? '',
          a.unitId ?? '',
          a.deliverableId ?? '',
          a.view ?? '',
          a.manager ?? '',
          a.scenario ?? '',
          a.nodeKey ?? '',
          a.coverId ?? '',
          a.templateId ?? '',
          a.confirmToken ?? '',
        ])
        if (actSeen.has(k)) continue
        actSeen.add(k)
        runActions.push(a)
      }
    }

    if (hasFinalReply) {
      const mergedLast = runActions.length > 0 ? { ...last, uiActions: runActions } : last
      if (extraReplies.length > 0) {
        if (process != null) out.push({ kind: 'process_only', process })
        for (const em of extraReplies) out.push({ kind: 'assistant', msg: em })
        out.push({ kind: 'assistant', msg: mergedLast })
      } else {
        out.push({ kind: 'assistant', msg: mergedLast, ...(process != null ? { process } : {}) })
      }
    } else if (process != null) {
      out.push({ kind: 'process_only', process, ...(runActions.length > 0 ? { uiActions: runActions } : {}) })
    }
  }

  return out
}

export const groupImMessages = groupImMessagesForRender

export interface ImTranscriptDiagnosisInput {
  code?: string
  summary?: string
  detail?: string
  oneLine?: string
  markdown?: string
  label?: string
}

export interface ImTranscriptInput {
  title?: string
  kind?: 'idea' | 'unit' | 'review' | string
  status?: string
  model?: string | null
  reasoningEffort?: string | null
  messages: readonly ImMessageView[]
  metrics?: {
    turns?: number
    steps?: number
    totalTokens?: number
    model?: string
    reasoningEffort?: string
  } | null
  livePhase?: string
  liveProgress?: ImLiveProgressView | null
  diagnosis?: ImTranscriptDiagnosisInput | null
  streamError?: string | null
  isRunning?: boolean
  /** 是否在导出记录中展开输出思考过程与工具入参/返回明细（默认 true） */
  includeProcessDetails?: boolean
}

function fmtTranscriptLocalTime(iso?: string): string {
  const raw = String(iso ?? '').trim()
  if (raw === '') return ''
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

function fmtCompactTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`
}

function collectToolCountEntries(
  toolCounts: Readonly<Record<string, number>> | undefined,
  tools: readonly ImToolSummaryView[],
): Array<[string, number]> {
  const map = new Map<string, number>()
  if (toolCounts != null && typeof toolCounts === 'object') {
    for (const [rawName, rawVal] of Object.entries(toolCounts)) {
      const name = rawName.trim()
      if (name !== '' && typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0) {
        map.set(name, Math.floor(rawVal))
      }
    }
  }
  if (map.size === 0 && tools.length > 0) {
    for (const t of tools) {
      const name = String(t?.name ?? '').trim() || doneLabelOfImTool(t)
      map.set(name, (map.get(name) ?? 0) + 1)
    }
  }
  return [...map.entries()]
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, 8)
}

const TRANSCRIPT_DETAIL_TRUNCATE_SUFFIX = '…（已截断）'
const TRANSCRIPT_MAX_TOOL_DETAIL_CHARS = 2000

function formatToolDurationTag(durationMs?: number): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return ''
  const ms = Math.round(durationMs)
  if (ms < 1000) return ` (${ms}ms)`
  return ` (${(ms / 1000).toFixed(ms < 10000 ? 1 : 0).replace(/\.0$/, '')}s)`
}

function sanitizeMarkdownQuoteBody(rawText: string, maxChars: number): string {
  let s = String(rawText ?? '').replace(/\r\n?/g, '\n').trim()
  if (s === '') return ''
  // 防止内容中的三反引号破坏外部 Markdown 块结构
  s = s.replace(/```/g, '`\u200b``')
  if (s.length > maxChars) {
    s = maxChars > TRANSCRIPT_DETAIL_TRUNCATE_SUFFIX.length
      ? s.slice(0, maxChars - TRANSCRIPT_DETAIL_TRUNCATE_SUFFIX.length) + TRANSCRIPT_DETAIL_TRUNCATE_SUFFIX
      : s.slice(0, maxChars)
  }
  return s
}

function formatThinkingQuoteLines(thinking: string): string[] {
  const clean = sanitizeMarkdownQuoteBody(thinking, 8000)
  if (clean === '') return []
  const rawLines = clean.split('\n')
  if (rawLines.length === 1) {
    return [`> 思考过程：${rawLines[0]}`]
  }
  return ['> 思考过程：', ...rawLines.map((l) => (l === '' ? '>' : `> ${l}`))]
}

function appendQuotedToolDetail(lines: string[], label: string, rawText: string, maxChars: number): void {
  const clean = sanitizeMarkdownQuoteBody(rawText, maxChars)
  if (clean === '') return
  const bodyLines = clean.split('\n')
  if (bodyLines.length === 1 && bodyLines[0].length <= 120) {
    lines.push(`>   ${label}：${bodyLines[0]}`)
    return
  }
  lines.push(`>   ${label}：`)
  for (const line of bodyLines) {
    lines.push(line === '' ? '>' : `>     ${line}`)
  }
}

function formatToolStepDetailLine(t: ImToolSummaryView, fallbackStep: number): string {
  const stepTag = typeof t.step === 'number' && Number.isFinite(t.step) && t.step > 0
    ? `#${Math.floor(t.step)}`
    : `#${fallbackStep}`
  const name = String(t.name ?? '').trim() || doneLabelOfImTool(t)
  const target = String(t.target ?? '').trim()
  const call = target !== '' ? `${name}(${target})` : name
  const mark = t.ok === false ? '✗' : '✓'
  const dur = formatToolDurationTag(t.durationMs)
  const brief = String(t.brief ?? '').trim()
  return `${stepTag} ${call} ${mark}${dur}${brief !== '' ? ` ${brief}` : ''}`
}

function formatStepTextQuoteLines(stepText: string): string[] {
  const clean = sanitizeMarkdownQuoteBody(stepText, 8000)
  if (clean === '') return []
  return clean.split('\n').map((l) => (l === '' ? '>' : `> ${l}`))
}

function formatProcessQuoteLines(
  process: ImProcessGroupView,
  includeDetails: boolean,
  includeStepText = true,
): string[] {
  const allTools = process.steps.flatMap((s) => s.tools)
  const uniqueLabels = [...new Set(allTools.map((t) => doneLabelOfImTool(t)))]
  const toolCallCount = typeof process.toolCallCount === 'number' && Number.isFinite(process.toolCallCount) && process.toolCallCount > 0
    ? Math.floor(process.toolCallCount)
    : allTools.length
  const stepHeading = toolCallCount > process.stepCount
    ? `执行过程 · 共 ${process.stepCount} 步（${toolCallCount} 次工具调用）`
    : `执行过程 · 共 ${process.stepCount} 步`
  const lines: string[] = [
    uniqueLabels.length > 0
      ? `> ${stepHeading}：${uniqueLabels.join('、')}`
      : `> ${stepHeading}`,
  ]
  for (const t of allTools) {
    if (t.ok === false) {
      const brief = String(t.brief ?? '').trim()
      lines.push(`> 失败步骤：✗ ${doneLabelOfImTool(t)}${brief !== '' ? `（${brief}）` : ''}`)
    }
  }
  const hasTarget = allTools.some((t) => typeof t.target === 'string' && t.target.trim() !== '')
  const hasToolDetails = includeDetails && allTools.some(
    (t) => (typeof t.argsText === 'string' && t.argsText.trim() !== '')
      || (typeof t.resultText === 'string' && t.resultText.trim() !== ''),
  )
  const hasThinking = includeDetails && process.steps.some(
    (s) => typeof s.thinking === 'string' && s.thinking.trim() !== '',
  )
  const hasStepText = includeStepText && process.steps.some(
    (s) => typeof s.text === 'string' && s.text.trim() !== '',
  )
  if (allTools.length > 0 && (hasTarget || hasToolDetails || process.stepCount >= 4 || toolCallCount >= 4)) {
    const countEntries = collectToolCountEntries(undefined, allTools)
    if (countEntries.some(([, n]) => n >= 2)) {
      lines.push(`> 工具频次：${countEntries.map(([k, v]) => `${k} ×${v}`).join('、')}`)
    }
    lines.push('> 最近步骤明细：')
    let toolIdx = 0
    for (const step of process.steps) {
      if (includeDetails && typeof step.thinking === 'string' && step.thinking.trim() !== '') {
        lines.push(...formatThinkingQuoteLines(step.thinking))
      }
      if (includeStepText && typeof step.text === 'string' && step.text.trim() !== '') {
        lines.push(...formatStepTextQuoteLines(step.text))
      }
      for (const t of step.tools) {
        toolIdx += 1
        lines.push(`> ${formatToolStepDetailLine(t, toolIdx)}`)
        if (includeDetails) {
          if (typeof t.argsText === 'string' && t.argsText.trim() !== '') {
            appendQuotedToolDetail(lines, '入参', t.argsText, TRANSCRIPT_MAX_TOOL_DETAIL_CHARS)
          }
          if (typeof t.resultText === 'string' && t.resultText.trim() !== '') {
            appendQuotedToolDetail(lines, '返回', t.resultText, TRANSCRIPT_MAX_TOOL_DETAIL_CHARS)
          }
        }
      }
    }
  } else if (hasThinking || hasStepText) {
    for (const step of process.steps) {
      if (includeDetails && typeof step.thinking === 'string' && step.thinking.trim() !== '') {
        lines.push(...formatThinkingQuoteLines(step.thinking))
      }
      if (includeStepText && typeof step.text === 'string' && step.text.trim() !== '') {
        lines.push(...formatStepTextQuoteLines(step.text))
      }
    }
  }
  return lines
}

/**
 * Prompt 246 / Prompt 297：将当前 IM 会话导出为干净、零 UI 杂音的完整 Markdown 记录，
 * 复用 `groupImMessagesForRender` 保证与界面展示结构一致，并完整保留附件、
 * 实时执行轨迹、工具频次与步骤明细、失败工具原因及异常诊断。
 */
export function formatImTranscriptMarkdown(input: ImTranscriptInput): string {
  const msgs = Array.isArray(input.messages) ? input.messages : []
  const errText = String(input.streamError ?? '').trim()
  const diagCode = String(input.diagnosis?.code ?? '').trim()
  const diagSummary = String(input.diagnosis?.summary ?? input.diagnosis?.oneLine ?? '').trim()
  const diagDetail = String(input.diagnosis?.detail ?? '').trim()
  const hasDiag = diagCode !== '' || diagSummary !== '' || diagDetail !== ''

  const lp = input.liveProgress ?? null
  const liveRecentTools = Array.isArray(lp?.recentTools) ? lp.recentTools : []
  const liveCountEntries = collectToolCountEntries(lp?.toolCounts, liveRecentTools)
  const liveLastTool = String(lp?.lastTool ?? '').trim()
  const rawLivePhase = String(input.livePhase ?? '').trim()
  const lpPhaseText = String(lp?.phaseText ?? '').trim()
  const lpStep = typeof lp?.step === 'number' && Number.isFinite(lp.step) && lp.step > 0 ? Math.floor(lp.step) : 0
  const lpToolCalls = typeof lp?.toolCalls === 'number' && Number.isFinite(lp.toolCalls) && lp.toolCalls > 0 ? Math.floor(lp.toolCalls) : 0
  const liveDisplayStep = Math.max(lpStep, lpToolCalls)
  const livePhaseStr = rawLivePhase !== ''
    ? rawLivePhase
    : (lpPhaseText !== '' ? (liveDisplayStep > 0 ? `第 ${liveDisplayStep} 步 · ${lpPhaseText}` : lpPhaseText) : '')
  const hasLiveTrace = liveRecentTools.length > 0 || liveCountEntries.length > 0 || liveLastTool !== '' || livePhaseStr !== ''

  if (msgs.length === 0 && errText === '' && !hasDiag && !hasLiveTrace) return ''

  const includeDetails = input.includeProcessDetails !== false
  const blocks = groupImMessagesForRender(msgs, input.isRunning === true)
  const title = String(input.title ?? '').trim() || '未命名会话'

  const metaParts: string[] = []
  const modelName = String(input.model ?? input.metrics?.model ?? lp?.model ?? '').trim()
  const effortName = String(input.reasoningEffort ?? input.metrics?.reasoningEffort ?? lp?.reasoningEffort ?? '').trim()
  if (modelName !== '') {
    metaParts.push(`模型：${modelName}${effortName !== '' ? `（${effortName}）` : ''}`)
  }
  const turns = typeof input.metrics?.turns === 'number' && input.metrics.turns > 0
    ? input.metrics.turns
    : (typeof lp?.turns === 'number' && lp.turns > 0 ? lp.turns : 0)
  const metricsSteps = typeof input.metrics?.steps === 'number' && input.metrics.steps > 0 ? input.metrics.steps : 0
  const steps = Math.max(metricsSteps, liveDisplayStep)
  if (turns > 0 || steps > 0) {
    metaParts.push(`轮数/步数：${turns} 轮 / ${steps} 步`)
  }
  const totalTokens = typeof input.metrics?.totalTokens === 'number' && Number.isFinite(input.metrics.totalTokens) && input.metrics.totalTokens > 0
    ? Math.round(input.metrics.totalTokens)
    : 0
  if (totalTokens > 0) {
    metaParts.push(`Token：${fmtCompactTokens(totalTokens)}`)
  }
  const msgCount = blocks.length > 0 ? blocks.length : msgs.length
  if (msgCount > 0) {
    metaParts.push(`消息数：${msgCount} 条`)
  }

  const sections: string[] = []
  const headerLines = [`# 会话记录：${title}`]
  if (metaParts.length > 0) headerLines.push(metaParts.join(' · '))
  sections.push(headerLines.join('\n'))

  for (let blockIdx = 0; blockIdx < blocks.length; blockIdx += 1) {
    const block = blocks[blockIdx]
    if (block.kind === 'user') {
      const tm = fmtTranscriptLocalTime(block.msg.at)
      const part: string[] = [`## 用户${tm !== '' ? `（${tm}）` : ''}`]
      if (Array.isArray(block.msg.attachments) && block.msg.attachments.length > 0) {
        const attItems = block.msg.attachments
          .map((att) => {
            const name = displayAttachFileName(att.name) || String(att.name ?? '').trim()
            if (name === '') return ''
            const sz = fmtAttachBytes(att.bytes)
            return sz !== '' ? `${name}（${sz}）` : name
          })
          .filter((x) => x !== '')
        if (attItems.length > 0) part.push(`> 附件：${attItems.join('、')}`)
      }
      const body = String(block.msg.text ?? '').trim()
      if (body !== '') part.push(body)
      sections.push(part.join('\n\n'))
      continue
    }

    if (block.kind === 'assistant') {
      const tm = fmtTranscriptLocalTime(block.msg.at)
      const part: string[] = [`## 助手${tm !== '' ? `（${tm}）` : ''}`]
      if (block.process != null) {
        part.push(formatProcessQuoteLines(block.process, includeDetails).join('\n'))
      }
      if (includeDetails && typeof block.msg.thinking === 'string' && block.msg.thinking.trim() !== '') {
        part.push(formatThinkingQuoteLines(block.msg.thinking).join('\n'))
      }
      const body = String(block.msg.text ?? '').trim()
      if (body !== '') part.push(body)
      sections.push(part.join('\n\n'))
      continue
    }

    // process_only（进行中或无终答的纯过程块；仅运行中末尾块标「进行中」，已完工写手会话标「执行过程」）
    const isActiveTailProcess = input.isRunning === true && blockIdx === blocks.length - 1
    const part: string[] = [isActiveTailProcess ? '## 助手（进行中）' : '## 助手（执行过程）']
    part.push(formatProcessQuoteLines(block.process, includeDetails, false).join('\n'))
    const stepTexts = block.process.steps
      .map((s) => String(s.text ?? '').trim())
      .filter((t) => t !== '')
    if (stepTexts.length > 0) {
      part.push(stepTexts.join('\n\n'))
    }
    sections.push(part.join('\n\n'))
  }

  // 运行中或最新一轮尚无助手正文/过程块落盘时，补充实时内存执行轨迹，避免复制记录仅剩首条用户消息
  const lastBlock = blocks[blocks.length - 1]
  const hasAssistantTail = lastBlock != null && (lastBlock.kind === 'assistant' || lastBlock.kind === 'process_only')
  if (!hasAssistantTail && hasLiveTrace) {
    const part: string[] = ['## 助手（实时执行轨迹）']
    const traceLines: string[] = []
    if (livePhaseStr !== '') traceLines.push(`> 当前阶段：${livePhaseStr}`)
    if (liveLastTool !== '' && liveRecentTools.length === 0) traceLines.push(`> 最近工具：${liveLastTool}`)
    if (liveCountEntries.length > 0) {
      traceLines.push(`> 工具频次：${liveCountEntries.map(([k, v]) => `${k} ×${v}`).join('、')}`)
    }
    if (liveRecentTools.length > 0) {
      const offset = Math.max(liveRecentTools.length, liveDisplayStep) - liveRecentTools.length
      traceLines.push(`> 最近步骤明细（共 ${liveRecentTools.length} 条）：`)
      for (let i = 0; i < liveRecentTools.length; i += 1) {
        const t = liveRecentTools[i]
        traceLines.push(`> ${formatToolStepDetailLine(t, offset + i + 1)}`)
        if (includeDetails) {
          if (typeof t.argsText === 'string' && t.argsText.trim() !== '') {
            appendQuotedToolDetail(traceLines, '入参', t.argsText, TRANSCRIPT_MAX_TOOL_DETAIL_CHARS)
          }
          if (typeof t.resultText === 'string' && t.resultText.trim() !== '') {
            appendQuotedToolDetail(traceLines, '返回', t.resultText, TRANSCRIPT_MAX_TOOL_DETAIL_CHARS)
          }
        }
      }
    }
    if (traceLines.length > 0) part.push(traceLines.join('\n'))
    sections.push(part.join('\n\n'))
  }

  if (hasDiag || errText !== '') {
    const diagLines: string[] = ['## 异常诊断']
    if (diagCode !== '') diagLines.push(`- 异常代码：${diagCode}`)
    if (diagSummary !== '') diagLines.push(`- 摘要：${diagSummary}`)
    if (diagDetail !== '' && diagDetail !== diagSummary) {
      if (diagDetail.includes('\n')) {
        diagLines.push('- 详情：')
        for (const line of diagDetail.split(/\r?\n/)) {
          diagLines.push(`  ${line}`)
        }
      } else {
        diagLines.push(`- 详情：${diagDetail}`)
      }
    }
    if (errText !== '') diagLines.push(`- 错误：${errText}`)
    sections.push(diagLines.join('\n'))
  }

  return sections.join('\n\n').trim()
}

export interface ImDetailReconcileLike {
  threadId: string
  kind?: 'idea' | 'unit' | 'review' | string
  mode?: 'pending' | 'doing' | 'chat' | string
  sessionId?: string
  messages: ImMessageView[]
}

function isSameImViewMessage(a: ImMessageView, b: ImMessageView): boolean {
  const aid = String(a.id ?? '').trim()
  const bid = String(b.id ?? '').trim()
  if (aid !== '' && aid === bid) return true
  if (a.role !== b.role) return false
  const aTurn = typeof a.turn === 'number' && Number.isFinite(a.turn) && a.turn > 0 ? a.turn : 0
  const bTurn = typeof b.turn === 'number' && Number.isFinite(b.turn) && b.turn > 0 ? b.turn : 0
  if (aTurn > 0 && bTurn > 0 && aTurn !== bTurn) return false
  const ta = typeof a.at === 'string' && a.at.trim() !== '' ? Date.parse(a.at) : NaN
  const tb = typeof b.at === 'string' && b.at.trim() !== '' ? Date.parse(b.at) : NaN
  const maxDeltaMs = a.role === 'assistant' ? 30 * 60_000 : 120_000
  if (Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) > maxDeltaMs) return false
  const textA = String(a.text ?? '').trim()
  const textB = String(b.text ?? '').trim()
  if (textA !== textB) return false
  const attA = (a.attachments ?? [])
    .map((x) => (displayAttachFileName(x.name) || String(x.name ?? '').trim()).toLowerCase())
    .filter(Boolean)
    .sort()
  const attB = (b.attachments ?? [])
    .map((x) => (displayAttachFileName(x.name) || String(x.name ?? '').trim()).toLowerCase())
    .filter(Boolean)
    .sort()
  if (attA.length !== attB.length || !attA.every((k, i) => k === attB[i])) return false
  if (textA !== '' || attA.length > 0) return true
  const toolsA = a.tools ?? []
  const toolsB = b.tools ?? []
  if (toolsA.length === 0 || toolsB.length === 0 || toolsA.length !== toolsB.length) return false
  const toolSig = (t: ImToolSummaryView): string => {
    const cid = String(t.callId ?? '').trim()
    if (cid !== '') return `cid:${cid}`
    return `t:${String(t.name ?? '').trim()}|${String(t.target ?? '').trim()}|${t.step ?? ''}`
  }
  return toolsA.every((t, i) => toolSig(t) === toolSig(toolsB[i]))
}

/**
 * Prompt 548：前端 `GET /im/messages` 响应同会话防清屏、防瞬时回退纯函数合并器。
 *  1. 切换会话（`prev == null` 或 `threadId` 变更）或切换至全新会话实例（双方非空 `sessionId` 不等，如节点重新派工）→ 直接采纳 `next`；
 *  2. 同一会话同一实例下收到空消息列表而已有非空消息 → 保留既有稳定消息，仅刷新 `status`/`lastError`/`liveProgress`/`diagCard`/`metrics` 等最新运行字段；
 *  3. 同一会话同一实例下收到条数更少的落后列表（如模型异常瞬时读到旧快照或切模型空窗）→ 以 `next` 为最新底座，按非空 `id` 或角色+内容+时间戳单调对齐补齐缺失消息，绝不制造重复且不破坏既有顺序；
 *  4. 自动剔除 `prev` 中的临时流式预览占位（`im-streaming-live`），避免结束或报错后残留幽灵流式气泡。
 */
export function reconcileIncomingImDetail<T extends ImDetailReconcileLike>(
  prev: T | null | undefined,
  next: T,
): T {
  if (prev == null || prev.threadId !== next.threadId) return next
  const prevSid = String(prev.sessionId ?? '').trim()
  const nextSid = String(next.sessionId ?? '').trim()
  const sameSessionInstance = prevSid === '' || nextSid === '' || prevSid === nextSid
  if (!sameSessionInstance) return next

  const prevRaw = Array.isArray(prev.messages) ? prev.messages : []
  const nextRaw = Array.isArray(next.messages) ? next.messages : []
  const prevStable = prevRaw.filter((m) => m != null && m.id !== 'im-streaming-live')
  if (prevStable.length === 0) return next

  if (
    prev.mode === 'pending'
    && next.mode === 'pending'
    && prevSid === ''
    && nextSid === ''
    && prevStable.every((m) => m.isNote === true)
  ) {
    return next
  }

  const nextStreaming = nextRaw.filter((m) => m != null && m.id === 'im-streaming-live')
  const nextStable = nextRaw.filter((m) => m != null && m.id !== 'im-streaming-live')

  if (nextStable.length === 0) {
    return {
      ...next,
      messages: nextStreaming.length > 0 ? [...prevStable, ...nextStreaming] : prevStable,
    }
  }

  if (nextStable.length >= prevStable.length) {
    return next
  }

  const matchedNext = new Set<number>()
  const prevToNext = new Map<number, number>()
  let nextCursor = 0

  for (let pi = 0; pi < prevStable.length; pi += 1) {
    const pMsg = prevStable[pi]
    const pid = String(pMsg.id ?? '').trim()
    let hit = -1
    if (pid !== '') {
      for (let ni = 0; ni < nextStable.length; ni += 1) {
        if (!matchedNext.has(ni) && String(nextStable[ni].id ?? '').trim() === pid) {
          hit = ni
          break
        }
      }
    }
    if (hit < 0) {
      for (let ni = nextCursor; ni < nextStable.length; ni += 1) {
        if (!matchedNext.has(ni) && isSameImViewMessage(pMsg, nextStable[ni])) {
          hit = ni
          break
        }
      }
    }
    if (hit >= 0) {
      matchedNext.add(hit)
      prevToNext.set(pi, hit)
      if (hit >= nextCursor) nextCursor = hit + 1
    }
  }

  const headMissing: ImMessageView[] = []
  const afterNextAnchor = new Map<number, ImMessageView[]>()
  let lastMatchedNextIdx = -1

  for (let pi = 0; pi < prevStable.length; pi += 1) {
    const ni = prevToNext.get(pi)
    if (ni !== undefined) {
      lastMatchedNextIdx = ni
    } else if (lastMatchedNextIdx < 0) {
      headMissing.push(prevStable[pi])
    } else {
      const bucket = afterNextAnchor.get(lastMatchedNextIdx)
      if (bucket != null) bucket.push(prevStable[pi])
      else afterNextAnchor.set(lastMatchedNextIdx, [prevStable[pi]])
    }
  }

  const merged: ImMessageView[] = [...headMissing]
  for (let ni = 0; ni < nextStable.length; ni += 1) {
    merged.push(nextStable[ni])
    const anchored = afterNextAnchor.get(ni)
    if (anchored != null) {
      for (const item of anchored) merged.push(item)
    }
  }
  if (nextStreaming.length > 0) {
    for (const s of nextStreaming) merged.push(s)
  }

  return {
    ...next,
    messages: merged,
  }
}
