/**
 * 节点配置、模板与内容联动组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/unit/edit、/unit/move、/unit/inputs、/unit/brief、/skills、
 * /unit/instruction（GET/POST/DELETE）、/unit/template（GET/POST/DELETE）、
 * /unit/template/preview、/unit/add、/unit/remove、/unit/complete。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import type { AvailableModelView, AvailableModelsResponse, AvailableReasoningEffortView } from '../api.js'
import { outputAbs } from '../artifact.js'
import { externalUnitKindOf, readExternalProjectBoard, resolveSafeExternalFile } from '../externaldeps.js'
import { renameSyncRetry } from '../fsretry.js'
import { isPreludeHeadingItem, shouldSkipHeadingNumber } from '../headingnum.js'
import { headingNumbersOf } from '../outline.js'
import { hasFreezeEvidence, isDeliverableNode, isProjectInfoForm, type ExternalDepRef, type Unit } from '../schema.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { buildGlobalAiModelConfigResponse, clearUnitAlert } from '../driver.js'
import {
  adoptHostSkill,
  deletePrivateSkill,
  listSkillCatalog,
  readSkillFileList,
  resolveSkillSource,
} from '../transfer.js'
import { resolveBoardScenario, type Scenario } from '../scenario.js'
import {
  briefOf,
  libraryTemplateOf,
  missingScenarioMessage,
  NO_NODES_DIR,
  openLibraryWithFallback,
  templatePromptOf,
} from '../briefkit.js'
import { completeHumanUnits } from '../review.js'
import { upstreamRefsOf } from '../retain.js'
import { addUnit, applyUnitEdit, batchEditUnitDeps, deriveRenamedOutputRel, removeUnit, removeUnitsBatch, type NewUnit, type UnitPatch } from '../edit.js'
import {
  INSTRUCTION_MAX_BYTES, instructionPath, isSafeInstructionId,
  readInstructionText, removeInstructionText, writeInstructionText,
} from '../instruction.js'
import {
  TEMPLATE_MAX_BYTES, buildScriptVars, isSafeTemplateId, listTemplateVars, loadSnippetIndex,
  previewVars, projectTemplatePath, readProjectTemplateText, removeProjectTemplateText,
  writeProjectTemplateText,
} from '../snippet.js'
import { isScriptCmd, removeProjectScriptText } from '../scriptrunner.js'
import { normalizeInputs, resolveMaterials } from '../materials.js'
import { formOutputRel, INFO_LIST_REL } from '../form.js'
import { listDialogs } from './dialogs.js'
import {
  assetRootOf, dirKey, errText, isUncPath, projectOf, readBody, sameOrigin, scenarioEditTarget,
  scenarioNodesDir, scenarioTemplateVarsOf, sendErr, sendJson, shareMaterialsOf, snippetDirFor, targetOf,
  type RouteDeps, type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

export interface UnitsConfigCtx {
  deps: RouteDeps
}

export type EditProjectUnitResult =
  | { ok: true; node?: Unit; skipped: Array<{ id: string; reason: string }>; syncedParentId?: string; syncedChildId?: string; oldOutput?: string; newOutput?: string; diskRenamed: boolean }
  | { ok: false; code: number; error: string; extra?: Record<string, unknown> }

/** 编辑节点元数据（改标题时自动安全跟随重命名产物文件并在失败时回滚），供路由与助手同源调用 */
export async function editProjectUnit(
  project: string,
  id: string,
  fields: UnitPatch,
  opts?: { syncMergedParent?: boolean; actor?: string },
): Promise<EditProjectUnitResult> {
  if (project === '') return { ok: false, code: 400, error: '需要 dialog（对话目录绝对路径）' }
  if (id === '') return { ok: false, code: 400, error: '需要 id（单元 id）' }
  return await withLock(project, () => {
    const loaded = load(project)
    if (loaded.errors.length > 0) {
      return { ok: false as const, code: 409, error: '节点表校验未通过，先修这些再编辑：', extra: { code: 'BOARD_INVALID', errors: loaded.errors } }
    }
    const seen = loaded.board.version
    const targetBefore = loaded.board.nodes.find((n) => n.id === id)
    const oldTitle = targetBefore?.title ?? ''
    const oldOut = targetBefore?.output ?? ''
    const oldOutNorm = oldOut.trim().replace(/\\/g, '/')
    const isInfoNode = targetBefore != null && (isProjectInfoForm(targetBefore.id, targetBefore.form) || oldOutNorm === INFO_LIST_REL)

    if (isInfoNode && typeof fields.output === 'string' && fields.output.trim().replace(/\\/g, '/') !== oldOutNorm) {
      return { ok: false as const, code: 400, error: '系统主信息表的主产物路径不可修改' }
    }

    let effectiveFields: UnitPatch = fields
    if (
      typeof fields.title === 'string'
      && fields.title.trim() !== ''
      && fields.output === undefined
      && targetBefore != null
      && targetBefore.type === 'task'
      && targetBefore.status !== 'doing'
      && !isInfoNode
      && oldOutNorm !== ''
    ) {
      const usedOutputs = new Set<string>()
      for (const other of loaded.board.nodes) {
        if (other.id !== id && typeof other.output === 'string' && other.output.trim() !== '') {
          usedOutputs.add(other.output.trim().replace(/\\/g, '/').toLowerCase())
        }
        for (const p of other.products ?? []) {
          if (typeof p === 'string' && p.trim() !== '') {
            usedOutputs.add(p.trim().replace(/\\/g, '/').toLowerCase())
          }
        }
      }
      const autoOut = deriveRenamedOutputRel({
        id,
        oldTitle,
        newTitle: fields.title,
        output: oldOut,
        isProjectInfo: isInfoNode,
        usedOutputs,
      })
      if (autoOut != null) {
        effectiveFields = { ...fields, output: autoOut }
      }
    }

    const r = applyUnitEdit(loaded.board, id, effectiveFields, undefined, { currentProject: project })
    if (r.changed.length === 0) {
      return { ok: false as const, code: 400, error: (r.skipped[0]?.reason ?? '没有改动') + '', extra: { skipped: r.skipped } }
    }

    const nodeAfterEdit = loaded.board.nodes.find((n) => n.id === id)
    const newOutNorm = (nodeAfterEdit?.output ?? '').trim().replace(/\\/g, '/')
    let renamedDisk: { from: string; to: string } | null = null
    if (oldOutNorm !== '' && newOutNorm !== '' && oldOutNorm !== newOutNorm) {
      const oldAbs = outputAbs(project, oldOutNorm)
      const newAbs = outputAbs(project, newOutNorm)
      if (oldAbs !== '' && newAbs !== '' && oldAbs.toLowerCase() !== newAbs.toLowerCase() && existsSync(oldAbs)) {
        if (existsSync(newAbs)) {
          return { ok: false as const, code: 409, error: '目标文件名在磁盘上已存在，请换一个名称：' + newOutNorm }
        }
        try {
          mkdirSync(dirname(newAbs), { recursive: true })
          renameSyncRetry(oldAbs, newAbs)
          renamedDisk = { from: oldAbs, to: newAbs }
        } catch (e) {
          return { ok: false as const, code: 500, error: '同步重命名产物文件失败：' + errText(e) }
        }
      }
    }

    let syncedParentId: string | undefined
    let syncedChildId: string | undefined
    let effectiveOldOut = oldOutNorm
    let effectiveNewOut = newOutNorm
    if (
      opts?.syncMergedParent === true
      && typeof fields.title === 'string'
      && fields.title.trim() !== ''
      && targetBefore != null
    ) {
      const norm = (s: string): string => s.replace(/\s+/g, '').trim()
      const nextTitle = fields.title.trim()
      if (
        targetBefore.type !== 'module'
        && targetBefore.parent != null
        && targetBefore.parent !== ''
        && targetBefore.figure !== true
        && targetBefore.form == null
        && !shouldSkipHeadingNumber(targetBefore)
      ) {
        const parentNode = loaded.board.nodes.find((n) => n.id === targetBefore.parent && n.type === 'module')
        if (
          parentNode != null
          && parentNode.status !== 'canceled'
          && !shouldSkipHeadingNumber(parentNode)
          && norm(parentNode.title) !== ''
          && norm(parentNode.title) === norm(oldTitle)
        ) {
          const activeChildren = loaded.board.nodes.filter(
            (n) => n.parent === parentNode.id && n.status !== 'canceled',
          )
          if (activeChildren.length === 1 && activeChildren[0].id === id) {
            parentNode.title = nextTitle
            parentNode.updatedAt = new Date().toISOString()
            syncedParentId = parentNode.id
          }
        }
      } else if (
        targetBefore.type === 'module'
        && targetBefore.status !== 'canceled'
        && !shouldSkipHeadingNumber(targetBefore)
        && norm(oldTitle) !== ''
      ) {
        const activeChildren = loaded.board.nodes.filter(
          (n) => n.parent === targetBefore.id && n.status !== 'canceled',
        )
        if (activeChildren.length === 1) {
          const childTask = activeChildren[0]
          if (
            childTask.type === 'task'
            && childTask.figure !== true
            && childTask.form == null
            && !shouldSkipHeadingNumber(childTask)
            && norm(childTask.title) === norm(oldTitle)
          ) {
            const childOldTitle = childTask.title
            const childOldOut = childTask.output ?? ''
            const childOldOutNorm = childOldOut.trim().replace(/\\/g, '/')
            const childIsInfoNode = isProjectInfoForm(childTask.id, childTask.form) || childOldOutNorm === INFO_LIST_REL
            let childNewOutNorm = childOldOutNorm
            if (childTask.status !== 'doing' && !childIsInfoNode && childOldOutNorm !== '') {
              const usedOutputs = new Set<string>()
              for (const other of loaded.board.nodes) {
                if (other.id !== childTask.id && typeof other.output === 'string' && other.output.trim() !== '') {
                  usedOutputs.add(other.output.trim().replace(/\\/g, '/').toLowerCase())
                }
                for (const p of other.products ?? []) {
                  if (typeof p === 'string' && p.trim() !== '') {
                    usedOutputs.add(p.trim().replace(/\\/g, '/').toLowerCase())
                  }
                }
              }
              const childAutoOut = deriveRenamedOutputRel({
                id: childTask.id,
                oldTitle: childOldTitle,
                newTitle: nextTitle,
                output: childOldOut,
                isProjectInfo: childIsInfoNode,
                usedOutputs,
              })
              if (childAutoOut != null) {
                const childAutoNorm = childAutoOut.trim().replace(/\\/g, '/')
                if (childAutoNorm !== '' && childAutoNorm !== childOldOutNorm) {
                  const childOldAbs = outputAbs(project, childOldOutNorm)
                  const childNewAbs = outputAbs(project, childAutoNorm)
                  if (childOldAbs !== '' && childNewAbs !== '' && childOldAbs.toLowerCase() !== childNewAbs.toLowerCase() && existsSync(childOldAbs)) {
                    if (existsSync(childNewAbs)) {
                      return { ok: false as const, code: 409, error: '目标文件名在磁盘上已存在，请换一个名称：' + childAutoNorm }
                    }
                    try {
                      mkdirSync(dirname(childNewAbs), { recursive: true })
                      renameSyncRetry(childOldAbs, childNewAbs)
                      renamedDisk = { from: childOldAbs, to: childNewAbs }
                    } catch (e) {
                      return { ok: false as const, code: 500, error: '同步重命名产物文件失败：' + errText(e) }
                    }
                  }
                  childTask.output = childAutoOut
                  childNewOutNorm = childAutoNorm
                }
              }
            }
            childTask.title = nextTitle
            childTask.updatedAt = new Date().toISOString()
            syncedChildId = childTask.id
            if (childOldOutNorm !== '') effectiveOldOut = childOldOutNorm
            if (childNewOutNorm !== '') effectiveNewOut = childNewOutNorm
          }
        }
      }
    }

    let saved: ReturnType<typeof save>
    try {
      saved = save(project, loaded.board, { actor: opts?.actor ?? 'human:edit', expectVersion: seen })
    } catch (e) {
      if (renamedDisk != null) {
        try {
          if (existsSync(renamedDisk.to) && !existsSync(renamedDisk.from)) {
            renameSyncRetry(renamedDisk.to, renamedDisk.from)
          }
        } catch { /* rollback best-effort */ }
      }
      throw e
    }
    invalidateStateSnapshot(project)
    appendEvent(project, { kind: 'board_edit', id, fields: Object.keys(effectiveFields), version: saved.version })
    const node = loaded.board.nodes.find((n) => n.id === id)
    return {
      ok: true as const,
      node,
      skipped: r.skipped,
      ...(syncedParentId != null ? { syncedParentId } : {}),
      ...(syncedChildId != null ? { syncedChildId } : {}),
      ...(effectiveOldOut !== '' ? { oldOutput: effectiveOldOut } : {}),
      ...(effectiveNewOut !== '' ? { newOutput: effectiveNewOut } : {}),
      diskRenamed: renamedDisk != null,
    }
  })
}

export interface MoveProjectUnitOpts {
  id: string
  before?: string
  after?: string
  index?: number
  parent?: string | null
  hasParent?: boolean
  actor?: string
}

export type MoveProjectUnitResult =
  | { ok: true; id: string; parent: string | null; before: string; after?: string; version: number }
  | { ok: false; code: number; error: string; extra?: Record<string, unknown> }

/** 调整章/节排序或移至目标父章（支持 before / after / 0-based index / parent 末尾），供路由与助手同源调用 */
export async function moveProjectUnit(
  project: string,
  opts: MoveProjectUnitOpts,
): Promise<MoveProjectUnitResult> {
  if (project === '') return { ok: false, code: 400, error: '需要 dialog（对话目录绝对路径）' }
  const id = typeof opts.id === 'string' ? opts.id.trim() : ''
  if (id === '') return { ok: false, code: 400, error: '需要 id（单元 id）' }
  const before = typeof opts.before === 'string' && opts.before.trim() !== '' ? opts.before.trim() : ''
  const after = typeof opts.after === 'string' && opts.after.trim() !== '' ? opts.after.trim() : ''
  const hasIndex = typeof opts.index === 'number' && Number.isFinite(opts.index)
  const hasParent = opts.hasParent === true || opts.parent !== undefined
  const parentIn = opts.parent === null ? null : (typeof opts.parent === 'string' ? opts.parent : undefined)
  return await withLock(project, () => {
    const loaded = load(project)
    if (loaded.errors.length > 0) {
      return { ok: false as const, code: 409, error: '节点表校验未通过，先修这些再移动：', extra: { errors: loaded.errors } }
    }
    const nodes = loaded.board.nodes
    const node = nodes.find((n) => n.id === id)
    if (node == null) return { ok: false as const, code: 404, error: '节点不存在：' + id }
    if (before === id) return { ok: false as const, code: 400, error: '不能移到自己前面' }
    if (after === id) return { ok: false as const, code: 400, error: '不能移到自己后面' }
    const targetBefore = before !== '' ? nodes.find((n) => n.id === before) : null
    if (before !== '' && targetBefore == null) return { ok: false as const, code: 404, error: '目标节点不存在：' + before }
    const targetAfter = after !== '' ? nodes.find((n) => n.id === after) : null
    if (after !== '' && targetAfter == null) return { ok: false as const, code: 404, error: '目标节点不存在：' + after }
    if (targetBefore != null && parentIn !== undefined && parentIn !== (targetBefore.parent ?? null)) {
      return { ok: false as const, code: 400, error: 'before 与 parent 不一致：' + before + ' 的父模块是 ' + String(targetBefore.parent ?? '（顶层）') }
    }
    if (targetAfter != null && parentIn !== undefined && parentIn !== (targetAfter.parent ?? null)) {
      return { ok: false as const, code: 400, error: 'after 与 parent 不一致：' + after + ' 的父模块是 ' + String(targetAfter.parent ?? '（顶层）') }
    }

    let newParent: string | null
    if (targetBefore != null) newParent = targetBefore.parent ?? null
    else if (targetAfter != null) newParent = targetAfter.parent ?? null
    else if (hasParent) newParent = parentIn ?? null
    else if (hasIndex) newParent = node.parent ?? null
    else return { ok: false as const, code: 400, error: '需要 before（插到谁前面）、after（插到谁后面）、index 或 parent（挂到哪个模块）' }

    if (newParent != null && !nodes.some((n) => n.id === newParent && n.type === 'module')) {
      return { ok: false as const, code: 404, error: '父模块不存在：' + newParent }
    }
    if (node.type === 'task' && newParent == null) {
      return { ok: false as const, code: 400, error: '任务节点必须挂在模块下，不能移到顶层' }
    }
    if (node.type === 'module' && newParent != null) {
      let cur: string | null = newParent
      for (let i = 0; i < 200 && cur != null; i += 1) {
        if (cur === id) return { ok: false as const, code: 400, error: '不能把模块移到自己的子孙下面' }
        cur = nodes.find((n) => n.id === cur)?.parent ?? null
      }
    }

    const from = nodes.indexOf(node)
    nodes.splice(from, 1)

    const isDescendantOf = (cand: Unit, ancId: string): boolean => {
      let cur = cand.parent ?? null
      for (let i = 0; i < 200 && cur != null; i += 1) {
        if (cur === ancId) return true
        cur = nodes.find((n) => n.id === cur)?.parent ?? null
      }
      return false
    }

    let at: number
    if (targetBefore != null) {
      const ti = nodes.indexOf(targetBefore)
      at = ti >= 0 ? ti : nodes.length
    } else if (targetAfter != null) {
      const ti = nodes.indexOf(targetAfter)
      let lastAfter = ti
      if (ti >= 0 && targetAfter.type === 'module') {
        for (let i = ti + 1; i < nodes.length; i += 1) {
          if (isDescendantOf(nodes[i], targetAfter.id)) lastAfter = i
        }
      }
      at = lastAfter >= 0 ? lastAfter + 1 : nodes.length
    } else if (hasIndex) {
      const siblings = nodes.filter((n) => (n.parent ?? null) === newParent && n.status !== 'canceled')
      const idx = Math.max(0, Math.min(siblings.length, Math.trunc(opts.index!)))
      if (idx < siblings.length) {
        const anchor = siblings[idx]
        const ai = nodes.indexOf(anchor)
        at = ai >= 0 ? ai : nodes.length
      } else {
        let last = -1
        for (let i = 0; i < nodes.length; i += 1) if ((nodes[i].parent ?? null) === newParent) last = i
        if (last >= 0) at = last + 1
        else if (newParent == null) at = nodes.length
        else {
          const mi = nodes.findIndex((n) => n.id === newParent)
          at = mi >= 0 ? mi + 1 : nodes.length
        }
      }
    } else {
      let last = -1
      for (let i = 0; i < nodes.length; i += 1) if ((nodes[i].parent ?? null) === newParent) last = i
      if (last >= 0) at = last + 1
      else if (newParent == null) at = nodes.length
      else {
        const mi = nodes.findIndex((n) => n.id === newParent)
        at = mi >= 0 ? mi + 1 : nodes.length
      }
    }

    node.parent = newParent
    node.updatedAt = new Date().toISOString()
    nodes.splice(at, 0, node)
    const saved = save(project, loaded.board, { actor: opts.actor ?? 'human:move' })
    invalidateStateSnapshot(project)
    appendEvent(project, { kind: 'unit_move', id, parent: newParent, before, ...(after ? { after } : {}), version: saved.version })
    return { ok: true as const, id, parent: newParent, before, ...(after ? { after } : {}), version: saved.version }
  })
}

export type SetProjectUnitInstructionResult =
  | { ok: true; source: 'custom'; bytes: number }
  | { ok: true; source: 'template'; removed: boolean }
  | { ok: false; code: number; error: string; extra?: Record<string, unknown> }

/** 写入或重置单项目节点写作指令（reset=true 或空串均恢复继承节点库指令），供路由与助手同源调用 */
export async function setProjectUnitInstruction(
  project: string,
  id: string,
  opts: { text?: string; reset?: boolean },
): Promise<SetProjectUnitInstructionResult> {
  if (project === '' || id === '') return { ok: false, code: 400, error: '需要 dialog、id' }
  const isReset = opts.reset === true
  const text = isReset ? '' : (typeof opts.text === 'string' ? opts.text : '')
  if (!isReset && typeof opts.text !== 'string') {
    return { ok: false, code: 400, error: '需要 text（字符串）：要保存的本节内容要求' }
  }
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > INSTRUCTION_MAX_BYTES) {
    return {
      ok: false,
      code: 400,
      error: '本节内容要求超长：' + String(bytes) + ' 字节，上限 ' + String(INSTRUCTION_MAX_BYTES) + ' 字节（200KB）；请精简后再保存',
      extra: { bytes, limit: INSTRUCTION_MAX_BYTES },
    }
  }
  return await withLock(project, () => {
    let node: Unit | undefined
    try {
      node = load(project).board.nodes.find((n) => n.id === id)
    } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, code: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: e instanceof Error ? e.message : String(e) }
    }
    if (node == null) return { ok: false as const, code: 404, error: '节点不存在：' + id }
    if (node.type !== 'task') return { ok: false as const, code: 400, error: '模块节点不能写本节内容要求（只有任务节点可以）：' + id }
    if (!isSafeInstructionId(id)) {
      return { ok: false as const, code: 400, error: '节点 id 含路径分隔符或非法字符，不能当文件名：' + id }
    }
    if (isReset || text.trim() === '') {
      let removed = false
      try {
        removed = removeInstructionText(project, id)
      } catch (e) {
        return { ok: false as const, code: 500, error: (isReset ? '删除指令文件失败：' : '清空指令文件失败：') + errText(e) }
      }
      appendEvent(project, { kind: 'unit_instruction', id, bytes: 0, mode: 'reset', ...(isReset ? {} : { reason: 'blank' }) })
      invalidateStateSnapshot(project)
      return { ok: true as const, source: 'template' as const, removed }
    }
    let written = 0
    try {
      written = writeInstructionText(project, id, text)
    } catch (e) {
      return { ok: false as const, code: 500, error: '写指令文件失败：' + errText(e) }
    }
    appendEvent(project, { kind: 'unit_instruction', id, bytes: written, mode: 'save' })
    invalidateStateSnapshot(project)
    return { ok: true as const, source: 'custom' as const, bytes: written }
  })
}

interface HostProviderLite { id?: unknown; name?: unknown }
interface HostModelLite { id?: unknown; name?: unknown; description?: unknown; contextWindow?: unknown }
interface HostModelInfoLite {
  id?: unknown
  name?: unknown
  description?: unknown
  contextWindow?: unknown
  context?: { contextWindow?: unknown } | null
  reasoning?: {
    efforts?: unknown[]
    defaultEffort?: unknown
  } | null
}
interface HostLlmLite {
  listProviders?: () => Promise<HostProviderLite[]> | HostProviderLite[]
  listModels?: (providerId: string) => Promise<HostModelLite[]> | HostModelLite[]
  resolveModelInfo?: (providerId: string, modelId: string) => Promise<HostModelInfoLite | null | undefined> | HostModelInfoLite | null | undefined
}

interface CachedHostModelsCatalog {
  providers: Array<{ id: string; name: string }>
  models: AvailableModelView[]
  partial: boolean
}

interface HostModelsCacheBucket {
  at: number
  ttlMs: number
  hasValue: boolean
  catalog: CachedHostModelsCatalog | null
  defaultInfoCache: Map<string, { at: number; info: HostModelInfoLite | null }>
  inflight: Promise<CachedHostModelsCatalog | null> | null
}

const MODELS_HOST_CACHE_TTL_MS = 60_000
const MODELS_HOST_PARTIAL_TTL_MS = 10_000
const hostModelsCacheByLlm = new WeakMap<object, HostModelsCacheBucket>()

export function createUnitsConfigHandlers(ctx: UnitsConfigCtx): RouteHandler[] {
  const { deps } = ctx
  return [
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/edit',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const fields = (body.fields ?? {}) as UnitPatch
        const r = await editProjectUnit(project, id, fields, { syncMergedParent: body.syncMergedParent === true })
        if (!r.ok) return sendErr(res, r.code, r.error, r.extra)
        try { deps.cloudDaemon?.notifyLocalProjectWrite?.(project) } catch { /* ignore */ }
        return sendJson(res, 200, {
          ok: true,
          node: r.node,
          skipped: r.skipped,
          ...(r.syncedParentId != null ? { syncedParentId: r.syncedParentId } : {}),
          ...(r.syncedChildId != null ? { syncedChildId: r.syncedChildId } : {}),
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/move',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const before = typeof body.before === 'string' && body.before !== '' ? body.before : ''
        const hasParent = body.parent === null || typeof body.parent === 'string'
        const parentIn = body.parent === null ? null : (typeof body.parent === 'string' ? body.parent : undefined)
        const r = await moveProjectUnit(project, { id, before, parent: parentIn, hasParent })
        if (!r.ok) return sendErr(res, r.code, r.error, r.extra)
        return sendJson(res, 200, { ok: true, id: r.id, parent: r.parent, before: r.before, version: r.version })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/inputs',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (id === '') return sendErr(res, 400, '需要 id（节点 id）')
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再挂材料：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          const inputs = normalizeInputs(body.inputs)
          node.inputs = inputs
          node.updatedAt = new Date().toISOString()
          // 材料分发（2026-11-16）：手工编辑取材清单时同样按场景规则同步给下游
          const shared = shareMaterialsOf(loaded.board, id, node.updatedAt, deps.scenarioRoots)
          const saved = save(project, loaded.board, { actor: 'human:inputs' })
          appendEvent(project, { kind: 'unit_inputs', id, count: inputs.length, shared, version: saved.version })
          return sendJson(res, 200, { ok: true, version: saved.version, inputs, shared, materials: resolveMaterials(project, node) })
        })
      },
    },
    /**
     * 节点配置「作用层」只读视图（C3c1）：一份总 MD = 引用段 + 提示词 + 验收。
     *
     * 模板只从节点库来（`<nodesDir>/_index.json` 的 `bindings[id]` → `<key>.md`）；
     * 库缺失 / 坏 JSON / 模板不在 → `key:null, template:null, templateError`，**仍然 200**：
     * 图节点、q20、库没同步到本机都是常态，读不到不是 500。
     * 内容层（`_源/内容源/指令/<id>.md`）优先于模板，与 `/unit/instruction` 同一套读法。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/brief',
      run: async (req, res, u) => {
        const project = u.searchParams.get('dialog') ?? ''
        const id = u.searchParams.get('id') ?? ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        return await withLock(project, () => {
          let loaded
          try {
            loaded = load(project)
          } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, errText(e))
          }
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          // P2-4：模块是容器，没有"本节内容要求"；只有任务节点才有写作指导可看/可编。
          if (node.type !== 'task') return sendErr(res, 400, '模块节点没有本节内容（只有任务节点能看/写写作要求）：' + id)
          if (!isSafeInstructionId(id)) {
            return sendErr(res, 400, '节点 id 含路径分隔符或非法字符，不能当文件名：' + id)
          }

          // 节点库：按逻辑引用实时解析场景包；找不到场景时自动回落全局节点库（<dataRoot>/library/nodes）
          const sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
          const lib = openLibraryWithFallback(sc, deps.scenarioRoots)
          const scenarioError = sc == null && lib == null
            ? missingScenarioMessage(loaded.board.scenario?.name)
            : ''
          // 组装已抽到 briefkit（唯一真源）：键序/字段与搬走前逐字节一致
          return sendJson(res, 200, briefOf({
            project, board: loaded.board, unit: node, scenario: sc,
            lib, scenarioError,
          }))
        })
      },
    },
    /**
     * 本节内容要求（v0.20.0）：每个节点一份**项目级**可编辑的「这一节要写什么」。
     *
     * 最简语义：`_源/内容源/指令/<id>.md` 存在且非空 = 用文件（custom）；否则用节点库
     * `<nodesDir>/<key>.md` 渲染出的提示词（template）。
     * **两边都没有 = 这一节没有提示词**：`text:''` + `reason`（2026-11-23 起不再回落节卡）。
     * 不做版本/合并/diff，「恢复模板」就是删文件。落盘不改板子（node.updatedAt 不动）。
     * 三个口都走 loopback + withLock；POST/DELETE 追加 sameOrigin 同源校验，失败原因原样给面板。
     */
    /**
     * 双源合并扫描技能目录：优先读取 `<assetRoot>/skills`（即 `<dataRoot>/skills`），
     * 再合并宿主 `SKILLS_ROOT`（`$DSH_HOME/skills`）；按目录名去重（同名以 `<dataRoot>/skills` 优先），
     * 仅扫描含 `SKILL.md` 的子目录；任一目录不存在时静默跳过不报错。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/skills',
      run: async (_req, res) => {
        try {
          const skills = listSkillCatalog(assetRootOf(deps), { hostSkillsRoot: deps.hostSkillsRoot })
          return sendJson(res, 200, { ok: true, skills })
        } catch (e) {
          return sendJson(res, 200, { ok: true, skills: [], error: e instanceof Error ? e.message : String(e) })
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/skills/files',
      run: async (_req, res, u) => {
        const name = (u.searchParams.get('name') ?? '').trim()
        if (name === '') return sendErr(res, 400, '需要 name（技能目录名）')
        try {
          const dataRoot = assetRootOf(deps)
          const opts = { hostSkillsRoot: deps.hostSkillsRoot }
          const files = readSkillFileList(dataRoot, name, opts)
          const source = resolveSkillSource(dataRoot, name, opts) ?? 'asset'
          return sendJson(res, 200, { ok: true, name, source, files })
        } catch (e) {
          const status = (e as { status?: number }).status === 404 ? 404 : 400
          return sendErr(res, status, errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/skills/adopt',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (name === '') return sendErr(res, 400, '需要 name（技能目录名）')
        try {
          const result = adoptHostSkill(assetRootOf(deps), name, deps.hostSkillsRoot)
          if (result.adopted) {
            try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          }
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          const status = (e as { status?: number }).status === 404 ? 404 : 400
          return sendErr(res, status, errText(e))
        }
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/skills/delete',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (name === '') return sendErr(res, 400, '需要 name（技能目录名）')
        try {
          const result = deletePrivateSkill(assetRootOf(deps), name)
          try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ }
          return sendJson(res, 200, { ok: true, ...result })
        } catch (e) {
          const status = (e as { status?: number }).status === 404 ? 404 : 400
          return sendErr(res, status, errText(e))
        }
      },
    },
    /**
     * Prompt 159：动态读取宿主 `llm` 服务已注册的供应商、可用模型及推理等级能力；
     * 无 `llm` 服务或返回空列表时优雅降级返回 fallback 清单（含插件默认配置与 4 档兜底推理等级）。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/models',
      run: async (_req, res, u) => {
        const forceRefresh = u.searchParams.get('refresh') === '1' || u.searchParams.get('force') === '1'
        const aiModelsResp = buildGlobalAiModelConfigResponse({
          llmProvider: deps.driver.llmProvider,
          model: deps.driver.model,
          stateDir: deps.stateDir || deps.driver.stateDir,
        })
        const writerEff = aiModelsResp.effective.roles.writer
        const defaultProvider = writerEff.provider
        const defaultModel = writerEff.model
        const configuredWriterEffort = writerEff.reasoningEffort
        const roleDefaults = aiModelsResp.effective.roles
        const fallbackEfforts: AvailableReasoningEffortView[] = [
          { id: 'off', name: 'Off', description: '关闭推理，响应最快' },
          { id: 'low', name: 'Low', description: '轻量推理（推荐默认）' },
          { id: 'high', name: 'High', description: '深度推理，质量优先' },
          { id: 'max', name: 'Max', description: '最高推理深度' },
        ]
        const buildFallback = (): AvailableModelsResponse => ({
          ok: true,
          defaultProvider,
          defaultModel,
          defaultReasoningEffort: configuredWriterEffort || 'low',
          fallback: true,
          providers: defaultProvider !== '' ? [{ id: defaultProvider, name: defaultProvider }] : [],
          models: defaultModel !== ''
            ? [{
              provider: defaultProvider,
              providerName: defaultProvider !== '' ? defaultProvider : '默认',
              id: defaultModel,
              name: defaultModel,
              reasoning: { efforts: fallbackEfforts, defaultEffort: 'low' },
            }]
            : [],
          roleDefaults,
        })

        const withTimeout2s = <T>(work: () => Promise<T> | T): Promise<T> => new Promise<T>((resolveP, rejectP) => {
          let settled = false
          const timer = setTimeout(() => {
            if (!settled) { settled = true; rejectP(new Error('timeout')) }
          }, 2000)
          Promise.resolve()
            .then(work)
            .then(
              (v) => { if (!settled) { settled = true; clearTimeout(timer); resolveP(v) } },
              (e) => { if (!settled) { settled = true; clearTimeout(timer); rejectP(e) } },
            )
        })

        const parseEfforts = (raw: unknown): AvailableReasoningEffortView[] => {
          if (!Array.isArray(raw)) return []
          const out: AvailableReasoningEffortView[] = []
          const seen = new Set<string>()
          for (const item of raw) {
            if (typeof item === 'string') {
              const id = item.trim()
              if (id === '' || seen.has(id)) continue
              seen.add(id)
              out.push({ id, name: id })
            } else if (item != null && typeof item === 'object') {
              const rec = item as { id?: unknown; name?: unknown; description?: unknown }
              const id = typeof rec.id === 'string' ? rec.id.trim() : ''
              if (id === '' || seen.has(id)) continue
              seen.add(id)
              const name = typeof rec.name === 'string' && rec.name.trim() !== '' ? rec.name.trim() : id
              const desc = typeof rec.description === 'string' && rec.description.trim() !== '' ? rec.description.trim() : undefined
              out.push({ id, name, ...(desc != null ? { description: desc } : {}) })
            }
          }
          return out
        }

        const parseInfoToModel = (
          providerId: string,
          providerName: string,
          modelId: string,
          summary: HostModelLite | null,
          info: HostModelInfoLite | null,
          infoResolved: boolean,
        ): AvailableModelView => {
          const name = (typeof info?.name === 'string' && info.name.trim() !== '' ? info.name.trim() : '')
            || (typeof summary?.name === 'string' && summary.name.trim() !== '' ? summary.name.trim() : '')
            || modelId
          const description = (typeof info?.description === 'string' && info.description.trim() !== '' ? info.description.trim() : undefined)
            ?? (typeof summary?.description === 'string' && summary.description.trim() !== '' ? summary.description.trim() : undefined)
          const cwRaw = info?.context?.contextWindow ?? info?.contextWindow ?? summary?.contextWindow
          const contextWindow = typeof cwRaw === 'number' && Number.isFinite(cwRaw) && cwRaw > 0 ? cwRaw : undefined
          let reasoning: AvailableModelView['reasoning']
          if (infoResolved && info != null) {
            if (info.reasoning != null && typeof info.reasoning === 'object') {
              const efforts = parseEfforts(info.reasoning.efforts)
              const defEff = typeof info.reasoning.defaultEffort === 'string' && info.reasoning.defaultEffort.trim() !== ''
                ? info.reasoning.defaultEffort.trim()
                : undefined
              reasoning = { efforts, ...(defEff != null ? { defaultEffort: defEff } : {}) }
            } else {
              reasoning = { efforts: [] }
            }
          }
          return {
            provider: providerId,
            providerName,
            id: modelId,
            name,
            ...(description != null ? { description } : {}),
            ...(contextWindow != null ? { contextWindow } : {}),
            ...(reasoning != null ? { reasoning } : {}),
          }
        }

        try {
          const llm = typeof deps.driver.resolve === 'function'
            ? (deps.driver.resolve('llm') as HostLlmLite | undefined)
            : undefined
          if (llm == null || typeof llm !== 'object' || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
            return sendJson(res, 200, buildFallback())
          }

          let bucket = hostModelsCacheByLlm.get(llm)
          if (bucket == null) {
            bucket = {
              at: 0,
              ttlMs: 0,
              hasValue: false,
              catalog: null,
              defaultInfoCache: new Map(),
              inflight: null,
            }
            hostModelsCacheByLlm.set(llm, bucket)
          }

          const fetchHostCatalog = async (): Promise<CachedHostModelsCatalog | null> => {
            try {
              const rawProviders = await withTimeout2s(() => llm.listProviders!())
              if (!Array.isArray(rawProviders) || rawProviders.length === 0) {
                bucket.catalog = null
                bucket.hasValue = true
                bucket.at = Date.now()
                bucket.ttlMs = MODELS_HOST_PARTIAL_TTL_MS
                return null
              }

              const providers: Array<{ id: string; name: string }> = []
              const seenProv = new Set<string>()
              for (const rp of rawProviders) {
                const id = typeof rp?.id === 'string' ? rp.id.trim() : ''
                if (id === '' || seenProv.has(id)) continue
                seenProv.add(id)
                const name = typeof rp?.name === 'string' && rp.name.trim() !== '' ? rp.name.trim() : id
                providers.push({ id, name })
              }
              if (providers.length === 0) {
                bucket.catalog = null
                bucket.hasValue = true
                bucket.at = Date.now()
                bucket.ttlMs = MODELS_HOST_PARTIAL_TTL_MS
                return null
              }

              const modelLists = await Promise.allSettled(
                providers.map(async (p) => {
                  const list = await withTimeout2s(() => llm.listModels!(p.id))
                  return { provider: p, list: Array.isArray(list) ? list : [] }
                }),
              )

              let hadPartialFailure = false
              const pairs: Array<{ provider: { id: string; name: string }; raw: HostModelLite; id: string }> = []
              const seenModel = new Set<string>()
              for (const settled of modelLists) {
                if (settled.status !== 'fulfilled') {
                  hadPartialFailure = true
                  continue
                }
                const { provider, list } = settled.value
                for (const rm of list) {
                  const mid = typeof rm?.id === 'string' ? rm.id.trim() : ''
                  if (mid === '') continue
                  const key = provider.id + '\0' + mid
                  if (seenModel.has(key)) continue
                  seenModel.add(key)
                  pairs.push({ provider, raw: rm, id: mid })
                }
              }

              if (pairs.length === 0) {
                bucket.catalog = null
                bucket.hasValue = true
                bucket.at = Date.now()
                bucket.ttlMs = MODELS_HOST_PARTIAL_TTL_MS
                return null
              }

              const hasResolve = typeof llm.resolveModelInfo === 'function'
              const infoResults = hasResolve
                ? await Promise.allSettled(
                  pairs.map((pair) => withTimeout2s(() => llm.resolveModelInfo!(pair.provider.id, pair.id))),
                )
                : pairs.map(() => ({ status: 'rejected' as const, reason: null }))
              if (hasResolve && infoResults.some((r) => r.status === 'rejected')) {
                hadPartialFailure = true
              }

              const models: AvailableModelView[] = pairs.map((pair, idx) => {
                const r = infoResults[idx]
                const resolved = hasResolve && r != null && r.status === 'fulfilled' && r.value != null && typeof r.value === 'object'
                return parseInfoToModel(
                  pair.provider.id,
                  pair.provider.name,
                  pair.id,
                  pair.raw,
                  resolved ? (r.value as HostModelInfoLite) : null,
                  resolved,
                )
              })

              const result: CachedHostModelsCatalog = {
                providers,
                models,
                partial: hadPartialFailure,
              }
              bucket.catalog = result
              bucket.hasValue = true
              bucket.at = Date.now()
              bucket.ttlMs = hadPartialFailure ? MODELS_HOST_PARTIAL_TTL_MS : MODELS_HOST_CACHE_TTL_MS
              return result
            } catch {
              bucket.catalog = null
              bucket.hasValue = true
              bucket.at = Date.now()
              bucket.ttlMs = MODELS_HOST_PARTIAL_TTL_MS
              return null
            }
          }

          let hostCatalog: CachedHostModelsCatalog | null
          if (forceRefresh) {
            bucket.defaultInfoCache.clear()
            const p = fetchHostCatalog()
            bucket.inflight = p
            try {
              hostCatalog = await p
            } finally {
              if (bucket.inflight === p) bucket.inflight = null
            }
          } else if (bucket.hasValue && Date.now() - bucket.at < bucket.ttlMs) {
            hostCatalog = bucket.catalog
          } else if (bucket.inflight != null) {
            hostCatalog = await bucket.inflight
          } else {
            const p = fetchHostCatalog()
            bucket.inflight = p
            try {
              hostCatalog = await p
            } finally {
              if (bucket.inflight === p) bucket.inflight = null
            }
          }

          if (hostCatalog == null || hostCatalog.providers.length === 0 || hostCatalog.models.length === 0) {
            return sendJson(res, 200, buildFallback())
          }

          // 克隆缓存目录再叠加实时计算的默认模型与分角色配置，严禁污染缓存数组
          const providers = hostCatalog.providers.map((p) => ({ ...p }))
          const seenProv = new Set(providers.map((p) => p.id))
          const models = hostCatalog.models.map((m) => ({ ...m }))
          const hasResolve = typeof llm.resolveModelInfo === 'function'

          // 若插件默认 (defaultProvider, defaultModel) 不在清单中，尝试补齐或追加兜底条目
          if (defaultModel !== '') {
            const hasDefault = models.some((m) =>
              m.id === defaultModel && (defaultProvider === '' || m.provider === defaultProvider),
            )
            if (!hasDefault) {
              const provName = providers.find((p) => p.id === defaultProvider)?.name || defaultProvider || '默认'
              if (defaultProvider !== '' && !seenProv.has(defaultProvider)) {
                seenProv.add(defaultProvider)
                providers.push({ id: defaultProvider, name: provName })
              }
              let resolvedDef: HostModelInfoLite | null = null
              if (hasResolve && defaultProvider !== '') {
                const defKey = defaultProvider + '\0' + defaultModel
                const cachedDef = bucket.defaultInfoCache.get(defKey)
                if (!forceRefresh && cachedDef != null && Date.now() - cachedDef.at < MODELS_HOST_CACHE_TTL_MS) {
                  resolvedDef = cachedDef.info
                } else {
                  try {
                    const info = await withTimeout2s(() => llm.resolveModelInfo!(defaultProvider, defaultModel))
                    if (info != null && typeof info === 'object') resolvedDef = info
                  } catch { /* ignore */ }
                  bucket.defaultInfoCache.set(defKey, { at: Date.now(), info: resolvedDef })
                }
              }
              if (resolvedDef != null) {
                models.push(parseInfoToModel(defaultProvider, provName, defaultModel, null, resolvedDef, true))
              } else {
                models.push({
                  provider: defaultProvider,
                  providerName: provName,
                  id: defaultModel,
                  name: defaultModel,
                  reasoning: { efforts: fallbackEfforts, defaultEffort: 'low' },
                })
              }
            }
          }

          const defEntry = models.find((m) =>
            m.id === defaultModel && (defaultProvider === '' || m.provider === defaultProvider),
          ) ?? models.find((m) => m.id === defaultModel)
          let defaultReasoningEffort: string = configuredWriterEffort || 'low'
          if (defEntry?.reasoning != null) {
            const effIds = defEntry.reasoning.efforts.map((e) => e.id)
            if (effIds.length === 0) {
              defaultReasoningEffort = ''
            } else if (configuredWriterEffort !== '' && effIds.includes(configuredWriterEffort)) {
              defaultReasoningEffort = configuredWriterEffort
            } else if (effIds.includes('low')) {
              defaultReasoningEffort = 'low'
            } else {
              defaultReasoningEffort = defEntry.reasoning.defaultEffort ?? ''
            }
          }

          const resp: AvailableModelsResponse = {
            ok: true,
            defaultProvider,
            defaultModel,
            defaultReasoningEffort,
            providers,
            models,
            roleDefaults,
          }
          return sendJson(res, 200, resp)
        } catch {
          return sendJson(res, 200, buildFallback())
        }
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/instruction',
      run: async (req, res, u) => {
        const project = u.searchParams.get('dialog') ?? ''
        const id = u.searchParams.get('id') ?? ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        // 读也进项目锁：与 POST 的写入串行，避免读到写了一半的文件
        return await withLock(project, () => {
          let node: Unit | undefined
          let loaded
          try {
            loaded = load(project)
          } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task') return sendErr(res, 400, '模块节点不能写本节内容要求（只有任务节点可以）：' + id)
          if (!isSafeInstructionId(id)) {
            return sendErr(res, 400, '节点 id 含路径分隔符或非法字符，不能当文件名：' + id)
          }
          // 2026-11-23：这里**不再定位/读取节卡**。提示词只有两个来源：
          // 项目覆盖（custom）> 节点库 md 渲染（template）；两者都没有就是空串 + 原因。
          let sc: Scenario | null = null
          sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
          const libView = openLibraryWithFallback(sc, deps.scenarioRoots)
          const missingErr = sc == null ? missingScenarioMessage(loaded.board.scenario?.name) : NO_NODES_DIR
          const lib = libraryTemplateOf(libView, id, missingErr)
          let custom: string | null = null
          try {
            custom = readInstructionText(project, id)
          } catch (e) {
            return sendErr(res, 500, '读指令文件失败：' + errText(e))
          }
          const libText = templatePromptOf(lib.template)
          const effective = custom != null && custom.trim() !== '' ? custom : libText
          const body: Record<string, unknown> = {
            ok: true, id,
            source: custom != null && custom.trim() !== '' ? 'custom' : 'template',
            text: effective,
            path: instructionPath(project, id),
            libraryKey: lib.key ?? null,
            libraryText: libText,
            ...(lib.templateError !== '' ? { libraryError: lib.templateError } : {}),
          }
          // 空 = 这一节真的没有提示词（不是"卡读不到"）：把原因原样给面板，界面据此报缺，别再猜
          if (effective.trim() === '') {
            body.reason = lib.templateError !== ''
              ? lib.templateError
              : (lib.key == null || lib.key === ''
                ? '节点库里没有这个节点的定义（节点 id 对不上库里的 id）：先按库维护补定义，或在「提示词」里写一份项目覆盖'
                : '节点库里这条定义的 md 是空的：' + lib.key)
          }
          return sendJson(res, 200, body)
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/instruction',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const r = await setProjectUnitInstruction(project, id, {
          text: typeof body.text === 'string' ? body.text : undefined,
        })
        if (!r.ok) return sendErr(res, r.code, r.error, r.extra)
        return sendJson(res, 200, r)
      },
    },
    {
      match: (method, sub) => method === 'DELETE' && sub === '/unit/instruction',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const r = await setProjectUnitInstruction(project, id, { reset: true })
        if (!r.ok) return sendErr(res, r.code, r.error, r.extra)
        return sendJson(res, 200, r)
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/template',
      run: async (req, res, u) => {
        const project = u.searchParams.get('dialog') ?? ''
        const id = u.searchParams.get('id') ?? ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        return await withLock(project, () => {
          let loaded
          try {
            loaded = load(project)
          } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task') return sendErr(res, 400, '模块节点不能配置固定模板（只有任务节点可以）：' + id)
          if (!isSafeTemplateId(id)) {
            return sendErr(res, 400, '节点 id 含路径分隔符或非法字符，不能当模板文件名：' + id)
          }
          let sc: Scenario | null = null
          sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
          let overrideText: string | null = null
          try {
            overrideText = readProjectTemplateText(project, id)
          } catch (e) {
            return sendErr(res, 500, '读项目模板覆盖文件失败：' + errText(e))
          }
          const hasOverride = overrideText != null && overrideText.trim() !== ''
          const cmd = (node.cmd ?? '').trim()
          const snippetId = cmd.startsWith('snippet:') ? cmd.slice('snippet:'.length).trim() : ''
          let libText: string | null = null
          let snippetError = ''
          if (snippetId !== '') {
            const nodesDir = sc != null ? scenarioNodesDir(sc) : ''
            const sDir = snippetDirFor(deps, sc, nodesDir)
            if (sDir === '') {
              snippetError = '未配置模板片段库目录'
            } else {
              try {
                const idx = loadSnippetIndex(sDir)
                const ent = idx.byId.get(snippetId)
                if (ent != null) libText = readFileSync(ent.file, 'utf8')
                else snippetError = '节点库片段索引里没有 id：' + snippetId
              } catch (e) {
                snippetError = errText(e)
              }
            }
          }
          const inlineText = typeof node.config === 'string' ? node.config : ''
          let source: string = 'none'
          let text = ''
          if (hasOverride) {
            source = 'project-override'
            text = overrideText as string
          } else if (libText !== null) {
            source = 'snippet:' + snippetId
            text = libText
          } else if (inlineText.trim() !== '') {
            source = 'inline'
            text = inlineText
          }
          const vars = listTemplateVars({ project, board: loaded.board, unit: node, scenario: sc, dataRoot: assetRootOf(deps) })
          return sendJson(res, 200, {
            ok: true,
            id,
            mode: node.mode ?? null,
            cmd,
            source,
            text,
            hasOverride,
            libText: libText ?? '',
            snippetId,
            snippetError,
            path: projectTemplatePath(project, id),
            vars,
          })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/template/preview',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const text = typeof body.text === 'string' ? body.text : ''
        const project = targetOf(body)
        const rawDir = typeof body.dir === 'string' ? body.dir.trim() : ''
        if (project !== '') {
          const id = typeof body.id === 'string' ? body.id.trim() : ''
          return await withLock(project, () => {
            let loaded
            try {
              loaded = load(project)
            } catch (e) {
              const code = (e as { code?: string }).code
              return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
            }
            const node = (id !== '' ? loaded.board.nodes.find((n) => n.id === id) : undefined)
              ?? { id: id || 'preview', type: 'task' as const, parent: null, title: '预览', status: 'planned' as const, deps: [], acceptance: [], scope: [] }
            let sc: Scenario | null = null
            sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
            const vars = buildScriptVars({ project, board: loaded.board, unit: node, scenario: sc, dataRoot: assetRootOf(deps) })
            const r = previewVars(text, vars)
            return sendJson(res, 200, {
              ok: r.ok,
              text: r.text,
              used: r.used,
              missing: r.missing,
              ...(r.aiSlots != null ? { aiSlots: r.aiSlots } : {}),
              ...(r.error != null ? { error: r.error } : {}),
            })
          })
        }
        if (rawDir !== '') {
          const target = scenarioEditTarget(rawDir, deps.scenarioRoots)
          if (!target.ok) return sendErr(res, target.code, target.error)
          const nodesDir = scenarioNodesDir(target.scenario)
          const items = nodesDir !== '' ? scenarioTemplateVarsOf(nodesDir, target.scenario) : []
          const sampleVars: Record<string, string> = {}
          for (const it of items) sampleVars[it.key] = it.currentValue
          const r = previewVars(text, sampleVars)
          return sendJson(res, 200, {
            ok: r.ok,
            text: r.text,
            used: r.used,
            missing: r.missing,
            ...(r.aiSlots != null ? { aiSlots: r.aiSlots } : {}),
            ...(r.error != null ? { error: r.error } : {}),
          })
        }
        return sendErr(res, 400, '需要 dialog（项目目录）或 dir（场景目录）')
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/template',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        const hasText = typeof body.text === 'string'
        const text = hasText ? (body.text as string) : ''
        const reset = body.reset === true
        const modeReq = body.mode === 'generated' || body.mode === 'fixed' ? (body.mode as 'generated' | 'fixed') : undefined
        if (body.mode !== undefined && modeReq === undefined) {
          return sendErr(res, 400, 'mode 仅支持 generated 或 fixed')
        }
        if (!hasText && !reset && modeReq === undefined) {
          return sendErr(res, 400, '需要 text / reset / mode 至少一项')
        }
        if (hasText) {
          const bytes = Buffer.byteLength(text, 'utf8')
          if (bytes > TEMPLATE_MAX_BYTES) {
            return sendErr(res, 400, '固定模板正文超长：' + String(bytes) + ' 字节，上限 ' + String(TEMPLATE_MAX_BYTES) + ' 字节', { bytes, limit: TEMPLATE_MAX_BYTES })
          }
        }
        return await withLock(project, () => {
          let loaded
          try {
            loaded = load(project)
          } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task') return sendErr(res, 400, '模块节点不能配置固定模板（只有任务节点可以）：' + id)
          if (node.form != null && modeReq !== undefined) return sendErr(res, 400, '表单节点暂不支持切换类型')
          if (!isSafeTemplateId(id)) {
            return sendErr(res, 400, '节点 id 含路径分隔符或非法字符，不能当模板文件名：' + id)
          }
          if (node.status === 'doing' && modeReq !== undefined) {
            return sendErr(res, 409, '这一节正在运行中，先「中止本节」再切换节点类型')
          }

          let boardChanged = false
          const now = new Date().toISOString()
          if (modeReq === 'fixed') {
            const curCmd = (node.cmd ?? '').trim()
            const safeCmd = curCmd !== '' && !isScriptCmd(curCmd)
              ? curCmd
              : ('snippet:' + id.replace(/[^A-Za-z0-9._-]/g, '_'))
            if (node.mode !== 'fixed' || curCmd !== safeCmd) {
              node.mode = 'fixed'
              node.cmd = safeCmd
              node.waitsHuman = false
              node.updatedAt = now
              boardChanged = true
            }
            try { removeProjectScriptText(project, id) } catch { /* ignore */ }
          } else if (modeReq === 'generated') {
            if (node.mode !== 'generated' || (node.cmd ?? '').trim() !== '') {
              node.mode = 'generated'
              delete node.cmd
              node.waitsHuman = false
              if (node.status === 'blocked') {
                node.status = 'planned'
                delete node.phase
                node.owner = null
                node.lease = null
                node.lastReject = null
                if (!hasFreezeEvidence(node)) delete node.baseline
              }
              node.updatedAt = now
              boardChanged = true
            }
          }
          if (boardChanged) {
            save(project, loaded.board, { actor: 'human:template' })
          }

          let source = 'project-override'
          let bytes = 0
          let removed = false
          if (reset || (hasText && text.trim() === '')) {
            try {
              removed = removeProjectTemplateText(project, id)
            } catch (e) {
              return sendErr(res, 500, '删除项目模板覆盖失败：' + errText(e))
            }
            source = (node.cmd ?? '').trim().startsWith('snippet:') ? (node.cmd ?? '').trim() : 'none'
            appendEvent(project, { kind: 'unit_template', id, bytes: 0, mode: 'reset' })
          } else if (hasText) {
            try {
              bytes = writeProjectTemplateText(project, id, text)
            } catch (e) {
              return sendErr(res, 500, '写项目模板覆盖失败：' + errText(e))
            }
            source = 'project-override'
            appendEvent(project, { kind: 'unit_template', id, bytes, mode: 'save' })
          } else if (boardChanged) {
            appendEvent(project, { kind: 'unit_template', id, mode: node.mode ?? 'generated', action: 'switch' })
          }
          invalidateStateSnapshot(project)
          return sendJson(res, 200, {
            ok: true,
            id,
            mode: node.mode ?? null,
            cmd: node.cmd ?? '',
            source,
            bytes,
            removed,
          })
        })
      },
    },
    {
      match: (method, sub) => method === 'DELETE' && sub === '/unit/template',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        return await withLock(project, () => {
          let node: Unit | undefined
          try {
            node = load(project).board.nodes.find((n) => n.id === id)
          } catch (e) {
            const code = (e as { code?: string }).code
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
          }
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task') return sendErr(res, 400, '模块节点不能配置固定模板：' + id)
          if (!isSafeTemplateId(id)) return sendErr(res, 400, '节点 id 非法：' + id)
          let removed = false
          try {
            removed = removeProjectTemplateText(project, id)
          } catch (e) {
            return sendErr(res, 500, '删除项目模板覆盖失败：' + errText(e))
          }
          appendEvent(project, { kind: 'unit_template', id, bytes: 0, mode: 'reset' })
          invalidateStateSnapshot(project)
          return sendJson(res, 200, { ok: true, removed })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/add',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const rawIn = (body.node ?? null) as (NewUnit & { templateText?: unknown; wrapModule?: unknown }) | null
        if (rawIn == null || typeof rawIn !== 'object') return sendErr(res, 400, '需要 node（要新增的单元）')
        const tplRaw = typeof body.templateText === 'string'
          ? body.templateText
          : (typeof rawIn.templateText === 'string' ? rawIn.templateText : '')
        const raw: NewUnit = { ...rawIn }
        delete (raw as unknown as Record<string, unknown>).templateText
        delete (raw as unknown as Record<string, unknown>).wrapModule
        if (rawIn.doc === false) raw.doc = false
        else if (rawIn.doc === true) raw.doc = true
        else delete raw.doc
        if (rawIn.prepend === true) raw.prepend = true
        else delete raw.prepend
        if (rawIn.lead === true) raw.lead = true
        else delete raw.lead
        const wantWrapModule = (body.wrapModule === true || rawIn.wrapModule === true)
          && raw.type !== 'module'
          && raw.form == null
          && raw.figure !== true
        const insertPosition = typeof rawIn.insertPosition === 'string'
          ? rawIn.insertPosition
          : (typeof body.insertPosition === 'string' ? body.insertPosition : undefined)
        const insertBefore = typeof rawIn.insertBefore === 'string'
          ? rawIn.insertBefore
          : (typeof body.insertBefore === 'string' ? body.insertBefore : undefined)
        const insertAfter = typeof rawIn.insertAfter === 'string'
          ? rawIn.insertAfter
          : (typeof body.insertAfter === 'string' ? body.insertAfter : undefined)
        if (insertPosition != null && insertPosition.trim() !== '') raw.insertPosition = insertPosition.trim()
        else delete raw.insertPosition
        if (insertBefore != null && insertBefore.trim() !== '') raw.insertBefore = insertBefore.trim()
        else delete raw.insertBefore
        if (insertAfter != null && insertAfter.trim() !== '') raw.insertAfter = insertAfter.trim()
        else delete raw.insertAfter
        if (raw.type !== 'module' && raw.mode === 'fixed' && (raw.cmd == null || String(raw.cmd).trim() === '') && tplRaw.trim() !== '') {
          const safeId = String(raw.id ?? '').trim().replace(/[^A-Za-z0-9._-]/g, '_')
          if (safeId !== '') raw.cmd = 'snippet:' + safeId
        }
        if (raw.type !== 'module' && raw.form != null) {
          if (raw.mode == null) raw.mode = 'question'
          const safeId = String(raw.id ?? '').trim()
          if ((raw.output == null || String(raw.output).trim() === '') && safeId !== '') {
            raw.output = isProjectInfoForm(safeId, raw.form) ? INFO_LIST_REL : ('_源/表单_' + safeId + '.md')
          }
        }
        if (tplRaw !== '' && Buffer.byteLength(tplRaw, 'utf8') > TEMPLATE_MAX_BYTES) {
          return sendErr(res, 400, '固定模板正文超长（上限 ' + String(TEMPLATE_MAX_BYTES) + ' 字节）')
        }
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再新增：', { errors: loaded.errors })

          const parentId = typeof raw.parent === 'string' ? raw.parent.trim() : ''
          const parentMod = parentId !== '' ? loaded.board.nodes.find((n) => n.id === parentId && n.type === 'module') : undefined
          const normTitle = (s: string): string => String(s ?? '').replace(/\s+/g, '').trim()
          const shouldWrap = wantWrapModule
            && parentMod != null
            && parentMod.doc !== false
            && !isPreludeHeadingItem(parentMod)
            && !isDeliverableNode(loaded.board.nodes, parentMod)
            && normTitle(raw.title) !== ''
            && normTitle(raw.title) !== normTitle(parentMod.title)

          if (shouldWrap && parentMod != null) {
            const usedIds = new Set(loaded.board.nodes.map((n) => n.id))
            if (typeof raw.id === 'string' && raw.id.trim() !== '') usedIds.add(raw.id.trim())
            let modId = ''
            for (let i = 0; i < 256; i += 1) {
              const cand = 'm-' + randomBytes(4).toString('hex')
              if (!usedIds.has(cand)) { modId = cand; break }
            }
            if (modId === '') modId = 'm-' + Date.now().toString(36)

            const modInput: NewUnit = {
              id: modId,
              type: 'module',
              parent: parentMod.id,
              title: String(raw.title).trim(),
              ...(raw.insertPosition != null ? { insertPosition: raw.insertPosition } : {}),
              ...(raw.insertBefore != null ? { insertBefore: raw.insertBefore } : {}),
              ...(raw.insertAfter != null ? { insertAfter: raw.insertAfter } : {}),
            }
            const rMod = addUnit(loaded.board, modInput)
            if (rMod.changed.length === 0) {
              return sendErr(res, 400, rMod.skipped[0]?.reason ?? '新增同名标题子章失败', { skipped: rMod.skipped })
            }

            const taskInput: NewUnit = {
              ...raw,
              parent: modId,
              lead: true,
            }
            delete taskInput.insertPosition
            delete taskInput.insertBefore
            delete taskInput.insertAfter
            delete taskInput.prepend
            const rTask = addUnit(loaded.board, taskInput, undefined, { currentProject: project })
            if (rTask.changed.length === 0) {
              return sendErr(res, 400, rTask.skipped[0]?.reason ?? '新增同名内容节点失败', { skipped: rTask.skipped })
            }

            const newTaskId = rTask.changed[0]
            let tplWrittenBytes = 0
            if (raw.mode === 'fixed' && tplRaw.trim() !== '' && isSafeTemplateId(newTaskId)) {
              try {
                tplWrittenBytes = writeProjectTemplateText(project, newTaskId, tplRaw)
              } catch (e) {
                return sendErr(res, 500, '写入固定模板失败：' + errText(e))
              }
            }
            let saved: ReturnType<typeof save>
            try {
              saved = save(project, loaded.board, { actor: 'human:add' })
            } catch (e) {
              if (tplWrittenBytes > 0) {
                try { removeProjectTemplateText(project, newTaskId) } catch { /* ignore */ }
              }
              throw e
            }
            invalidateStateSnapshot(project)
            if (tplWrittenBytes > 0) {
              appendEvent(project, { kind: 'unit_template', id: newTaskId, bytes: tplWrittenBytes, mode: 'save' })
            }
            appendEvent(project, { kind: 'board_edit', id: modId, mode: 'add', version: saved.version })
            appendEvent(project, { kind: 'board_edit', id: newTaskId, mode: 'add', version: saved.version })
            const node = loaded.board.nodes.find((n) => n.id === newTaskId)
            const moduleNode = loaded.board.nodes.find((n) => n.id === modId)
            return sendJson(res, 200, { ok: true, node, moduleNode, skipped: [...rMod.skipped, ...rTask.skipped] })
          }

          const r = addUnit(loaded.board, raw, undefined, { currentProject: project })
          if (r.changed.length === 0) return sendErr(res, 400, r.skipped[0]?.reason ?? '新增失败', { skipped: r.skipped })
          const newId = r.changed[0]
          let tplWrittenBytes = 0
          if (raw.mode === 'fixed' && tplRaw.trim() !== '' && isSafeTemplateId(newId)) {
            try {
              tplWrittenBytes = writeProjectTemplateText(project, newId, tplRaw)
            } catch (e) {
              return sendErr(res, 500, '写入固定模板失败：' + errText(e))
            }
          }
          let saved: ReturnType<typeof save>
          try {
            saved = save(project, loaded.board, { actor: 'human:add' })
          } catch (e) {
            if (tplWrittenBytes > 0) {
              try { removeProjectTemplateText(project, newId) } catch { /* ignore */ }
            }
            throw e
          }
          invalidateStateSnapshot(project)
          if (tplWrittenBytes > 0) {
            appendEvent(project, { kind: 'unit_template', id: newId, bytes: tplWrittenBytes, mode: 'save' })
          }
          appendEvent(project, { kind: 'board_edit', id: newId, mode: 'add', version: saved.version })
          const node = loaded.board.nodes.find((n) => n.id === newId)
          return sendJson(res, 200, { ok: true, node, skipped: r.skipped })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/remove',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const id = typeof body.id === 'string' ? body.id : ''
        if (id === '') return sendErr(res, 400, '需要 id（单元 id）')
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再删除：', { errors: loaded.errors })
          const r = removeUnit(loaded.board, id, { force: body.force === true })
          if (r.changed.length === 0) return sendErr(res, 400, r.skipped[0]?.reason ?? '删除失败', { skipped: r.skipped })
          const saved = save(project, loaded.board, { actor: 'human:remove' })
          const removedIds = r.removed ?? [id]
          for (const rid of removedIds) clearUnitAlert(project, rid)
          appendEvent(project, { kind: 'board_edit', id, mode: 'remove', version: saved.version })
          return sendJson(res, 200, { ok: true, removed: removedIds, skipped: r.skipped })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/units/batch-remove',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const rawIds = Array.isArray(body.ids)
          ? (body.ids as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())
          : []
        if (rawIds.length === 0) return sendErr(res, 400, '需要 ids（非空节点 id 数组）')
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再删除：', { errors: loaded.errors })
          const r = removeUnitsBatch(loaded.board, rawIds)
          const removed = r.removed ?? r.changed
          if (removed.length === 0) {
            return sendErr(res, 400, r.skipped[0]?.reason ?? '批量删除失败', { skipped: r.skipped })
          }
          const saved = save(project, loaded.board, { actor: 'human:batch-remove' })
          for (const rid of removed) clearUnitAlert(project, rid)
          appendEvent(project, { kind: 'board_edit', id: removed[0], ids: removed, mode: 'batch-remove', version: saved.version })
          return sendJson(res, 200, { ok: true, removed, skipped: r.skipped })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/units/batch-deps',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!Array.isArray(body.updates) || body.updates.length === 0) {
          return sendErr(res, 400, '需要 updates（非空依赖修改数组）')
        }
        const updates: Array<{ id: string; deps?: string[]; externalDeps?: ExternalDepRef[] }> = []
        for (const raw of body.updates as unknown[]) {
          if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
            return sendErr(res, 400, 'updates 每项必须为 { id, deps?, externalDeps? } 对象')
          }
          const rec = raw as { id?: unknown; deps?: unknown; externalDeps?: unknown }
          const id = typeof rec.id === 'string' ? rec.id.trim() : ''
          const hasDeps = rec.deps !== undefined
          const hasExtDeps = rec.externalDeps !== undefined
          if (id === '' || (!hasDeps && !hasExtDeps)) {
            return sendErr(res, 400, 'updates 每项必须包含非空字符串 id 以及 deps 或 externalDeps 数组')
          }
          const item: { id: string; deps?: string[]; externalDeps?: ExternalDepRef[] } = { id }
          if (hasDeps) {
            if (!Array.isArray(rec.deps)) {
              return sendErr(res, 400, 'updates 每项的 deps 必须为字符串数组')
            }
            const depsList: string[] = []
            for (const d of rec.deps) {
              if (typeof d !== 'string') return sendErr(res, 400, 'deps 数组元素必须为字符串')
              depsList.push(d)
            }
            item.deps = depsList
          }
          if (hasExtDeps) {
            if (!Array.isArray(rec.externalDeps)) {
              return sendErr(res, 400, 'updates 每项的 externalDeps 必须为数组')
            }
            item.externalDeps = rec.externalDeps as ExternalDepRef[]
          }
          updates.push(item)
        }
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) {
            return sendErr(res, 409, '节点表校验未通过，先修这些再配置依赖：', { code: 'BOARD_INVALID', errors: loaded.errors })
          }
          const seen = loaded.board.version
          const r = batchEditUnitDeps(loaded.board, updates, undefined, { currentProject: project })
          if (r.changed.length === 0) {
            return sendErr(res, 400, r.skipped[0]?.reason ?? '没有依赖改动', { skipped: r.skipped })
          }
          const saved = save(project, loaded.board, { actor: 'human:batch-deps', expectVersion: seen })
          invalidateStateSnapshot(project)
          appendEvent(project, { kind: 'board_edit', id: r.changed[0], ids: r.changed, mode: 'batch-deps', version: saved.version })
          try { deps.cloudDaemon?.notifyLocalProjectWrite?.(project) } catch { /* ignore */ }
          return sendJson(res, 200, { ok: true, changed: r.changed, version: saved.version })
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/external-dep/candidates',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 project 查询参数（当前项目绝对路径）')
        const curKey = dirKey(project)
        const allDialogs = listDialogs(
          deps.dialogsRoot,
          deps.stateDir,
          deps.workspaces,
          deps.projectRoot,
          deps.scenarioRoots,
        )
        const candidates = allDialogs.filter((d) => dirKey(d.dir) !== curKey)
        const rawSource = (u.searchParams.get('source') ?? '').trim()

        if (rawSource === '') {
          const projects = candidates.map((d) => {
            const extEntry = readExternalProjectBoard(d.dir)
            return {
              dir: d.dir,
              id: extEntry?.planId ?? '',
              name: (extEntry?.planName ?? '') !== '' ? extEntry!.planName : d.name,
              scenario: d.scenario,
              tasks: d.tasks,
              done: d.done,
              updatedAt: d.updatedAt,
            }
          })
          return sendJson(res, 200, { ok: true, projects })
        }

        if (isUncPath(rawSource) || !isAbsolute(rawSource)) {
          return sendErr(res, 400, 'source 必须是合法的项目绝对路径')
        }
        const srcKey = dirKey(rawSource)
        if (srcKey === curKey) {
          return sendErr(res, 400, '不能将当前项目自身作为跨项目依赖来源')
        }
        const hit = candidates.find((d) => dirKey(d.dir) === srcKey)
        if (hit == null) {
          return sendErr(res, 403, '来源项目不在已登记项目白名单内，已拒绝访问')
        }
        const extEntry = readExternalProjectBoard(hit.dir)
        if (extEntry == null) {
          return sendErr(res, 404, '来源项目板子不存在或无法读取')
        }
        const extBoard = extEntry.board
        const headingNums = headingNumbersOf(extBoard)
        const mainNodes = extBoard.nodes.filter(
          (n) => n.status !== 'canceled' && !isDeliverableNode(extBoard.nodes, n),
        )
        const modules = mainNodes
          .filter((n) => n.type === 'module')
          .map((n) => ({
            id: n.id,
            title: n.title,
            parent: n.parent ?? null,
            headingNum: headingNums.tree[n.id] ?? headingNums.detail[n.id] ?? '',
          }))
        const units = mainNodes
          .filter((n) => n.type === 'task')
          .map((n) => {
            const mainRel = n.form != null ? formOutputRel(n) : String(n.output ?? '').trim().replace(/\\/g, '/')
            const mainCheck = mainRel !== ''
              ? resolveSafeExternalFile(extEntry.dir, extEntry.realDir, mainRel)
              : null
            const seenExtra = new Set<string>()
            if (mainCheck != null && !mainCheck.escaped && mainCheck.rel !== '') {
              seenExtra.add(mainCheck.rel.toLowerCase())
            }
            let productCount = 0
            for (const rawRel of [...(n.products ?? []), ...(n.figures ?? [])]) {
              if (typeof rawRel !== 'string') continue
              const clean = rawRel.trim().replace(/\\/g, '/')
              if (clean === '' || seenExtra.has(clean.toLowerCase())) continue
              const chk = resolveSafeExternalFile(extEntry.dir, extEntry.realDir, clean)
              if (chk.escaped || chk.abs === '') continue
              seenExtra.add(chk.rel.toLowerCase())
              productCount += 1
            }
            return {
              id: n.id,
              title: n.title,
              parent: n.parent ?? null,
              headingNum: headingNums.tree[n.id] ?? headingNums.detail[n.id] ?? '',
              kind: externalUnitKindOf(n),
              status: n.status,
              confirmed: n.confirmed === true,
              hasOutput: mainCheck != null && !mainCheck.escaped && mainCheck.exists,
              productCount,
              outputVersion: n.outputVersion ?? null,
            }
          })
        return sendJson(res, 200, {
          ok: true,
          project: {
            dir: extEntry.dir,
            id: extEntry.planId,
            name: extEntry.planName !== '' ? extEntry.planName : hit.name,
          },
          headingNums,
          modules,
          units,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/complete',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const ids = Array.isArray(body.ids) ? (body.ids as unknown[]).map(String).filter((x) => x !== '') : undefined
        // S3：显式要求 ids，禁止"不带 ids = 完成全部人工节点"（一次点掉十几个的批量口子已下架）。
        // 这里只收紧路由口；review.completeHumanUnits 仍保留 undefined=全量的兼容语义。
        if (!Array.isArray(ids) || ids.length === 0) return sendErr(res, 400, '需要 ids（逐节点完成；批量完成已下架）')
        const note = typeof body.note === 'string' ? body.note : ''
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再批量完成：', { errors: loaded.errors })
          const r = completeHumanUnits(loaded.board, ids, { note: note === '' ? undefined : note })
          if (r.changed.length > 0) {
            for (const id of r.changed) {
              const node = loaded.board.nodes.find((n) => n.id === id)
              if (node?.outputVersion != null && Array.isArray(node.outputVersion.upstream)) {
                node.outputVersion.upstream = upstreamRefsOf(loaded.board, node.deps ?? [])
              }
            }
            save(project, loaded.board, { actor: 'human:complete' })
            invalidateStateSnapshot(project)
          }
          appendEvent(project, { kind: 'human_sign', ids: r.changed, skipped: r.skipped, mode: 'complete' })
          return sendJson(res, 200, { ok: true, completed: r.changed, skipped: r.skipped })
        })
      },
    },
  ]
}
