/**
 * 节点库只读视图（`node` 层）：`<nodesDir>/_index.json` 与 `<key>.md` 的只读解析与缓存。
 *
 * 从 `briefkit.ts` 拆出的纯 `node` 层只读能力：
 *  - `readNodeIndexBindings(nodesDir)`：读 `_index.json` 的 `bindings` / `nodes[].md` / `version`；
 *  - `openLibrary(scenario)`：场景 → 节点库视图（null = 没场景 / 没配 `units.nodesDir`）；
 *  - `libraryTemplateOf(lib, id)`：库视图 + 节点 id → `key/template/templateError`；
 *  - `templatePromptOf(template)`：模板态正文（只认节点库 md，不再回落节卡）。
 *
 * 边界约束：只依赖 `node:fs`/`node:path`/`./scenepath.js`/`./template.js` 与 `import type { Scenario }`，
 * 绝不值依赖 `scene`/`project`/`schedule`。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { resolveFrom } from './scenepath.js'
import type { Scenario } from './scenario.js'
import { parseNodeTemplate, renderPrompt, type NodeTemplate } from './template.js'

/** 库文件的读盘指纹：mtimeMs + 字节数（同毫秒内改内容也能感知） */
interface FileStamp { mtimeMs: number; size: number }

interface CachedValue<T> extends FileStamp { value: T }

/**
 * 一次库解析的结果（`openLibrary` / `readNodeIndexBindings` 的返回）。
 *
 * `bindings: null` = `_index.json` 读不到（原因在 `error`），不是"库是空的"；
 * `mdByKey[key] === ''` = 这个节点本来就没有正文快照（q20/s134），属正常态。
 */
export interface LibraryView {
  /** 节点库目录（`openLibrary` 里已按场景目录解析成绝对路径） */
  dir: string
  /** id → key；读不到时为 null（原因在 error） */
  bindings: Record<string, string> | null
  /** key → md 相对文件名（空串 = 该节点本来就没有 md） */
  mdByKey: Record<string, string>
  /**
   * key → 库里记的节点版本（`_index.json` 的 `nodes[key].version`；缺/坏为空串）。
   * B2 内容联动用它显示"库里是哪一版"，与 `lock.nodes[key].version` 对得上才是同一代。
   * 注意这是**库的账**：md 文件被改而索引没重生时，版本不变、内容已变（内容对比以文件 sha1 为准）。
   */
  versionByKey: Record<string, string>
  /** 库索引读不到的原因；空串 = 一切正常 */
  error: string
}

/** `_index.json` 缓存：只读端点每次请求都会读，按 mtimeMs + size 失效 */
const nodeIndexCache = new Map<string, CachedValue<LibraryView>>()
/** 模板缓存：库一改下一次请求就生效 */
const nodeTemplateCache = new Map<string, CachedValue<NodeTemplate>>()

function stampOf(file: string): FileStamp | null {
  try {
    const st = statSync(file)
    return st.isFile() ? { mtimeMs: st.mtimeMs, size: st.size } : null
  } catch { return null }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * 读 `_index.json` 的 `bindings` / `nodes[].md`。**不抛**：缺文件 / 坏 JSON / 形状不对
 * 都只回 `bindings:null` + `error`，由调用方如实标 `templateError`
 * （库是外部资产，读不到不许把端点打成 500）。
 */
export function readNodeIndexBindings(nodesDir: string): LibraryView {
  const dir = nodesDir.trim()
  const file = join(dir, '_index.json')
  const stamp = stampOf(file)
  if (stamp == null) return { dir, bindings: null, mdByKey: {}, versionByKey: {}, error: '节点库索引不存在：' + file }
  const hit = nodeIndexCache.get(file)
  if (hit != null && hit.mtimeMs === stamp.mtimeMs && hit.size === stamp.size) return hit.value

  let value: LibraryView
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const record = raw != null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null
    const b = record?.bindings
    if (b == null || typeof b !== 'object' || Array.isArray(b)) {
      value = { dir, bindings: null, mdByKey: {}, versionByKey: {}, error: '节点库索引没有 bindings 对象：' + file }
    } else {
      const bindings: Record<string, string> = {}
      for (const [id, key] of Object.entries(b as Record<string, unknown>)) {
        if (typeof key === 'string' && key.trim() !== '') bindings[id] = key
      }
      // nodes{key:{md,version}}：md 为空串 = 该节点本来就没有正文快照（q20/s134），不是"文件丢了"
      const mdByKey: Record<string, string> = {}
      const versionByKey: Record<string, string> = {}
      const n = record?.nodes
      if (n != null && typeof n === 'object' && !Array.isArray(n)) {
        for (const [key, entry] of Object.entries(n as Record<string, unknown>)) {
          const rec = entry != null && typeof entry === 'object' && !Array.isArray(entry)
            ? entry as Record<string, unknown>
            : {}
          mdByKey[key] = typeof rec.md === 'string' ? rec.md : ''
          versionByKey[key] = typeof rec.version === 'string' ? rec.version.trim() : ''
        }
      }
      value = { dir, bindings, mdByKey, versionByKey, error: '' }
    }
  } catch (e) {
    value = { dir, bindings: null, mdByKey: {}, versionByKey: {}, error: '节点库索引解析失败：' + file + '：' + errText(e) }
  }
  nodeIndexCache.set(file, { ...stamp, value })
  return value
}

/**
 * 场景 → 节点库视图（每波 / 每请求调一次；读 `_index.json`，md 到用的时候才读）。
 *
 * `null` 只有两种情况：没有场景包（板子没绑/解析失败）、场景没配 `units.nodesDir`。
 * **同步**实现：`buildBoard` 在 routes 里也是同步调用，改成 async 会牵动本批不动的建板链路
 * （`await` 一个非 Promise 值在调用方仍然合法，B1b 的 driver 直接 `await openLibrary(...)` 即可）。
 */
export function openLibrary(scenario: Scenario | null): LibraryView | null {
  if (scenario == null) return null
  const raw = (scenario.units?.nodesDir ?? '').trim()
  if (raw === '') return null
  return readNodeIndexBindings(resolveFrom(scenario.dir, raw))
}

/**
 * 推导全局节点库兜底目录（`<dataRoot>/library/nodes`）：
 * 优先检查显式 `dataRoot/library/nodes`，再依次检查每个 `scenarioRoots` 的 `resolve(root, '..', 'library', 'nodes')`，
 * 仅当目录下 `_index.json` 真实存在时命中返回。
 */
export function fallbackGlobalNodesDir(scenarioRoots?: readonly string[], dataRoot?: string): string | null {
  const candidates: string[] = []
  const seen = new Set<string>()
  const push = (dir: string): void => {
    const abs = resolve(dir)
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(abs)
  }
  if (typeof dataRoot === 'string' && dataRoot.trim() !== '') {
    push(join(dataRoot.trim(), 'library', 'nodes'))
  }
  if (Array.isArray(scenarioRoots)) {
    for (const root of scenarioRoots) {
      if (typeof root !== 'string' || root.trim() === '') continue
      push(resolve(root.trim(), '..', 'library', 'nodes'))
    }
  }
  for (const dir of candidates) {
    if (existsSync(join(dir, '_index.json'))) return dir
  }
  return null
}

/**
 * 统一解析导入与存量补匹配使用的真实节点库目录（共享单源）：
 *  1. 若指定了有效场景且其 `units.nodesDir` 指向存在 `_index.json` 的目录 → 使用该场景 `nodesDir`；
 *  2. 否则优先使用 `fallbackGlobalNodesDir(scenarioRoots, dataRoot)`（优先 `<dataRoot>/library/nodes`）；
 *  3. 最后兜底 `pluginNodesDir`（通常为 `join(resolvePluginRootFrom(import.meta.url), 'library', 'nodes')`）。
 */
export function resolveNodesDir(opts: {
  scenario?: Scenario | null
  scenarioRoots?: readonly string[]
  dataRoot?: string
  pluginNodesDir?: string
}): string {
  if (opts.scenario != null) {
    const raw = (opts.scenario.units?.nodesDir ?? '').trim()
    if (raw !== '') {
      const scDir = resolveFrom(opts.scenario.dir, raw)
      if (existsSync(join(scDir, '_index.json'))) return scDir
    }
  }
  const globalDir = fallbackGlobalNodesDir(opts.scenarioRoots, opts.dataRoot)
  if (globalDir != null) return globalDir
  return (opts.pluginNodesDir ?? '').trim()
}

/**
 * 场景 → 节点库视图（带全局节点库兜底）：
 *  - 若 `scenario != null`，严格沿用原口径打开 `scenario.units.nodesDir`（未配 `nodesDir` 仍返回 `null`）；
 *  - 若 `scenario == null`（场景改名/未同步/无场景项目），自动兜底检查 `<dataRoot>/library/nodes/_index.json`，
 *    存在即打开全局节点库，保证节点配置页与派工仍可正常读取全部节点提示词模板。
 */
export function openLibraryWithFallback(
  scenario: Scenario | null,
  scenarioRoots?: readonly string[],
  dataRoot?: string,
): LibraryView | null {
  if (scenario != null) return openLibrary(scenario)
  const globalDir = fallbackGlobalNodesDir(scenarioRoots, dataRoot)
  if (globalDir == null) return null
  return readNodeIndexBindings(globalDir)
}

/** 一次库解析的结果（`key` 即使没模板也保留，便于界面显示"绑到哪一节但文件不在"） */
export interface NodeLibraryTemplate {
  key: string | null
  template: NodeTemplate | null
  /** 库/模板读不到的原因；空串 = 一切正常 */
  templateError: string
}

export const NO_NODES_DIR = '场景没有配置 units.nodesDir（节点库目录）：这一节没有提示词'

/** 找不到绑定场景且本机无全局节点库时的清晰错误文案（不误报 NO_NODES_DIR） */
export function missingScenarioMessage(scenarioName?: string): string {
  const clean = typeof scenarioName === 'string' ? scenarioName.trim() : ''
  const label = clean !== '' ? '「' + clean + '」' : ''
  return '未找到项目绑定的场景' + label + '（可能已改名或未同步到本机），且本机无全局节点库'
}

/**
 * 节点 id → 库模板：`_index.json` 的 `bindings[id]` 得 key，再读 `<nodesDir>/<key>.md` → `parseNodeTemplate`。
 * 任一环出错都返回 `template:null` + `templateError`，**不抛**（图节点/q20/库没同步到本机是常态）。
 */
export function libraryTemplateOf(lib: LibraryView | null, id: string, missingError?: string): NodeLibraryTemplate {
  if (lib == null) {
    return { key: null, template: null, templateError: missingError != null && missingError !== '' ? missingError : NO_NODES_DIR }
  }
  const index = lib
  if (index.bindings == null) return { key: null, template: null, templateError: index.error }
  const rawKey = (index.bindings[id] ?? '').trim()
  if (rawKey === '') {
    return { key: null, template: null, templateError: '节点库没有节点 ' + id + ' 的绑定（_index.json 的 bindings）' }
  }
  // 索引明确写了 md:''（q20/s134 这类本来就没有正文快照的节点）→ 无模板是正常态，不是读失败
  const mdRel = index.mdByKey[rawKey]
  if (mdRel != null && mdRel.trim() === '') return { key: rawKey, template: null, templateError: '' }
  // key 是章节路径式（`第1章-项目概述/编制依据`）：拆段拼路径，顺带挡住越界/Windows 非法字符
  const parts = rawKey.replace(/\\/g, '/').split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..' || /[:*?"<>|\u0000-\u001f]/.test(p))) {
    return { key: rawKey, template: null, templateError: '节点库绑定的 key 非法（不能当相对路径）：' + rawKey }
  }
  const file = join(index.dir, ...parts) + '.md'
  const stamp = stampOf(file)
  if (stamp == null) return { key: rawKey, template: null, templateError: '节点模板不存在：' + file }
  const hit = nodeTemplateCache.get(file)
  if (hit != null && hit.mtimeMs === stamp.mtimeMs && hit.size === stamp.size) {
    return { key: rawKey, template: hit.value, templateError: '' }
  }
  try {
    const template = parseNodeTemplate(readFileSync(file, 'utf8'))
    nodeTemplateCache.set(file, { ...stamp, value: template })
    return { key: rawKey, template, templateError: '' }
  } catch (e) {
    return { key: rawKey, template: null, templateError: '节点模板读取失败：' + file + '：' + errText(e) }
  }
}

/**
 * 模板态下的提示词（`/unit/instruction` / `/unit/brief` / `/content/diff` 的正文）：
 * **只认节点库 md 渲染**，渲染不出就返回空串（2026-11-23 起不再回落节卡）。
 * 空串的含义是"这一节没有可用的提示词"，由调用方报原因；不要在这里偷偷补一份旧卡。
 */
export function templatePromptOf(template: NodeTemplate | null): string {
  return template == null ? '' : renderPrompt(template)
}
