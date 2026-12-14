/**
 * 「本节总 MD」（brief）的**唯一真源**（v0.23.0 B1b1）。
 *
 * 为什么单独一个文件（设计 `00-设计.md` §4.1）：
 *  `/unit/brief`（面板「节点配置」页）与派工（driver）必须吃**同一份字节**，
 *  否则"面板看到的"和"agent 拿到的"会各写一套口径，迟早漂移（R2-P1-10 的正解）。
 *  所以把原先内联在 `routes.ts` 里的组装逐行搬进来，`/unit/brief` 只留调用。
 *
 * 本模块**服务端专用**（可 import `node:fs`），但只读：
 *  - `openLibrary(scenario)`：场景 → 节点库视图（`<nodesDir>/_index.json`），null = 没场景/没配 nodesDir；
 *  - `libraryTemplateOf(lib, id)`：库视图 + 节点 id → `key/template/templateError`；
 *  - `templatePromptOf(template)`：模板态正文（**只认节点库 md**；库渲染不出就返回空串，
 *    由调用方把原因说出来 —— 2026-11-23 起不再回落节卡）；
 *  - `briefOf({ project, board, unit, scenario, lib })`：拼 `UnitBriefView`。
 *
 * 三条硬约束：
 *  1. **不抛**：库坏了 / 模板不在 / 指令文件读不了，都降级出文，绝不让 `/unit/brief` 变 500
 *     （图节点、q20、库没同步到本机都是常态）；
 *  2. **响应逐字节不变**：`briefOf` 返回的键序与搬走前 `routes.ts` 的 `body` 完全一致
 *     （含 `templateError` 只在真读不到时追加在最后）；
 *  3. **缓存只在模块级**：`_index.json` / `<key>.md` 都按 mtimeMs + size 失效（库一改下一次就生效），
 *     不在这里开定时器、不写盘。
 *
 * 2026-11-23（老板：「跟节卡有关的都去掉，不要再兜底」）：
 * 提示词**只有一个来源** —— 节点库 `<key>.md`（或项目覆盖 `_源/内容源/指令/<id>.md`）。
 * 库里没有这个节点 / md 为空时，`prompt` 就是空串，原因放 `templateError`；
 * 不再拿 `library/cards/*.md`（节卡）当替代内容。缺了就缺了，界面与派工都要报出来。
 *
 * 依赖方向（防成环）：归属 `schedule` 层；只读节点库视图下沉至 `node/libview.ts` 并在此原样重导出，
 * 避免 `project` 层反向依赖 `schedule`；对 `scenario.ts` 仅保留 `import type`。
 * **不 import `create.ts`**（`buildBoard` 会 import 框架/锁，brief 不该被建板链路拖进来）。
 * `packet.ts` 只取上游工具（`upstreamsOf`），它不反向 import 本模块。
 */
import { existsSync } from 'node:fs'

import type { UnitBriefView } from './api.js'
import { buildNodeBrief, type BriefRef } from './brief.js'
import { infoListAbs } from './form.js'
import { handlerOf } from './gatelogic.js'
import { instructionPath, readInstructionText } from './instruction.js'
import {
  fallbackGlobalNodesDir,
  libraryTemplateOf,
  missingScenarioMessage,
  NO_NODES_DIR,
  openLibrary,
  openLibraryWithFallback,
  readNodeIndexBindings,
  templatePromptOf,
  type LibraryView,
  type NodeLibraryTemplate,
} from './libview.js'
import { resolveMaterials } from './materials.js'
import { upstreamsOf } from './packet.js'
import type { Scenario } from './scenario.js'
import type { Board, Unit } from './schema.js'
import { renderPrompt } from './template.js'

export {
  fallbackGlobalNodesDir,
  libraryTemplateOf,
  missingScenarioMessage,
  NO_NODES_DIR,
  openLibrary,
  openLibraryWithFallback,
  readNodeIndexBindings,
  templatePromptOf,
  type LibraryView,
  type NodeLibraryTemplate,
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/* ---------------- 总 MD：与 `/unit/brief` 响应逐字节一致 ---------------- */

export interface BriefInput {
  /** 对话目录绝对路径 */
  project: string
  board: Board
  unit: Unit
  /** 已解析的场景包；null = 没绑场景或解析失败（原因在 scenarioError） */
  scenario: Scenario | null
  /** `openLibrary(scenario)` 的结果；null = 没场景/没配 nodesDir */
  lib: LibraryView | null
  /** 场景包解析失败的原因（有值时优先于"没配 nodesDir"做 templateError） */
  scenarioError?: string
}

/**
 * 拼「本节总 MD」视图（`GET /unit/brief` 的完整响应体）。
 *
 * 调用方负责：取板、找节点、校验 task / id 安全 / 404 / 400 —— 这里只管组装。
 * **不抛**：任何意外都降级成一份可读的 `UnitBriefView`（`templateError` 写明原因）。
 */
export function briefOf(input: BriefInput): UnitBriefView {
  try {
    return buildBrief(input)
  } catch (e) {
    return degradedBrief(input, e)
  }
}

function buildBrief(input: BriefInput): UnitBriefView {
  const { project, board, unit } = input
  const id = unit.id
  const scenarioError = input.scenarioError ?? ''
  const lib: NodeLibraryTemplate = input.lib == null
    ? {
      key: null,
      template: null,
      templateError: scenarioError !== ''
        ? scenarioError
        : (input.scenario == null ? missingScenarioMessage(board.scenario?.name) : NO_NODES_DIR),
    }
    : libraryTemplateOf(input.lib, id)

  // 引用段：上游依赖（packet.upstreamsOf）+ 节点材料（materials.resolveMaterials）+ 项目信息清单
  const refs: BriefRef[] = []
  const ups = upstreamsOf(project, board, unit)
  // upstreamsOf 只回 title/path（按 deps 顺序、按产物去重），这里按同序把 dep id 补回去
  const depCandidates = (unit.deps ?? [])
    .map((depId) => board.nodes.find((n) => n.id === depId))
    .filter((n): n is Unit => n != null && n.type === 'task')
    .map((n) => ({ id: n.id, title: (n.title ?? '').trim() !== '' ? n.title.trim() : n.id }))
  for (const up of ups) {
    const at = depCandidates.findIndex((c) => c.title === up.title)
    const depId = at >= 0 ? depCandidates.splice(at, 1)[0].id : undefined
    refs.push({ kind: 'dep', id: depId, title: up.title, path: up.path, exists: up.exists })
  }
  for (const m of resolveMaterials(project, unit, { board, scenario: input.scenario })) {
    refs.push({ kind: 'material', title: m.name, path: m.abs, exists: m.exists })
  }
  const infoPath = infoListAbs(project)
  if (existsSync(infoPath)) refs.push({ kind: 'info', title: '项目信息清单', path: infoPath, exists: true })

  // 内容层：文件存在且非空 = custom；否则模板渲染（与 /unit/instruction 同一 helper）。
  // 读失败不再把端点打成 500（briefOf 不抛）：按模板态出文，原因放 templateError。
  let custom: string | null = null
  let readError = ''
  try {
    custom = readInstructionText(project, id)
  } catch (e) {
    readError = '读指令文件失败：' + errText(e)
  }
  const customSource: 'custom' | 'template' = custom != null && custom.trim() !== '' ? 'custom' : 'template'
  const promptText = lib.template == null ? '' : renderPrompt(lib.template)
  // 2026-11-23：没有库模板也没有项目覆盖 → 就是空（不再回落节卡）；原因交给下面的 templateError
  const effective = customSource === 'custom' ? (custom ?? '') : promptText

  const built = buildNodeBrief({
    title: unit.title,
    handler: handlerOf(unit),
    template: lib.template,
    refs,
    contentText: custom,
    contentSource: customSource,
    acceptance: Array.isArray(unit.acceptance) ? unit.acceptance : [],
  })

  // 键序 = `/unit/brief` 的历史响应键序（逐字节不变）；templateError 只在真读不到时追加在最后
  const body: UnitBriefView = {
    ok: true,
    id,
    title: unit.title,
    handler: handlerOf(unit),
    key: lib.key,
    template: lib.template,
    references: refs,
    content: {
      source: customSource,
      path: instructionPath(project, id),
      bytes: Buffer.byteLength(effective, 'utf8'),
      text: effective,
    },
    brief: built.brief,
    prompt: built.prompt,
    promptSource: built.promptSource,
  }
  if (lib.templateError !== '') body.templateError = lib.templateError
  else if (lib.template != null && promptText.trim() === '') body.templateError = '节点模板没有可渲染的提示词内容：' + (lib.key ?? '')
  else if (readError !== '') body.templateError = readError
  return body
}

/** 兜底视图：组装中途出了意料外的错也要回一份能看的东西（`briefOf` 不抛的最后一道） */
function degradedBrief(input: BriefInput, e: unknown): UnitBriefView {
  const unit = input.unit
  const reason = '总 MD 生成失败：' + errText(e)
  let handler: UnitBriefView['handler'] = 'manual'
  try { handler = handlerOf(unit) } catch { /* 形态都判不出来就按人审 */ }
  let path = ''
  try { path = instructionPath(input.project, unit.id) } catch { path = '' }
  return {
    ok: true,
    id: unit.id,
    title: typeof unit.title === 'string' ? unit.title : unit.id,
    handler,
    key: null,
    template: null,
    templateError: reason,
    references: [],
    content: { source: 'template', path, bytes: 0, text: '' },
    brief: '# ' + (typeof unit.title === 'string' ? unit.title : unit.id) + '\n\n（' + reason + '）',
    prompt: '',
    promptSource: 'template',
  }
}
