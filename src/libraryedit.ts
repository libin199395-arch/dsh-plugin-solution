/**
 * 场景节点库管理（v0.46.0，project 层）：首页「节点库管理」的读/写实现。
 *
 * 边界（改之前先读）：
 *  - 这里只做**场景维度**的库读写（`scenario.units.nodesDir`），不碰项目板、不改项目覆盖；
 *    adapter（routes.ts）只做 HTTP 参数/状态码，写盘一致性全部落在本文件。
 *  - 可编辑的只有节点库三层里的「作用/内容」两小块：`title`、`<key>.md`（提示词）、`acceptance`。
 *    结构字段（key/id/kind/output/card/mode/form/figure）一律只读，避免一条 HTTP 就把关系层改坏。
 *  - 写盘顺序固定：`<key>.md` → `<key>.json` → `_index.json` → `nodes.manifest.json`；
 *    全部内容先在内存里生成，写完再用 `loadNodeLibrary()` + `checkNodeIndex()` 重读校验，
 *    任一不通过就把**原内容写回**（原来没有的文件删掉）并抛 500，宁可拒绝也不留半截库。
 *  - `nodes.manifest.json` 的口径以 `scripts/library-manifest.mjs` 为准：
 *    每节点 `version/jsonSha1/mdSha1` + `librarySha1 = sha1(排序后 "key\tversion\tjsonSha1" 行 + "\n")`。
 *    **写前**要求目标 key 的清单条目与库一致（不一致直接拒绝，不在过期条目上再叠一层）；
 *    别的节点若有历史漂移不阻塞，但写后 `librarySha1` 一定按**磁盘实际值**重算，
 *    所以不会把已有的漂移算成新指纹，也不会新增问题。
 *  - 版本规则（见 `nodes.ts` 文件头）：只改 md/acceptance → patch；本文件只放行 patch 级改动，
 *    `mode/card/config/cmd/form` 不在这里改，因此不需要 minor/major。
 *  - 错误一律抛 `LibraryEditError`（带 HTTP 状态 + 中文可操作文案），adapter 原样转 `sendErr`。
 */

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, resolve } from 'node:path'

import { renameSyncRetry, writeFileSyncRetry } from './fsretry.js'
import {
  NODE_EXTENDED_REASONING_EFFORTS,
  NODE_INDEX_SCHEMA,
  checkNodeIndex,
  keyToRelPath,
  loadNodeLibrary,
  loadNodeMd,
  normalizeNodeTags,
  parseNodeDef,
  renderNodeDefJson,
  type NodeDef,
  type NodeLibraryIssue,
  type NodeReasoningEffort,
} from './nodes.js'
import {
  SNIPPET_DIR_NAME,
  SNIPPET_INDEX_FILE,
  SNIPPET_MIN_BYTES,
  extractTemplateVars,
  loadSnippetIndex,
} from './snippet.js'
import { checkReservedFormKeys, parseModelField, parseUnitForm, type UnitForm } from './schema.js'

/** 提示词上限（字符）：超了拒绝，避免一次 HTTP 把几十 MB 写进库 */
export const NODE_PROMPT_MAX_CHARS = 200_000
/** 标题上限：与项目面板的标题输入一致，不让人把整段提示词塞进标题 */
const TITLE_MAX_CHARS = 200
const ACCEPTANCE_MAX_ITEMS = 200
const ACCEPTANCE_MAX_CHARS = 2_000

const MANIFEST_SCHEMA = 'dsh-node-manifest/1'

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

const sha1Of = (buf: Buffer): string => createHash('sha1').update(buf).digest('hex')

const oneLine = (s: string): string => s.replace(/\r?\n/g, ' ')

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
interface IndexEntryLike {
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
  /** 未提供 = 不改；字符串按行拆，数组直接收；空数组 = 清空 */
  figures?: unknown
  /** 未提供 = 不改；字符串数组，空数组 = 清空（删除 def.skills） */
  skills?: unknown
  /** 未提供 = 不改；仅允许在 'generated' 与 'fixed' 间切换 */
  mode?: unknown
  /** 未提供 = 不改；固定模板正文（写入对应 snippet:<id> 片段文件并更新 _index.json） */
  templateText?: unknown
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
  /** 真正改了的字段（title / prompt / acceptance / figures / skills / mode / templateText / form） */
  changed: string[]
  mode?: string | null
  cmd?: string
  snippetId?: string
  library: { sha1Before: string; sha1After: string }
}

export interface ScenarioFormNodeCreateInput {
  nodesDir: string
  manifestFile: string
  /** 分组目录名（缺省 '00-自定义表单'） */
  group?: unknown
  title: unknown
  form: unknown
}

export interface ScenarioFormNodeCreateResult {
  key: string
  id: string
  title: string
  output: string
  form: UnitForm
  library: { sha1Before: string; sha1After: string }
}

function issueText(i: NodeLibraryIssue): string {
  return (i.key !== undefined ? '[' + i.key + '] ' : '') + i.message
}

/** 合法 key：走 nodes.ts 的唯一语法校验（非法/越界路径会抛 NodeLibraryError） */
function safeKey(raw: unknown): string {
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
function absOf(root: string, rel: string): string {
  return join(root, ...rel.split('/'))
}

function readTextOrThrow(file: string, label: string): string {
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
function bumpPatch(version: string): string {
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
    const nodes: Record<string, { version: string; title: string; jsonSha1: string; mdSha1: string }> = {}
    const lines: string[] = []
    let mdCount = 0
    for (const k of diskKeys) {
      const d = diskByKey.get(k) as NodeDef
      const jSha = sha1Of(readFileSync(absOf(nodesDir, keyToRelPath(k))))
      const mSha = d.content !== undefined ? d.content.sha1 : ''
      if (mSha !== '') mdCount += 1
      nodes[k] = { version: d.version, title: d.title, jsonSha1: jSha, mdSha1: mSha }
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
function snippetIdOfCmd(cmd: string | undefined): string {
  const s = (cmd ?? '').trim()
  if (!s.startsWith('snippet:')) return ''
  return s.slice('snippet:'.length).trim()
}

/** 推导片段库目录：显式传参优先，否则看 `<nodesDir>/../模板片段` */
function resolveLibSnippetDir(nodesDir: string, explicit?: string): string {
  const e = (explicit ?? '').trim()
  if (e !== '') return resolve(e)
  return resolve(nodesDir, '..', SNIPPET_DIR_NAME)
}

/** 固定模板正文规范化：只统一 LF 换行与末尾单个换行（保留原始 Markdown 与 {{var}} 占位符） */
function normalizeTemplateText(s: string): string {
  const text = s.replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  if (text.trim() === '') return ''
  return text + '\n'
}

/** 读单个节点（只读）：返回可编辑子集 + `<key>.md` 原文 + 固定模板正文；读不到给空串 + issue，不 500 */
export async function readScenarioNodeDetail(
  nodesDir: string,
  rawKey: unknown,
  snippetDir?: string,
): Promise<{ def: ScenarioNodeDetail; prompt: string; templateText: string; snippetId: string; issues: string[] }> {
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
  let templateText = ''
  if (def.mode === 'fixed' || snippetId !== '') {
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
    issues,
  }
}

/** 严格解析请求里的 title（undefined = 不改） */
function parseTitle(raw: unknown): string | undefined {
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
function parseAcceptance(raw: unknown): string[] | undefined {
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
function parseTagsInput(raw: unknown, where = 'tags'): string[] | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return []
  const res = normalizeNodeTags(raw, where)
  if (res.issues.length > 0) throw new LibraryEditError(400, res.issues.join('；'))
  return res.tags ?? []
}

/** 严格解析请求里的 skills（undefined = 不改；字符串数组，去重保留顺序；空数组 = 清空） */
function parseSkills(raw: unknown): string[] | undefined {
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

interface Snapshot {
  file: string
  /** null = 原来没有这个文件（回滚时删掉） */
  before: Buffer | null
}

function readBufOrNull(file: string): Buffer | null {
  try {
    return existsSync(file) && statSync(file).isFile() ? readFileSync(file) : null
  } catch {
    return null
  }
}

/** 回滚：把写前的字节原样写回；原来没有的文件删掉。回滚失败只附在错误里，不掩盖主因。 */
function rollback(snapshots: Snapshot[]): string[] {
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

/** 严格解析请求里的 mode（undefined = 不改；只允许在 generated / fixed 间切换） */
function parseMode(raw: unknown): 'generated' | 'fixed' | undefined {
  if (raw === undefined) return undefined
  if (raw === 'generated' || raw === 'fixed') return raw
  throw new LibraryEditError(400, 'mode 仅支持 generated 或 fixed：' + String(raw))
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
  const figuresReq = parseFigures(input.figures)
  const skillsReq = parseSkills(input.skills)
  const modeReq = parseMode(input.mode)
  const templateReq = parseTemplateText(input.templateText)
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
    && figuresReq === undefined
    && skillsReq === undefined
    && modeReq === undefined
    && templateReq === undefined
    && formReq === undefined
    && llmProviderReq === undefined
    && modelReq === undefined
    && reasoningEffortReq === undefined
    && actionReq === undefined
  ) {
    throw new LibraryEditError(400, '没有要改的字段（title / tags / prompt / acceptance / figures / skills / mode / templateText / form / llmProvider / model / reasoningEffort / action 至少给一个）')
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
  if (def.form != null && (modeReq !== undefined || templateReq !== undefined)) {
    throw new LibraryEditError(400, '表单节点暂不支持切换类型或编辑固定模板')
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
  const prevSkills = def.skills ?? []
  const nextSkills = skillsReq !== undefined ? skillsReq : prevSkills
  const prevMode = def.mode ?? null
  const nextMode = modeReq !== undefined ? modeReq : prevMode
  const prevCmd = (def.cmd ?? '').trim()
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

  // 固定模板（snippet）变更准备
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

  if (modeReq === 'generated') {
    nextCmd = ''
    if (prevMode !== 'generated' || prevCmd !== '') changed.push('mode')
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
    return {
      key,
      changed,
      mode: nextMode,
      cmd: nextCmd,
      snippetId: snippetIdOfCmd(nextCmd),
      library: { sha1Before, sha1After: sha1Before },
    }
  }

  const nextVersion = bumpPatch(def.version)
  const rawDef: Record<string, unknown> = { ...(def as unknown as Record<string, unknown>) }
  rawDef.title = nextTitle
  if (nextTags.length === 0) delete rawDef.tags
  else rawDef.tags = nextTags
  rawDef.acceptance = nextAcceptance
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
    return {
      key,
      changed,
      mode: nextDef.mode ?? null,
      cmd: nextDef.cmd ?? '',
      snippetId: snippetIdOfCmd(nextDef.cmd),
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
  const output = '_源/表单_' + id + '.md'

  const rawDef: Record<string, unknown> = {
    schema: 'dsh-node/1',
    key,
    version: '1.0.0',
    id,
    title,
    kind: 'process',
    mode: 'question',
    output,
    acceptance: [],
    form,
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

  const mNodesBefore = manifestBefore.nodes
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

export type CreateNodeKind = 'generated' | 'fixed' | 'form'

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

const safePathSeg = (s: string, fallback: string): string =>
  s.replace(/[^\u4e00-\u9fa5A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || fallback

const sortRecordKeys = <T>(obj: Record<string, T>): Record<string, T> => {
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

function allocUniqueKey(usedKeys: Set<string>, groupSeg: string, titleSeg: string): string {
  let key = groupSeg + '/' + titleSeg
  let suffix = 2
  while (usedKeys.has(key)) {
    key = groupSeg + '/' + titleSeg + '-' + String(suffix)
    suffix += 1
  }
  return safeKey(key)
}

function prepareNewSnippet(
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

/** 内部共用：原子新增一个节点（md/snippet → json → _index.json → nodes.manifest.json + 校验与失败回滚） */
async function writeNewScenarioNode(opts: {
  nodesDir: string
  manifestFile: string
  snippetDir?: string
  key: string
  rawDef: Record<string, unknown>
  mdText: string | null
  snippetWrite: ReturnType<typeof prepareNewSnippet> | null
}): Promise<{ nextDef: NodeDef; sha1Before: string; sha1After: string }> {
  const { nodesDir, manifestFile, key, rawDef, mdText, snippetWrite } = opts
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

/**
 * 扩展新建节点：支持 `generated`（生成类）/ `fixed`（固定模板）/ `form`（表单类）。
 * 兼容旧调用：未传 `nodeKind` 但传了 `form` 时按 `form` 处理。
 */
export async function createScenarioNode(input: ScenarioNodeCreateInput): Promise<ScenarioNodeCreateResult> {
  const nodeKind: CreateNodeKind = input.nodeKind ?? (input.form !== undefined ? 'form' : 'generated')
  if (nodeKind !== 'generated' && nodeKind !== 'fixed' && nodeKind !== 'form') {
    throw new LibraryEditError(400, 'nodeKind 只支持 generated / fixed / form')
  }
  if (nodeKind === 'form') {
    const title = parseTitle(input.title)
    if (title === undefined) throw new LibraryEditError(400, '标题不能为空')
    const defaultForm = input.form ?? {
      title,
      exposeVars: true,
      fields: [{ key: 'custom.summary', label: '主要内容', type: 'text', required: true }],
    }
    const r = await createScenarioFormNode({
      nodesDir: input.nodesDir,
      manifestFile: input.manifestFile,
      group: input.group,
      title,
      form: defaultForm,
    })
    return { ...r, nodeKind: 'form' }
  }

  const title = parseTitle(input.title)
  if (title === undefined) throw new LibraryEditError(400, '标题不能为空')
  const tagsReq = parseTagsInput(input.tags, '新建节点')
  const skillsReq = parseSkills(input.skills)
  const acceptanceReq = parseAcceptance(input.acceptance)
  const rawGroup = typeof input.group === 'string' && input.group.trim() !== '' ? input.group.trim() : '00-自定义节点'
  const groupSeg = safePathSeg(rawGroup, '00-自定义节点')
  const titleSeg = safePathSeg(title, 'node')

  const lib = await loadNodeLibrary(input.nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能新建')
  const usedIds = new Set<string>([...lib.defs.map((d) => d.id), ...Object.keys(lib.index.bindings)])
  const usedKeys = new Set<string>(lib.defs.map((d) => d.key))
  const id = allocShortNodeId(usedIds)
  const key = allocUniqueKey(usedKeys, groupSeg, titleSeg)
  const output = '_源/内容源/节/' + id + '_' + titleSeg + '.md'

  if (nodeKind === 'fixed') {
    const tplRaw = typeof input.templateText === 'string' ? input.templateText : ''
    const snippetWrite = prepareNewSnippet(input.nodesDir, input.snippetDir, id, title, tplRaw)
    const rawDef: Record<string, unknown> = {
      schema: 'dsh-node/1',
      key,
      version: '1.0.0',
      id,
      title,
      kind: 'section',
      mode: 'fixed',
      cmd: 'snippet:' + snippetWrite.id,
      output,
      acceptance: acceptanceReq ?? [],
      ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
      ...(skillsReq != null && skillsReq.length > 0 ? { skills: skillsReq } : {}),
    }
    const { sha1Before, sha1After } = await writeNewScenarioNode({
      nodesDir: input.nodesDir,
      manifestFile: input.manifestFile,
      snippetDir: input.snippetDir,
      key,
      rawDef,
      mdText: null,
      snippetWrite,
    })
    return { key, id, title, output, nodeKind: 'fixed', snippetId: snippetWrite.id, library: { sha1Before, sha1After } }
  }

  const promptRaw = typeof input.prompt === 'string' && input.prompt.trim() !== ''
    ? input.prompt
    : ('# ' + title + '\n\n## 【表达逻辑】\n\n请围绕「' + title + '」展开撰写。\n')
  const mdText = normalizePrompt(promptRaw, title)
  const rawDef: Record<string, unknown> = {
    schema: 'dsh-node/1',
    key,
    version: '1.0.0',
    id,
    title,
    kind: 'section',
    mode: 'generated',
    output,
    acceptance: acceptanceReq ?? [],
    ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
    ...(skillsReq != null && skillsReq.length > 0 ? { skills: skillsReq } : {}),
  }
  const { sha1Before, sha1After } = await writeNewScenarioNode({
    nodesDir: input.nodesDir,
    manifestFile: input.manifestFile,
    key,
    rawDef,
    mdText,
    snippetWrite: null,
  })
  return { key, id, title, output, nodeKind: 'generated', library: { sha1Before, sha1After } }
}

export interface ScenarioNodeBatchCreateItem {
  nodeKind?: 'generated' | 'fixed'
  group?: string
  title: string
  prompt?: string
  templateText?: string
  tags?: unknown
  skills?: unknown
  acceptance?: unknown
}

export interface ScenarioNodeBatchCreateInput {
  nodesDir: string
  manifestFile: string
  snippetDir?: string
  items: readonly ScenarioNodeBatchCreateItem[]
}

export interface ScenarioNodeBatchCreateResult {
  created: Array<{ key: string; id: string; title: string; output: string; nodeKind: 'generated' | 'fixed'; snippetId?: string }>
  library: { sha1Before: string; sha1After: string }
}

/**
 * 原子批量新建多个生成类/固定模板节点：
 *  - 整批仅加载与校验一次节点库、一次性写入所有节点文件 + `_index.json` + `nodes.manifest.json`；
 *  - 任一校验或写盘失败时自动完整回滚全部新旧文件，绝不留半截库。
 */
export async function batchCreateScenarioNodes(
  input: ScenarioNodeBatchCreateInput,
): Promise<ScenarioNodeBatchCreateResult> {
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new LibraryEditError(400, '批量新建至少需要 1 个节点')
  }
  const lib = await loadNodeLibrary(input.nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能新建')
  const beforeIssueTexts = new Set(lib.issues.map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).map(issueText))

  const indexPath = absOf(input.nodesDir, '_index.json')
  const indexTextBefore = readTextOrThrow(indexPath, '_index.json')
  const manifestTextBefore = readTextOrThrow(input.manifestFile, '节点库清单')

  let manifestBefore: unknown
  try {
    manifestBefore = JSON.parse(manifestTextBefore)
  } catch (e) {
    throw new LibraryEditError(400, 'nodes.manifest.json 不是合法 JSON：' + oneLine(e instanceof Error ? e.message : String(e)))
  }
  if (!isRecord(manifestBefore) || manifestBefore.schema !== MANIFEST_SCHEMA || !isRecord(manifestBefore.nodes)) {
    throw new LibraryEditError(400, 'nodes.manifest.json 形状不对')
  }

  const usedIds = new Set<string>([...lib.defs.map((d) => d.id), ...Object.keys(lib.index.bindings)])
  const usedKeys = new Set<string>(lib.defs.map((d) => d.key))

  const diskByKey = new Map(lib.defs.map((d) => [d.key, d]))
  const diskKeys = [...diskByKey.keys()].sort()
  const beforeLines: string[] = []
  const diskJsonSha = new Map<string, string>()
  const diskVersion = new Map<string, string>()
  for (const k of diskKeys) {
    const d = diskByKey.get(k) as NodeDef
    const jSha = sha1Of(readFileSync(absOf(input.nodesDir, keyToRelPath(k))))
    diskJsonSha.set(k, jSha)
    diskVersion.set(k, d.version)
    beforeLines.push(k + '\t' + d.version + '\t' + jSha)
  }
  const sha1Before = sha1Of(Buffer.from(beforeLines.join('\n') + '\n', 'utf8'))

  const nextIndexNodes: Record<string, IndexEntryLike> = { ...lib.index.nodes }
  const nextBindings: Record<string, string> = { ...lib.index.bindings }
  const nextManifest = JSON.parse(manifestTextBefore) as Record<string, unknown>
  const nextMNodes = nextManifest.nodes as Record<string, Record<string, unknown>>

  const snapshots: Snapshot[] = [
    { file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') },
    { file: input.manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') },
  ]
  const writes: Array<{ file: string; data: string }> = []
  const created: ScenarioNodeBatchCreateResult['created'] = []
  const createdDefs = new Map<string, NodeDef>()
  const createdJsonShas = new Map<string, string>()
  let addedMdCount = 0

  // 固定模板类节点共用同一份片段索引的增量更新（若批次含 fixed 节点）
  interface BatchSnippetState {
    dir: string
    indexFile: string
    indexBefore: Buffer | null
    rawIdxObj: Record<string, unknown>
    snippetsArr: Array<Record<string, unknown>>
    usedSnippetIds: Set<string>
  }
  const snippetBox: { cur: BatchSnippetState | null } = { cur: null }

  const ensureSnippetState = (): BatchSnippetState => {
    if (snippetBox.cur != null) return snippetBox.cur
    const sDir = resolveLibSnippetDir(input.nodesDir, input.snippetDir)
    const sIndexFile = join(sDir, SNIPPET_INDEX_FILE)
    const sIndexBefore = readBufOrNull(sIndexFile)
    let rawIdxObj: Record<string, unknown> = { version: 1, snippets: [] }
    if (sIndexBefore !== null) {
      try {
        const parsed = JSON.parse(sIndexBefore.toString('utf8'))
        if (isRecord(parsed)) rawIdxObj = parsed
      } catch { /* ignore */ }
    }
    const snippetsArr = Array.isArray(rawIdxObj.snippets) ? [...(rawIdxObj.snippets as Array<Record<string, unknown>>)] : []
    const usedSnippetIds = new Set<string>(snippetsArr.map((x) => String(x?.id ?? '')).filter(Boolean))
    snapshots.push({ file: sIndexFile, before: sIndexBefore })
    snippetBox.cur = { dir: sDir, indexFile: sIndexFile, indexBefore: sIndexBefore, rawIdxObj, snippetsArr, usedSnippetIds }
    return snippetBox.cur
  }

  for (let i = 0; i < input.items.length; i += 1) {
    const item = input.items[i]
    const nodeKind = item.nodeKind === 'fixed' ? 'fixed' : 'generated'
    const title = parseTitle(item.title)
    if (title === undefined) throw new LibraryEditError(400, `第 ${i + 1} 项标题不能为空`)
    const tagsReq = parseTagsInput(item.tags, '新建节点')
    const skillsReq = parseSkills(item.skills)
    const acceptanceReq = parseAcceptance(item.acceptance)
    const rawGroup = typeof item.group === 'string' && item.group.trim() !== '' ? item.group.trim() : '00-自定义节点'
    const groupSeg = safePathSeg(rawGroup, '00-自定义节点')
    const titleSeg = safePathSeg(title, 'node')

    const id = allocShortNodeId(usedIds)
    usedIds.add(id)
    const key = allocUniqueKey(usedKeys, groupSeg, titleSeg)
    usedKeys.add(key)
    const output = '_源/内容源/节/' + id + '_' + titleSeg + '.md'

    let mdText: string | null = null
    let mdRel = ''
    let mdSha1 = ''
    let mdBytes = 0
    let snippetId: string | undefined
    const rawDef: Record<string, unknown> = {
      schema: 'dsh-node/1',
      key,
      version: '1.0.0',
      id,
      title,
      kind: 'section',
      mode: nodeKind,
      output,
      acceptance: acceptanceReq ?? [],
      ...(tagsReq != null && tagsReq.length > 0 ? { tags: tagsReq } : {}),
      ...(skillsReq != null && skillsReq.length > 0 ? { skills: skillsReq } : {}),
    }

    if (nodeKind === 'fixed') {
      const st = ensureSnippetState()
      const rawSafe = safePathSeg(id + '_' + title, id)
      let targetId = 'custom-' + rawSafe
      let n = 2
      while (st.usedSnippetIds.has(targetId)) {
        targetId = 'custom-' + rawSafe + '-' + String(n)
        n += 1
      }
      st.usedSnippetIds.add(targetId)
      const relFile = 'custom/' + targetId + '.md'
      const fileAbs = resolve(st.dir, relFile)
      const tplRaw = typeof item.templateText === 'string' ? item.templateText : ''
      const nextTpl = normalizeTemplateText(tplRaw !== '' ? tplRaw : ('# ' + title + '\n\n请在此编写固定模板正文（支持 {{project.name}} 等变量）。\n'))
      const nextVars = extractTemplateVars(nextTpl)
      const nextMinBytes = Math.max(SNIPPET_MIN_BYTES, Buffer.byteLength(nextTpl, 'utf8'))
      st.snippetsArr.push({ id: targetId, title, file: relFile, vars: nextVars, minBytes: nextMinBytes })
      snapshots.push({ file: fileAbs, before: readBufOrNull(fileAbs) })
      writes.push({ file: fileAbs, data: nextTpl })
      rawDef.cmd = 'snippet:' + targetId
      snippetId = targetId
    } else {
      const promptRaw = typeof item.prompt === 'string' && item.prompt.trim() !== ''
        ? item.prompt
        : ('# ' + title + '\n\n## 【表达逻辑】\n\n请围绕「' + title + '」展开撰写。\n')
      mdText = normalizePrompt(promptRaw, title)
      mdRel = key + '.md'
      const mdBuf = Buffer.from(mdText, 'utf8')
      mdSha1 = sha1Of(mdBuf)
      mdBytes = mdBuf.length
      rawDef.content = { file: mdRel, sha1: mdSha1, bytes: mdBytes }
      addedMdCount += 1
    }

    let nextDef: NodeDef
    try {
      nextDef = parseNodeDef(rawDef, '新建节点 ' + key)
    } catch (e) {
      throw new LibraryEditError(400, `第 ${i + 1} 项新建节点定义校验不过：` + oneLine(e instanceof Error ? e.message : String(e)))
    }
    const jsonAbs = absOf(input.nodesDir, keyToRelPath(key))
    const jsonText = renderNodeDefJson(nextDef)
    const jsonSha1 = sha1Of(Buffer.from(jsonText, 'utf8'))

    if (mdText !== null) {
      const mdAbs = absOf(input.nodesDir, mdRel)
      snapshots.push({ file: mdAbs, before: readBufOrNull(mdAbs) })
      writes.push({ file: mdAbs, data: mdText })
    }
    snapshots.push({ file: jsonAbs, before: readBufOrNull(jsonAbs) })
    writes.push({ file: jsonAbs, data: jsonText })

    nextIndexNodes[key] = {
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
    nextBindings[nextDef.id] = key
    nextMNodes[key] = {
      version: nextDef.version,
      title: nextDef.title,
      kind: nextDef.kind,
      card: nextDef.card ?? '',
      mode: nextDef.mode ?? null,
      jsonSha1,
      mdSha1,
    }
    createdDefs.set(key, nextDef)
    createdJsonShas.set(key, jsonSha1)
    created.push({ key, id, title, output, nodeKind, ...(snippetId != null ? { snippetId } : {}) })
  }

  if (snippetBox.cur != null) {
    writes.push({
      file: snippetBox.cur.indexFile,
      data: JSON.stringify({ ...snippetBox.cur.rawIdxObj, snippets: snippetBox.cur.snippetsArr }, null, 2) + '\n',
    })
  }

  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecordKeys(nextIndexNodes),
    bindings: sortRecordKeys(nextBindings),
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => {
    const createdDef = createdDefs.get(k)
    const ver = createdDef != null ? createdDef.version : String(diskVersion.get(k) ?? '')
    const sha = createdJsonShas.get(k) ?? String(diskJsonSha.get(k) ?? '')
    return k + '\t' + ver + '\t' + sha
  })
  const sha1AfterExpected = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))
  nextManifest.librarySha1 = sha1AfterExpected

  const nextCounts = {
    defs: lib.defs.length + created.length,
    md: lib.defs.filter((d) => d.content !== undefined).length + addedMdCount,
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

  writes.push({ file: indexPath, data: indexTextAfter })
  writes.push({ file: input.manifestFile, data: manifestTextAfter })

  try {
    for (let wi = 0; wi < writes.length; wi += 1) {
      const w = writes[wi]
      mkdirSync(dirname(w.file), { recursive: true })
      const tmp = w.file + '.tmp.' + String(process.pid) + '.' + String(Date.now()) + '.' + String(wi)
      try {
        writeFileSyncRetry(tmp, w.data, 'utf8')
        renameSyncRetry(tmp, w.file)
      } catch (writeErr) {
        try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch { /* ignore */ }
        throw writeErr
      }
    }
    const verifiedLib = await loadNodeLibrary(input.nodesDir)
    const newIssues = verifiedLib.issues.filter((iss) => !beforeIssueTexts.has(issueText(iss)))
    if (newIssues.length > 0) {
      throw new LibraryEditError(500, '写盘后读库新增 ' + String(newIssues.length) + ' 个问题：' + newIssues.slice(0, 5).map(issueText).join('；'))
    }
    if (verifiedLib.index === null) throw new LibraryEditError(500, '写盘后 _index.json 读不出来')
    const newIndexIssues = checkNodeIndex(verifiedLib.index, verifiedLib.defs).filter((iss) => !beforeIndexTexts.has(issueText(iss)))
    if (newIndexIssues.length > 0) {
      throw new LibraryEditError(500, '写盘后 _index.json 与库新增不一致：' + newIndexIssues.slice(0, 5).map(issueText).join('；'))
    }
    const verifiedByKey = new Map(verifiedLib.defs.map((d) => [d.key, d]))
    for (const [k, expDef] of createdDefs) {
      const def = verifiedByKey.get(k)
      if (def == null) throw new LibraryEditError(500, '写盘后库里找不到节点：' + k)
      if (def.title !== expDef.title || def.version !== expDef.version) {
        throw new LibraryEditError(500, '写盘后节点标题/版本与预期不一致：' + k)
      }
    }
    return { created, library: { sha1Before, sha1After: sha1AfterExpected } }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '写盘失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已把原内容写回' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}

/**
 * 复制节点：完整复制原节点的提示词、技能、自查清单、附加产物、模式/模板或表单结构，
 * 自动分配不冲突的 id 与 key，原子落盘并校验。
 */
export async function duplicateScenarioNode(input: ScenarioNodeDuplicateInput): Promise<ScenarioNodeCreateResult> {
  const sourceKey = safeKey(input.sourceKey)
  const detail = await readScenarioNodeDetail(input.nodesDir, sourceKey, input.snippetDir)
  const src = detail.def
  const lib = await loadNodeLibrary(input.nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能复制')

  const nextTitle = parseTitle(input.title) ?? (src.title + '（副本）')
  const srcGroup = sourceKey.includes('/') ? sourceKey.slice(0, sourceKey.indexOf('/')) : '00-自定义节点'
  const rawGroup = typeof input.group === 'string' && input.group.trim() !== '' ? input.group.trim() : srcGroup
  const groupSeg = safePathSeg(rawGroup, '00-自定义节点')
  const titleSeg = safePathSeg(nextTitle, 'copy')

  const usedIds = new Set<string>([...lib.defs.map((d) => d.id), ...Object.keys(lib.index.bindings)])
  const usedKeys = new Set<string>(lib.defs.map((d) => d.key))
  const isForm = src.hasForm && src.form != null
  const isFixed = !isForm && src.mode === 'fixed'
  const id = allocShortNodeId(usedIds)
  const key = allocUniqueKey(usedKeys, groupSeg, titleSeg)
  const output = isForm
    ? '_源/表单_' + id + '.md'
    : '_源/内容源/节/' + id + '_' + titleSeg + '.md'

  let snippetWrite: ReturnType<typeof prepareNewSnippet> | null = null
  let cmd = src.cmd
  if (isFixed && detail.snippetId !== '') {
    snippetWrite = prepareNewSnippet(input.nodesDir, input.snippetDir, id, nextTitle, detail.templateText)
    cmd = 'snippet:' + snippetWrite.id
  }

  let formCopy: UnitForm | undefined
  if (isForm) {
    formCopy = parseUnitForm(JSON.parse(JSON.stringify(src.form)), '复制表单 ' + key)
    formCopy.title = nextTitle
  }

  const mdText = !isForm && !isFixed && detail.prompt.trim() !== ''
    ? normalizePrompt(detail.prompt, nextTitle)
    : (!isForm && !isFixed && src.hasMd ? normalizePrompt('# ' + nextTitle + '\n', nextTitle) : null)

  const rawDef: Record<string, unknown> = {
    schema: 'dsh-node/1',
    key,
    version: '1.0.0',
    id,
    title: nextTitle,
    ...(src.tags.length > 0 ? { tags: [...src.tags] } : {}),
    kind: src.kind,
    ...(src.mode != null ? { mode: src.mode } : {}),
    ...(cmd !== '' ? { cmd } : {}),
    output,
    acceptance: [...src.acceptance],
    ...(src.figures.length > 0 ? { figures: [...src.figures] } : {}),
    ...(src.skills.length > 0 ? { skills: [...src.skills] } : {}),
    ...(src.llmProvider != null ? { llmProvider: src.llmProvider } : {}),
    ...(src.model != null ? { model: src.model } : {}),
    ...(src.reasoningEffort != null ? { reasoningEffort: src.reasoningEffort } : {}),
    ...(src.action.trim() !== '' ? { action: src.action } : {}),
    ...(formCopy != null ? { form: formCopy } : {}),
  }

  const { sha1Before, sha1After } = await writeNewScenarioNode({
    nodesDir: input.nodesDir,
    manifestFile: input.manifestFile,
    snippetDir: input.snippetDir,
    key,
    rawDef,
    mdText,
    snippetWrite,
  })
  return {
    key,
    id,
    title: nextTitle,
    output,
    nodeKind: isForm ? 'form' : isFixed ? 'fixed' : 'generated',
    ...(formCopy != null ? { form: formCopy } : {}),
    ...(snippetWrite != null ? { snippetId: snippetWrite.id } : {}),
    library: { sha1Before, sha1After },
  }
}

/**
 * 安全删除节点：
 *  1. 强制扫描所有关联框架文件，若任一框架仍引用该 key 或 id，抛 409 并列出框架名拒绝删除；
 *  2. 原子删除 `<key>.json` 与 `<key>.md`，同步从 `_index.json` 与 `nodes.manifest.json` 移除并重算 `librarySha1`；
 *  3. 写后跑 `loadNodeLibrary()` + `checkNodeIndex()` 校验，失败自动回滚恢复原文件。
 */
export async function deleteScenarioNode(input: ScenarioNodeDeleteInput): Promise<ScenarioNodeDeleteResult> {
  const key = safeKey(input.key)
  const nodesDir = input.nodesDir
  const manifestFile = input.manifestFile
  const lib = await loadNodeLibrary(nodesDir)
  if (lib.index === null) throw new LibraryEditError(400, '节点库没有可用的 _index.json，不能删除')
  const def = lib.defs.find((d) => d.key === key)
  if (def == null) throw new LibraryEditError(404, '节点库里没有这个 key：' + key)

  // 1) 强制框架引用安全检查
  const referencedBy: string[] = []
  for (const fw of input.frameworkFiles ?? []) {
    if (!existsSync(fw.file)) continue
    try {
      const parsed = JSON.parse(readFileSync(fw.file, 'utf8')) as {
        name?: unknown
        slots?: Array<{ id?: unknown; key?: unknown; deps?: unknown }>
      }
      const slots = Array.isArray(parsed?.slots) ? parsed.slots : []
      const hit = slots.some((s) =>
        s != null && (
          s.key === key
          || s.id === def.id
          || (Array.isArray(s.deps) && s.deps.includes(def.id))
        ),
      )
      if (hit) {
        const label = typeof parsed?.name === 'string' && parsed.name.trim() !== '' ? parsed.name.trim() : fw.name
        if (!referencedBy.includes(label)) referencedBy.push(label)
      }
    } catch {
      // 坏框架文件按保守策略跳过（不影响其它框架检查）
    }
  }
  if (referencedBy.length > 0) {
    throw new LibraryEditError(
      409,
      '节点「' + def.title + '（' + def.id + '）」仍被以下框架引用，不能删除：' + referencedBy.join('、'),
    )
  }

  const beforeIssueTexts = new Set(lib.issues.filter((i) => i.key !== key).map(issueText))
  const beforeIndexTexts = new Set(checkNodeIndex(lib.index, lib.defs).filter((i) => i.key !== key).map(issueText))

  const jsonAbs = absOf(nodesDir, keyToRelPath(key))
  const mdAbs = absOf(nodesDir, key + '.md')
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

  const nextNodesMap = { ...lib.index.nodes }
  delete nextNodesMap[key]
  const nextBindings: Record<string, string> = {}
  for (const [bid, bkey] of Object.entries(lib.index.bindings)) {
    if (bkey === key || bid === def.id) continue
    nextBindings[bid] = bkey
  }
  const nextIndexObj: Record<string, unknown> = {
    schema: lib.index.schema,
    framework: lib.index.framework,
    nodes: sortRecordKeys(nextNodesMap),
    bindings: sortRecordKeys(nextBindings),
  }
  if (lib.index.defects !== undefined) nextIndexObj.defects = lib.index.defects
  const indexTextAfter = JSON.stringify(nextIndexObj, null, 2) + '\n'

  const nextManifest = JSON.parse(manifestTextBefore) as Record<string, unknown>
  const nextMNodes = nextManifest.nodes as Record<string, Record<string, unknown>>
  delete nextMNodes[key]
  const afterKeys = Object.keys(nextMNodes).sort()
  const afterLines = afterKeys.map((k) => k + '\t'
    + String(diskVersion.get(k) ?? '') + '\t'
    + String(diskJsonSha.get(k) ?? ''))
  const sha1AfterExpected = sha1Of(Buffer.from(afterLines.join('\n') + '\n', 'utf8'))
  nextManifest.librarySha1 = sha1AfterExpected

  const remainDefs = lib.defs.filter((d) => d.key !== key)
  const nextCounts = {
    defs: remainDefs.length,
    md: remainDefs.filter((d) => d.content !== undefined).length,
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
    { file: mdAbs, before: readBufOrNull(mdAbs) },
    { file: indexPath, before: Buffer.from(indexTextBefore, 'utf8') },
    { file: manifestFile, before: Buffer.from(manifestTextBefore, 'utf8') },
  ]

  try {
    if (existsSync(mdAbs)) rmSync(mdAbs, { force: true })
    if (existsSync(jsonAbs)) rmSync(jsonAbs, { force: true })
    for (const w of [
      { file: indexPath, data: indexTextAfter },
      { file: manifestFile, data: manifestTextAfter },
    ]) {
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
    if (after.index === null) throw new LibraryEditError(500, '删除后 _index.json 读不回来')
    if (after.defs.some((d) => d.key === key)) throw new LibraryEditError(500, '删除后节点仍存在：' + key)
    const newLibIssues = after.issues.map(issueText).filter((t) => !beforeIssueTexts.has(t))
    if (newLibIssues.length > 0) {
      throw new LibraryEditError(500, '删除后节点库校验新增问题：' + newLibIssues.slice(0, 3).join('；'))
    }
    const newIdxIssues = checkNodeIndex(after.index, after.defs).map(issueText).filter((t) => !beforeIndexTexts.has(t))
    if (newIdxIssues.length > 0) {
      throw new LibraryEditError(500, '删除后索引校验新增问题：' + newIdxIssues.slice(0, 3).join('；'))
    }
    return { key, id: def.id, title: def.title, library: { sha1Before, sha1After: sha1AfterExpected } }
  } catch (e) {
    const why = e instanceof LibraryEditError ? e.message : '删除失败：' + oneLine(e instanceof Error ? e.message : String(e))
    const failed = rollback(snapshots)
    const tail = failed.length === 0 ? '已把原文件恢复' : '回滚也有 ' + String(failed.length) + ' 个文件失败：' + failed.join('；')
    if (e instanceof LibraryEditError) throw new LibraryEditError(e.status, why + '；' + tail)
    throw new LibraryEditError(500, why + '；' + tail)
  }
}

/**
 * 提示词全文检索（只读）：扫描节点库 `<key>.md` 与固定模板片段正文，
 * 大小写不敏感匹配 `q`，返回 `key -> 命中上下文片段（<= 80 字）`。
 */
export async function searchScenarioNodePrompts(
  nodesDir: string,
  rawQuery: string,
  snippetDir?: string,
): Promise<Record<string, string>> {
  const q = rawQuery.trim()
  if (q === '') return {}
  const needle = q.toLowerCase()
  const lib = await loadNodeLibrary(nodesDir)
  let snipIdx: ReturnType<typeof loadSnippetIndex> | null = null
  try {
    snipIdx = loadSnippetIndex(resolveLibSnippetDir(nodesDir, snippetDir))
  } catch {
    snipIdx = null
  }
  const matches: Record<string, string> = {}
  const makeExcerpt = (text: string, idx: number, len: number): string => {
    const flat = text.replace(/\s+/g, ' ')
    const flatIdx = flat.toLowerCase().indexOf(needle)
    const pos = flatIdx >= 0 ? flatIdx : Math.min(idx, flat.length)
    const half = Math.max(12, Math.floor((80 - len) / 2))
    const start = Math.max(0, pos - half)
    const end = Math.min(flat.length, start + 80)
    let out = flat.slice(start, end).trim()
    if (start > 0) out = '…' + out
    if (end < flat.length) out = out + '…'
    return out.length > 80 ? out.slice(0, 79) + '…' : out
  }

  for (const def of lib.defs) {
    let text = ''
    if (def.content !== undefined) {
      text = await loadNodeMd(nodesDir, def.key)
    }
    const sid = snippetIdOfCmd(def.cmd)
    if (sid !== '' && snipIdx != null) {
      const ent = snipIdx.byId.get(sid)
      if (ent != null) {
        try {
          const tpl = readFileSync(ent.file, 'utf8')
          text = text !== '' ? text + '\n' + tpl : tpl
        } catch { /* ignore */ }
      }
    }
    if (text === '') continue
    const hit = text.toLowerCase().indexOf(needle)
    if (hit >= 0) {
      matches[def.key] = makeExcerpt(text, hit, q.length)
    }
  }
  return matches
}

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

interface ParsedPromptDoc {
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



