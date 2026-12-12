/**
 * 节点库多节点批量预演/原子事务写盘回滚引擎与全局标签重命名/合并/清理治理（project 层）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { renameSyncRetry, writeFileSyncRetry } from '../fsretry.js'
import { NODE_EXTENDED_REASONING_EFFORTS, checkNodeIndex, keyToRelPath, loadNodeLibrary, renderNodeDefJson, type NodeDef, type NodeReasoningEffort } from '../nodes.js'
import { parseModelField } from '../schema.js'
import { absOf, ACCEPTANCE_MAX_ITEMS, aggregateLibraryTags, bumpPatch, isRecord, issueText, LibraryEditError, MANIFEST_SCHEMA, NODE_PROMPT_MAX_CHARS, oneLine, parseAcceptance, parseSkills, parseTagsInput, readBufOrNull, readTextOrThrow, rollback, safeKey, sha1Of, type Snapshot, sortRecordKeys } from './node-read-edit.js'

/* ---------------- 批量修改节点配置（支持 dryRun 预演 + 全量事务回滚） ---------------- */

const BATCH_MAX_KEYS = 200

const BATCH_PROMPT_CATS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'logic', label: '表达逻辑' },
  { key: 'format', label: '格式要求' },
  { key: 'length', label: '内容长短' },
  { key: 'dependency', label: '下游关键信息整理' },
  { key: 'extra', label: '其他要求' },
  { key: 'content', label: '产出内容' },
]

function resolvePromptCategory(raw: string): { key: string; label: string } | null {
  const s = raw.trim().replace(/^#{2,4}\s*/, '').replace(/^第[一二三四五六七八九十]+\s*项\s*[:：]\s*/, '')
    .replace(/[（(][^（）()]*[）)]\s*$/, '').replace(/[【】\[\]「」]/g, '').replace(/[\s\u3000]+/g, '')
  for (const c of BATCH_PROMPT_CATS) {
    if (c.key === s || c.label === s) return c
  }
  return null
}

export interface ParsedPromptDoc {
  h1: string
  preamble: string[]
  sections: Array<{ catKey: string | null; heading: string; lines: string[] }>
}

/** 保留原文分段结构解析 `<key>.md`：只改目标分类，其余分类与换行 100% 原样不动 */
function parsePromptDocPreserve(md: string, fallbackTitle: string): ParsedPromptDoc {
  const text = md.replace(/\r\n?/g, '\n')
  const lines = text === '' ? [] : text.split('\n')
  let h1 = '# ' + (fallbackTitle.trim() || '未命名节点')
  const preamble: string[] = []
  const sections: Array<{ catKey: string | null; heading: string; lines: string[] }> = []
  let cur: { catKey: string | null; heading: string; lines: string[] } | null = null
  let sawH1 = false

  for (const line of lines) {
    if (!sawH1 && cur === null && /^#\s+\S/.test(line)) {
      h1 = line
      sawH1 = true
      continue
    }
    const hm = /^(?:##{1,2}\s+.+|第[一二三四五六七八九十]+\s*项\s*[:：].+)$/.exec(line.trim())
    if (hm != null) {
      const cat = resolvePromptCategory(line)
      if (cat != null) {
        cur = { catKey: cat.key, heading: line, lines: [] }
        sections.push(cur)
        continue
      }
      if (/^##\s+/.test(line.trim())) {
        cur = { catKey: null, heading: line, lines: [] }
        sections.push(cur)
        continue
      }
    }
    if (cur === null) preamble.push(line)
    else cur.lines.push(line)
  }
  return { h1, preamble, sections }
}

function serializePromptDocPreserve(doc: ParsedPromptDoc): string {
  const blocks: string[] = [doc.h1]
  const pre = doc.preamble.join('\n').trim()
  if (pre !== '') blocks.push(pre)
  for (const sec of doc.sections) {
    const body = sec.lines.join('\n').trim()
    if (body === '' && sec.catKey != null) continue
    blocks.push(body !== '' ? sec.heading + '\n\n' + body : sec.heading)
  }
  return blocks.join('\n\n').replace(/\n+$/, '') + '\n'
}

export interface ScenarioNodeBatchSkillsOp {
  add?: string[]
  remove?: string[]
}

export interface ScenarioNodeBatchPromptOp {
  category: string
  mode: 'replace' | 'append' | 'overwrite' | 'clear'
  find?: string
  replacement?: string
  text?: string
}

export interface ScenarioNodeBatchAcceptanceOp {
  add?: string[]
  remove?: string[]
}

export interface ScenarioNodeBatchModelOp {
  /** 可选：模型供应商；清空 model 时一并清除 llmProvider */
  provider?: string
  /** '' 表示清除显式设置、恢复跟随默认模型 */
  model: string
}

export interface ScenarioNodeBatchEffortOp {
  /** '' 表示清除显式设置、恢复跟随默认 */
  value: '' | NodeReasoningEffort
}

export interface ScenarioNodeBatchTagsOp {
  add?: string[]
  remove?: string[]
}

export interface ScenarioNodeBatchInput {
  manifestFile: string
  keys: string[]
  skillsOp?: ScenarioNodeBatchSkillsOp
  promptOp?: ScenarioNodeBatchPromptOp
  acceptanceOp?: ScenarioNodeBatchAcceptanceOp
  modelOp?: ScenarioNodeBatchModelOp
  effortOp?: ScenarioNodeBatchEffortOp
  tagsOp?: ScenarioNodeBatchTagsOp
}

export interface ScenarioNodeBatchUpdatedItem {
  key: string
  id: string
  title: string
  oldVersion: string
  newVersion: string
  summary: string[]
  beforePrompt?: string
  afterPrompt?: string
  beforeModel?: string
  afterModel?: string
  beforeEffort?: string
  afterEffort?: string
  beforeTags?: string[]
  afterTags?: string[]
}

export interface ScenarioNodeBatchSkippedItem {
  key: string
  id: string
  title: string
  reason: string
}

export interface ScenarioNodeBatchResult {
  ok: true
  dryRun: boolean
  updated: ScenarioNodeBatchUpdatedItem[]
  skipped: ScenarioNodeBatchSkippedItem[]
  library?: { sha1Before: string; sha1After: string }
}

/**
 * 批量修改节点库配置（支持 `dryRun: true` 预演与 `dryRun: false` 全量事务写盘+失败回滚）。
 */
export async function batchEditScenarioNodes(
  nodesDir: string,
  input: ScenarioNodeBatchInput,
  opts: { dryRun?: boolean; _afterWriteHook?: () => void } = {},
): Promise<ScenarioNodeBatchResult> {
  const dryRun = opts.dryRun === true
  if (!Array.isArray(input.keys) || input.keys.length === 0) {
    throw new LibraryEditError(400, '至少需要选择 1 个节点')
  }
  const seenKeys = new Set<string>()
  const keys: string[] = []
  for (const rk of input.keys) {
    const k = safeKey(rk)
    if (!seenKeys.has(k)) {
      seenKeys.add(k)
      keys.push(k)
    }
  }
  if (keys.length > BATCH_MAX_KEYS) {
    throw new LibraryEditError(400, '单次批量修改最多支持 ' + String(BATCH_MAX_KEYS) + ' 个节点（当前 ' + String(keys.length) + ' 个）')
  }

  // 解析并校验三类操作
  const skillsAdd = input.skillsOp?.add !== undefined ? (parseSkills(input.skillsOp.add) ?? []) : []
  const skillsRemove = input.skillsOp?.remove !== undefined ? (parseSkills(input.skillsOp.remove) ?? []) : []
  const hasSkillsOp = skillsAdd.length > 0 || skillsRemove.length > 0

  let promptCat: { key: string; label: string } | null = null
  let promptMode: 'replace' | 'append' | 'overwrite' | 'clear' | null = null
  let promptFind = ''
  let promptReplacement = ''
  let promptText = ''
  if (input.promptOp != null) {
    const cat = resolvePromptCategory(String(input.promptOp.category ?? ''))
    if (cat == null) throw new LibraryEditError(400, '未知的提示词分类：' + String(input.promptOp.category ?? ''))
    const m = input.promptOp.mode
    if (m !== 'replace' && m !== 'append' && m !== 'overwrite' && m !== 'clear') {
      throw new LibraryEditError(400, '不支持的提示词操作模式：' + String(m))
    }
    promptCat = cat
    promptMode = m
    if (m === 'replace') {
      promptFind = typeof input.promptOp.find === 'string' ? input.promptOp.find : ''
      promptReplacement = typeof input.promptOp.replacement === 'string' ? input.promptOp.replacement : ''
      if (promptFind === '') throw new LibraryEditError(400, '查找替换模式下「查找原文」不能为空')
    } else if (m === 'append' || m === 'overwrite') {
      promptText = typeof input.promptOp.text === 'string' ? input.promptOp.text.replace(/\r\n?/g, '\n').trim() : ''
      if (promptText === '') throw new LibraryEditError(400, (m === 'append' ? '末尾追加' : '整块覆盖') + '模式下内容不能为空')
    }
  }
  const hasPromptOp = promptCat != null && promptMode != null

  const accAdd = input.acceptanceOp?.add !== undefined ? (parseAcceptance(input.acceptanceOp.add) ?? []) : []
  const accRemove = input.acceptanceOp?.remove !== undefined ? (parseAcceptance(input.acceptanceOp.remove) ?? []) : []
  const hasAcceptanceOp = accAdd.length > 0 || accRemove.length > 0

  let modelTarget: { provider: string; model: string } | undefined
  if (input.modelOp != null) {
    const rawM = (input.modelOp as { model?: unknown }).model
    const rawP = (input.modelOp as { provider?: unknown }).provider
    if (rawM === '' || rawM === null) {
      modelTarget = { provider: '', model: '' }
    } else {
      const pm = parseModelField(rawM)
      if (pm == null) throw new LibraryEditError(400, '非法模型标识：' + String(rawM ?? ''))
      let pp = ''
      if (rawP !== undefined && rawP !== null && !(typeof rawP === 'string' && rawP.trim() === '')) {
        const parsedP = parseModelField(rawP)
        if (parsedP == null) throw new LibraryEditError(400, '非法模型供应商：' + String(rawP))
        pp = parsedP
      }
      modelTarget = { provider: pp, model: pm }
    }
  }
  const hasModelOp = modelTarget !== undefined

  let effortTarget: '' | NodeReasoningEffort | undefined
  if (input.effortOp != null) {
    const rawV = (input.effortOp as { value?: unknown }).value
    if (rawV === '' || rawV === null) {
      effortTarget = ''
    } else if (typeof rawV === 'string' && (NODE_EXTENDED_REASONING_EFFORTS as readonly string[]).includes(rawV)) {
      effortTarget = rawV as NodeReasoningEffort
    } else {
      throw new LibraryEditError(400, '非法思考深度：' + String(rawV ?? '') + '（只允许空串或 ' + NODE_EXTENDED_REASONING_EFFORTS.join(' / ') + '）')
    }
  }
  const hasEffortOp = effortTarget !== undefined

  const tagsAdd = input.tagsOp?.add !== undefined ? (parseTagsInput(input.tagsOp.add, 'tagsOp.add') ?? []) : []
  const tagsRemove = input.tagsOp?.remove !== undefined ? (parseTagsInput(input.tagsOp.remove, 'tagsOp.remove') ?? []) : []
  const hasTagsOp = tagsAdd.length > 0 || tagsRemove.length > 0

  if (!hasSkillsOp && !hasPromptOp && !hasAcceptanceOp && !hasModelOp && !hasEffortOp && !hasTagsOp) {
    throw new LibraryEditError(400, '请至少配置一项批量修改操作（技能、提示词、AI审查、模型/推理等级或标签）')
  }

  const lib = await loadNodeLibrary(nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能批量修改')
  const defByKey = new Map(lib.defs.map((d) => [d.key, d]))

  interface PlannedNodeWrite {
    key: string
    def: NodeDef
    nextDef: NodeDef
    summary: string[]
    mdAbs: string
    mdBeforeBuf: Buffer | null
    mdAfter: string | null
    jsonAbs: string
    jsonBeforeBuf: Buffer | null
    jsonText: string
    jsonSha1: string
    beforePrompt?: string
    afterPrompt?: string
    beforeModel?: string
    afterModel?: string
    beforeEffort?: string
    afterEffort?: string
    beforeTags?: string[]
    afterTags?: string[]
  }

  const planned: PlannedNodeWrite[] = []
  const skipped: ScenarioNodeBatchSkippedItem[] = []

  for (const key of keys) {
    const def = defByKey.get(key)
    if (def == null) {
      skipped.push({ key, id: '', title: key, reason: '节点库中不存在该节点' })
      continue
    }
    const isForm = def.form != null
    const isFixed = def.mode === 'fixed'
    const isGenerated = !isForm && !isFixed

    if (!isGenerated && !hasAcceptanceOp && !hasTagsOp) {
      const onlyModelOrEffort = (hasModelOp || hasEffortOp) && !hasSkillsOp && !hasPromptOp
      skipped.push({
        key,
        id: def.id,
        title: def.title,
        reason: isForm
          ? (onlyModelOrEffort ? '表单类节点不支持设置模型/思考深度' : '表单类节点不适用技能/提示词/模型/思考深度批量修改')
          : (onlyModelOrEffort ? '固定模板节点不支持设置模型/思考深度' : '固定模板节点不适用技能/提示词/模型/思考深度批量修改'),
      })
      continue
    }

    const summary: string[] = []
    const skipReasons: string[] = []

    // 1) 技能调整（仅生成类非表单节点）
    let nextSkills = Array.isArray(def.skills) ? [...def.skills] : []
    if (hasSkillsOp && isGenerated) {
      const added: string[] = []
      const removed: string[] = []
      const removeSet = new Set(skillsRemove)
      if (removeSet.size > 0) {
        const kept: string[] = []
        for (const s of nextSkills) {
          if (removeSet.has(s)) removed.push(s)
          else kept.push(s)
        }
        nextSkills = kept
      }
      for (const s of skillsAdd) {
        if (!nextSkills.includes(s)) {
          nextSkills.push(s)
          added.push(s)
        }
      }
      if (added.length > 0) summary.push('挂载技能：+' + added.join('、'))
      if (removed.length > 0) summary.push('移除技能：-' + removed.join('、'))
    }

    // 2) 提示词分类批量修改（仅生成类非表单节点）
    const mdRel = key + '.md'
    const mdAbs = absOf(nodesDir, mdRel)
    const mdBeforeBuf = readBufOrNull(mdAbs)
    const curMdText = mdBeforeBuf !== null ? mdBeforeBuf.toString('utf8') : ''
    let nextMdAfter: string | null = null
    let beforePrompt: string | undefined
    let afterPrompt: string | undefined

    if (hasPromptOp && promptCat != null && promptMode != null && isGenerated) {
      const doc = parsePromptDocPreserve(curMdText, def.title)
      const secIdx = doc.sections.findIndex((s) => s.catKey === promptCat.key)
      const curBody = secIdx >= 0 ? doc.sections[secIdx].lines.join('\n').trim() : ''
      let nextBody = curBody
      let promptChanged = false

      if (promptMode === 'replace') {
        if (!curBody.includes(promptFind)) {
          skipReasons.push('未包含目标文本')
        } else {
          nextBody = curBody.split(promptFind).join(promptReplacement)
          if (nextBody !== curBody) promptChanged = true
        }
      } else if (promptMode === 'append') {
        const existingLines = curBody.split('\n').map((l) => l.trim()).filter((l) => l !== '')
        const dupHit = curBody.includes(promptText) || existingLines.includes(promptText)
        if (dupHit) {
          skipReasons.push('「' + promptCat.label + '」已包含相同内容，跳过重复追加')
        } else {
          nextBody = curBody !== '' ? curBody + '\n' + promptText : promptText
          promptChanged = true
        }
      } else if (promptMode === 'overwrite') {
        if (curBody !== promptText) {
          nextBody = promptText
          promptChanged = true
        }
      } else if (promptMode === 'clear') {
        if (curBody !== '') {
          nextBody = ''
          promptChanged = true
        }
      }

      if (promptChanged) {
        if (secIdx >= 0) {
          doc.sections[secIdx].lines = nextBody === '' ? [] : nextBody.split('\n')
        } else if (nextBody !== '') {
          doc.sections.push({
            catKey: promptCat.key,
            heading: '## 【' + promptCat.label + '】',
            lines: nextBody.split('\n'),
          })
        }
        const serialized = serializePromptDocPreserve(doc)
        if (serialized.length > NODE_PROMPT_MAX_CHARS) {
          throw new LibraryEditError(400, '节点「' + def.title + '」修改后提示词超过 ' + String(NODE_PROMPT_MAX_CHARS) + ' 字符上限')
        }
        nextMdAfter = serialized
        beforePrompt = curBody
        afterPrompt = nextBody
        const modeLabel = promptMode === 'replace' ? '替换' : promptMode === 'append' ? '追加' : promptMode === 'overwrite' ? '覆盖' : '清空'
        summary.push('提示词「' + promptCat.label + '」' + modeLabel)
      }
    }

    // 3) AI审查调整（所有类型均适用）
    let nextAcceptance = Array.isArray(def.acceptance) ? [...def.acceptance] : []
    if (hasAcceptanceOp) {
      const added: string[] = []
      const removed: string[] = []
      if (accRemove.length > 0) {
        const kept: string[] = []
        for (const item of nextAcceptance) {
          if (accRemove.some((needle) => item === needle || item.includes(needle))) removed.push(item)
          else kept.push(item)
        }
        nextAcceptance = kept
      }
      for (const item of accAdd) {
        if (!nextAcceptance.includes(item)) {
          nextAcceptance.push(item)
          added.push(item)
        }
      }
      if (nextAcceptance.length > ACCEPTANCE_MAX_ITEMS) {
        throw new LibraryEditError(400, '节点「' + def.title + '」AI审查超过 ' + String(ACCEPTANCE_MAX_ITEMS) + ' 条上限')
      }
      if (added.length > 0) summary.push('AI审查 +' + String(added.length) + ' 条')
      if (removed.length > 0) summary.push('AI审查 -' + String(removed.length) + ' 条')
    }

    // 4a) 模型设置（仅生成类非表单节点）
    const fmtModelLabel = (prov: string, mdl: string): string => {
      if (mdl === '') return '默认'
      return prov !== '' ? prov + '/' + mdl : mdl
    }
    let nextProvider: string | undefined = def.llmProvider
    let nextModel: string | undefined = def.model
    let beforeModel: string | undefined
    let afterModel: string | undefined
    if (hasModelOp && modelTarget !== undefined && isGenerated) {
      const curProv = def.llmProvider ?? ''
      const curMdl = def.model ?? ''
      if (curProv !== modelTarget.provider || curMdl !== modelTarget.model) {
        beforeModel = fmtModelLabel(curProv, curMdl)
        afterModel = fmtModelLabel(modelTarget.provider, modelTarget.model)
        nextProvider = modelTarget.model === '' || modelTarget.provider === '' ? undefined : modelTarget.provider
        nextModel = modelTarget.model === '' ? undefined : modelTarget.model
        summary.push('模型：' + beforeModel + ' → ' + afterModel)
      } else {
        skipReasons.push('模型已是「' + fmtModelLabel(modelTarget.provider, modelTarget.model) + '」，无需修改')
      }
    }

    // 4b) 思考深度设置（仅生成类非表单节点）
    let nextEffort: NodeReasoningEffort | undefined = def.reasoningEffort
    let beforeEffort: string | undefined
    let afterEffort: string | undefined
    if (hasEffortOp && effortTarget !== undefined && isGenerated) {
      const curEff = def.reasoningEffort ?? ''
      if (curEff !== effortTarget) {
        beforeEffort = curEff === '' ? '默认' : curEff
        afterEffort = effortTarget === '' ? '默认' : effortTarget
        nextEffort = effortTarget === '' ? undefined : effortTarget
        summary.push('思考深度：' + beforeEffort + ' → ' + afterEffort)
      } else {
        skipReasons.push('思考深度已是「' + (effortTarget === '' ? '默认' : effortTarget) + '」，无需修改')
      }
    }

    // 5) 标签调整（适用于所有类型节点：生成类 / 固定模板 / 表单类）
    const origTags = Array.isArray(def.tags) ? [...def.tags] : []
    let nextTags = [...origTags]
    let beforeTags: string[] | undefined
    let afterTags: string[] | undefined
    if (hasTagsOp) {
      const addedTags: string[] = []
      const removedTags: string[] = []
      const rmSet = new Set(tagsRemove)
      if (rmSet.size > 0) {
        const kept: string[] = []
        for (const t of nextTags) {
          if (rmSet.has(t)) removedTags.push(t)
          else kept.push(t)
        }
        nextTags = kept
      }
      for (const t of tagsAdd) {
        if (!nextTags.includes(t)) {
          nextTags.push(t)
          addedTags.push(t)
        }
      }
      if (addedTags.length > 0 || removedTags.length > 0) {
        beforeTags = origTags
        afterTags = nextTags
        const parts: string[] = []
        if (addedTags.length > 0) parts.push('+' + addedTags.join('、'))
        if (removedTags.length > 0) parts.push('-' + removedTags.join('、'))
        summary.push('标签：' + parts.join('；'))
      } else {
        skipReasons.push('标签无变化')
      }
    }

    if (summary.length === 0) {
      skipped.push({
        key,
        id: def.id,
        title: def.title,
        reason: skipReasons[0] ?? '内容无实质变化',
      })
      continue
    }

    const nextVersion = bumpPatch(def.version)
    let nextContent = def.content
    if (nextMdAfter !== null) {
      const buf = Buffer.from(nextMdAfter, 'utf8')
      nextContent = { file: mdRel, sha1: sha1Of(buf), bytes: buf.length }
    }
    const nextDef: NodeDef = {
      ...def,
      version: nextVersion,
      acceptance: nextAcceptance,
      ...(nextTags.length > 0 ? { tags: nextTags } : { tags: undefined }),
      ...(nextSkills.length > 0 ? { skills: nextSkills } : { skills: undefined }),
      ...(nextProvider !== undefined ? { llmProvider: nextProvider } : { llmProvider: undefined }),
      ...(nextModel !== undefined ? { model: nextModel } : { model: undefined }),
      ...(nextEffort !== undefined ? { reasoningEffort: nextEffort } : { reasoningEffort: undefined }),
      ...(nextContent !== undefined ? { content: nextContent } : {}),
    }
    if (nextTags.length === 0) delete nextDef.tags
    if (nextSkills.length === 0) delete nextDef.skills
    if (nextProvider === undefined) delete nextDef.llmProvider
    if (nextModel === undefined) delete nextDef.model
    if (nextEffort === undefined) delete nextDef.reasoningEffort
    const jsonAbs = absOf(nodesDir, keyToRelPath(key))
    const jsonBeforeBuf = readBufOrNull(jsonAbs)
    const jsonText = renderNodeDefJson(nextDef)
    const jsonSha1 = sha1Of(Buffer.from(jsonText, 'utf8'))

    planned.push({
      key,
      def,
      nextDef,
      summary,
      mdAbs,
      mdBeforeBuf,
      mdAfter: nextMdAfter,
      jsonAbs,
      jsonBeforeBuf,
      jsonText,
      jsonSha1,
      beforePrompt,
      afterPrompt,
      beforeModel,
      afterModel,
      beforeEffort,
      afterEffort,
      beforeTags,
      afterTags,
    })
  }

  const updated: ScenarioNodeBatchUpdatedItem[] = planned.map((p) => ({
    key: p.key,
    id: p.def.id,
    title: p.def.title,
    oldVersion: p.def.version,
    newVersion: p.nextDef.version,
    summary: p.summary,
    ...(p.beforePrompt !== undefined ? { beforePrompt: p.beforePrompt } : {}),
    ...(p.afterPrompt !== undefined ? { afterPrompt: p.afterPrompt } : {}),
    ...(p.beforeModel !== undefined ? { beforeModel: p.beforeModel } : {}),
    ...(p.afterModel !== undefined ? { afterModel: p.afterModel } : {}),
    ...(p.beforeEffort !== undefined ? { beforeEffort: p.beforeEffort } : {}),
    ...(p.afterEffort !== undefined ? { afterEffort: p.afterEffort } : {}),
    ...(p.beforeTags !== undefined ? { beforeTags: p.beforeTags } : {}),
    ...(p.afterTags !== undefined ? { afterTags: p.afterTags } : {}),
  }))

  if (dryRun || planned.length === 0) {
    return { ok: true, dryRun, updated, skipped }
  }

  // 正式写盘：校验 manifest 一致性 → 全量备份 → 逐节点写 md/json → 统一写 _index.json & manifest → 校验 + 失败全量回滚
  const manifestFile = input.manifestFile
  const indexPath = absOf(nodesDir, '_index.json')
  const indexTextBefore = readTextOrThrow(indexPath, '_index.json')
  const manifestTextBefore = readTextOrThrow(manifestFile, '节点库清单')

  let manifestBefore: unknown
  try {
    manifestBefore = JSON.parse(manifestTextBefore)
  } catch (e) {
    throw new LibraryEditError(400, 'nodes.manifest.json 不是合法 JSON：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  if (!isRecord(manifestBefore) || manifestBefore.schema !== MANIFEST_SCHEMA || !isRecord(manifestBefore.nodes)) {
    throw new LibraryEditError(400, 'nodes.manifest.json 形状不对')
  }

  const beforeIssueTexts = new Set(lib.issues.map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).map(issueText))

  const mNodesBefore = manifestBefore.nodes as Record<string, unknown>
  const diskByKey = new Map(lib.defs.map((d) => [d.key, d]))
  const diskKeys = [...diskByKey.keys()].sort()
  const beforeLines: string[] = []
  const diskJsonSha = new Map<string, string>()
  const diskVersion = new Map<string, string>()
  for (const k of diskKeys) {
    const d = diskByKey.get(k) as NodeDef
    const jSha = sha1Of(readFileSync(absOf(nodesDir, keyToRelPath(k))))
    diskJsonSha.set(k, jSha)
    diskVersion.set(k, d.version)
    beforeLines.push(k + '\t' + d.version + '\t' + jSha)
  }
  const sha1Before = sha1Of(Buffer.from(beforeLines.join('\n') + '\n', 'utf8'))

  // 写前一致性校验（只对本次受影响节点校验）
  for (const p of planned) {
    const entry = mNodesBefore[p.key]
    if (!isRecord(entry)) {
      throw new LibraryEditError(409, 'nodes.manifest.json 里缺少节点 ' + p.key + '，请先同步清单后再批量修改')
    }
    const curDiskSha = diskJsonSha.get(p.key) ?? ''
    if (String(entry.jsonSha1 ?? '') !== curDiskSha || String(entry.version ?? '') !== p.def.version) {
      throw new LibraryEditError(409, '节点 ' + p.key + ' 的清单指纹与磁盘不一致，拒绝批量修改')
    }
  }

  const plannedByKey = new Map(planned.map((p) => [p.key, p]))
  const nextIndexNodes: Record<string, unknown> = { ...lib.index.nodes }
  for (const p of planned) {
    const oldEnt = (lib.index.nodes[p.key] ?? {}) as unknown as Record<string, unknown>
    nextIndexNodes[p.key] = {
      ...oldEnt,
      version: p.nextDef.version,
      title: p.nextDef.title,
      kind: p.nextDef.kind,
      card: p.nextDef.card ?? '',
      mode: p.nextDef.mode ?? null,
      md: p.nextDef.content !== undefined ? p.nextDef.content.file : '',
      sha1: p.nextDef.content !== undefined ? p.nextDef.content.sha1 : '',
      bytes: p.nextDef.content !== undefined ? p.nextDef.content.bytes : 0,
    }
  }
  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecordKeys(nextIndexNodes),
    bindings: lib.index.bindings,
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  const nextManifest = JSON.parse(manifestTextBefore) as Record<string, unknown>
  const nextMNodes = nextManifest.nodes as Record<string, Record<string, unknown>>
  for (const p of planned) {
    const ent = nextMNodes[p.key]
    ent.version = p.nextDef.version
    ent.title = p.nextDef.title
    ent.kind = p.nextDef.kind
    ent.card = p.nextDef.card ?? ''
    ent.mode = p.nextDef.mode ?? null
    ent.jsonSha1 = p.jsonSha1
    ent.mdSha1 = p.nextDef.content !== undefined ? p.nextDef.content.sha1 : ''
  }
  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => {
    const p = plannedByKey.get(k)
    return k + '\t'
      + (p != null ? p.nextDef.version : String(diskVersion.get(k) ?? '')) + '\t'
      + (p != null ? p.jsonSha1 : String(diskJsonSha.get(k) ?? ''))
  })
  const sha1AfterExpected = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))
  nextManifest.librarySha1 = sha1AfterExpected

  const nextCounts = {
    defs: lib.defs.length,
    md: lib.defs.filter((d) => {
      const p = plannedByKey.get(d.key)
      return p != null ? p.nextDef.content !== undefined : d.content !== undefined
    }).length,
  }
  if (isRecord(nextManifest.counts)) {
    nextManifest.counts = nextCounts
    if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
      nextManifest.library.counts = { ...nextCounts }
    }
  } else if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
    nextManifest.library.counts = nextCounts
  }
  const manifestTextAfter = JSON.stringify(nextManifest, null, 2) + '\n'

  const snapshots: Snapshot[] = []
  const writes: Array<{ file: string; data: string }> = []
  for (const p of planned) {
    if (p.mdAfter !== null) {
      snapshots.push({ file: p.mdAbs, before: p.mdBeforeBuf })
      writes.push({ file: p.mdAbs, data: p.mdAfter })
    }
    snapshots.push({ file: p.jsonAbs, before: p.jsonBeforeBuf })
    writes.push({ file: p.jsonAbs, data: p.jsonText })
  }
  snapshots.push({ file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') })
  snapshots.push({ file: manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') })
  writes.push({ file: indexPath, data: indexTextAfter })
  writes.push({ file: manifestFile, data: manifestTextAfter })

  try {
    for (const w of writes) {
      mkdirSync(dirname(w.file), { recursive: true })
      const tmp = w.file + '.tmp.' + String(process.pid) + '.' + String(Date.now())
      try {
        writeFileSyncRetry(tmp, w.data, 'utf8')
        renameSyncRetry(tmp, w.file)
      } catch (writeErr) {
        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
        throw writeErr
      }
    }
    if (opts._afterWriteHook != null) opts._afterWriteHook()
    const after = await loadNodeLibrary(nodesDir)
    if (after.index === null) throw new LibraryEditError(500, '批量写盘后 _index.json 读不回来')
    const newLibIssues = after.issues.map(issueText).filter((t) => !beforeIssueTexts.has(t))
    if (newLibIssues.length > 0) {
      throw new LibraryEditError(500, '批量写盘后节点库校验新增问题：' + newLibIssues.slice(0, 3).join('；'))
    }
    const newIdxIssues = checkNodeIndex(after.index, after.defs).map(issueText).filter((t) => !beforeIndexTexts.has(t))
    if (newIdxIssues.length > 0) {
      throw new LibraryEditError(500, '批量写盘后索引校验新增问题：' + newIdxIssues.slice(0, 3).join('；'))
    }
    return { ok: true, dryRun: false, updated, skipped, library: { sha1Before, sha1After: sha1AfterExpected } }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '批量写盘失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已全量回滚恢复原状' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}

export interface LibraryTagManageInput {
  manifestFile: string
  action: 'rename' | 'delete'
  tag: string
  newTag?: string
}

export interface LibraryTagManageResult {
  ok: true
  action: 'rename' | 'delete'
  tag: string
  newTag?: string
  affectedKeys: string[]
  affectedCount: number
  allTags: Array<{ name: string; count: number }>
  library?: { sha1Before: string; sha1After: string }
}

/**
 * 全库自定义标签治理（事务原子落盘 + 失败回滚）：
 *  - `rename`：重命名标签，或合并到已有标签（目标节点已含新标签时自动去重）；
 *  - `delete`：仅从引用该标签的节点移除该标签，绝不删除任何节点。
 */
export async function manageLibraryTags(
  nodesDir: string,
  input: LibraryTagManageInput,
): Promise<LibraryTagManageResult> {
  const action = input.action
  if (action !== 'rename' && action !== 'delete') {
    throw new LibraryEditError(400, '不支持的标签操作（仅支持 rename / delete）')
  }
  const tag = typeof input.tag === 'string' ? input.tag.trim() : ''
  if (tag === '') throw new LibraryEditError(400, '目标标签名不能为空')

  let newTag = ''
  if (action === 'rename') {
    const parsed = parseTagsInput([input.newTag], '新标签名') ?? []
    if (parsed.length !== 1) throw new LibraryEditError(400, '新标签名不能为空')
    newTag = parsed[0]
    if (newTag === tag) throw new LibraryEditError(400, '新标签名与原标签名相同，无需修改')
  }

  const lib = await loadNodeLibrary(nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能管理标签')

  interface PlannedTagWrite {
    key: string
    def: NodeDef
    nextDef: NodeDef
    jsonAbs: string
    jsonBeforeBuf: Buffer | null
    jsonText: string
    jsonSha1: string
  }

  const planned: PlannedTagWrite[] = []
  for (const def of lib.defs) {
    const curTags = Array.isArray(def.tags) ? def.tags : []
    if (!curTags.includes(tag)) continue
    let nextTags: string[]
    if (action === 'delete') {
      nextTags = curTags.filter((t) => t !== tag)
    } else {
      const seen = new Set<string>()
      nextTags = []
      for (const t of curTags) {
        const mapped = t === tag ? newTag : t
        if (!seen.has(mapped)) {
          seen.add(mapped)
          nextTags.push(mapped)
        }
      }
    }
    const nextVersion = bumpPatch(def.version)
    const nextDef: NodeDef = {
      ...def,
      version: nextVersion,
      ...(nextTags.length > 0 ? { tags: nextTags } : {}),
    }
    if (nextTags.length === 0) delete nextDef.tags
    const jsonAbs = absOf(nodesDir, keyToRelPath(def.key))
    const jsonBeforeBuf = readBufOrNull(jsonAbs)
    const jsonText = renderNodeDefJson(nextDef)
    const jsonSha1 = sha1Of(Buffer.from(jsonText, 'utf8'))
    planned.push({ key: def.key, def, nextDef, jsonAbs, jsonBeforeBuf, jsonText, jsonSha1 })
  }

  if (planned.length === 0) {
    return {
      ok: true,
      action,
      tag,
      ...(action === 'rename' ? { newTag } : {}),
      affectedKeys: [],
      affectedCount: 0,
      allTags: aggregateLibraryTags(lib.defs),
    }
  }

  const manifestFile = input.manifestFile
  const indexPath = absOf(nodesDir, '_index.json')
  const indexTextBefore = readTextOrThrow(indexPath, '_index.json')
  const manifestTextBefore = readTextOrThrow(manifestFile, '节点库清单')

  let manifestBefore: unknown
  try {
    manifestBefore = JSON.parse(manifestTextBefore)
  } catch (e) {
    throw new LibraryEditError(400, 'nodes.manifest.json 不是合法 JSON：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  if (!isRecord(manifestBefore) || manifestBefore.schema !== MANIFEST_SCHEMA || !isRecord(manifestBefore.nodes)) {
    throw new LibraryEditError(400, 'nodes.manifest.json 形状不对')
  }

  const beforeIssueTexts = new Set(lib.issues.map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).map(issueText))
  const mNodesBefore = manifestBefore.nodes as Record<string, unknown>
  const diskByKey = new Map(lib.defs.map((d) => [d.key, d]))
  const diskKeys = [...diskByKey.keys()].sort()
  const beforeLines: string[] = []
  const diskJsonSha = new Map<string, string>()
  const diskVersion = new Map<string, string>()
  for (const k of diskKeys) {
    const d = diskByKey.get(k) as NodeDef
    const jSha = sha1Of(readFileSync(absOf(nodesDir, keyToRelPath(k))))
    diskJsonSha.set(k, jSha)
    diskVersion.set(k, d.version)
    beforeLines.push(k + '\t' + d.version + '\t' + jSha)
  }
  const sha1Before = sha1Of(Buffer.from(beforeLines.join('\n') + '\n', 'utf8'))

  for (const p of planned) {
    const entry = mNodesBefore[p.key]
    if (!isRecord(entry)) {
      throw new LibraryEditError(409, 'nodes.manifest.json 里缺少节点 ' + p.key + '，请先同步清单后再管理标签')
    }
    const curDiskSha = diskJsonSha.get(p.key) ?? ''
    if (String(entry.jsonSha1 ?? '') !== curDiskSha || String(entry.version ?? '') !== p.def.version) {
      throw new LibraryEditError(409, '节点 ' + p.key + ' 的清单指纹与磁盘不一致，拒绝写入')
    }
  }

  const plannedByKey = new Map(planned.map((p) => [p.key, p]))
  const nextIndexNodes: Record<string, unknown> = { ...lib.index.nodes }
  for (const p of planned) {
    const oldEnt = (lib.index.nodes[p.key] ?? {}) as unknown as Record<string, unknown>
    nextIndexNodes[p.key] = { ...oldEnt, version: p.nextDef.version }
  }
  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecordKeys(nextIndexNodes),
    bindings: lib.index.bindings,
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  const nextManifest = JSON.parse(manifestTextBefore) as Record<string, unknown>
  const nextMNodes = nextManifest.nodes as Record<string, Record<string, unknown>>
  for (const p of planned) {
    const ent = nextMNodes[p.key]
    ent.version = p.nextDef.version
    ent.jsonSha1 = p.jsonSha1
  }
  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => {
    const p = plannedByKey.get(k)
    return k + '\t'
      + (p != null ? p.nextDef.version : String(diskVersion.get(k) ?? '')) + '\t'
      + (p != null ? p.jsonSha1 : String(diskJsonSha.get(k) ?? ''))
  })
  const sha1AfterExpected = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))
  nextManifest.librarySha1 = sha1AfterExpected
  const manifestTextAfter = JSON.stringify(nextManifest, null, 2) + '\n'

  const snapshots: Snapshot[] = []
  const writes: Array<{ file: string; data: string }> = []
  for (const p of planned) {
    snapshots.push({ file: p.jsonAbs, before: p.jsonBeforeBuf })
    writes.push({ file: p.jsonAbs, data: p.jsonText })
  }
  snapshots.push({ file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') })
  snapshots.push({ file: manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') })
  writes.push({ file: indexPath, data: indexTextAfter })
  writes.push({ file: manifestFile, data: manifestTextAfter })

  try {
    for (const w of writes) {
      mkdirSync(dirname(w.file), { recursive: true })
      const tmp = w.file + '.tmp.' + String(process.pid) + '.' + String(Date.now())
      try {
        writeFileSyncRetry(tmp, w.data, 'utf8')
        renameSyncRetry(tmp, w.file)
      } catch (writeErr) {
        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
        throw writeErr
      }
    }
    const after = await loadNodeLibrary(nodesDir)
    if (after.index === null) throw new LibraryEditError(500, '标签写盘后 _index.json 读不回来')
    const newLibIssues = after.issues.map(issueText).filter((t) => !beforeIssueTexts.has(t))
    if (newLibIssues.length > 0) {
      throw new LibraryEditError(500, '标签写盘后节点库校验新增问题：' + newLibIssues.slice(0, 3).join('；'))
    }
    const newIdxIssues = checkNodeIndex(after.index, after.defs).map(issueText).filter((t) => !beforeIndexTexts.has(t))
    if (newIdxIssues.length > 0) {
      throw new LibraryEditError(500, '标签写盘后索引校验新增问题：' + newIdxIssues.slice(0, 3).join('；'))
    }
    return {
      ok: true,
      action,
      tag,
      ...(action === 'rename' ? { newTag } : {}),
      affectedKeys: planned.map((p) => p.key),
      affectedCount: planned.length,
      allTags: aggregateLibraryTags(after.defs),
      library: { sha1Before, sha1After: sha1AfterExpected },
    }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '标签写盘失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已全量回滚恢复原状' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}
