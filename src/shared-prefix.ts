/**
 * 全自动共享依赖前置 KV 缓存（schedule 层）。
 *
 * 原理（零配置、纯 TS 兼容鸿蒙 DSHM）：
 *  - 扫描当前项目 `board.nodes`，自动找出被 `>= 3` 个活跃任务节点共同依赖的已完成/已就绪纯文本上游产物
 *    （优先纳入表单汇总 / 项目信息清单类产物，自动跳过图片、PDF、表格、压缩包等二进制文件）；
 *  - 受单文件（<= 15,000 字符）与总计（<= 40,000 字符）体积保护约束，超出上限时按
 *    「表单/信息清单优先 → 被依赖节点数降序 → nodeId 字典序」择优纳入；
 *  - 选中文件严格按 `nodeId` 字典序拼接为字节级稳定的只读系统前置段，不含任何时间戳、runId 或本节易变字段；
 *  - 对正文中的 `{{` 做无损中和处理，防止 `@deepseek-ai/dsh-system-prompt` 的 `renderPrompt` 严格插值抛错；
 *  - 以相对路径 + 内容 `sha1` 计算指纹 `prefixHash`，上游一改动指纹即刻变化，绝不读脏缓存。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, relative } from 'node:path'

import { outputAbs, projectKey } from './artifact.js'
import { INFO_LIST_REL } from './form.js'
import { resolveProjectBaselineForSharedPrefix } from './knowledge.js'
import { activeUnits, type Board, type Unit } from './schema.js'

/** 注入 `assembly.sections` 的固定段名（全局唯一，满足 dsh-system-prompt/invariant 契约） */
export const SHARED_PREFIX_SECTION_NAME = 'dsh-plugin-solution:shared-prefix'

/** 公共底座统一只读前置段标题 */
export const SHARED_PREFIX_HEADER = '【项目公共底座材料（已前置，无需重复 read）】'

/** 触发自动前置的最小活跃下游依赖数 */
export const SHARED_PREFIX_MIN_DEPENDENTS = 3

/** 单文件字符上限 */
export const SHARED_PREFIX_MAX_FILE_CHARS = 15_000

/** 公共底座总字符上限 */
export const SHARED_PREFIX_MAX_TOTAL_CHARS = 40_000

/** 允许前置的纯文本扩展名（自动跳过图片、PDF、Office、压缩包等二进制文件） */
const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
  '.csv',
  '.tsv',
])

export interface SharedPrefixOptions {
  minDependents?: number
  maxFileChars?: number
  maxTotalChars?: number
}

export interface SharedPrefixItem {
  /** 主节点 ID（同物理文件去重时取字典序最小者） */
  nodeId: string
  /** 指向该物理文件的全部候选节点 ID（字典序） */
  nodeIds: string[]
  title: string
  /** 相对项目根的 POSIX 路径（不含本机绝对路径，确保跨环境前缀稳定） */
  relPath: string
  absPath: string
  dependentCount: number
  isForm: boolean
  chars: number
}

export interface SharedPrefixBundle {
  /** 由全部纳入文件的相对路径 + 内容计算的 sha1 指纹 */
  prefixHash: string
  /** 字节级稳定、已中和 `{{` 模板语法的系统前置段文本 */
  text: string
  /** 全部已被前置的上游节点 ID 集合 */
  includedNodeIds: ReadonlySet<string>
  /** 全部已被前置的上游文件绝对路径键集合（projectKey） */
  includedPathKeys: ReadonlySet<string>
  /** 按 nodeId 字典序排列的已纳入条目明细 */
  items: SharedPrefixItem[]
  totalChars: number
}

export interface SharedPrefixBinding {
  prefixHash: string
  text: string
  includedNodeIds: ReadonlySet<string>
}

/** 在飞写手子代理绑定表：childId → 公共底座快照（随派工注册、随结算清理） */
export const sharedPrefixByChild = new Map<string, SharedPrefixBinding>()

/** 当前进程中已成功挂载 `system-prompt/assemble` 瀑布钩子的引用计数 */
let activeHookCount = 0

export function setSharedPrefixHookActive(active: boolean): void {
  activeHookCount = active ? activeHookCount + 1 : Math.max(0, activeHookCount - 1)
}

export function isSharedPrefixHookActive(): boolean {
  return activeHookCount > 0
}

export function setSharedPrefixForChild(childId: string, binding: SharedPrefixBinding): void {
  const id = String(childId ?? '').trim()
  if (id === '') return
  sharedPrefixByChild.set(id, binding)
}

export function getSharedPrefixForChild(childId: string | undefined | null): SharedPrefixBinding | null {
  const id = String(childId ?? '').trim()
  return id === '' ? null : (sharedPrefixByChild.get(id) ?? null)
}

export function clearSharedPrefixForChild(childId: string | undefined | null): void {
  const id = String(childId ?? '').trim()
  if (id === '') return
  sharedPrefixByChild.delete(id)
}

/** 仅用于单测重置内存状态 */
export function clearAllSharedPrefixes(): void {
  sharedPrefixByChild.clear()
}

/**
 * 无损中和 `@deepseek-ai/dsh-system-prompt` 的 `{{variable}}` 模板插值语法：
 * 在每对相邻 `{` 之间插入零宽空格（U+200B），保证结果中绝不出现任何 `{{` 子串
 * （含 `{{{...}}}` 等连续花括号），从而确保 `renderPrompt()` 永不抛未知/格式错误异常。
 */
export function neutralizePromptTemplates(text: string): string {
  return String(text ?? '').replace(/\{(?=\{)/g, '{\u200B')
}

/** 稳定字典序比较（不依赖系统 locale，确保跨平台前缀字节一致） */
function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function isPlainTextPath(filePath: string): boolean {
  const ext = extname(filePath).toLowerCase()
  return TEXT_EXTENSIONS.has(ext)
}

function looksBinaryBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 4096)
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true
  }
  return false
}

function isFormOrInfoList(dep: Unit, relPath: string): boolean {
  if (dep.form != null) return true
  return relPath.replace(/\\/g, '/') === INFO_LIST_REL
}

function isCandidateReady(dep: Unit): boolean {
  if (dep.type !== 'task') return false
  if (dep.figure === true) return false
  if (dep.status === 'done') return true
  // 表单节点若已生成信息清单且未取消/未运行中，也视为已就绪基础产物
  if (dep.form != null && dep.status !== 'canceled' && dep.status !== 'doing') return true
  return false
}

function resolveDepFilePath(project: string, dep: Unit): { absPath: string; relPath: string } | null {
  const rawRel = dep.form != null
    ? ((dep.output ?? '').trim() !== '' ? String(dep.output).trim() : INFO_LIST_REL)
    : String(dep.output ?? '').trim()
  if (rawRel === '') return null
  const absPath = outputAbs(project, rawRel)
  if (absPath === '') return null
  const relPath = relative(project, absPath).replace(/\\/g, '/')
  if (relPath === '' || relPath.startsWith('../') || relPath === '..') return null
  return { absPath, relPath }
}

interface CandidateFile {
  nodeId: string
  nodeIds: string[]
  title: string
  relPath: string
  absPath: string
  isForm: boolean
  dependentUnits: Set<string>
  content: string
}

/**
 * 扫描项目看板与磁盘产物，全自动构建字节级稳定的公共底座前置快照。
 * 无合格公共上游时返回 `null`。
 */
export function buildSharedPrefixForProject(
  project: string,
  board: Board,
  opts: SharedPrefixOptions = {},
): SharedPrefixBundle | null {
  const minDependents = Math.max(1, Math.floor(opts.minDependents ?? SHARED_PREFIX_MIN_DEPENDENTS))
  const maxFileChars = Math.max(1, Math.floor(opts.maxFileChars ?? SHARED_PREFIX_MAX_FILE_CHARS))
  const maxTotalChars = Math.max(1, Math.floor(opts.maxTotalChars ?? SHARED_PREFIX_MAX_TOTAL_CHARS))

  const actives = activeUnits(board)
  const baselineKbList = actives.length > 0 ? resolveProjectBaselineForSharedPrefix(project) : []
  if (actives.length < minDependents && baselineKbList.length === 0) return null

  const byId = new Map<string, Unit>()
  for (const node of board.nodes) byId.set(node.id, node)

  // 按物理文件键归并，避免多个表单/别名节点重复注入同一份文件内容
  const candidatesByFile = new Map<string, CandidateFile>()

  for (const active of actives) {
    const uniqueDeps = new Set(active.deps ?? [])
    for (const depId of uniqueDeps) {
      const dep = byId.get(depId)
      if (dep == null || !isCandidateReady(dep)) continue
      const loc = resolveDepFilePath(project, dep)
      if (loc == null || !isPlainTextPath(loc.absPath)) continue

      const fileKey = projectKey(loc.absPath)
      const existing = candidatesByFile.get(fileKey)
      if (existing != null) {
        if (!existing.nodeIds.includes(dep.id)) {
          existing.nodeIds.push(dep.id)
          existing.nodeIds.sort(compareCodeUnits)
          if (compareCodeUnits(dep.id, existing.nodeId) < 0) {
            existing.nodeId = dep.id
            existing.title = (dep.title ?? '').trim() !== '' ? dep.title.trim() : dep.id
          }
        }
        if (isFormOrInfoList(dep, loc.relPath)) existing.isForm = true
        existing.dependentUnits.add(active.id)
        continue
      }

      if (!existsSync(loc.absPath)) continue
      let rawBuf: Buffer
      try {
        const st = statSync(loc.absPath)
        if (!st.isFile() || st.size === 0) continue
        // UTF-8 单字符最多 4 字节，先按字节做快速上界短路，避免把几十 MB 大文本整份读入内存
        if (st.size > maxFileChars * 4 + 64) continue
        rawBuf = readFileSync(loc.absPath)
      } catch {
        continue
      }
      if (looksBinaryBuffer(rawBuf)) continue

      const normalized = rawBuf.toString('utf8').replace(/\r\n?/g, '\n').trim()
      if (normalized === '' || normalized.length > maxFileChars) continue

      candidatesByFile.set(fileKey, {
        nodeId: dep.id,
        nodeIds: [dep.id],
        title: (dep.title ?? '').trim() !== '' ? dep.title.trim() : dep.id,
        relPath: loc.relPath,
        absPath: loc.absPath,
        isForm: isFormOrInfoList(dep, loc.relPath),
        dependentUnits: new Set([active.id]),
        content: normalized,
      })
    }
  }

  // 注入项目级基准知识库条目（全项目活跃章节共享，免重复 read，享受 KV 缓存命中）
  const activeIdSet = new Set(actives.map((u) => u.id))
  for (const kb of baselineKbList) {
    if (kb.content === '' || kb.content.length > maxFileChars) continue
    const fileKey = projectKey(kb.absPath)
    if (candidatesByFile.has(fileKey)) continue
    candidatesByFile.set(fileKey, {
      nodeId: kb.nodeId,
      nodeIds: [kb.nodeId],
      title: kb.title,
      relPath: kb.relPath,
      absPath: kb.absPath,
      isForm: true,
      dependentUnits: new Set(activeIdSet),
      content: kb.content,
    })
  }

  // 过滤出被 >= minDependents 个活跃任务节点共同依赖的文件（项目显式绑定的基准知识条目直接放行）
  const eligible = [...candidatesByFile.values()].filter(
    (c) => c.nodeId.startsWith('kb:') || c.dependentUnits.size >= minDependents,
  )
  if (eligible.length === 0) return null

  // 择优纳入顺序：表单/项目信息清单优先 → 被依赖活跃节点数降序 → nodeId 字典序
  eligible.sort((a, b) => {
    if (a.isForm !== b.isForm) return a.isForm ? -1 : 1
    if (a.dependentUnits.size !== b.dependentUnits.size) return b.dependentUnits.size - a.dependentUnits.size
    return compareCodeUnits(a.nodeId, b.nodeId)
  })

  const selected: CandidateFile[] = []
  let totalChars = 0
  for (const cand of eligible) {
    if (totalChars + cand.content.length > maxTotalChars) continue
    selected.push(cand)
    totalChars += cand.content.length
  }
  if (selected.length === 0) return null

  // KV Cache 命中生死线：最终拼装严格按 nodeId 字典序，确保字节级绝对稳定
  selected.sort((a, b) => compareCodeUnits(a.nodeId, b.nodeId))

  const hash = createHash('sha1')
  const lines: string[] = [
    SHARED_PREFIX_HEADER,
    '以下为本项目多个章节共同依赖的已定稿公共上游材料，已直接前置到系统上下文中，可直接引用其中的事实、数字与结论，无需再次调用 read 工具重复读取。',
  ]
  const includedNodeIds = new Set<string>()
  const includedPathKeys = new Set<string>()
  const items: SharedPrefixItem[] = []

  for (const item of selected) {
    hash.update(item.relPath)
    hash.update('\0')
    hash.update(item.content)
    hash.update('\0')

    for (const id of item.nodeIds) includedNodeIds.add(id)
    includedPathKeys.add(projectKey(item.absPath))

    items.push({
      nodeId: item.nodeId,
      nodeIds: [...item.nodeIds],
      title: item.title,
      relPath: item.relPath,
      absPath: item.absPath,
      dependentCount: item.dependentUnits.size,
      isForm: item.isForm,
      chars: item.content.length,
    })

    lines.push(
      '',
      `--- [${item.nodeId}] ${item.title} (${item.relPath}) ---`,
      item.content,
    )
  }

  const text = neutralizePromptTemplates(lines.join('\n'))
  return {
    prefixHash: hash.digest('hex'),
    text,
    includedNodeIds,
    includedPathKeys,
    items,
    totalChars,
  }
}

/** 判断当前节点是否实际依赖了公共底座中至少 1 个上游节点 */
export function unitUsesSharedPrefix(
  unit: Pick<Unit, 'deps'>,
  bundle: Pick<SharedPrefixBundle, 'includedNodeIds'> | null | undefined,
): boolean {
  if (bundle == null || bundle.includedNodeIds.size === 0) return false
  for (const id of bundle.includedNodeIds) {
    if (id.startsWith('kb:')) return true
  }
  for (const depId of unit.deps ?? []) {
    if (bundle.includedNodeIds.has(depId)) return true
  }
  return false
}

/**
 * 从 `system-prompt/assemble` 的 `AssembleContext` 中提取目标子代理 ID。
 * 遵循 `@deepseek-ai/dsh-agent` 的 `assembleContextFor(agent)` 契约（`context.scope === agent`），
 * 仅命中显式对应在飞子代理 ID，绝不误伤无 scope 或非目标会话。
 */
export function extractScopeChildId(context: unknown): string {
  if (context == null || typeof context !== 'object') return ''
  const c = context as { scope?: unknown; agent?: { id?: unknown } }
  if (c.scope !== undefined) {
    if (typeof c.scope === 'string') return c.scope.trim()
    if (c.scope != null && typeof c.scope === 'object') {
      const id = (c.scope as { id?: unknown }).id
      return typeof id === 'string' ? id.trim() : ''
    }
    return ''
  }
  if (c.agent != null && typeof c.agent === 'object') {
    const id = c.agent.id
    return typeof id === 'string' ? id.trim() : ''
  }
  return ''
}
