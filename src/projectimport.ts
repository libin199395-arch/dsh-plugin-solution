/**
 * 首页「导入已有方案」建板逻辑（不绑场景，直接按原文档目录生成项目板子）。
 *
 * 职责：
 *  1. `matchSectionsToLibrary`：按归一化标题软匹配节点库提示词（只作建议，不强绑）；
 *  2. `suggestImportTree`：按层级与正文情况给出默认勾选、章/节角色与导语标记；
 *  3. `suggestProjectName`：从原文件名推导建议项目名；
 *  4. `buildImportedBoard`：按确认后的目录树组装 Board，并落盘正文、v1 版本、指令文件与批注备注。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { outputAbs } from './artifact.js'
import type { ImportedComment, ImportedSection, ParsedImport } from './docimport.js'
import { writeFileSyncRetry } from './fsretry.js'
import { normTitle } from './impmap.js'
import { writeInstructionText } from './instruction.js'
import { keyToRelPath } from './nodes.js'
import { importDocCommentsAsRevisionRound } from './revisionstore.js'
import { artifactPathOf, type Board, type Unit } from './schema.js'
import { parseNodeTemplate, renderPrompt } from './template.js'
import { archiveVersion } from './versions.js'

export interface SectionLibMatch {
  key: string
  title: string
  skills?: string[]
}

export interface ImportTreeDefault {
  i: number
  include: boolean
  role: 'module' | 'task'
  hasLeadBody: boolean
}

export interface ImportCreateItem {
  i: number
  include: boolean
  role?: 'module' | 'task'
  title?: string
  useLibPrompt?: boolean
  libKey?: string
}

export interface BuildImportedBoardOpts {
  dir: string
  name: string
  parsed: ParsedImport
  items: readonly ImportCreateItem[]
  nodesDir: string
  /** 是否将 Word 批注导入到独立批注轮次（优先于旧字段 importCommentsAsNotes） */
  importComments?: boolean
  /** 旧字段兼容别名（不再写 unit_note，同样导入独立批注轮次） */
  importCommentsAsNotes?: boolean
}

export interface BuildImportedBoardStats {
  modules: number
  doneTasks: number
  plannedTasks: number
  images: number
  notes: number
  commentsCount: number
  commentRoundId?: string
}

export interface BuildImportedBoardResult {
  board: Board
  stats: BuildImportedBoardStats
}

interface RawLibNodeEntry {
  title?: unknown
  md?: unknown
  skills?: unknown
}

interface LoadedLibIndex {
  nodes: Record<string, RawLibNodeEntry>
}

function readLibIndex(nodesDir: string): LoadedLibIndex | null {
  if (nodesDir.trim() === '') return null
  const idxFile = join(nodesDir, '_index.json')
  if (!existsSync(idxFile)) return null
  try {
    const raw = JSON.parse(readFileSync(idxFile, 'utf8')) as Record<string, unknown>
    const nodes = raw.nodes
    if (nodes == null || typeof nodes !== 'object' || Array.isArray(nodes)) return null
    return { nodes: nodes as Record<string, RawLibNodeEntry> }
  } catch {
    return null
  }
}

function resolveLibMdPath(nodesDir: string, key: string, mdField: unknown): string | null {
  const mdStr = typeof mdField === 'string' ? mdField.trim() : ''
  if (mdStr === '') return null
  const relFromKey = keyToRelPath(key)
  if (relFromKey != null) {
    const byKey = join(nodesDir, ...relFromKey)
    if (existsSync(byKey)) return byKey
  }
  const parts = mdStr.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length === 0 || parts.some((p) => p === '.' || p === '..')) return null
  const byMd = join(nodesDir, ...parts)
  return existsSync(byMd) ? byMd : null
}

function readLibPrompt(nodesDir: string, idx: LoadedLibIndex | null, key: string): { text: string; skills: string[] } | null {
  if (idx == null || key.trim() === '') return null
  const entry = idx.nodes[key]
  if (entry == null) return null
  const file = resolveLibMdPath(nodesDir, key, entry.md)
  if (file == null) return null
  try {
    const md = readFileSync(file, 'utf8')
    const parsed = parseNodeTemplate(md)
    const rendered = renderPrompt(parsed).trim()
    if (rendered === '') return null
    const skills = Array.isArray(entry.skills)
      ? entry.skills.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
      : []
    return { text: rendered, skills }
  } catch {
    return null
  }
}

/** 节点库软匹配（只作建议，不强绑）：按标题归一化精确匹配有非空模板的库节点 */
export function matchSectionsToLibrary(
  sections: readonly ImportedSection[],
  nodesDir: string,
): Array<SectionLibMatch | null> {
  const idx = readLibIndex(nodesDir)
  if (idx == null) return sections.map(() => null)

  const byNorm = new Map<string, { key: string; title: string }>()
  for (const [key, entry] of Object.entries(idx.nodes)) {
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    const md = typeof entry.md === 'string' ? entry.md.trim() : ''
    if (title === '' || md === '') continue
    const nk = normTitle(title)
    if (nk === '' || byNorm.has(nk)) continue
    byNorm.set(nk, { key, title })
  }

  const promptCache = new Map<string, { text: string; skills: string[] } | null>()
  return sections.map((sec) => {
    const hit = byNorm.get(normTitle(sec.title))
    if (hit == null) return null
    let loaded = promptCache.get(hit.key)
    if (loaded === undefined) {
      loaded = readLibPrompt(nodesDir, idx, hit.key)
      promptCache.set(hit.key, loaded)
    }
    if (loaded == null) return null
    return {
      key: hit.key,
      title: hit.title,
      ...(loaded.skills.length > 0 ? { skills: loaded.skills } : {}),
    }
  })
}

/** 树预览默认规划：有子节 → module（含导语标记 hasLeadBody）；无子节 → task */
export function suggestImportTree(sections: readonly ImportedSection[]): ImportTreeDefault[] {
  return sections.map((s) => {
    const hasChildren = s.children.length > 0
    return {
      i: s.i,
      include: true,
      role: hasChildren ? 'module' : 'task',
      hasLeadBody: hasChildren && s.bodyMd.trim() !== '',
    }
  })
}

/** 从原文件名推导建议项目名（去掉扩展名与常见版本/日期前缀如 V1.0_261124_） */
export function suggestProjectName(fileName: string): string {
  const base = fileName.replace(/\\/g, '/').split('/').pop() ?? fileName
  const stem = base.replace(/\.(docx|md|txt)$/i, '').trim()
  const cleaned = stem
    .replace(/^[vV]\d+(?:\.\d+)*[\s_-]*/, '')
    .replace(/^\d{6,8}[\s_-]*/, '')
    .trim()
  return cleaned !== '' ? cleaned : (stem !== '' ? stem : '导入方案')
}

function defaultInstructionFor(title: string): string {
  return [
    '围绕本节主题「' + title + '」编写或修订正文内容：',
    '',
    '- 保留并延续已有正文的核心事实、数据与业务口径；',
    '- 结合本节备注与补充材料进行修改、补全或扩写；',
    '- 保持与前后章节术语统一、结构清晰、逻辑连贯。',
    '',
  ].join('\n')
}

/**
 * 按用户确认后的目录树直接建板（不写 scenario / lock / preset），
 * 同时落盘有正文节的产物与 v1 版本、每个 task 的写作指令、以及可选的独立 Word 批注轮次。
 */
export function buildImportedBoard(opts: BuildImportedBoardOpts): BuildImportedBoardResult {
  const { dir, name, parsed, items, nodesDir } = opts
  const shouldImportComments = opts.importComments ?? opts.importCommentsAsNotes ?? false
  const idx = readLibIndex(nodesDir)
  const now = new Date().toISOString()

  const nodes: Unit[] = []
  let modSeq = 0
  let taskSeq = 0
  let doneTasks = 0
  let plannedTasks = 0
  const commentEntries: Array<{ unitId: string; sectionTitle: string; comments: readonly ImportedComment[] }> = []
  const imageKeys = new Set<string>()

  const nextModId = (): string => 'm' + String(++modSeq).padStart(2, '0')
  const nextTaskId = (): string => 's' + String(++taskSeq).padStart(3, '0')

  const createTask = (params: {
    parent: string | null
    title: string
    section: ImportedSection
    useLibPrompt?: boolean
    libKey?: string
  }): Unit => {
    const id = nextTaskId()
    const title = params.title.trim().slice(0, 200) || '未命名节'
    const output = artifactPathOf(id, title)
    const bodyText = params.section.bodyMd.trim()

    let instructionText = defaultInstructionFor(title)
    let skills: string[] = []
    if (params.useLibPrompt === true && typeof params.libKey === 'string' && params.libKey.trim() !== '') {
      const hit = readLibPrompt(nodesDir, idx, params.libKey.trim())
      if (hit != null) {
        instructionText = hit.text
        skills = hit.skills
      }
    }
    writeInstructionText(dir, id, instructionText)

    const unit: Unit = {
      id,
      type: 'task',
      parent: params.parent,
      title,
      status: bodyText !== '' ? 'done' : 'planned',
      confirmed: false,
      mode: 'generated',
      card: title,
      output,
      deps: [],
      acceptance: [],
      scope: [],
      ...(skills.length > 0 ? { skills } : {}),
    }

    if (bodyText !== '') {
      const outAbs = outputAbs(dir, output)
      if (outAbs === '') throw new Error('产物路径越界：' + output)
      mkdirSync(dirname(outAbs), { recursive: true })
      writeFileSyncRetry(outAbs, bodyText, 'utf8')
      const arch = archiveVersion(dir, unit, 'manual', 0)
      if (!arch.ok) throw new Error('归档初始版本失败（' + id + '）：' + String(arch.error))
      unit.evidence = [{ check: 'file', path: output, ok: true, at: now, note: 'import:project' }]
      unit.updatedAt = now
      doneTasks += 1
    } else {
      plannedTasks += 1
    }

    for (const img of params.section.images) {
      imageKeys.add(img.sha1 !== '' ? img.sha1 : img.relPath)
    }

    if (shouldImportComments && params.section.comments.length > 0) {
      commentEntries.push({
        unitId: id,
        sectionTitle: title,
        comments: params.section.comments,
      })
    }

    nodes.push(unit)
    return unit
  }

  // 去重并按原文档顺序过滤已勾选节
  const seen = new Set<number>()
  const picked: ImportCreateItem[] = []
  for (const it of items) {
    if (!it.include) continue
    if (!Number.isInteger(it.i) || it.i < 0 || it.i >= parsed.sections.length) continue
    if (seen.has(it.i)) continue
    seen.add(it.i)
    picked.push(it)
  }
  picked.sort((a, b) => a.i - b.i)

  const modStack: Array<{ level: number; id: string }> = []
  for (const it of picked) {
    const sec = parsed.sections[it.i]
    const title = (typeof it.title === 'string' && it.title.trim() !== '' ? it.title.trim() : sec.title).slice(0, 200)
    const role: 'module' | 'task' = it.role === 'module' || it.role === 'task'
      ? it.role
      : (sec.children.length > 0 ? 'module' : 'task')

    while (modStack.length > 0 && modStack[modStack.length - 1].level >= sec.level) {
      modStack.pop()
    }
    const parentId = modStack.length > 0 ? modStack[modStack.length - 1].id : null

    if (role === 'module') {
      const modId = nextModId()
      nodes.push({
        id: modId,
        type: 'module',
        parent: parentId,
        title,
        status: 'planned',
        deps: [],
        acceptance: [],
        scope: [],
      })
      modStack.push({ level: sec.level, id: modId })
      // 有导语正文的父级模块：首位自动挂一个「概述」子 task 承载导语，保证一字不丢
      if (sec.bodyMd.trim() !== '') {
        createTask({
          parent: modId,
          title: '概述',
          section: sec,
          useLibPrompt: it.useLibPrompt,
          libKey: it.libKey,
        })
      }
      continue
    }

    // task：若位于顶层（没有上级模块），自动包一层同名 module（看板按章折叠，outline.ts 合稿自动去重）
    let taskParent = parentId
    if (taskParent == null) {
      const wrapId = nextModId()
      nodes.push({
        id: wrapId,
        type: 'module',
        parent: null,
        title,
        status: 'planned',
        deps: [],
        acceptance: [],
        scope: [],
      })
      taskParent = wrapId
    }
    createTask({
      parent: taskParent,
      title,
      section: sec,
      useLibPrompt: it.useLibPrompt,
      libKey: it.libKey,
    })
  }

  const board: Board = {
    formatVersion: 2,
    version: 1,
    plan: {
      name: name.trim(),
      goal: '基于导入文档继续修改与完善',
    },
    nodes,
  }

  const commentRes = commentEntries.length > 0
    ? importDocCommentsAsRevisionRound(dir, {
      fileName: parsed.fileName,
      entries: commentEntries,
    })
    : null

  return {
    board,
    stats: {
      modules: modSeq,
      doneTasks,
      plannedTasks,
      images: imageKeys.size,
      notes: 0,
      commentsCount: commentRes?.count ?? 0,
      ...(commentRes != null ? { commentRoundId: commentRes.roundId } : {}),
    },
  }
}
