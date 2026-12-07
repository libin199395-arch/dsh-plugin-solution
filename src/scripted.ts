/**
 * 脚本段执行器：`mode === 'fixed'` 且 `cmd` 非空的节点，由服务端直接产出，**不派子代理**。
 *
 * 判别与两种 cmd 形态（与片段库共用契约，另一头按这个写片段）：
 *  - `snippet:<id>` → 读片段索引 → 渲染变量 → 写进该单元自己的 output；
 *  - 其它字符串 → 当命令执行（deps.spawn，cwd = 对话目录），命令自己写 output。
 *
 * 边界（别越过）：
 *  1. 本模块只负责"产出 + 报告"，**不改板子**：状态回写、证据、事件都在 driver 里做，
 *     这样脚本段与派工组走同一个结算出口，不会出现两套状态机；
 *  2. 一切异常一律 fail-closed：片段目录没配、索引缺失/坏、变量无来源、命令非 0 退出、
 *     产物没写出 —— 全部返回 ok:false，由 driver 判 blocked，**绝不回落成 done**；
 *  3. 命令形态不自己判产物大小：写没写、够不够长交给 driver 的 judge（与派工同一套判据）。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { writeFileAtomic, writeFileSyncRetry } from './fsretry.js'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { outputAbs as safeOutputAbs } from './artifact.js'

import type { SpawnFn } from './spawn.js'
import type { Board, Unit } from './schema.js'
import type { Scenario } from './scenario.js'
import { runBoqSplitInProcess } from './boqsplit.js'
import {
  SnippetError,
  buildScriptVars,
  loadSnippetIndex,
  projectTemplatePath,
  readProjectTemplateText,
  renderSnippet,
  renderVars,
  resolveSnippetDir,
  varsHash,
  type SnippetIndex,
} from './snippet.js'

/** cmd 前缀：`snippet:<id>` = 片段渲染（与片段库同一约定） */
export const SNIPPET_CMD_PREFIX = 'snippet:'
/** 受控内置技能命令：`skill:boq-split` = 从投资概算表 .xlsx 直出分项投资概算 */
export const BOQ_SPLIT_CMD = 'skill:boq-split'
/** 命令形态的超时：脚本段要快，慢到 2 分钟还没写完基本是卡死 */
export const SCRIPTED_TIMEOUT_MS = 120_000
/** stderr 进理由的字数上限（与 check.ts 同口径） */
const STDERR_PREVIEW = 200

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** 异常 → 理由列表：SnippetError 自带多条，其余按单条处理。 */
function reasonsOf(e: unknown): string[] {
  if (e instanceof SnippetError) return e.reasons
  return [errText(e)]
}

export interface ScriptedInput {
  /** 对话目录（= 项目根，命令的 cwd） */
  project: string
  /** 派工前的板子快照（片段变量里的板子上下文从这里取） */
  board: Board
  unit: Unit
  scenario: Scenario | null
  /** 卡目录（相对场景目录解析）：片段目录缺省时从它逐级上找「模板片段」 */
  cardDir?: string
  /** 插件级片段目录（场景 units.snippetDir 优先） */
  snippetDir?: string
  /** 起子进程：走宿主 subprocess 服务（与 check / assemble 同一套签名） */
  spawn?: SpawnFn
  /** 私有数据根（优先查找 `<dataRoot>/skills/<name>/...`） */
  dataRoot?: string
  /** 技能根目录（兼容旧参数，测试可注入覆盖） */
  skillsRoot?: string
  /** 显式技能根目录优先级列表（依次查找） */
  skillsRoots?: string[]
  /** 默认拒绝任意 shell 命令（仅允许 snippet:<id> 与受控内置命令 skill:boq-split）；仅受控测试或显式开启时允许 */
  allowShellCommand?: boolean
  timeoutMs?: number
  log?: (msg: string, data?: Record<string, unknown>) => void
}

/** 一次脚本段执行的结果：ok=true 只代表"写出来了"，够不够格由 driver 的 judge 判。 */
export interface ScriptedOutcome {
  ok: boolean
  kind: 'snippet' | 'command'
  reasons: string[]
  /** 写盘后的字节数（没写成为 0） */
  bytes: number
  /** 产物绝对路径（没写成也给出，便于排障） */
  outputAbs: string
  /** 命令形态的退出码 */
  code?: number
  /** 模板来源：'project-override' | 'snippet:<id>' | 'inline' */
  templateSource?: string
  /** 片段形态的证据：片段 id / 文件 / 字节数 / 变量取值哈希 / 用到的键 / 模板来源 */
  snippet?: { id: string; file: string; bytes: number; varsHash: string; varsUsed: string[]; source?: string }
}

/** 失败结果：所有 fail-closed 分支都从这里出，避免到处手抄同一坨空值。 */
function failed(kind: 'snippet' | 'command', reasons: string[], outputAbs: string, code?: number): ScriptedOutcome {
  const r: ScriptedOutcome = { ok: false, kind, reasons: reasons.length > 0 ? reasons : ['脚本段执行失败'], bytes: 0, outputAbs }
  if (code !== undefined) r.code = code
  return r
}

/** 单元的产物绝对路径；没有 output 或**越界**返回空串（脚本段没有落盘位置，一律判失败）。 */
export function scriptedOutputAbs(project: string, unit: Unit): string {
  // T-09 / F-02：与 artifact.outputAbs 共用规范化路径与越界判据 —— 脚本段也是写口，不许写到对话目录外面或根目录本身
  return safeOutputAbs(project, unit.output)
}

/** 用给定模板文本渲染变量并写盘（项目覆盖 / 内联模板共用）。 */
function renderTemplateAndWrite(
  input: ScriptedInput,
  tpl: string,
  meta: { id: string; file: string; source: string },
  outputAbs: string,
): ScriptedOutcome {
  const vars = buildScriptVars({ project: input.project, board: input.board, unit: input.unit, scenario: input.scenario })
  let rendered: { text: string; used: string[]; hash: string }
  try {
    const r = renderVars(tpl, vars)
    rendered = { text: r.text, used: r.used, hash: varsHash(vars, r.used) }
  } catch (e) {
    return failed('snippet', reasonsOf(e), outputAbs)
  }

  try {
    mkdirSync(dirname(outputAbs), { recursive: true })
    writeFileSyncRetry(outputAbs, rendered.text, 'utf8')
  } catch (e) {
    return failed('snippet', ['产物写入失败：' + outputAbs + '：' + errText(e)], outputAbs)
  }

  const bytes = statSync(outputAbs).size
  const out: ScriptedOutcome = {
    ok: true,
    kind: 'snippet',
    reasons: [],
    bytes,
    outputAbs,
    templateSource: meta.source,
    snippet: { id: meta.id, file: meta.file, bytes, varsHash: rendered.hash, varsUsed: rendered.used, source: meta.source },
  }
  input.log?.('scripted snippet', { id: meta.id, source: meta.source, bytes, vars: rendered.used.length })
  return out
}

/**
 * 执行一个脚本段（固定模板直出或命令形态）。
 * 当 `unit.mode === 'fixed'` 时，渲染优先级：
 *   项目级模板覆盖文件（存在且非空） ＞ `cmd: 'snippet:<id>'` 对应片段文件 ＞ 内联 `unit.config`（非空时兜底）。
 * 本函数不抛异常：一切问题都落成 `ok:false` + reasons。
 */
export async function runScriptedUnit(input: ScriptedInput): Promise<ScriptedOutcome> {
  const cmd = (input.unit.cmd ?? '').trim()
  const isFixed = input.unit.mode === 'fixed'
  const isSnippetCmd = cmd.startsWith(SNIPPET_CMD_PREFIX)
  const isBoqSplitCmd = cmd === BOQ_SPLIT_CMD
  const outputAbs = scriptedOutputAbs(input.project, input.unit)

  // 0) 受控内置技能命令：skill:boq-split（默认安全模式下白名单放行，不走文本模板覆盖）
  if (isBoqSplitCmd) {
    if (outputAbs === '') return failed('command', ['脚本段没有产物路径（output），无法判定'], '')
    return runBoqSplit(input, outputAbs)
  }

  // 1) 项目级固定模板覆盖文件（存在且非空）：最高优先级
  let overrideText: string | null = null
  if (isFixed) {
    try {
      overrideText = readProjectTemplateText(input.project, input.unit.id)
    } catch (e) {
      return failed('snippet', ['读取项目模板覆盖文件失败：' + errText(e)], outputAbs)
    }
  }
  const hasOverride = overrideText != null && overrideText.trim() !== ''
  const inlineText = isFixed ? (input.unit.config ?? '') : ''
  const hasInline = inlineText.trim() !== ''

  const kind: 'snippet' | 'command' = (hasOverride || isSnippetCmd || (cmd === '' && hasInline)) ? 'snippet' : 'command'
  if (outputAbs === '') return failed(kind, ['脚本段没有产物路径（output），无法判定'], '')

  if (hasOverride) {
    const snippetId = isSnippetCmd ? cmd.slice(SNIPPET_CMD_PREFIX.length).trim() : ''
    const file = projectTemplatePath(input.project, input.unit.id)
    return renderTemplateAndWrite(
      input,
      overrideText as string,
      { id: snippetId || input.unit.id, file, source: 'project-override' },
      outputAbs,
    )
  }

  // 2) cmd: 'snippet:<id>' 对应片段文件（未找到片段且有非空 unit.config 时回退内联兜底）
  if (isSnippetCmd) {
    return runSnippet(input, cmd.slice(SNIPPET_CMD_PREFIX.length).trim(), outputAbs, hasInline ? inlineText : null)
  }

  // 3) mode === 'fixed' 且无 cmd 时，若 unit.config 非空则作为内联固定模板直出
  if (isFixed && cmd === '') {
    if (hasInline) {
      return renderTemplateAndWrite(input, inlineText, { id: input.unit.id, file: '(inline)', source: 'inline' }, outputAbs)
    }
    return failed('snippet', ['固定模板节点未配置模板内容（无项目覆盖、无 snippet 片段、无内联模板）'], outputAbs)
  }

  return runCommand(input, cmd, outputAbs)
}

/** 片段形态：定位目录 → 加载索引 → 渲染 → 写 output。 */
function runSnippet(input: ScriptedInput, id: string, outputAbs: string, inlineFallback: string | null): ScriptedOutcome {
  if (id === '') return failed('snippet', ['cmd 写的是 snippet: 但没给片段 id'], outputAbs)

  const loc = resolveSnippetDir({ scenario: input.scenario, cardDir: input.cardDir ?? '', configured: input.snippetDir })
  if (loc.dir === '') {
    if (inlineFallback != null) {
      return renderTemplateAndWrite(input, inlineFallback, { id, file: '(inline)', source: 'inline' }, outputAbs)
    }
    return failed('snippet', ['片段目录未找到：场景 units.snippetDir / 插件 snippetDir / 技能目录下的「模板片段」都没有配置'], outputAbs)
  }

  let index: SnippetIndex
  try {
    index = loadSnippetIndex(loc.dir)
  } catch (e) {
    if (inlineFallback != null) {
      return renderTemplateAndWrite(input, inlineFallback, { id, file: '(inline)', source: 'inline' }, outputAbs)
    }
    return failed('snippet', reasonsOf(e), outputAbs)
  }
  const entry = index.byId.get(id)
  if (entry == null) {
    if (inlineFallback != null) {
      return renderTemplateAndWrite(input, inlineFallback, { id, file: '(inline)', source: 'inline' }, outputAbs)
    }
    return failed('snippet', ['片段索引里没有 id「' + id + '」（索引：' + index.file + '）'], outputAbs)
  }

  let rendered: { text: string; used: string[]; hash: string }
  try {
    rendered = renderSnippet(entry, buildScriptVars({ project: input.project, board: input.board, unit: input.unit, scenario: input.scenario }))
  } catch (e) {
    return failed('snippet', reasonsOf(e), outputAbs)
  }

  try {
    mkdirSync(dirname(outputAbs), { recursive: true })
    writeFileSyncRetry(outputAbs, rendered.text, 'utf8')
  } catch (e) {
    return failed('snippet', ['产物写入失败：' + outputAbs + '：' + errText(e)], outputAbs)
  }

  const bytes = statSync(outputAbs).size
  const source = SNIPPET_CMD_PREFIX + entry.id
  const out: ScriptedOutcome = {
    ok: true,
    kind: 'snippet',
    reasons: [],
    bytes,
    outputAbs,
    templateSource: source,
    snippet: { id: entry.id, file: entry.file, bytes, varsHash: rendered.hash, varsUsed: rendered.used, source },
  }
  input.log?.('scripted snippet', { id: entry.id, source, bytes, vars: rendered.used.length })
  return out
}

/** 判断路径是否为可读的真实 .xlsx 文件（排除 Office 临时锁文件 ~$*） */
function isRealXlsxFile(abs: string): boolean {
  if (abs === '' || !/\.xlsx$/i.test(abs)) return false
  if (basename(abs).startsWith('~$')) return false
  try {
    return existsSync(abs) && statSync(abs).isFile()
  } catch {
    return false
  }
}

/** 从候选 .xlsx 列表中按优先级挑选：名称含「概算」优先，其次保持原序。 */
function pickBestXlsx(candidates: string[]): string {
  const deduped: string[] = []
  const seen = new Set<string>()
  for (const p of candidates) {
    if (!isRealXlsxFile(p)) continue
    const key = process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p)
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(resolve(p))
  }
  if (deduped.length === 0) return ''
  const preferred = deduped.find((p) => basename(p).includes('概算'))
  return preferred ?? deduped[0] ?? ''
}

/** 扫描指定目录下的 .xlsx 文件（仅一层，排除素材库回收站）。 */
function scanDirXlsx(dir: string, skipDirs: ReadonlySet<string> = new Set()): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))) {
      if (ent.isFile() && /\.xlsx$/i.test(ent.name) && !ent.name.startsWith('~$')) {
        out.push(join(dir, ent.name))
      } else if (ent.isDirectory() && !skipDirs.has(ent.name)) {
        const sub = join(dir, ent.name)
        try {
          for (const subEnt of readdirSync(sub, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))) {
            if (subEnt.isFile() && /\.xlsx$/i.test(subEnt.name) && !subEnt.name.startsWith('~$')) {
              out.push(join(sub, subEnt.name))
            }
          }
        } catch { /* 跳过不可读子目录 */ }
      }
    }
  } catch { /* 跳过不可读目录 */ }
  return out
}

/** 收集某节点的材料路径（显式 inputs + 旧兼容目录 `_源/输入/<id>/`），不跨层依赖 project/materials。 */
function unitMaterialFiles(project: string, unit: Pick<Unit, 'id' | 'inputs'>): string[] {
  const out: string[] = []
  for (const raw of unit.inputs ?? []) {
    const v = String(raw ?? '').replace(/\\/g, '/').trim()
    if (v === '') continue
    out.push(isAbsolute(v) ? v : join(project, v))
  }
  const legacyDir = join(project, '_源', '输入', unit.id)
  if (existsSync(legacyDir)) {
    try {
      for (const name of readdirSync(legacyDir).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))) {
        out.push(join(legacyDir, name))
      }
    } catch { /* 跳过不可读目录 */ }
  }
  return out
}

/**
 * 定位当前项目的投资概算表 .xlsx：
 *  1) 优先查该节点的 deps 产物 / deps 材料 / 本节点材料；
 *  2) 其次查板上其他节点的产物 / 材料，以及项目素材库、`_源/建设内容`、`_源/输入`。
 */
export function locateBoqXlsx(project: string, board: Board, unit: Unit): string {
  const tier1: string[] = []
  const depIds = Array.isArray(unit.deps) ? unit.deps : []
  for (const depId of depIds) {
    const dep = board.nodes.find((n) => n.id === depId)
    if (dep == null) continue
    const outAbs = safeOutputAbs(project, dep.output)
    if (outAbs !== '') tier1.push(outAbs)
    tier1.push(...unitMaterialFiles(project, dep))
  }
  tier1.push(...unitMaterialFiles(project, unit))
  const hit1 = pickBestXlsx(tier1)
  if (hit1 !== '') return hit1

  const tier2: string[] = []
  const depSet = new Set(depIds)
  for (const n of board.nodes) {
    if (n.id === unit.id || depSet.has(n.id)) continue
    const outAbs = safeOutputAbs(project, n.output)
    if (outAbs !== '') tier2.push(outAbs)
    tier2.push(...unitMaterialFiles(project, n))
  }
  tier2.push(...scanDirXlsx(join(project, '素材库'), new Set(['_已删除'])))
  tier2.push(...scanDirXlsx(join(project, '_源', '建设内容')))
  tier2.push(...scanDirXlsx(join(project, '_源', '输入')))
  return pickBestXlsx(tier2)
}

/**
 * 解析技能查找根目录列表：`<dataRoot>/skills` 优先，其次显式 `skillsRoots` / `skillsRoot`，最后宿主 `$DSH_HOME/skills` 兜底。
 */
export function resolveSkillRoots(opts: {
  dataRoot?: string
  skillsRoot?: string
  skillsRoots?: string[]
} = {}): string[] {
  const raw: string[] = []
  if (opts.dataRoot != null && opts.dataRoot.trim() !== '') {
    raw.push(join(opts.dataRoot.trim(), 'skills'))
  }
  if (Array.isArray(opts.skillsRoots)) {
    for (const r of opts.skillsRoots) {
      if (typeof r === 'string' && r.trim() !== '') raw.push(r.trim())
    }
  }
  if (opts.skillsRoot != null && opts.skillsRoot.trim() !== '') {
    raw.push(opts.skillsRoot.trim())
  }
  raw.push(join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'skills'))

  const out: string[] = []
  const seen = new Set<string>()
  for (const r of raw) {
    const abs = resolve(r)
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs
    if (seen.has(key)) continue
    seen.add(key)
    out.push(abs)
  }
  return out
}

/** 按优先级查找技能内部文件（命中首个存在的文件；均不存在时返回首选路径便于排障）。 */
export function resolveSkillFile(
  skillName: string,
  relParts: string[],
  opts: { dataRoot?: string; skillsRoot?: string; skillsRoots?: string[] } = {},
): string {
  const roots = resolveSkillRoots(opts)
  for (const root of roots) {
    const candidate = join(root, skillName, ...relParts)
    if (existsSync(candidate)) return candidate
  }
  return join(roots[0] ?? join(homedir(), '.dsh', 'skills'), skillName, ...relParts)
}

/** 判断 spawn 结果是否属于「宿主/移动端无法起子进程」（需降级到进程内纯 TS 引擎） */
function isBoqSpawnUnavailable(outcome: { code: number; stdout: string; stderr: string }): boolean {
  if (outcome.code === -1 || outcome.code === 126 || outcome.code === 127) return true
  const msg = outcome.stderr + '\n' + outcome.stdout
  return /起进程失败|ENOENT|EACCES|EPERM|spawn\s+node\s+E/i.test(msg)
}

/** 进程内纯 TS 兜底执行 `skill:boq-split`（覆盖鸿蒙手机端无 spawn / 缺 cli.mjs / 沙箱拦起进程场景） */
function runBoqSplitFallback(
  input: ScriptedInput,
  xlsxAbs: string,
  outDir: string,
  outputAbs: string,
  fallbackReason: string,
): ScriptedOutcome {
  let res
  try {
    res = runBoqSplitInProcess(xlsxAbs, outDir, { baseLevel: 2 })
  } catch (e) {
    return failed('command', ['boq-split 进程内兜底执行失败：' + errText(e)], outputAbs)
  }

  let content: string
  try {
    content = readFileSync(res.chapterPath, 'utf8')
  } catch (e) {
    return failed('command', ['读取 boq-split 章节产物失败：' + res.chapterPath + '：' + errText(e)], outputAbs, res.code)
  }
  if (content.trim() === '') {
    return failed('command', ['boq-split 生成的章节产物为空：' + res.chapterPath], outputAbs, res.code)
  }

  try {
    mkdirSync(dirname(outputAbs), { recursive: true })
    writeFileAtomic(outputAbs, content, 'utf8')
  } catch (e) {
    return failed('command', ['产物写入失败：' + outputAbs + '：' + errText(e)], outputAbs, res.code)
  }

  const bytes = statSync(outputAbs).size
  const hints = res.code === 1
    ? ['分项表与总表存在对账差异，请人工核查：《分项投资概算-差异清单.md》（' + res.diffPath + '）']
    : []
  input.log?.('scripted skill:boq-split', {
    engine: 'in-process',
    fallbackReason,
    code: res.code,
    xlsx: xlsxAbs,
    outDir,
    bytes,
    ...(res.code === 1 ? { diffMd: res.diffPath } : {}),
  })
  return {
    ok: true,
    kind: 'command',
    reasons: hints,
    bytes,
    outputAbs,
    code: res.code,
    templateSource: BOQ_SPLIT_CMD,
  }
}

/**
 * 受控内置技能命令 `skill:boq-split`：
 *  - PC 优先路径：当 `input.spawn != null` 且 `cli.mjs` 存在时，仍按原逻辑参数数组直调 `node cli.mjs`（零回归）；
 *  - 自动降级路径：无 `spawn`、缺 `cli.mjs`、或 `spawn` 抛错/起进程被拦（如鸿蒙沙箱）时，
 *    自动无缝降级到进程内纯 TS 引擎 `runBoqSplitInProcess`。
 */
async function runBoqSplit(input: ScriptedInput, outputAbs: string): Promise<ScriptedOutcome> {
  const xlsxAbs = locateBoqXlsx(input.project, input.board, input.unit)
  if (xlsxAbs === '') {
    return failed('command', ['未找到投资概算表（.xlsx）：请先在依赖节点或素材库中上传投资概算表 .xlsx 文件'], outputAbs)
  }

  const outDir = join(input.project, '_源', '拆解输出', 'boq')
  const spawn = input.spawn
  if (spawn == null) {
    return runBoqSplitFallback(input, xlsxAbs, outDir, outputAbs, 'no-spawn')
  }

  const cliMjs = resolveSkillFile('boq-split', ['engine', 'cli.mjs'], {
    dataRoot: input.dataRoot,
    skillsRoot: input.skillsRoot,
    skillsRoots: input.skillsRoots,
  })
  if (!existsSync(cliMjs)) {
    return runBoqSplitFallback(input, xlsxAbs, outDir, outputAbs, 'missing-cli')
  }

  const args = [cliMjs, 'split', xlsxAbs, '-o', outDir, '--base-level', '2']
  const timeoutMs = input.timeoutMs ?? SCRIPTED_TIMEOUT_MS

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolveTimeout) => { timer = setTimeout(() => resolveTimeout('timeout'), timeoutMs) })
  const running = Promise.resolve()
    .then(() => spawn('node', args, input.project))
    .then((r) => r, (e) => ({ code: -1, stdout: '', stderr: '起进程失败：' + errText(e) }))

  let outcome: { code: number; stdout: string; stderr: string } | 'timeout'
  try {
    outcome = await Promise.race([running, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }

  if (outcome === 'timeout') {
    return failed('command', ['boq-split 执行超时（' + timeoutMs + 'ms）'], outputAbs)
  }
  if (outcome.code !== 0 && outcome.code !== 1) {
    if (isBoqSpawnUnavailable(outcome)) {
      return runBoqSplitFallback(input, xlsxAbs, outDir, outputAbs, 'spawn-failed:' + String(outcome.code))
    }
    const reasons = ['boq-split 执行失败（退出码 ' + outcome.code + '）']
    const detail = (outcome.stderr.trim() || outcome.stdout.trim()).slice(0, STDERR_PREVIEW)
    if (detail !== '') reasons.push(detail)
    return failed('command', reasons, outputAbs, outcome.code)
  }

  const chapterMd = join(outDir, '分项投资概算-章节.md')
  if (!existsSync(chapterMd)) {
    return failed('command', ['boq-split 未生成章节产物：' + chapterMd], outputAbs, outcome.code)
  }

  let content: string
  try {
    content = readFileSync(chapterMd, 'utf8')
  } catch (e) {
    return failed('command', ['读取 boq-split 章节产物失败：' + chapterMd + '：' + errText(e)], outputAbs, outcome.code)
  }
  if (content.trim() === '') {
    return failed('command', ['boq-split 生成的章节产物为空：' + chapterMd], outputAbs, outcome.code)
  }

  try {
    mkdirSync(dirname(outputAbs), { recursive: true })
    writeFileAtomic(outputAbs, content, 'utf8')
  } catch (e) {
    return failed('command', ['产物写入失败：' + outputAbs + '：' + errText(e)], outputAbs, outcome.code)
  }

  const bytes = statSync(outputAbs).size
  const diffMd = join(outDir, '分项投资概算-差异清单.md')
  const hints = outcome.code === 1
    ? ['分项表与总表存在对账差异，请人工核查：《分项投资概算-差异清单.md》（' + diffMd + '）']
    : []
  input.log?.('scripted skill:boq-split', {
    engine: 'spawn',
    code: outcome.code,
    xlsx: xlsxAbs,
    outDir,
    bytes,
    ...(outcome.code === 1 ? { diffMd } : {}),
  })
  return {
    ok: true,
    kind: 'command',
    reasons: hints,
    bytes,
    outputAbs,
    code: outcome.code,
    templateSource: BOQ_SPLIT_CMD,
  }
}

/** 命令形态：默认禁用任意 shell 命令执行（仅允许 snippet:<id> 与受控内置命令 skill:boq-split）；仅显式开启 allowShellCommand 时放行。 */
async function runCommand(input: ScriptedInput, cmd: string, outputAbs: string): Promise<ScriptedOutcome> {
  if (input.allowShellCommand !== true) {
    return failed('command', ['已禁用任意 shell 命令执行，脚本段 cmd 仅允许 snippet:<id> 或 skill:boq-split：' + cmd], outputAbs)
  }
  const spawn = input.spawn
  if (spawn == null) return failed('command', ['缺少 subprocess 能力（宿主未提供 spawn），无法执行 cmd'], outputAbs)
  if (cmd === '') return failed('command', ['cmd 是空字符串'], outputAbs)

  const timeoutMs = input.timeoutMs ?? SCRIPTED_TIMEOUT_MS
  const shell = process.platform === 'win32'
    ? { command: 'cmd.exe', args: ['/d', '/s', '/c', cmd] }
    : { command: '/bin/sh', args: ['-lc', cmd] }

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs) })
  const running = Promise.resolve()
    .then(() => spawn(shell.command, shell.args, input.project))
    .then((r) => r, (e) => ({ code: -1, stdout: '', stderr: '起进程失败：' + errText(e) }))

  let outcome: { code: number; stdout: string; stderr: string } | 'timeout'
  try {
    outcome = await Promise.race([running, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }

  if (outcome === 'timeout') return failed('command', ['命令超时（' + timeoutMs + 'ms）'], outputAbs)
  if (outcome.code !== 0) {
    const reasons = ['命令退出码 ' + outcome.code]
    const tail = outcome.stderr.trim()
    if (tail !== '') reasons.push(tail.slice(0, STDERR_PREVIEW))
    return failed('command', reasons, outputAbs, outcome.code)
  }

  const bytes = existsSync(outputAbs) ? statSync(outputAbs).size : 0
  input.log?.('scripted command', { code: outcome.code, bytes })
  return { ok: true, kind: 'command', reasons: [], bytes, outputAbs, code: outcome.code }
}
