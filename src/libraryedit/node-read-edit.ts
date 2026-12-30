/**
 * 节点库列表/详情读取、单节点提示词与配置编辑、自定义表单节点创建及写后索引/清单一致性校验（project 层）。
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'
import { deriveRenamedOutputRel } from '../edit.js'
import { renameSyncRetry, writeFileSyncRetry } from '../fsretry.js'
import { NODE_EXTENDED_REASONING_EFFORTS, NODE_INDEX_SCHEMA, checkNodeIndex, keyToRelPath, loadNodeLibrary, loadNodeMd, normalizeNodeTags, parseNodeDef, renderNodeDefJson, type NodeDef, type NodeLibraryIssue, type NodeReasoningEffort } from '../nodes.js'
import { SNIPPET_DIR_NAME, SNIPPET_INDEX_FILE, SNIPPET_MIN_BYTES, extractTemplateVars, loadSnippetIndex } from '../snippet.js'
import {
  SCRIPT_CMD_PREFIX,
  SCRIPT_MAX_BYTES,
  libraryScriptPath,
  readLibraryScriptText,
  scriptIdOfCmd,
  validateUnitScriptSyntax,
} from '../scriptrunner.js'
import { checkReservedFormKeys, isProjectInfoForm, parseModelField, parseUnitForm, type UnitForm } from '../schema.js'

export const NODE_PROMPT_MAX_CHARS = 200_000
/** 标题上限：与项目面板的标题输入一致，不让人把整段提示词塞进标题 */
const TITLE_MAX_CHARS = 200
export const ACCEPTANCE_MAX_ITEMS = 200
const ACCEPTANCE_MAX_CHARS = 2_000

export const MANIFEST_SCHEMA = 'dsh-node-manifest/1'

export const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

export const sha1Of = (buf: Buffer): string => createHash('sha1').update(buf).digest('hex')

export const oneLine = (s: string): string => s.replace(/\r?\n/g, ' ')

/** 可预期的拒绝（400/404/409/500）：adapter 用它决定状态码，别把内部异常原样抛给界面 */
export class LibraryEditError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'LibraryEditError'
    this.status = status
  }
}

/** `_index.json` 里单条节点索引（只声明本文件用到的键；其余键原样保留在清单对象里） */
export interface IndexEntryLike {
  version: string
  title: string
  kind: string
  card: string
  mode: string | null
  md: string
  modeSource: string
  sha1: string
  bytes: number
}

/** 首页节点库列表的一行 */
export interface ScenarioNodeRow {
  key: string
  id: string
  title: string
  /** 节点库自定义标签 */
  tags: string[]
  kind: string
  figure: boolean
  hasForm: boolean
  hasMd: boolean
  /** 形态（列表筛选/展示用；'' = 缺省） */
  mode: string | null
  /** 脚本段 = fixed + 非空 cmd（与 `isScriptedUnit` 同口径），给「脚本」筛选 */
  scripted: boolean
  /** 节点挂载的默认技能名列表 */
  skills: string[]
  /** 固定脚本命令（如 skill:boq-split / snippet:...） */
  cmd: string
  /** 附加图件数量 */
  figuresCount: number
  /** 节点级默认模型供应商（null = 跟随默认） */
  llmProvider: string | null
  /** 节点级默认模型标识（null = 跟随默认） */
  model: string | null
  /** 节点级默认思考深度（null = 跟随默认） */
  reasoningEffort: NodeReasoningEffort | null
  /** 节点派工开头提示词（空串 = 使用默认） */
  action: string
}

/** 单个节点的可编辑子集 + 只读身份证（`GET /library/scenario-node` 的 def） */
export interface ScenarioNodeDetail {
  key: string
  id: string
  title: string
  /** 节点库自定义标签 */
  tags: string[]
  kind: string
  mode: string | null
  card: string
  output: string
  figures: string[]
  cmd: string
  figure: boolean
  form: unknown
  acceptance: string[]
  skills: string[]
  llmProvider: string | null
  model: string | null
  reasoningEffort: NodeReasoningEffort | null
  action: string
  version: string
  hasForm: boolean
  hasMd: boolean
}

export interface ScenarioNodeEditInput {
  /** 库根目录（绝对路径；由 adapter 按场景 `units.nodesDir` 解析） */
  nodesDir: string
  /** 场景目录下的 `nodes.manifest.json`（绝对路径） */
  manifestFile: string
  /** 模板片段库目录（绝对路径，可选；缺省从 nodesDir 同级「模板片段」推断） */
  snippetDir?: string
  key: string
  /** 未提供 = 不改 */
  title?: unknown
  /** 未提供 = 不改；字符串数组，空数组 = 清空（删除 def.tags） */
  tags?: unknown
  /** 未提供 = 不改；字符串按原样处理，只统一换行与末尾单个换行 */
  prompt?: unknown
  /** 未提供 = 不改；字符串按行拆，数组直接收 */
  acceptance?: unknown
  /** 未提供 = 不改；主产物相对路径（系统主信息表禁止修改） */
  output?: unknown
  /** 未提供 = 不改；设为 true 时由服务端安全剥离自身 `<id>_` 前缀并避重（仅非表单/非系统信息表，不接受自定义路径） */
  cleanOutputIdPrefix?: boolean
  /** 未提供 = 不改；字符串按行拆，数组直接收；空数组 = 清空 */
  figures?: unknown
  /** 未提供 = 不改；字符串数组，空数组 = 清空（删除 def.skills） */
  skills?: unknown
  /** 未提供 = 不改；支持 'generated' / 'fixed' / 'script' */
  mode?: unknown
  /** 未提供 = 不改；等价别名 'generated' / 'fixed' / 'script' */
  nodeKind?: unknown
  /** 未提供 = 不改；固定模板正文（写入对应 snippet:<id> 片段文件并更新 _index.json） */
  templateText?: unknown
  /** 未提供 = 不改；直出脚本源码（写入 `<snippetDir>/scripts/<scriptId>.js`） */
  scriptText?: unknown
  /** 未提供 = 不改；表单定义（仅表单节点可改，含保留键保护） */
  form?: unknown
  /** 未提供 = 不改；'' / null = 清除显式设置（跟随默认） */
  llmProvider?: unknown
  /** 未提供 = 不改；'' / null = 清除显式设置（跟随默认，未给新供应商时一并清除 llmProvider） */
  model?: unknown
  /** 未提供 = 不改；'' / null = 清除显式设置（跟随默认），否则标准推理档位 */
  reasoningEffort?: unknown
  /** 未提供 = 不改；空串 / null = 清除显式设置（使用默认开头句） */
  action?: unknown
}

export interface ScenarioNodeEditResult {
  key: string
  /** 真正改了的字段（title / prompt / acceptance / output / figures / skills / mode / templateText / scriptText / form） */
  changed: string[]
  output?: string
  mode?: string | null
  nodeKind?: 'form' | 'generated' | 'fixed' | 'script'
  cmd?: string
  snippetId?: string
  scriptId?: string
  library: { sha1Before: string; sha1After: string }
}

export interface ScenarioFormNodeCreateInput {
  nodesDir: string
  manifestFile: string
  /** 分组目录名（缺省 '00-自定义表单'） */
  group?: unknown
  title: unknown
  form: unknown
  tags?: unknown
}

/** 构造表单类节点的标准原始定义（供 createScenarioFormNode 与 batchCreateScenarioNodes 共享同一口径） */
export function buildScenarioFormNodeRawDef(opts: {
  key: string
  id: string
  title: string
  form: UnitForm
  tags?: readonly string[]
}): { output: string; rawDef: Record<string, unknown> } {
  const output = '_源/表单_' + opts.id + '.md'
  const rawDef: Record<string, unknown> = {
    schema: 'dsh-node/1',
    key: opts.key,
    version: '1.0.0',
    id: opts.id,
    title: opts.title,
    kind: 'process',
    mode: 'question',
    output,
    acceptance: [],
    form: opts.form,
    ...(opts.tags != null && opts.tags.length > 0 ? { tags: [...opts.tags] } : {}),
  }
  return { output, rawDef }
}

export interface ScenarioFormNodeCreateResult {
  key: string
  id: string
  title: string
  output: string
  form: UnitForm
  library: { sha1Before: string; sha1After: string }
}

export function issueText(i: NodeLibraryIssue): string {
  return (i.key !== undefined ? '[' + i.key + '] ' : '') + i.message
}

/** 合法 key：走 nodes.ts 的唯一语法校验（非法/越界路径会抛 NodeLibraryError） */
export function safeKey(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new LibraryEditError(400, '需要节点库 key（不能为空）')
  }
  const key = raw
  try {
    keyToRelPath(key)
  } catch (e) {
    throw new LibraryEditError(400, '节点 key 非法：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  return key
}

/** `<key>.json` / `<key>.md` / `_index.json` 的绝对路径（`/` 保留为子目录） */
export function absOf(root: string, rel: string): string {
  return join(root, ...rel.split('/'))
}

export function readTextOrThrow(file: string, label: string): string {
  let ok = false
  try {
    ok = existsSync(file) && statSync(file).isFile()
  } catch {
    ok = false
  }
  if (!ok) throw new LibraryEditError(400, label + '不存在：' + file)
  try {
    return readFileSync(file, 'utf8')
  } catch (e) {
    throw new LibraryEditError(400, label + '读不了：' + file + '（' + oneLine(e instanceof Error ? e.message : String(e)) + '）')
  }
}

/** F-10：已知提示词类目名（与 template.ts / client 同口径），避免误改正文里的「第X项：」 */
const KNOWN_PROMPT_CATS = new Set([
  '产出内容',
  '表达逻辑',
  '格式要求',
  '内容长短',
  '下游关键信息整理',
  '其他要求',
])

/** 提示词统一换行；非空时末尾保留**单个**换行（空 = 空串，不产出只有一个换行的 md） */
export function normalizePrompt(s: string, title = ''): string {
  let text = s.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  if (text.trim() === '') return ''
  // 2026-11-22：面板的「六类」编辑器保存的是**渲染态**（`第一项：产出内容（…）`），
  // 而库 md 的规范是**模板态**（`# 标题` + `## 【产出内容】`）。直接写真会丢 H1、
  // `parseNodeTemplate` 认不出来 → 派工包与「节点要求预设」都回落节卡（改了像没改）。
  // F-10：去掉「整份含 `## 【` 就跳过转换」的误判，仅转换匹配已知类目名的 `第X项：` 行。
  if (/^第[一二三四五六七八九十]+项[：:]/m.test(text)) {
    text = text.replace(
      /^第[一二三四五六七八九十]+项[：:]\s*(.+?)\s*(?:（[^）]*）)?\s*$/gm,
      (all, name: string) => {
        const clean = String(name).trim()
        return KNOWN_PROMPT_CATS.has(clean) ? '## 【' + clean + '】' : all
      },
    )
  }
  // 没有 H1 就补：parseNodeTemplate 以「第一个 H1」为模板起点，缺了整份都解析不出来
  if (!/^#\s+\S/m.test(text)) {
    const t = title.trim() === '' ? '未命名节点' : title.trim()
    text = '# ' + t + '\n\n' + text
  }
  return text.replace(/\n+$/, '') + '\n'
}

/** semver 的 patch +1（保留 prerelease/build 后缀；parseNodeDef 已保证是 semver） */
export function bumpPatch(version: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(version)
  if (m == null) return version
  return m[1] + '.' + m[2] + '.' + String(Number(m[3]) + 1) + m[4]
}

/**
 * 确保节点库根目录 `_index.json` 与指定 `manifestFile` 存在（幂等、绝不覆盖已有文件）。
 * 供 0 场景全局节点库直连与空白新建场景初始化使用。
 */
export async function ensureNodeLibraryBootstrap(nodesDir: string, manifestFile?: string): Promise<void> {
  mkdirSync(nodesDir, { recursive: true })
  const indexPath = absOf(nodesDir, '_index.json')
  if (!existsSync(indexPath)) {
    const emptyIdx = {
      schema: NODE_INDEX_SCHEMA,
      framework: { preset: 'default', version: '1.0.0' },
      nodes: {},
      bindings: {},
    }
    writeFileSyncRetry(indexPath, JSON.stringify(emptyIdx, null, 2) + '\n', 'utf8')
  }
  if (manifestFile != null && manifestFile.trim() !== '' && !existsSync(manifestFile)) {
    const lib = await loadNodeLibrary(nodesDir)
    const diskByKey = new Map(lib.defs.map((d) => [d.key, d]))
    const diskKeys = [...diskByKey.keys()].sort()
    const nodes: Record<
      string,
      {
        version: string
        title: string
        kind: NodeDef['kind']
        card: string
        mode: NodeDef['mode'] | null
        jsonSha1: string
        mdSha1: string
      }
    > = {}
    const lines: string[] = []
    let mdCount = 0
    for (const k of diskKeys) {
      const d = diskByKey.get(k) as NodeDef
      const jSha = sha1Of(readFileSync(absOf(nodesDir, keyToRelPath(k))))
      const mSha = d.content !== undefined ? d.content.sha1 : ''
      if (mSha !== '') mdCount += 1
      nodes[k] = {
        version: d.version,
        title: d.title,
        kind: d.kind,
        card: d.card ?? '',
        mode: d.mode ?? null,
        jsonSha1: jSha,
        mdSha1: mSha,
      }
      lines.push(k + '\t' + d.version + '\t' + jSha)
    }
    const manifestObj = {
      schema: MANIFEST_SCHEMA,
      librarySha1: sha1Of(Buffer.from(lines.join('\n') + '\n', 'utf8')),
      counts: { defs: lib.defs.length, md: mdCount },
      nodes,
    }
    mkdirSync(dirname(manifestFile), { recursive: true })
    writeFileSyncRetry(manifestFile, JSON.stringify(manifestObj, null, 2) + '\n', 'utf8')
  }
}

/**
 * 读场景节点库列表（只读，不抛：库目录缺失/坏 JSON 都进 issues）。
 * 排序与项目维度的 `/library/nodes` 一致：按 id。
 */
/** 聚合全库自定义标签计数（按节点数降序、同数按中文拼音序） */
export function aggregateLibraryTags(defs: readonly Pick<NodeDef, 'tags'>[]): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>()
  for (const d of defs) {
    if (!Array.isArray(d.tags)) continue
    for (const raw of d.tags) {
      const t = String(raw ?? '').trim()
      if (t === '') continue
      counts.set(t, (counts.get(t) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.name.localeCompare(b.name, 'zh-Hans-CN')))
}

export async function readScenarioNodeList(
  nodesDir: string,
): Promise<{ nodes: ScenarioNodeRow[]; allTags: Array<{ name: string; count: number }>; issues: string[] }> {
  const lib = await loadNodeLibrary(nodesDir)
  const issues = lib.issues.map(issueText)
  const nodes = lib.defs
    .map((d) => ({
      key: d.key,
      id: d.id,
      title: d.title,
      tags: Array.isArray(d.tags) ? [...d.tags] : [],
      kind: d.kind,
      figure: d.figure === true,
      hasForm: d.form != null,
      hasMd: d.content !== undefined,
      mode: d.mode ?? null,
      scripted: d.mode === 'fixed' && typeof d.cmd === 'string' && d.cmd.trim() !== '',
      skills: Array.isArray(d.skills) ? [...d.skills] : [],
      cmd: typeof d.cmd === 'string' ? d.cmd : '',
      figuresCount: Array.isArray(d.figures) ? d.figures.length : 0,
      llmProvider: d.llmProvider ?? null,
      model: d.model ?? null,
      reasoningEffort: d.reasoningEffort ?? null,
      action: typeof d.action === 'string' ? d.action : '',
    }))
    .sort((a, b) => a.id.localeCompare(b.id, 'zh-Hans-CN'))
  const allTags = aggregateLibraryTags(lib.defs)
  return { nodes, allTags, issues }
}

/** 从 cmd 提取 `snippet:<id>` 的 id；不是 snippet 命令返回空串 */
export function snippetIdOfCmd(cmd: string | undefined): string {
  const s = (cmd ?? '').trim()
  if (!s.startsWith('snippet:')) return ''
  return s.slice('snippet:'.length).trim()
}

/** 推导片段库目录：显式传参优先，否则看 `<nodesDir>/../模板片段` */
export function resolveLibSnippetDir(nodesDir: string, explicit?: string): string {
  const e = (explicit ?? '').trim()
  if (e !== '') return resolve(e)
  return resolve(nodesDir, '..', SNIPPET_DIR_NAME)
}

/** 固定模板正文规范化：只统一 LF 换行与末尾单个换行（保留原始 Markdown 与 {{var}} 占位符） */
export function normalizeTemplateText(s: string): string {
  const text = s.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  if (text.trim() === '') return ''
  return text + '\n'
}

/** 读单个节点（只读）：返回可编辑子集 + `<key>.md` 原文 + 固定模板正文 + 直出脚本源码；读不到给空串 + issue，不 500 */
export async function readScenarioNodeDetail(
  nodesDir: string,
  rawKey: unknown,
  snippetDir?: string,
): Promise<{
  def: ScenarioNodeDetail
  prompt: string
  templateText: string
  snippetId: string
  scriptText: string
  scriptId: string
  nodeKind: 'form' | 'generated' | 'fixed' | 'script'
  issues: string[]
}> {
  const key = safeKey(rawKey)
  const lib = await loadNodeLibrary(nodesDir)
  const def = lib.defs.find((d) => d.key === key)
  if (def == null) {
    throw new LibraryEditError(404, '节点库里没有这个 key：' + key + '（先刷新列表再选）')
  }
  const prompt = await loadNodeMd(nodesDir, key)
  const issues = lib.issues.filter((i) => i.key === key).map(issueText)
  if (def.content !== undefined && prompt === '') {
    issues.push('提示词文件读不到或为空：' + key + '.md（保存会用当前编辑框内容重写它）')
  }
  const snippetId = snippetIdOfCmd(def.cmd)
  const scriptId = scriptIdOfCmd(def.cmd)
  let templateText = ''
  let scriptText = ''
  if (scriptId !== '') {
    const sDir = resolveLibSnippetDir(nodesDir, snippetDir)
    try {
      const readJs = readLibraryScriptText(sDir, scriptId)
      if (readJs != null) {
        scriptText = readJs
      } else {
        issues.push('节点库脚本文件不存在：scripts/' + scriptId + '.js')
      }
    } catch (e) {
      issues.push('读取节点库脚本失败：' + oneLine(e instanceof Error ? e.message : String(e)))
    }
  } else if (def.mode === 'fixed' || snippetId !== '') {
    if (snippetId !== '') {
      const sDir = resolveLibSnippetDir(nodesDir, snippetDir)
      try {
        const idx = loadSnippetIndex(sDir)
        const ent = idx.byId.get(snippetId)
        if (ent != null) {
          templateText = readFileSync(ent.file, 'utf8')
        } else {
          issues.push('模板片段索引里找不到片段 id：' + snippetId)
          if (typeof def.config === 'string' && def.config.trim() !== '') templateText = def.config
        }
      } catch (e) {
        issues.push('读取固定模板片段失败：' + oneLine(e instanceof Error ? e.message : String(e)))
        if (typeof def.config === 'string' && def.config.trim() !== '') templateText = def.config
      }
    } else if (typeof def.config === 'string' && def.config.trim() !== '') {
      templateText = def.config
    }
  }
  const nodeKind: 'form' | 'generated' | 'fixed' | 'script' = def.form != null
    ? 'form'
    : (def.mode === 'fixed' && scriptId !== '' ? 'script' : (def.mode === 'fixed' ? 'fixed' : 'generated'))
  return {
    def: {
      key: def.key,
      id: def.id,
      title: def.title,
      tags: Array.isArray(def.tags) ? [...def.tags] : [],
      kind: def.kind,
      mode: def.mode ?? null,
      card: def.card ?? '',
      output: def.output,
      figures: Array.isArray(def.figures) ? [...def.figures] : [],
      cmd: def.cmd ?? '',
      figure: def.figure === true,
      form: def.form ?? null,
      acceptance: Array.isArray(def.acceptance) ? [...def.acceptance] : [],
      skills: Array.isArray(def.skills) ? [...def.skills] : [],
      llmProvider: def.llmProvider ?? null,
      model: def.model ?? null,
      reasoningEffort: def.reasoningEffort ?? null,
      action: typeof def.action === 'string' ? def.action : '',
      version: def.version,
      hasForm: def.form != null,
      hasMd: def.content !== undefined,
    },
    prompt,
    templateText,
    snippetId,
    scriptText,
    scriptId,
    nodeKind,
    issues,
  }
}

/** 严格解析请求里的 title（undefined = 不改） */
export function parseTitle(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') throw new LibraryEditError(400, 'title 必须是字符串')
  const title = raw.trim()
  if (title === '') throw new LibraryEditError(400, '标题不能为空（清空标题请直接删节点，不支持把标题改成空）')
  if (title.length > TITLE_MAX_CHARS) {
    throw new LibraryEditError(400, '标题太长（最多 ' + String(TITLE_MAX_CHARS) + ' 字符，实际 ' + String(title.length) + '）')
  }
  return title
}

/** 严格解析请求里的 prompt（undefined = 不改） */
function parsePrompt(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') throw new LibraryEditError(400, 'prompt 必须是字符串')
  if (raw.length > NODE_PROMPT_MAX_CHARS) {
    throw new LibraryEditError(400, '提示词太长（最多 ' + String(NODE_PROMPT_MAX_CHARS) + ' 字符，实际 ' + String(raw.length) + '）')
  }
  return raw
}

/** 严格解析请求里的 acceptance（undefined = 不改；字符串按行拆，数组原样收） */
export function parseAcceptance(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined
  let items: string[]
  if (typeof raw === 'string') {
    items = raw.split(/\r?\n/)
  } else if (Array.isArray(raw) && raw.every((x) => typeof x === 'string')) {
    items = raw as string[]
  } else {
    throw new LibraryEditError(400, 'acceptance 必须是字符串数组（或一行一条的字符串）')
  }
  const out = items.map((s) => s.trim()).filter((s) => s !== '')
  if (out.length > ACCEPTANCE_MAX_ITEMS) {
    throw new LibraryEditError(400, '自查清单条目太多（最多 ' + String(ACCEPTANCE_MAX_ITEMS) + ' 条，实际 ' + String(out.length) + '）')
  }
  const tooLong = out.find((s) => s.length > ACCEPTANCE_MAX_CHARS)
  if (tooLong !== undefined) {
    throw new LibraryEditError(400, '自查清单有一条超过 ' + String(ACCEPTANCE_MAX_CHARS) + ' 字符：' + tooLong.slice(0, 40) + '…')
  }
  return out
}

/** 严格解析请求里的主产物路径 output（undefined = 不改） */
function parseOutput(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') throw new LibraryEditError(400, '主产物路径（output）必须是字符串')
  const s = raw.trim().replace(/\\/g, '/')
  if (s === '' || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.includes('..')) {
    throw new LibraryEditError(400, '主产物路径必须是非空相对路径（不能绝对、不能含 ..）：' + s)
  }
  const slash = s.lastIndexOf('/')
  const base = slash >= 0 ? s.slice(slash + 1) : s
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  if (base === '' || base === '.' || base === '..' || stem.trim() === '' || /[\\/:*?"<>|]/.test(base)) {
    throw new LibraryEditError(400, '主产物文件名不能为空或含非法字符：' + s)
  }
  return s
}

/** 严格解析请求里的 figures（undefined = 不改；字符串按行拆，数组原样收；空数组 = 清空） */
function parseFigures(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined
  let items: string[]
  if (typeof raw === 'string') {
    items = raw.split(/\r?\n/)
  } else if (Array.isArray(raw) && raw.every((x) => typeof x === 'string')) {
    items = raw as string[]
  } else {
    throw new LibraryEditError(400, 'figures 必须是字符串数组（或一行一条的字符串）')
  }
  const out: string[] = []
  for (const s0 of items) {
    const s = s0.trim().replace(/\\/g, '/')
    if (s === '') continue
    if (s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.includes('..')) {
      throw new LibraryEditError(400, '图产物必须是非空相对路径（不能绝对、不能含 ..）：' + s)
    }
    out.push(s)
  }
  return out
}

/** 严格解析请求里的 tags（undefined = 不改；字符串数组，去重保留顺序；空数组 = 清空） */
export function parseTagsInput(raw: unknown, where = 'tags'): string[] | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return []
  const res = normalizeNodeTags(raw, where)
  if (res.issues.length > 0) throw new LibraryEditError(400, res.issues.join('；'))
  return res.tags ?? []
}

/** 严格解析请求里的 skills（undefined = 不改；字符串数组，去重保留顺序；空数组 = 清空） */
export function parseSkills(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === 'string')) {
    throw new LibraryEditError(400, 'skills 必须是字符串数组')
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const s0 of raw as string[]) {
    const s = s0.trim()
    if (s === '' || /[\\/]/.test(s) || s.includes('..')) {
      throw new LibraryEditError(400, 'skills 含非法技能名（不能为空、不能带路径分隔符或 ..）：' + s0)
    }
    if (seen.has(s)) continue
    seen.add(s)
    out.push(s)
  }
  return out
}

export interface Snapshot {
  file: string
  /** null = 原来没有这个文件（回滚时删掉） */
  before: Buffer | null
}

export function readBufOrNull(file: string): Buffer | null {
  try {
    return existsSync(file) && statSync(file).isFile() ? readFileSync(file) : null
  } catch {
    return null
  }
}

/** 回滚：把写前的字节原样写回；原来没有的文件删掉。回滚失败只附在错误里，不掩盖主因。 */
export function rollback(snapshots: Snapshot[]): string[] {
  const failed: string[] = []
  for (const s of snapshots) {
    try {
      if (s.before === null) rmSync(s.file, { force: true })
      else writeFileSyncRetry(s.file, s.before)
    } catch (e) {
      failed.push(s.file + '：' + oneLine(e instanceof Error ? e.message : String(e)))
    }
  }
  return failed
}

/**
 * 写盘后重读校验（与 `scripts/library-manifest.mjs` 的清单口径一致）：
 *  1. `loadNodeLibrary()` / `checkNodeIndex()` **不许新增** issue（库里已有的历史漂移不算本次写坏）；
 *  2. 目标节点的新 title/version/content sha1 与本次生成的一致；
 *  3. manifest 集合与库一致，**目标条目** version/jsonSha1/mdSha1 与磁盘一致；
 *     `librarySha1` 按 library-manifest 口径用**磁盘实际 jsonSha1** 重算，必须与清单一致（= 写后的整库指纹）。
 * 返回重算后的 `librarySha1`。
 */
async function verifyAfterWrite(
  nodesDir: string,
  manifestFile: string,
  key: string,
  expected: NodeDef,
  beforeIssueTexts: Set<string>,
  beforeIndexTexts: Set<string>,
): Promise<string> {
  const lib = await loadNodeLibrary(nodesDir)
  const newIssues = lib.issues.filter((i) => !beforeIssueTexts.has(issueText(i)))
  if (newIssues.length > 0) {
    throw new LibraryEditError(500, '写盘后读库新增 ' + String(newIssues.length) + ' 个问题：' + newIssues.slice(0, 5).map(issueText).join('；'))
  }
  if (lib.index === null) throw new LibraryEditError(500, '写盘后 _index.json 读不出来')
  const newIndexIssues = checkNodeIndex(lib.index, lib.defs).filter((i) => !beforeIndexTexts.has(issueText(i)))
  if (newIndexIssues.length > 0) {
    throw new LibraryEditError(500, '写盘后 _index.json 与库新增不一致：' + newIndexIssues.slice(0, 5).map(issueText).join('；'))
  }
  const def = lib.defs.find((d) => d.key === key)
  if (def == null) throw new LibraryEditError(500, '写盘后库里找不到节点：' + key)
  if (def.title !== expected.title || def.version !== expected.version) {
    throw new LibraryEditError(500, '写盘后节点标题/版本与预期不一致：' + key)
  }
  const expectMdSha = expected.content !== undefined ? expected.content.sha1 : ''
  const actualMdSha = def.content !== undefined ? def.content.sha1 : ''
  if (expectMdSha !== actualMdSha) {
    throw new LibraryEditError(500, '写盘后 md 指纹与预期不一致：' + key)
  }

  const manifestText = readTextOrThrow(manifestFile, '节点库清单')
  let manifest: unknown
  try {
    manifest = JSON.parse(manifestText)
  } catch (e) {
    throw new LibraryEditError(500, '写盘后 nodes.manifest.json 不是合法 JSON：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  if (!isRecord(manifest) || manifest.schema !== MANIFEST_SCHEMA || !isRecord(manifest.nodes)) {
    throw new LibraryEditError(500, '写盘后 nodes.manifest.json 形状不对（schema / nodes）')
  }
  const mNodes = manifest.nodes
  const diskByKey = new Map(lib.defs.map((d) => [d.key, d]))
  const manifestKeys = Object.keys(mNodes).sort()
  const diskKeys = [...diskByKey.keys()].sort()
  if (manifestKeys.join('\n') !== diskKeys.join('\n')) {
    throw new LibraryEditError(500, '写盘后清单节点集合与库不一致')
  }
  const lines: string[] = []
  for (const k of diskKeys) {
    const entry = mNodes[k]
    const d = diskByKey.get(k) as NodeDef
    if (!isRecord(entry)) throw new LibraryEditError(500, '写盘后清单条目不是对象：' + k)
    const jsonAbs = absOf(nodesDir, keyToRelPath(k))
    let jsonSha1 = ''
    try {
      jsonSha1 = sha1Of(readFileSync(jsonAbs))
    } catch (e) {
      throw new LibraryEditError(500, '写盘后读不到节点 json：' + jsonAbs + '（' + oneLine(e instanceof Error ? e.message : String(e)) + '）')
    }
    const mdSha1 = d.content !== undefined ? d.content.sha1 : ''
    // 目标条目必须是本次写出的结果；别的条目可能有历史漂移，不在本次写入范围内（不新增问题即可）
    if (k === key) {
      if (entry.version !== d.version) throw new LibraryEditError(500, '写盘后清单 version 不一致：' + k)
      if (entry.jsonSha1 !== jsonSha1) throw new LibraryEditError(500, '写盘后清单 jsonSha1 不一致：' + k)
      if (entry.mdSha1 !== mdSha1) throw new LibraryEditError(500, '写盘后清单 mdSha1 不一致：' + k)
    }
    lines.push(k + '\t' + d.version + '\t' + jsonSha1)
  }
  const expectedLibrarySha1 = sha1Of(Buffer.from(lines.join('\n') + '\n', 'utf8'))
  if (manifest.librarySha1 !== expectedLibrarySha1) {
    throw new LibraryEditError(500, '写盘后清单 librarySha1 与重算值不一致（清单「' + String(manifest.librarySha1) + '」≠「' + expectedLibrarySha1 + '」）')
  }
  const counts = isRecord(manifest.counts)
    ? manifest.counts
    : (isRecord(manifest.library) && isRecord(manifest.library.counts) ? manifest.library.counts : null)
  if (counts !== null) {
    const mdCount = lib.defs.filter((d) => d.content !== undefined).length
    if (counts.defs !== lib.defs.length || counts.md !== mdCount) {
      throw new LibraryEditError(500, '写盘后清单 counts 与库不一致')
    }
  }
  return expectedLibrarySha1
}

/** 严格解析请求里的 mode（undefined = 不改；支持 generated / fixed / script） */
function parseMode(raw: unknown): 'generated' | 'fixed' | 'script' | undefined {
  if (raw === undefined) return undefined
  if (raw === 'generated' || raw === 'fixed' || raw === 'script') return raw
  throw new LibraryEditError(400, 'mode 仅支持 generated / fixed / script：' + String(raw))
}

/** 严格解析请求里的 templateText（undefined = 不改） */
function parseTemplateText(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') throw new LibraryEditError(400, 'templateText 必须是字符串')
  if (raw.length > NODE_PROMPT_MAX_CHARS) {
    throw new LibraryEditError(400, '固定模板正文太长（最多 ' + String(NODE_PROMPT_MAX_CHARS) + ' 字符，实际 ' + String(raw.length) + '）')
  }
  return raw
}

/** 严格解析请求里的 scriptText（undefined = 不改；非空时执行 node:vm 语法预检） */
function parseScriptText(raw: unknown): string | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== 'string') throw new LibraryEditError(400, 'scriptText 必须是字符串')
  const bytes = Buffer.byteLength(raw, 'utf8')
  if (bytes > SCRIPT_MAX_BYTES) {
    throw new LibraryEditError(400, '直出脚本太长（最多 ' + String(SCRIPT_MAX_BYTES) + ' 字节，实际 ' + String(bytes) + '）')
  }
  if (raw.trim() !== '') {
    const syn = validateUnitScriptSyntax(raw)
    if (!syn.ok) {
      throw new LibraryEditError(400, syn.error ?? '直出脚本语法错误')
    }
  }
  return raw.replace(/\r\n?/g, '\n')
}

export function defaultNodeScriptStarter(title: string): string {
  const safeTitle = title.trim() || '节点'
  return [
    '// 脚本直出：通过 ctx.vars / ctx.deps / ctx.materials 读取上下文，用 ctx.kit 处理表格与文档',
    '// return 字符串或 Buffer 作为主产物；附加产物请用 ctx.writeProduct(fileName, content)',
    "const projectName = ctx.vars['project.name'] || '示例项目'",
    `return \`# ${safeTitle}\\n\\n项目名称：\${projectName}\\n\``,
    '',
  ].join('\n')
}

/**
 * 写一个节点：支持标题 / 提示词 / 自查清单 / 图产物 / 默认技能 / 执行方式（generated ↔ fixed）/ 固定模板正文。
 *
 * 流程：校验参数 → 读库（目标 key 必须干净）→ 预检清单目标条目 → 内存里生成各份文件 →
 * 顺序原子写盘 → 重读校验（含片段库 _index.json 与 nodes.manifest.json，不新增 issue）→ 失败回滚。
 * 校验不过 400 时**一个字节都不写**。
 */
export async function editScenarioNode(input: ScenarioNodeEditInput): Promise<ScenarioNodeEditResult> {
  const key = safeKey(input.key)
  const titleReq = parseTitle(input.title)
  const tagsReq = parseTagsInput(input.tags, '节点 ' + key)
  const promptReq = parsePrompt(input.prompt)
  const acceptanceReq = parseAcceptance(input.acceptance)
  const outputReq = parseOutput(input.output)
  const cleanOutputIdPrefixReq = input.cleanOutputIdPrefix === true
  const figuresReq = parseFigures(input.figures)
  const skillsReq = parseSkills(input.skills)
  const modeReq = parseMode(input.mode)
  const nodeKindReq = parseMode(input.nodeKind)
  const templateReq = parseTemplateText(input.templateText)
  const scriptReq = parseScriptText(input.scriptText)
  let llmProviderReq: string | null | undefined
  if (input.llmProvider !== undefined) {
    if (input.llmProvider === null || (typeof input.llmProvider === 'string' && input.llmProvider.trim() === '')) {
      llmProviderReq = null
    } else {
      const parsed = parseModelField(input.llmProvider)
      if (parsed == null) throw new LibraryEditError(400, '非法模型供应商：' + String(input.llmProvider))
      llmProviderReq = parsed
    }
  }
  let modelReq: string | null | undefined
  if (input.model !== undefined) {
    if (input.model === null || (typeof input.model === 'string' && input.model.trim() === '')) {
      modelReq = null
    } else {
      const parsed = parseModelField(input.model)
      if (parsed == null) throw new LibraryEditError(400, '非法模型标识：' + String(input.model))
      modelReq = parsed
    }
  }
  let reasoningEffortReq: NodeReasoningEffort | null | undefined
  if (input.reasoningEffort !== undefined) {
    if (input.reasoningEffort === null || (typeof input.reasoningEffort === 'string' && input.reasoningEffort.trim() === '')) {
      reasoningEffortReq = null
    } else if (
      typeof input.reasoningEffort === 'string'
      && (NODE_EXTENDED_REASONING_EFFORTS as readonly string[]).includes(input.reasoningEffort)
    ) {
      reasoningEffortReq = input.reasoningEffort as NodeReasoningEffort
    } else {
      throw new LibraryEditError(400, '非法思考深度：' + String(input.reasoningEffort) + '（只允许 ' + NODE_EXTENDED_REASONING_EFFORTS.join(' / ') + ' 或空串）')
    }
  }
  let actionReq: string | undefined
  if (input.action !== undefined) {
    if (input.action === null) {
      actionReq = ''
    } else if (typeof input.action !== 'string') {
      throw new LibraryEditError(400, '节点派工开头提示词（action）必须是字符串')
    } else {
      const norm = input.action.replace(/\r\n?/g, '\n')
      if (norm.length > 4000) throw new LibraryEditError(400, '节点派工开头提示词过长（上限 4000 字符）')
      actionReq = norm.trim() === '' ? '' : norm
    }
  }
  let formReq: UnitForm | undefined
  if (input.form !== undefined) {
    try {
      formReq = parseUnitForm(input.form, '节点 ' + key + ' 的 form')
    } catch (e) {
      throw new LibraryEditError(400, oneLine(e instanceof Error ? e.message : String(e)))
    }
  }
  if (
    titleReq === undefined
    && tagsReq === undefined
    && promptReq === undefined
    && acceptanceReq === undefined
    && outputReq === undefined
    && !cleanOutputIdPrefixReq
    && figuresReq === undefined
    && skillsReq === undefined
    && modeReq === undefined
    && nodeKindReq === undefined
    && templateReq === undefined
    && scriptReq === undefined
    && formReq === undefined
    && llmProviderReq === undefined
    && modelReq === undefined
    && reasoningEffortReq === undefined
    && actionReq === undefined
  ) {
    throw new LibraryEditError(400, '没有要改的字段（title / tags / prompt / acceptance / output / figures / skills / mode / nodeKind / templateText / scriptText / form / llmProvider / model / reasoningEffort / action 至少给一个）')
  }

  const nodesDir = input.nodesDir
  const manifestFile = input.manifestFile

  // 1) 读库：**目标节点自己**的问题直接拒绝；别的节点已有的历史问题不阻塞（只保证本次不新增问题）。
  const lib = await loadNodeLibrary(nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能写')
  const blockingBefore = lib.issues.filter((i) => i.key === undefined || i.key === key)
  if (blockingBefore.length > 0) {
    throw new LibraryEditError(
      400,
      '目标节点或库本身有 ' + String(blockingBefore.length) + ' 个问题，先修好再改（避免在坏库上继续写）：'
        + blockingBefore.slice(0, 5).map(issueText).join('；'),
    )
  }
  const beforeIssueTexts = new Set(lib.issues.map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).map(issueText))
  const def = lib.defs.find((d) => d.key === key)
  if (def == null) throw new LibraryEditError(404, '节点库里没有这个 key：' + key)
  if (outputReq !== undefined) {
    const defOutNorm = def.output.trim().replace(/\\/g, '/')
    if ((isProjectInfoForm(def.id, def.form as Pick<UnitForm, 'role'> | undefined) || defOutNorm === '_源/项目信息清单.md') && outputReq !== defOutNorm) {
      throw new LibraryEditError(400, '系统主信息表的主产物路径不可修改')
    }
  }
  if (def.form != null && (modeReq !== undefined || nodeKindReq !== undefined || templateReq !== undefined || scriptReq !== undefined)) {
    throw new LibraryEditError(400, '表单节点暂不支持切换类型或编辑固定模板/直出脚本')
  }
  if (def.form != null && reasoningEffortReq !== undefined && reasoningEffortReq !== null) {
    throw new LibraryEditError(400, '表单节点不支持设置思考深度')
  }
  if (def.form != null && ((modelReq !== undefined && modelReq !== null) || (llmProviderReq !== undefined && llmProviderReq !== null))) {
    throw new LibraryEditError(400, '表单节点不支持设置自定义模型')
  }
  if (formReq !== undefined) {
    const reservedIssues = checkReservedFormKeys(def.id, def.form, formReq)
    if (reservedIssues.length > 0) {
      throw new LibraryEditError(400, reservedIssues.join('；'))
    }
  }

  const jsonAbs = absOf(nodesDir, keyToRelPath(key))
  const mdRel = key + '.md'
  const mdAbs = absOf(nodesDir, mdRel)
  const indexPath = absOf(nodesDir, '_index.json')
  const indexTextBefore = readTextOrThrow(indexPath, '_index.json')
  const manifestTextBefore = readTextOrThrow(manifestFile, '节点库清单')

  // 2) 清单预检：与库逐项一致才继续（口径 = scripts/library-manifest.mjs）
  let manifestBefore: unknown
  try {
    manifestBefore = JSON.parse(manifestTextBefore)
  } catch (e) {
    throw new LibraryEditError(400, 'nodes.manifest.json 不是合法 JSON：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  if (!isRecord(manifestBefore) || manifestBefore.schema !== MANIFEST_SCHEMA || !isRecord(manifestBefore.nodes)) {
    throw new LibraryEditError(400, 'nodes.manifest.json 形状不对（schema 必须是 ' + MANIFEST_SCHEMA + '，且要有 nodes）')
  }
  const mNodesBefore = manifestBefore.nodes
  const defByKey = new Map(lib.defs.map((d) => [d.key, d]))
  const manifestKeys = Object.keys(mNodesBefore).sort()
  const diskKeys = [...defByKey.keys()].sort()
  if (manifestKeys.join('\n') !== diskKeys.join('\n')) {
    throw new LibraryEditError(400, 'nodes.manifest.json 的节点集合与库不一致（先跑 scripts/library-manifest.mjs 看差在哪）')
  }
  // 清单预检只对**目标 key** 严格：别的节点可能有历史漂移，不在本次写入范围内（也不擅自修）
  const beforeLines: string[] = []
  const diskJsonSha = new Map<string, string>()
  const diskVersion = new Map<string, string>()
  for (const k of diskKeys) {
    const d = defByKey.get(k) as NodeDef
    const entry = mNodesBefore[k]
    if (!isRecord(entry)) throw new LibraryEditError(400, 'nodes.manifest.json 的条目不是对象：' + k)
    const jsonAbsK = absOf(nodesDir, keyToRelPath(k))
    let jsonSha1 = ''
    try {
      jsonSha1 = sha1Of(readFileSync(jsonAbsK))
    } catch (e) {
      throw new LibraryEditError(400, '读不到节点 json：' + jsonAbsK + '（' + oneLine(e instanceof Error ? e.message : String(e)) + '）')
    }
    diskJsonSha.set(k, jsonSha1)
    diskVersion.set(k, d.version)
    const mdSha1 = d.content !== undefined ? d.content.sha1 : ''
    if (k === key) {
      if (entry.version !== d.version) {
        throw new LibraryEditError(400, 'nodes.manifest.json 已过期：目标节点 ' + k + ' 的 version 与库里不一致（先跑 scripts/library-manifest.mjs）')
      }
      if (entry.jsonSha1 !== jsonSha1) {
        throw new LibraryEditError(400, 'nodes.manifest.json 已过期：目标节点 ' + k + ' 的 jsonSha1 与磁盘不一致（先跑 scripts/library-manifest.mjs）')
      }
      if (entry.mdSha1 !== mdSha1) {
        throw new LibraryEditError(400, 'nodes.manifest.json 已过期：目标节点 ' + k + ' 的 mdSha1 与库里不一致（先跑 scripts/library-manifest.mjs）')
      }
    }
    beforeLines.push(k + '\t' + d.version + '\t' + jsonSha1)
  }
  const sha1Before = sha1Of(Buffer.from(beforeLines.join('\n') + '\n', 'utf8'))

  // 3) 计算新 def + 可选片段文件变更
  const currentMdBuf = readBufOrNull(mdAbs)
  const currentMd = currentMdBuf !== null ? currentMdBuf.toString('utf8') : ''
  const nextTitle = titleReq !== undefined ? titleReq : def.title
  const nextAcceptance = acceptanceReq !== undefined ? acceptanceReq : [...def.acceptance]
  const nextFigures = figuresReq !== undefined ? figuresReq : (def.figures ?? [])
  const defOutNorm = def.output.trim().replace(/\\/g, '/')
  const isSysInfoNode = isProjectInfoForm(def.id, def.form as Pick<UnitForm, 'role'> | undefined) || defOutNorm === '_源/项目信息清单.md'
  let nextOutput = outputReq !== undefined ? outputReq : def.output
  if (outputReq === undefined && def.form == null && !isSysInfoNode) {
    const usedOutputsLower = collectLibraryUsedOutputsLower(lib.defs, def.key)
    for (const f of nextFigures) {
      const nf = f.trim().replace(/\\/g, '/').toLowerCase()
      if (nf !== '') usedOutputsLower.add(nf)
    }
    if (titleReq !== undefined && nextTitle !== def.title) {
      const derived = deriveRenamedOutputRel({
        id: def.id,
        oldTitle: def.title,
        newTitle: nextTitle,
        output: def.output,
        isProjectInfo: false,
        usedOutputs: usedOutputsLower,
      })
      if (derived != null) {
        nextOutput = derived
        usedOutputsLower.add(derived.toLowerCase())
      } else {
        // 兼容 safePathSeg（将空白/标点转为 `-`）派生的旧库产物文件名
        const slash = defOutNorm.lastIndexOf('/')
        const dir = slash >= 0 ? defOutNorm.slice(0, slash + 1) : ''
        const file = slash >= 0 ? defOutNorm.slice(slash + 1) : defOutNorm
        const dot = file.lastIndexOf('.')
        const stem = dot > 0 ? file.slice(0, dot) : file
        const ext = dot > 0 ? file.slice(dot) : ''
        const oldSafe = safePathSeg(def.title, '')
        const idTrim = def.id.trim()
        const prefixRe = idTrim !== '' ? new RegExp('^' + idTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:_\\d+)?_', 'i') : null
        const matchedSafe = oldSafe !== '' && (
          stem.toLowerCase() === oldSafe.toLowerCase()
          || (prefixRe != null && prefixRe.test(stem) && stem.replace(prefixRe, '').toLowerCase() === oldSafe.toLowerCase())
        )
        if (matchedSafe) {
          const newSafe = safePathSeg(nextTitle, '')
          if (newSafe !== '') {
            const cand = allocUniqueNodeOutput(usedOutputsLower, newSafe, dir, ext)
            if (cand !== defOutNorm) nextOutput = cand
          }
        }
      }
    }
    if (cleanOutputIdPrefixReq) {
      const stripped = stripNodeOutputIdPrefix(def.id, nextOutput, usedOutputsLower)
      if (stripped != null) nextOutput = stripped
    }
  }
  if (outputReq !== undefined && nextFigures.some((f) => f.trim().replace(/\\/g, '/').toLowerCase() === nextOutput.toLowerCase())) {
    throw new LibraryEditError(400, '主产物路径不能与附加产物相同：' + nextOutput)
  }
  const prevSkills = def.skills ?? []
  const nextSkills = skillsReq !== undefined ? skillsReq : prevSkills
  const prevMode = def.mode ?? null
  const prevCmd = (def.cmd ?? '').trim()
  const prevIsScript = prevMode === 'fixed' && scriptIdOfCmd(prevCmd) !== ''
  const targetKind: 'generated' | 'fixed' | 'script' | undefined = (() => {
    if (nodeKindReq !== undefined) return nodeKindReq
    if (modeReq === 'script') return 'script'
    if (modeReq === 'generated') return 'generated'
    if (modeReq === 'fixed') return scriptReq !== undefined ? 'script' : 'fixed'
    if (scriptReq !== undefined) return 'script'
    if (templateReq !== undefined) return 'fixed'
    return undefined
  })()
  const nextMode: NodeDef['mode'] | null = targetKind === 'generated'
    ? 'generated'
    : (targetKind === 'fixed' || targetKind === 'script' ? 'fixed' : prevMode)
  let nextCmd = prevCmd
  const normalizedPrompt = promptReq !== undefined ? normalizePrompt(promptReq, nextTitle) : null
  /** 有 md 的节点清空提示词也保留空 md；本来就没有 md 的节点（如 q20）空提示词不新建文件 */
  const writeMd = normalizedPrompt !== null && (normalizedPrompt !== '' || def.content !== undefined)
  let nextContent = def.content
  if (writeMd) {
    const buf = Buffer.from(normalizedPrompt as string, 'utf8')
    nextContent = { file: mdRel, sha1: sha1Of(buf), bytes: buf.length }
  }

  const changed: string[] = []
  if (nextTitle !== def.title) changed.push('title')
  if (writeMd && (normalizedPrompt as string) !== currentMd) changed.push('prompt')
  if (acceptanceReq !== undefined && (nextAcceptance.length !== def.acceptance.length || nextAcceptance.some((x, i) => x !== def.acceptance[i]))) {
    changed.push('acceptance')
  }
  if (nextOutput !== def.output) {
    changed.push('output')
  }
  const prevTags = Array.isArray(def.tags) ? def.tags : []
  const nextTags = tagsReq !== undefined ? tagsReq : prevTags
  if (tagsReq !== undefined && (nextTags.length !== prevTags.length || nextTags.some((x, i) => x !== prevTags[i]))) {
    changed.push('tags')
  }
  const prevFigures = def.figures ?? []
  if (figuresReq !== undefined && (nextFigures.length !== prevFigures.length || nextFigures.some((x, i) => x !== prevFigures[i]))) {
    changed.push('figures')
  }
  if (skillsReq !== undefined && (nextSkills.length !== prevSkills.length || nextSkills.some((x, i) => x !== prevSkills[i]))) {
    changed.push('skills')
  }
  const prevProvider: string | null = def.llmProvider ?? null
  const prevModel: string | null = def.model ?? null
  const nextModel: string | null = modelReq !== undefined ? modelReq : prevModel
  let nextProvider: string | null = llmProviderReq !== undefined ? llmProviderReq : prevProvider
  if (modelReq === null && llmProviderReq === undefined) {
    nextProvider = null
  }
  if (nextProvider !== null && nextModel === null) {
    throw new LibraryEditError(400, '指定模型供应商时必须同时指定模型')
  }
  if ((llmProviderReq !== undefined || modelReq === null) && nextProvider !== prevProvider) {
    changed.push('llmProvider')
  }
  if (modelReq !== undefined && nextModel !== prevModel) {
    changed.push('model')
  }
  const prevEffort: NodeReasoningEffort | null = def.reasoningEffort ?? null
  const nextEffort: NodeReasoningEffort | null = reasoningEffortReq !== undefined ? reasoningEffortReq : prevEffort
  if (reasoningEffortReq !== undefined && nextEffort !== prevEffort) {
    changed.push('reasoningEffort')
  }
  const prevAction = typeof def.action === 'string' ? def.action : ''
  const nextAction = actionReq !== undefined ? actionReq : prevAction
  if (actionReq !== undefined && nextAction.trim() !== prevAction.trim()) {
    changed.push('action')
  }
  if (formReq !== undefined) {
    const prevFormJson = def.form != null ? JSON.stringify(parseUnitForm(def.form, '旧 form')) : ''
    const nextFormJson = JSON.stringify(formReq)
    if (prevFormJson !== nextFormJson) changed.push('form')
  }

  // 固定模板（snippet）或直出脚本（script）变更准备
  let snippetWrite: {
    dir: string
    indexFile: string
    indexBefore: Buffer | null
    indexAfter: string
    fileAbs: string
    fileBefore: Buffer | null
    fileAfter: string
    id: string
  } | null = null
  let scriptWrite: {
    fileAbs: string
    fileBefore: Buffer | null
    fileAfter: string
    id: string
  } | null = null

  const effectiveIsScript = targetKind === 'script' || (targetKind === undefined && prevIsScript)

  if (targetKind === 'generated') {
    nextCmd = ''
    if (prevMode !== 'generated' || prevCmd !== '') changed.push('mode')
  } else if (effectiveIsScript) {
    const existingScriptId = scriptIdOfCmd(prevCmd)
    const needScriptWrite = scriptReq !== undefined || existingScriptId === ''
    if (needScriptWrite) {
      const sDir = resolveLibSnippetDir(nodesDir, input.snippetDir)
      let targetId = existingScriptId
      if (targetId === '') {
        const rawSafe = def.id.replace(/[^A-Za-z0-9._-]/g, '_') || 'unit'
        let cand = 'script-' + rawSafe
        let n = 2
        while (existsSync(libraryScriptPath(sDir, cand))) {
          cand = 'script-' + rawSafe + '-' + String(n)
          n += 1
        }
        targetId = cand
      }
      const fileAbs = libraryScriptPath(sDir, targetId)
      if (fileAbs === '') throw new LibraryEditError(400, '脚本 ID 非法：' + targetId)
      const fileBefore = readBufOrNull(fileAbs)
      const currentScript = fileBefore !== null ? fileBefore.toString('utf8').replace(/^\uFEFF/, '') : ''
      const nextScript = (scriptReq !== undefined && scriptReq.trim() !== '')
        ? scriptReq
        : (currentScript.trim() !== '' ? currentScript : defaultNodeScriptStarter(nextTitle))
      nextCmd = SCRIPT_CMD_PREFIX + targetId
      const scriptChanged = fileBefore === null || nextScript !== currentScript
      if (prevMode !== 'fixed' || nextCmd !== prevCmd) changed.push('mode')
      if (scriptChanged) changed.push('scriptText')
      if (scriptChanged) {
        scriptWrite = {
          fileAbs,
          fileBefore,
          fileAfter: nextScript,
          id: targetId,
        }
      }
    } else if (prevMode !== 'fixed') {
      changed.push('mode')
    }
  } else if (nextMode === 'fixed') {
    const existingSnipId = snippetIdOfCmd(prevCmd)
    const needSnippetWrite = templateReq !== undefined || existingSnipId === ''
    if (needSnippetWrite) {
      const sDir = resolveLibSnippetDir(nodesDir, input.snippetDir)
      const sIndexFile = join(sDir, SNIPPET_INDEX_FILE)
      const sIndexBefore = readBufOrNull(sIndexFile)
      let rawIdxObj: Record<string, unknown> = { version: 1, snippets: [] }
      if (sIndexBefore !== null) {
        try {
          const parsed = JSON.parse(sIndexBefore.toString('utf8')) as unknown
          if (!isRecord(parsed) || !Array.isArray(parsed.snippets)) {
            throw new LibraryEditError(400, '模板片段索引格式非法（缺少 snippets 数组）：' + sIndexFile)
          }
          rawIdxObj = parsed
        } catch (e) {
          if (e instanceof LibraryEditError) throw e
          throw new LibraryEditError(400, '模板片段索引解析失败：' + sIndexFile + '（' + oneLine(e instanceof Error ? e.message : String(e)) + '）')
        }
      }
      const snippetsArr = (rawIdxObj.snippets as Array<Record<string, unknown>>).map((x) => ({ ...x }))
      const usedIds = new Set(snippetsArr.map((x) => (typeof x.id === 'string' ? x.id.trim() : '')).filter((x) => x !== ''))

      let targetId = existingSnipId
      let targetIdx = targetId !== '' ? snippetsArr.findIndex((x) => typeof x.id === 'string' && x.id.trim() === targetId) : -1
      let fileAbs = ''
      let relFile = ''

      if (targetIdx >= 0) {
        relFile = typeof snippetsArr[targetIdx].file === 'string' ? String(snippetsArr[targetIdx].file).trim() : ''
        if (relFile === '') throw new LibraryEditError(400, '模板片段索引条目缺少 file：' + targetId)
        fileAbs = isAbsolute(relFile) ? normalize(relFile) : resolve(sDir, relFile)
      } else {
        // 新建片段：写入 custom/<safeId>.md
        const rawSafe = (targetId !== '' ? targetId : def.id).replace(/[^A-Za-z0-9._-]/g, '_') || 'tpl'
        let candId = targetId !== '' ? targetId : ('custom-' + rawSafe)
        let n = 2
        while (usedIds.has(candId)) {
          candId = (targetId !== '' ? targetId : ('custom-' + rawSafe)) + '-' + String(n)
          n += 1
        }
        targetId = candId
        relFile = 'custom/' + targetId + '.md'
        fileAbs = resolve(sDir, relFile)
      }

      const fileBefore = readBufOrNull(fileAbs)
      const currentTpl = fileBefore !== null ? fileBefore.toString('utf8') : ''
      const nextTpl = normalizeTemplateText(templateReq !== undefined ? templateReq : (currentTpl !== '' ? currentTpl : (def.config ?? '')))
      const nextVars = extractTemplateVars(nextTpl)
      const nextMinBytes = Math.max(SNIPPET_MIN_BYTES, Buffer.byteLength(nextTpl, 'utf8'))

      if (targetIdx >= 0) {
        snippetsArr[targetIdx] = {
          ...snippetsArr[targetIdx],
          title: nextTitle,
          vars: nextVars,
          minBytes: nextMinBytes,
        }
      } else {
        snippetsArr.push({
          id: targetId,
          file: relFile,
          title: nextTitle,
          chapter: 'custom',
          vars: nextVars,
          minBytes: nextMinBytes,
          boardIds: [def.id],
          needsWrite: false,
        })
      }

      nextCmd = 'snippet:' + targetId
      const tplChanged = fileBefore === null || nextTpl !== currentTpl
      const idxChanged = targetIdx < 0 || tplChanged || nextTitle !== def.title
      if (prevMode !== 'fixed' || nextCmd !== prevCmd) changed.push('mode')
      if (tplChanged) changed.push('templateText')
      if (idxChanged) {
        snippetWrite = {
          dir: sDir,
          indexFile: sIndexFile,
          indexBefore: sIndexBefore,
          indexAfter: JSON.stringify({ ...rawIdxObj, snippets: snippetsArr }, null, 2) + '\n',
          fileAbs,
          fileBefore,
          fileAfter: nextTpl,
          id: targetId,
        }
      }
    } else if (prevMode !== 'fixed') {
      changed.push('mode')
    }
  }

  if (changed.length === 0) {
    const outKind: 'form' | 'generated' | 'fixed' | 'script' = def.form != null
      ? 'form'
      : (nextMode === 'fixed' && scriptIdOfCmd(nextCmd) !== '' ? 'script' : (nextMode === 'fixed' ? 'fixed' : 'generated'))
    return {
      key,
      changed,
      output: def.output,
      mode: nextMode,
      nodeKind: outKind,
      cmd: nextCmd,
      snippetId: snippetIdOfCmd(nextCmd),
      scriptId: scriptIdOfCmd(nextCmd),
      library: { sha1Before, sha1After: sha1Before },
    }
  }

  const nextVersion = bumpPatch(def.version)
  const rawDef: Record<string, unknown> = { ...(def as unknown as Record<string, unknown>) }
  rawDef.title = nextTitle
  if (nextTags.length === 0) delete rawDef.tags
  else rawDef.tags = nextTags
  rawDef.acceptance = nextAcceptance
  rawDef.output = nextOutput
  if (nextMode !== null) rawDef.mode = nextMode
  else delete rawDef.mode
  if (nextCmd !== '') rawDef.cmd = nextCmd
  else delete rawDef.cmd
  if (nextFigures.length === 0) delete rawDef.figures
  else rawDef.figures = nextFigures
  if (nextSkills.length === 0) delete rawDef.skills
  else rawDef.skills = nextSkills
  if (nextProvider !== null) rawDef.llmProvider = nextProvider
  else delete rawDef.llmProvider
  if (nextModel !== null) rawDef.model = nextModel
  else delete rawDef.model
  if (nextEffort !== null) rawDef.reasoningEffort = nextEffort
  else delete rawDef.reasoningEffort
  if (nextAction.trim() !== '') rawDef.action = nextAction
  else delete rawDef.action
  if (formReq !== undefined) rawDef.form = formReq
  rawDef.version = nextVersion
  if (nextContent !== undefined) rawDef.content = nextContent
  else delete rawDef.content
  let nextDef: NodeDef
  try {
    nextDef = parseNodeDef(rawDef, '节点 ' + key)
  } catch (e) {
    throw new LibraryEditError(400, '改完的节点定义校验不过：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  const jsonText = renderNodeDefJson(nextDef)
  const jsonSha1 = sha1Of(Buffer.from(jsonText, 'utf8'))

  // 4) 内存里生成 _index.json（键排序 + 2 空格 + 末尾换行）
  const prevEntry = lib.index.nodes[key] as unknown as IndexEntryLike
  const nextEntry: IndexEntryLike = {
    version: nextDef.version,
    title: nextDef.title,
    kind: nextDef.kind,
    card: nextDef.card ?? '',
    mode: nextDef.mode ?? null,
    md: nextContent !== undefined ? mdRel : '',
    modeSource: prevEntry.modeSource,
    sha1: nextContent !== undefined ? nextContent.sha1 : '',
    bytes: nextContent !== undefined ? nextContent.bytes : 0,
  }
  const sortRecord = <T>(obj: Record<string, T>): Record<string, T> => {
    const out: Record<string, T> = {}
    for (const k of Object.keys(obj).sort()) out[k] = obj[k]
    return out
  }
  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecord({ ...lib.index.nodes, [key]: nextEntry }),
    bindings: sortRecord(lib.index.bindings),
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  // 5) 内存里生成 nodes.manifest.json（保留原键序；只改该 key + librarySha1/counts）
  const nextManifest = JSON.parse(manifestTextBefore) as Record<string, unknown>
  const nextMNodes = nextManifest.nodes as Record<string, Record<string, unknown>>
  const nextEntryM = nextMNodes[key]
  nextEntryM.version = nextDef.version
  nextEntryM.title = nextDef.title
  nextEntryM.kind = nextDef.kind
  nextEntryM.card = nextDef.card ?? ''
  nextEntryM.mode = nextDef.mode ?? null
  nextEntryM.jsonSha1 = jsonSha1
  nextEntryM.mdSha1 = nextContent !== undefined ? nextContent.sha1 : ''
  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => k + '\t'
    + (k === key ? nextDef.version : String(diskVersion.get(k) ?? '')) + '\t'
    + (k === key ? jsonSha1 : String(diskJsonSha.get(k) ?? '')))
  const sha1AfterExpected = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))
  nextManifest.librarySha1 = sha1AfterExpected
  const hadMd = def.content !== undefined
  const hasMd = nextContent !== undefined
  if (hadMd !== hasMd) {
    const nextCounts = {
      defs: lib.defs.length,
      md: lib.defs.filter((d) => (d.key === key ? hasMd : d.content !== undefined)).length,
    }
    if (isRecord(nextManifest.counts)) {
      nextManifest.counts = nextCounts
      if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
        nextManifest.library.counts = { ...nextCounts }
      }
    } else if (isRecord(nextManifest.library) && isRecord(nextManifest.library.counts)) {
      nextManifest.library.counts = nextCounts
    }
  }
  const manifestTextAfter = JSON.stringify(nextManifest, null, 2) + '\n'

  // 6) 快照 + 顺序写盘（snippet.md → snippet/_index.json → md → json → index → manifest；全部走 tmp + rename 原子落盘）
  const snapshots: Snapshot[] = [
    { file: mdAbs, before: currentMdBuf },
    { file: jsonAbs, before: readBufOrNull(jsonAbs) },
    { file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') },
    { file: manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') },
  ]
  const writes: Array<{ file: string; data: Buffer | string }> = []
  if (snippetWrite !== null) {
    snapshots.push({ file: snippetWrite.fileAbs, before: snippetWrite.fileBefore })
    snapshots.push({ file: snippetWrite.indexFile, before: snippetWrite.indexBefore })
    writes.push({ file: snippetWrite.fileAbs, data: snippetWrite.fileAfter })
    writes.push({ file: snippetWrite.indexFile, data: snippetWrite.indexAfter })
  }
  if (scriptWrite !== null) {
    snapshots.push({ file: scriptWrite.fileAbs, before: scriptWrite.fileBefore })
    writes.push({ file: scriptWrite.fileAbs, data: scriptWrite.fileAfter })
  }
  if (writeMd) writes.push({ file: mdAbs, data: Buffer.from(normalizedPrompt as string, 'utf8') })
  writes.push({ file: jsonAbs, data: jsonText })
  writes.push({ file: indexPath, data: indexTextAfter })
  writes.push({ file: manifestFile, data: manifestTextAfter })

  try {
    for (const w of writes) {
      mkdirSync(dirname(w.file), { recursive: true })
      const tmp = w.file + '.tmp.' + String(process.pid) + '.' + String(Date.now())
      try {
        if (typeof w.data === 'string') writeFileSyncRetry(tmp, w.data, 'utf8')
        else writeFileSyncRetry(tmp, w.data)
        renameSyncRetry(tmp, w.file)
      } catch (writeErr) {
        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
        throw writeErr
      }
    }
    const sha1After = await verifyAfterWrite(nodesDir, manifestFile, key, nextDef, beforeIssueTexts, beforeIndexTexts)
    if (snippetWrite !== null) {
      let verifiedIdx
      try {
        verifiedIdx = loadSnippetIndex(snippetWrite.dir)
      } catch (e) {
        throw new LibraryEditError(500, '写盘后模板片段索引校验失败：' + oneLine(e instanceof Error ? e.message : String(e)))
      }
      if (!verifiedIdx.byId.has(snippetWrite.id)) {
        throw new LibraryEditError(500, '写盘后模板片段索引找不到片段：' + snippetWrite.id)
      }
    }
    const outKind: 'form' | 'generated' | 'fixed' | 'script' = nextDef.form != null
      ? 'form'
      : (nextDef.mode === 'fixed' && scriptIdOfCmd(nextDef.cmd) !== '' ? 'script' : (nextDef.mode === 'fixed' ? 'fixed' : 'generated'))
    return {
      key,
      changed,
      output: nextDef.output,
      mode: nextDef.mode ?? null,
      nodeKind: outKind,
      cmd: nextDef.cmd ?? '',
      snippetId: snippetIdOfCmd(nextDef.cmd),
      scriptId: scriptIdOfCmd(nextDef.cmd),
      library: { sha1Before, sha1After },
    }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '写盘失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已把原内容写回' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}

/**
 * 在节点库中新建一个独立的「表单类」节点：
 * 自动分配不冲突的 id（q21/q22…）、key（`<group>/<title>`）与独占 output（`_源/表单_<id>.md`），
 * 原子写入 `<key>.json`、`_index.json` 与 `nodes.manifest.json`，写后校验失败自动回滚。
 */
export async function createScenarioFormNode(
  input: ScenarioFormNodeCreateInput,
): Promise<ScenarioFormNodeCreateResult> {
  const title = parseTitle(input.title)
  if (title === undefined) throw new LibraryEditError(400, '标题不能为空')
  const rawGroup = typeof input.group === 'string' && input.group.trim() !== ''
    ? input.group.trim()
    : '00-自定义表单'
  const safeSeg = (s: string): string => s.replace(/[\\/:*?"<>|\u0000-\u001f.]+/g, '_').replace(/^_+|_+$/g, '') || 'form'
  const groupSeg = safeSeg(rawGroup)
  const titleSeg = safeSeg(title)

  let form: UnitForm
  try {
    form = parseUnitForm(input.form, '新建表单节点 ' + title + ' 的 form')
  } catch (e) {
    throw new LibraryEditError(400, oneLine(e instanceof Error ? e.message : String(e)))
  }
  const tagsReq = parseTagsInput(input.tags, '新建表单节点')

  const nodesDir = input.nodesDir
  const manifestFile = input.manifestFile
  const lib = await loadNodeLibrary(nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能新建')
  const beforeIssueTexts = new Set(lib.issues.map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).map(issueText))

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

  // 分配无语义短唯一 id（n-xxxxxxxx）与 key
  const usedIds = new Set<string>([
    ...lib.defs.map((d) => d.id),
    ...Object.keys(lib.index.bindings),
  ])
  const id = allocShortNodeId(usedIds)

  const usedKeys = new Set<string>(lib.defs.map((d) => d.key))
  let key = groupSeg + '/' + titleSeg
  let suffix = 2
  while (usedKeys.has(key)) {
    key = groupSeg + '/' + titleSeg + '_' + String(suffix)
    suffix += 1
  }
  key = safeKey(key)
  const { output, rawDef } = buildScenarioFormNodeRawDef({
    key,
    id,
    title,
    form,
    ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
  })
  let nextDef: NodeDef
  try {
    nextDef = parseNodeDef(rawDef, '新建节点 ' + key)
  } catch (e) {
    throw new LibraryEditError(400, '新建节点定义校验不过：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  const jsonAbs = absOf(nodesDir, keyToRelPath(key))
  const jsonText = renderNodeDefJson(nextDef)
  const jsonSha1 = sha1Of(Buffer.from(jsonText, 'utf8'))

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

  const nextEntry: IndexEntryLike = {
    version: nextDef.version,
    title: nextDef.title,
    kind: nextDef.kind,
    card: '',
    mode: nextDef.mode ?? null,
    md: '',
    modeSource: 'board',
    sha1: '',
    bytes: 0,
  }
  const sortRecord = <T>(obj: Record<string, T>): Record<string, T> => {
    const out: Record<string, T> = {}
    for (const k of Object.keys(obj).sort()) out[k] = obj[k]
    return out
  }
  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecord({ ...lib.index.nodes, [key]: nextEntry }),
    bindings: sortRecord({ ...lib.index.bindings, [id]: key }),
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  const nextManifest = JSON.parse(manifestTextBefore) as Record<string, unknown>
  const nextMNodes = nextManifest.nodes as Record<string, Record<string, unknown>>
  nextMNodes[key] = {
    version: nextDef.version,
    title: nextDef.title,
    kind: nextDef.kind,
    card: '',
    mode: nextDef.mode ?? null,
    jsonSha1,
    mdSha1: '',
  }
  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => k + '\t'
    + (k === key ? nextDef.version : String(diskVersion.get(k) ?? '')) + '\t'
    + (k === key ? jsonSha1 : String(diskJsonSha.get(k) ?? '')))
  nextManifest.librarySha1 = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))

  const nextCounts = {
    defs: lib.defs.length + 1,
    md: lib.defs.filter((d) => d.content !== undefined).length,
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

  const snapshots: Snapshot[] = [
    { file: jsonAbs, before: readBufOrNull(jsonAbs) },
    { file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') },
    { file: manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') },
  ]
  const writes: Array<{ file: string; data: string }> = [
    { file: jsonAbs, data: jsonText },
    { file: indexPath, data: indexTextAfter },
    { file: manifestFile, data: manifestTextAfter },
  ]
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
    const sha1After = await verifyAfterWrite(nodesDir, manifestFile, key, nextDef, beforeIssueTexts, beforeIndexTexts)
    return { key, id, title, output, form, library: { sha1Before, sha1After } }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '写盘失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已把原内容写回' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}

export type CreateNodeKind = 'generated' | 'fixed' | 'script' | 'form'

export interface ScenarioNodeCreateInput {
  nodesDir: string
  manifestFile: string
  snippetDir?: string
  nodeKind?: CreateNodeKind
  group?: unknown
  title: unknown
  form?: unknown
  prompt?: unknown
  templateText?: unknown
  scriptText?: unknown
  tags?: unknown
  skills?: unknown
  acceptance?: unknown
}

export interface ScenarioNodeCreateResult {
  key: string
  id: string
  title: string
  output: string
  nodeKind: CreateNodeKind
  form?: UnitForm
  snippetId?: string
  scriptId?: string
  library: { sha1Before: string; sha1After: string }
}

export interface ScenarioNodeDuplicateInput {
  nodesDir: string
  manifestFile: string
  snippetDir?: string
  sourceKey: unknown
  title?: unknown
  group?: unknown
}

export interface ScenarioNodeDeleteInput {
  nodesDir: string
  manifestFile: string
  key: unknown
  /** 待检查引用的框架文件列表（来自当前场景及共享 nodesDir 的兄弟场景） */
  frameworkFiles?: Array<{ name: string; file: string }>
}

export interface ScenarioNodeDeleteResult {
  key: string
  id: string
  title: string
  library: { sha1Before: string; sha1After: string }
}

export const safePathSeg = (s: string, fallback: string): string =>
  s.replace(/[^\u4e00-\u9fa5A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || fallback

export const sortRecordKeys = <T>(obj: Record<string, T>): Record<string, T> => {
  const out: Record<string, T> = {}
  for (const k of Object.keys(obj).sort()) out[k] = obj[k]
  return out
}

const SHORT_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'

/**
 * 分配无语义短唯一节点 ID（`n-` + 8 位小写字母数字，如 `n-4k9m2p7q`），
 * 告别 `s101+` / `q21+` 递增编号，避开 `usedIds` 碰撞。
 */
export function allocShortNodeId(usedIds: ReadonlySet<string>): string {
  for (let attempt = 0; attempt < 256; attempt += 1) {
    const bytes = randomBytes(8)
    let body = ''
    for (let i = 0; i < 8; i += 1) {
      body += SHORT_ID_ALPHABET[bytes[i] % SHORT_ID_ALPHABET.length]
    }
    const cand = 'n-' + body
    if (!usedIds.has(cand)) return cand
  }
  throw new LibraryEditError(500, '分配短唯一节点 ID 失败（碰撞过多）')
}

export function allocUniqueKey(usedKeys: Set<string>, groupSeg: string, titleSeg: string): string {
  let key = groupSeg + '/' + titleSeg
  let suffix = 2
  while (usedKeys.has(key)) {
    key = groupSeg + '/' + titleSeg + '-' + String(suffix)
    suffix += 1
  }
  return safeKey(key)
}

/** 收集节点库已有全部产物路径小写集合（主产物 output + 附加产物 figures/products）；可排除指定节点自身主产物用于改名/清洗避重 */
export function collectLibraryUsedOutputsLower(
  defs: readonly Pick<NodeDef, 'key' | 'output' | 'figures'>[],
  excludeOutputKey?: string,
): Set<string> {
  const used = new Set<string>()
  for (const d of defs) {
    if (d.key !== excludeOutputKey) {
      const main = String(d.output ?? '').trim().replace(/\\/g, '/').toLowerCase()
      if (main !== '') used.add(main)
    }
    for (const f of d.figures ?? []) {
      const nf = String(f ?? '').trim().replace(/\\/g, '/').toLowerCase()
      if (nf !== '') used.add(nf)
    }
    const products = (d as { products?: readonly string[] }).products
    if (Array.isArray(products)) {
      for (const p of products) {
        const np = String(p ?? '').trim().replace(/\\/g, '/').toLowerCase()
        if (np !== '') used.add(np)
      }
    }
  }
  return used
}

/**
 * 为非表单节点分配干净、全库唯一的主产物路径（默认 `_源/内容源/节/<标题>.md`）：
 * 遇重名依次按 `_2`、`_3`… 避让，并将最终小写路径写入 `usedOutputsLower`。
 */
export function allocUniqueNodeOutput(
  usedOutputsLower: Set<string>,
  titleSeg: string,
  dir = '_源/内容源/节/',
  ext = '.md',
): string {
  const normDir = String(dir ?? '').replace(/\\/g, '/')
  const dirPrefix = normDir === '' || normDir.endsWith('/') ? normDir : normDir + '/'
  const cleanSeg = String(titleSeg ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\.{2,}/g, '_')
    .replace(/^[._\s]+|[._\s]+$/g, '') || 'node'
  let cand = `${dirPrefix}${cleanSeg}${ext}`
  let seq = 2
  while (usedOutputsLower.has(cand.toLowerCase())) {
    cand = `${dirPrefix}${cleanSeg}_${seq}${ext}`
    seq += 1
  }
  usedOutputsLower.add(cand.toLowerCase())
  return cand
}

/**
 * 安全剥离节点库主产物文件名自带的自身 `<id>_` 前缀（仅处理非系统信息表、非表单、位于 `_源/内容源/` 下的文件）：
 * 剥离后经 `safePathSeg` 清洗并通过 `allocUniqueNodeOutput` 自动避重；若无该前缀或清洗后无变化返回 `null`。
 */
export function stripNodeOutputIdPrefix(
  id: string,
  output: string,
  usedOutputsLower: Set<string>,
): string | null {
  const cleanId = String(id ?? '').trim()
  const normOut = String(output ?? '').trim().replace(/\\/g, '/')
  if (cleanId === '' || normOut === '') return null
  if (normOut === '_源/项目信息清单.md' || /^_源\/表单_/i.test(normOut)) return null

  const slash = normOut.lastIndexOf('/')
  const dir = slash >= 0 ? normOut.slice(0, slash + 1) : ''
  if (!dir.startsWith('_源/内容源/')) return null
  const file = slash >= 0 ? normOut.slice(slash + 1) : normOut
  const dot = file.lastIndexOf('.')
  const hasExt = dot > 0
  const stem = hasExt ? file.slice(0, dot) : file
  const ext = hasExt ? file.slice(dot) : ''
  if (stem.trim() === '') return null

  const escapedId = cleanId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const prefixRe = new RegExp('^' + escapedId + '(?:_\\d+)?_', 'i')
  if (!prefixRe.test(stem)) return null

  const stripped = safePathSeg(stem.replace(prefixRe, ''), '')
  if (stripped === '') return null

  const cand = allocUniqueNodeOutput(usedOutputsLower, stripped, dir, ext)
  if (cand === normOut) return null
  return cand
}

const ORPHAN_SHORT_ID_PREFIX_RE = /^n-[a-z0-9]{8}(?:_\d+)?_/i

/**
 * 存量全库清洗专用的前缀剥离工具（兼容 Prompt 709 既有 `stripNodeOutputIdPrefix`）：
 *  1. 优先调用 `stripNodeOutputIdPrefix(id, output, usedOutputsLower)` 剥离自身 `<id>_` 前缀（含 `n-xxxxxxxx_`、`s078_`、`g001_` 等）；
 *  2. 若未命中，再检查位于 `_源/内容源/` 下、非表单/非系统信息表的文件名 stem 是否以历史复制遗留的孤立短 ID 形态
 *     `/^n-[a-z0-9]{8}(?:_\d+)?_/i` 开头且剥离后非空；若是则经 `safePathSeg` 与 `allocUniqueNodeOutput` 生成唯一干净路径；
 *  3. 严禁误伤 `01_引言`、`5G_方案` 等正常数字/英文开头的业务章节名。
 */
export function stripLegacyNodeOutputIdPrefix(
  id: string,
  output: string,
  usedOutputsLower: Set<string>,
): string | null {
  const own = stripNodeOutputIdPrefix(id, output, usedOutputsLower)
  if (own !== null) return own

  const normOut = String(output ?? '').trim().replace(/\\/g, '/')
  if (normOut === '' || normOut === '_源/项目信息清单.md' || /^_源\/表单_/i.test(normOut)) return null

  const slash = normOut.lastIndexOf('/')
  const dir = slash >= 0 ? normOut.slice(0, slash + 1) : ''
  if (!dir.startsWith('_源/内容源/')) return null
  const file = slash >= 0 ? normOut.slice(slash + 1) : normOut
  const dot = file.lastIndexOf('.')
  const hasExt = dot > 0
  const stem = hasExt ? file.slice(0, dot) : file
  const ext = hasExt ? file.slice(dot) : ''
  if (stem.trim() === '') return null

  if (!ORPHAN_SHORT_ID_PREFIX_RE.test(stem)) return null

  const stripped = safePathSeg(stem.replace(ORPHAN_SHORT_ID_PREFIX_RE, ''), '')
  if (stripped === '') return null

  const cand = allocUniqueNodeOutput(usedOutputsLower, stripped, dir, ext)
  if (cand === normOut) return null
  return cand
}

export function prepareNewSnippet(
  nodesDir: string,
  snippetDir: string | undefined,
  baseId: string,
  title: string,
  templateText: string,
): {
  dir: string
  indexFile: string
  indexBefore: Buffer | null
  indexAfter: string
  fileAbs: string
  fileBefore: Buffer | null
  fileAfter: string
  id: string
} {
  const sDir = resolveLibSnippetDir(nodesDir, snippetDir)
  const sIndexFile = join(sDir, SNIPPET_INDEX_FILE)
  const sIndexBefore = readBufOrNull(sIndexFile)
  let rawIdxObj: Record<string, unknown> = { version: 1, snippets: [] }
  if (sIndexBefore !== null) {
    try {
      const parsed = JSON.parse(sIndexBefore.toString('utf8')) as unknown
      if (!isRecord(parsed) || !Array.isArray(parsed.snippets)) {
        throw new LibraryEditError(400, '模板片段索引格式非法（缺少 snippets 数组）：' + sIndexFile)
      }
      rawIdxObj = parsed
    } catch (e) {
      if (e instanceof LibraryEditError) throw e
      throw new LibraryEditError(400, '模板片段索引解析失败：' + sIndexFile + '（' + oneLine(e instanceof Error ? e.message : String(e)) + '）')
    }
  }
  const snippetsArr = (rawIdxObj.snippets as Array<Record<string, unknown>>).map((x) => ({ ...x }))
  const usedIds = new Set(snippetsArr.map((x) => (typeof x.id === 'string' ? x.id.trim() : '')).filter((x) => x !== ''))
  const rawSafe = baseId.replace(/[^A-Za-z0-9._-]/g, '_') || 'tpl'
  let targetId = 'custom-' + rawSafe
  let n = 2
  while (usedIds.has(targetId)) {
    targetId = 'custom-' + rawSafe + '-' + String(n)
    n += 1
  }
  const relFile = 'custom/' + targetId + '.md'
  const fileAbs = resolve(sDir, relFile)
  const fileBefore = readBufOrNull(fileAbs)
  const nextTpl = normalizeTemplateText(templateText !== '' ? templateText : ('# ' + title + '\n\n请在此编写固定模板正文（支持 {{project.name}} 等变量）。\n'))
  const nextVars = extractTemplateVars(nextTpl)
  const nextMinBytes = Math.max(SNIPPET_MIN_BYTES, Buffer.byteLength(nextTpl, 'utf8'))
  snippetsArr.push({
    id: targetId,
    title,
    file: relFile,
    vars: nextVars,
    minBytes: nextMinBytes,
  })
  const indexAfter = JSON.stringify({ ...rawIdxObj, snippets: snippetsArr }, null, 2) + '\n'
  return {
    dir: sDir,
    indexFile: sIndexFile,
    indexBefore: sIndexBefore,
    indexAfter,
    fileAbs,
    fileBefore,
    fileAfter: nextTpl,
    id: targetId,
  }
}

export function prepareNewScript(
  nodesDir: string,
  snippetDir: string | undefined,
  baseId: string,
  title: string,
  scriptText: string,
): {
  fileAbs: string
  fileBefore: Buffer | null
  fileAfter: string
  id: string
} {
  const sDir = resolveLibSnippetDir(nodesDir, snippetDir)
  const rawSafe = baseId.replace(/[^A-Za-z0-9._-]/g, '_') || 'unit'
  let targetId = 'script-' + rawSafe
  let n = 2
  while (existsSync(libraryScriptPath(sDir, targetId))) {
    targetId = 'script-' + rawSafe + '-' + String(n)
    n += 1
  }
  const fileAbs = libraryScriptPath(sDir, targetId)
  if (fileAbs === '') throw new LibraryEditError(400, '脚本 ID 非法：' + targetId)
  const fileBefore = readBufOrNull(fileAbs)
  const trimmed = scriptText.trim()
  if (trimmed !== '') {
    const syn = validateUnitScriptSyntax(scriptText)
    if (!syn.ok) throw new LibraryEditError(400, syn.error ?? '直出脚本语法错误')
  }
  const nextScript = (trimmed !== '' ? scriptText : defaultNodeScriptStarter(title)).replace(/\r\n?/g, '\n')
  return {
    fileAbs,
    fileBefore,
    fileAfter: nextScript,
    id: targetId,
  }
}

/** 内部共用：原子新增一个节点（md/snippet/script → json → _index.json → nodes.manifest.json + 校验与失败回滚） */
export async function writeNewScenarioNode(opts: {
  nodesDir: string
  manifestFile: string
  snippetDir?: string
  key: string
  rawDef: Record<string, unknown>
  mdText: string | null
  snippetWrite: ReturnType<typeof prepareNewSnippet> | null
  scriptWrite?: ReturnType<typeof prepareNewScript> | null
}): Promise<{ nextDef: NodeDef; sha1Before: string; sha1After: string }> {
  const { nodesDir, manifestFile, key, rawDef, mdText, snippetWrite, scriptWrite = null } = opts
  const lib = await loadNodeLibrary(nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能新建')
  const beforeIssueTexts = new Set(lib.issues.map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).map(issueText))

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

  const mdRel = key + '.md'
  const mdAbs = absOf(nodesDir, mdRel)
  let mdSha1 = ''
  let mdBytes = 0
  if (mdText !== null) {
    const mdBuf = Buffer.from(mdText, 'utf8')
    mdSha1 = sha1Of(mdBuf)
    mdBytes = mdBuf.length
    rawDef.content = { file: mdRel, sha1: mdSha1, bytes: mdBytes }
  }

  let nextDef: NodeDef
  try {
    nextDef = parseNodeDef(rawDef, '新建节点 ' + key)
  } catch (e) {
    throw new LibraryEditError(400, '新建节点定义校验不过：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  const jsonAbs = absOf(nodesDir, keyToRelPath(key))
  const jsonText = renderNodeDefJson(nextDef)
  const jsonSha1 = sha1Of(Buffer.from(jsonText, 'utf8'))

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

  const nextEntry: IndexEntryLike = {
    version: nextDef.version,
    title: nextDef.title,
    kind: nextDef.kind,
    card: nextDef.card ?? '',
    mode: nextDef.mode ?? null,
    md: mdText !== null ? mdRel : '',
    modeSource: 'board',
    sha1: mdSha1,
    bytes: mdBytes,
  }
  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecordKeys({ ...lib.index.nodes, [key]: nextEntry }),
    bindings: sortRecordKeys({ ...lib.index.bindings, [nextDef.id]: key }),
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  const nextManifest = JSON.parse(manifestTextBefore) as Record<string, unknown>
  const nextMNodes = nextManifest.nodes as Record<string, Record<string, unknown>>
  nextMNodes[key] = {
    version: nextDef.version,
    title: nextDef.title,
    kind: nextDef.kind,
    card: nextDef.card ?? '',
    mode: nextDef.mode ?? null,
    jsonSha1,
    mdSha1,
  }
  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => k + '\t'
    + (k === key ? nextDef.version : String(diskVersion.get(k) ?? '')) + '\t'
    + (k === key ? jsonSha1 : String(diskJsonSha.get(k) ?? '')))
  nextManifest.librarySha1 = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))

  const nextCounts = {
    defs: lib.defs.length + 1,
    md: lib.defs.filter((d) => d.content !== undefined).length + (mdText !== null ? 1 : 0),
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

  const snapshots: Snapshot[] = [
    { file: jsonAbs, before: readBufOrNull(jsonAbs) },
    { file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') },
    { file: manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') },
  ]
  const writes: Array<{ file: string; data: string }> = []
  if (snippetWrite !== null) {
    snapshots.push({ file: snippetWrite.fileAbs, before: snippetWrite.fileBefore })
    snapshots.push({ file: snippetWrite.indexFile, before: snippetWrite.indexBefore })
    writes.push({ file: snippetWrite.fileAbs, data: snippetWrite.fileAfter })
    writes.push({ file: snippetWrite.indexFile, data: snippetWrite.indexAfter })
  }
  if (scriptWrite !== null) {
    snapshots.push({ file: scriptWrite.fileAbs, before: scriptWrite.fileBefore })
    writes.push({ file: scriptWrite.fileAbs, data: scriptWrite.fileAfter })
  }
  if (mdText !== null) {
    snapshots.push({ file: mdAbs, before: readBufOrNull(mdAbs) })
    writes.push({ file: mdAbs, data: mdText })
  }
  writes.push({ file: jsonAbs, data: jsonText })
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
    const sha1After = await verifyAfterWrite(nodesDir, manifestFile, key, nextDef, beforeIssueTexts, beforeIndexTexts)
    if (snippetWrite !== null) {
      const verifiedIdx = loadSnippetIndex(snippetWrite.dir)
      if (!verifiedIdx.byId.has(snippetWrite.id)) {
        throw new LibraryEditError(500, '写盘后模板片段索引找不到片段：' + snippetWrite.id)
      }
    }
    return { nextDef, sha1Before, sha1After }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '写盘失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已把原内容写回' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}
