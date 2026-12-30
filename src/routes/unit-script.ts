/**
 * 节点「脚本直出」配置与内存干跑试运行路由组（adapter 层）。
 *
 * 包含：
 *  - GET    /unit/script
 *  - POST   /unit/script
 *  - DELETE /unit/script
 *  - POST   /unit/script/test
 *  - GET    /unit/library-preset
 *  - POST   /unit/library-reset
 *  - POST   /library/scenario-node/script-test
 *
 * 同时导出同源业务服务函数供工作台助手（`src/host-tools/`）直接复用，严禁两套实现。
 */

import { existsSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'

import type { UnitForm, UnitLibraryKind, UnitLibraryPresetResponse, UnitLibraryResetResponse, UnitMode } from '../api.js'
import { hasFreezeEvidence, type Board, type Unit } from '../schema.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { resolveBoardScenario, type Scenario } from '../scenario.js'
import { existingMaterials, resolveMaterials } from '../materials.js'
import { isSafeTemplateId, listTemplateVars, loadSnippetIndex, removeProjectTemplateText } from '../snippet.js'
import { isSafeInstructionId, removeInstructionText } from '../instruction.js'
import { formatFormPresetSummary, parseUnitForm } from '../formschema.js'
import {
  NO_NODES_DIR,
  libraryTemplateOf,
  missingScenarioMessage,
  openLibraryWithFallback,
  templatePromptOf,
  type LibraryView,
} from '../libview.js'
import { keyToRelPath, parseNodeDef, type NodeDef } from '../nodes.js'
import { buildXlsxBuffer } from '../xlsxgen.js'
import { parseXlsxBuffer, renderXlsxToMarkdown } from '../xlsxparse.js'
import { readScenarioNodeDetail, LibraryEditError } from '../libraryedit.js'
import {
  SCRIPT_CMD_PREFIX,
  SCRIPT_MAX_BYTES,
  collectUnitScriptDepsSummary,
  executeUnitScript,
  isSafeUnitScriptFileId,
  isScriptCmd,
  projectScriptPath,
  readLibraryScriptText,
  readProjectScriptText,
  removeProjectScriptText,
  scriptIdOfCmd,
  validateUnitScriptSyntax,
  writeProjectScriptText,
  type ScriptDepSummary,
} from '../scriptrunner.js'
import {
  assetRootOf,
  errText,
  readBody,
  sameOrigin,
  scenarioEditTarget,
  scenarioNodesDir,
  scenarioTemplateVarsOf,
  sendErr,
  sendJson,
  snippetDirFor,
  targetOf,
  type RouteDeps,
  type RouteHandler,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

const PREVIEW_MAX_CHARS = 12_000

export interface ScriptOutputPreview {
  rel: string
  bytes: number
  preview: string
  truncated: boolean
}

export interface ScriptTestRunResponse {
  ok: boolean
  elapsedMs: number
  logs: string[]
  mainOutput: ScriptOutputPreview | null
  products: ScriptOutputPreview[]
  error?: string
  line?: number
  column?: number
  sampleUsed?: string
}

export interface ProjectUnitScriptView {
  ok: true
  id: string
  mode: string | null
  cmd: string
  isScript: boolean
  source: string
  code: string
  hasOverride: boolean
  libText: string
  scriptId: string
  scriptError: string
  path: string
  deps: ScriptDepSummary[]
  products: string[]
  vars: ReturnType<typeof listTemplateVars>
}

function buildOutputPreview(rel: string, buf: Buffer): ScriptOutputPreview {
  const ext = extname(rel).toLowerCase()
  let rawText = ''
  if (ext === '.xlsx') {
    try {
      const wb = parseXlsxBuffer(buf)
      rawText = renderXlsxToMarkdown(wb, { maxRowsPerSheet: 60, maxChars: PREVIEW_MAX_CHARS })
    } catch {
      rawText = `[Excel 二进制文件，${buf.length} 字节]`
    }
  } else if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.pdf' || ext === '.docx' || ext === '.zip') {
    rawText = `[二进制文件 ${ext}，${buf.length} 字节]`
  } else {
    rawText = buf.toString('utf8').replace(/^\uFEFF/, '')
  }
  const truncated = rawText.length > PREVIEW_MAX_CHARS
  return {
    rel,
    bytes: buf.length,
    preview: truncated ? rawText.slice(0, PREVIEW_MAX_CHARS) + '\n…（预览已截断）' : rawText,
    truncated,
  }
}

function declaredProductsOf(unit: Pick<Unit, 'products' | 'figures'>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const list of [unit.products, unit.figures]) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const s = String(item ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
      if (s === '') continue
      const k = s.toLowerCase()
      if (seen.has(k)) continue
      seen.add(k)
      out.push(s)
    }
  }
  return out
}

function resolveGlobalLibraryNodesAndSnippets(deps: RouteDeps, rawDir: string): {
  ok: true
  scenario: Scenario | null
  nodesDir: string
  snippetDir: string
} | {
  ok: false
  code: number
  error: string
} {
  if (rawDir !== '') {
    const target = scenarioEditTarget(rawDir, deps.scenarioRoots)
    if (!target.ok) return { ok: false, code: target.code, error: target.error }
    const nodesDir = scenarioNodesDir(target.scenario)
    const sDir = snippetDirFor(deps, target.scenario, nodesDir)
    return { ok: true, scenario: target.scenario, nodesDir, snippetDir: sDir }
  }
  const dataRoot = assetRootOf(deps)
  const nodesDir = join(dataRoot, 'library', 'nodes')
  const sDir = snippetDirFor(deps, null, nodesDir)
  return { ok: true, scenario: null, nodesDir, snippetDir: sDir }
}

const NO_LIBRARY_BINDING_MSG = '这一节在节点库中没有对应定义（可能是项目内手工新建的节点）'

interface ResolvedUnitLibraryDef {
  sc: Scenario | null
  libView: LibraryView | null
  nodesDir: string
  snippetDir: string
  key: string | null
  def: NodeDef | null
  missingErr: string
  issue: string
}

function classifyLibraryDefKind(def: NodeDef): UnitLibraryKind {
  if (def.form != null) return 'form'
  if (def.mode === 'fixed' && isScriptCmd(def.cmd)) return 'script'
  if (def.mode === 'fixed') return 'fixed'
  return 'generated'
}

/**
 * 统一解析项目单节点在绑定场景（含全局节点库 fallback）中的真实库定义。
 * 不抛异常：库目录缺失/索引损坏/无绑定/定义文件损坏均以 `def: null` + 清晰 `issue` 返回。
 */
function resolveProjectUnitLibraryDef(deps: RouteDeps, board: Board, id: string): ResolvedUnitLibraryDef {
  const sc = resolveBoardScenario(board, deps.scenarioRoots)
  const missingErr = sc == null ? missingScenarioMessage(board.scenario?.name) : NO_NODES_DIR
  const libView = openLibraryWithFallback(sc, deps.scenarioRoots, assetRootOf(deps))
  if (libView == null) {
    return { sc, libView: null, nodesDir: '', snippetDir: '', key: null, def: null, missingErr, issue: missingErr }
  }
  const nodesDir = libView.dir
  const snippetDir = snippetDirFor(deps, sc, nodesDir)
  if (libView.bindings == null) {
    return {
      sc,
      libView,
      nodesDir,
      snippetDir,
      key: null,
      def: null,
      missingErr,
      issue: libView.error || '节点库索引读取失败',
    }
  }
  const key = (libView.bindings[id] ?? '').trim()
  if (key === '') {
    return {
      sc,
      libView,
      nodesDir,
      snippetDir,
      key: null,
      def: null,
      missingErr,
      issue: NO_LIBRARY_BINDING_MSG,
    }
  }
  let rel = ''
  try {
    rel = keyToRelPath(key)
  } catch (e) {
    return {
      sc,
      libView,
      nodesDir,
      snippetDir,
      key,
      def: null,
      missingErr,
      issue: '节点库绑定的 key 非法：' + errText(e),
    }
  }
  const defFile = join(nodesDir, ...rel.split('/'))
  if (!existsSync(defFile)) {
    return {
      sc,
      libView,
      nodesDir,
      snippetDir,
      key,
      def: null,
      missingErr,
      issue: '节点库定义文件不存在：' + key + '.json',
    }
  }
  try {
    const raw: unknown = JSON.parse(readFileSync(defFile, 'utf8'))
    const def = parseNodeDef(raw, defFile)
    return { sc, libView, nodesDir, snippetDir, key, def, missingErr, issue: '' }
  } catch (e) {
    return {
      sc,
      libView,
      nodesDir,
      snippetDir,
      key,
      def: null,
      missingErr,
      issue: '节点库定义解析失败：' + errText(e),
    }
  }
}

/** 读取项目单节点在节点库中的真实预设（生成类 / 固定模板 / 脚本直出 / 表单四类统一同源） */
export async function readProjectUnitLibraryPreset(
  deps: RouteDeps,
  project: string,
  id: string,
): Promise<UnitLibraryPresetResponse | { ok: false; code: number; error: string }> {
  if (project === '' || id === '') return { ok: false, code: 400, error: '需要 dialog、id' }
  return await withLock(project, () => {
    let loaded
    try {
      loaded = load(project)
    } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, code: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: errText(e) }
    }
    const node = loaded.board.nodes.find((n) => n.id === id)
    if (node == null) return { ok: false as const, code: 404, error: '节点不存在：' + id }
    if (node.type !== 'task') return { ok: false as const, code: 400, error: '模块节点没有节点库预设（只有任务节点有）：' + id }

    const resolved = resolveProjectUnitLibraryDef(deps, loaded.board, id)
    if (resolved.def == null || resolved.key == null) {
      return {
        ok: true as const,
        id,
        hasLibraryDef: false,
        libraryKey: resolved.key,
        libraryKind: null,
        libraryCmd: '',
        libraryText: '',
        libraryForm: null,
        libraryIssue: resolved.issue || NO_LIBRARY_BINDING_MSG,
      }
    }

    const def = resolved.def
    const key = resolved.key
    const libraryKind = classifyLibraryDefKind(def)
    const libraryCmd = (def.cmd ?? '').trim()
    let libraryText = ''
    let libraryForm: UnitForm | null = null
    let libraryIssue = ''

    if (libraryKind === 'generated') {
      const tpl = libraryTemplateOf(resolved.libView, id, resolved.missingErr)
      libraryText = templatePromptOf(tpl.template)
      if (tpl.templateError !== '') libraryIssue = tpl.templateError
    } else if (libraryKind === 'fixed') {
      const snippetId = libraryCmd.startsWith('snippet:') ? libraryCmd.slice('snippet:'.length).trim() : ''
      if (snippetId !== '') {
        if (resolved.snippetDir === '') {
          libraryIssue = '未配置模板片段库目录'
        } else {
          try {
            const idx = loadSnippetIndex(resolved.snippetDir)
            const ent = idx.byId.get(snippetId)
            if (ent != null) libraryText = readFileSync(ent.file, 'utf8')
            else libraryIssue = '节点库片段索引里没有 id：' + snippetId
          } catch (e) {
            libraryIssue = errText(e)
          }
        }
      }
      if (libraryText === '' && typeof def.config === 'string' && def.config.trim() !== '') {
        libraryText = def.config
        if (snippetId === '') libraryIssue = ''
      }
    } else if (libraryKind === 'script') {
      const scriptId = scriptIdOfCmd(libraryCmd)
      if (scriptId === '') {
        libraryIssue = '节点库定义了脚本直出但缺少脚本编号（cmd）'
      } else if (resolved.snippetDir === '') {
        libraryIssue = '未配置节点库脚本目录'
      } else {
        try {
          const libCode = readLibraryScriptText(resolved.snippetDir, scriptId)
          if (libCode != null) libraryText = libCode
          else libraryIssue = '节点库中未找到脚本文件：scripts/' + scriptId + '.js'
        } catch (e) {
          libraryIssue = errText(e)
        }
      }
    } else if (libraryKind === 'form') {
      try {
        libraryForm = parseUnitForm(def.form, '节点库 ' + key + ' 的 form')
        libraryText = formatFormPresetSummary(libraryForm)
      } catch (e) {
        libraryForm = null
        libraryIssue = '节点库表单结构解析失败：' + errText(e)
      }
    }

    return {
      ok: true as const,
      id,
      hasLibraryDef: true,
      libraryKey: key,
      libraryKind,
      libraryCmd,
      libraryText,
      libraryForm,
      libraryIssue,
    }
  })
}

/** 全节点类型通用「按节点库重置」（整节形态 + 核心预设配置还原并清理全部本地覆盖文件，路由与助手同源调用） */
export async function resetProjectUnitToLibrary(
  deps: RouteDeps,
  opts: { project: string; id: string; actor?: string },
): Promise<UnitLibraryResetResponse | { ok: false; code: number; error: string }> {
  const { project, id } = opts
  if (project === '' || id === '') return { ok: false, code: 400, error: '需要 dialog、id' }
  return await withLock(project, () => {
    let loaded
    try {
      loaded = load(project)
    } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, code: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: errText(e) }
    }
    const node = loaded.board.nodes.find((n) => n.id === id)
    if (node == null) return { ok: false as const, code: 404, error: '节点不存在：' + id }
    if (node.type !== 'task') return { ok: false as const, code: 400, error: '模块节点不能按节点库重置（只有任务节点可以）：' + id }
    if (node.status === 'doing') {
      return { ok: false as const, code: 409, error: '这一节正在运行中，先「中止本节」再按节点库重置' }
    }

    const resolved = resolveProjectUnitLibraryDef(deps, loaded.board, id)
    if (resolved.def == null || resolved.key == null) {
      return {
        ok: false as const,
        code: 400,
        error: '该节点在节点库中没有对应预设定义，无法按节点库重置',
      }
    }

    const def = resolved.def
    const key = resolved.key
    const libraryKind = classifyLibraryDefKind(def)

    let parsedLibForm: UnitForm | null = null
    if (def.form != null) {
      try {
        parsedLibForm = parseUnitForm(def.form, '节点库 ' + key + ' 的 form')
      } catch (e) {
        return { ok: false as const, code: 400, error: '节点库表单预设解析失败，无法重置：' + errText(e) }
      }
    }

    // 清理项目侧全部内容覆盖文件（安全容错，仅删除项目覆盖，绝不碰已填表单业务数据文件）
    if (isSafeInstructionId(id)) {
      try { removeInstructionText(project, id) } catch { /* ignore */ }
    }
    if (isSafeTemplateId(id)) {
      try { removeProjectTemplateText(project, id) } catch { /* ignore */ }
    }
    if (isSafeUnitScriptFileId(id)) {
      try { removeProjectScriptText(project, id) } catch { /* ignore */ }
    }

    const now = new Date().toISOString()
    const prevMode = String(node.mode ?? '').trim()
    const libMode = String(def.mode ?? '').trim()
    const libCmd = String(def.cmd ?? '').trim()
    const libCfg = String(def.config ?? '').trim()

    if (parsedLibForm != null) {
      node.form = parsedLibForm
      delete node.formCustom
      if (def.mode === 'question' || def.mode === 'fixed' || def.mode === 'generated') node.mode = def.mode
      else delete node.mode
      if (libCmd !== '') node.cmd = def.cmd
      else delete node.cmd
      if (libCfg !== '') node.config = def.config
      else delete node.config
    } else {
      if (def.mode === 'question' || def.mode === 'fixed' || def.mode === 'generated') node.mode = def.mode
      else delete node.mode
      if (libCmd !== '') node.cmd = def.cmd
      else delete node.cmd
      if (libCfg !== '') node.config = def.config
      else delete node.config
      if (prevMode === 'fixed' && (libMode === 'generated' || libMode === '') && node.status === 'blocked') {
        node.status = 'planned'
        delete node.phase
        node.owner = null
        node.lease = null
        node.lastReject = null
        if (!hasFreezeEvidence(node)) delete node.baseline
      }
    }
    node.updatedAt = now

    save(project, loaded.board, { actor: opts.actor ?? 'human:library-reset' })
    appendEvent(project, { kind: 'unit_library_reset', id, libraryKey: key, libraryKind })
    invalidateStateSnapshot(project)
    try { deps.cloudDaemon?.notifyLocalProjectWrite(project) } catch { /* ignore */ }

    const effectiveMode: UnitMode = node.mode ?? 'generated'
    return {
      ok: true as const,
      id,
      libraryKey: key,
      libraryKind,
      mode: effectiveMode,
      cmd: node.cmd ?? '',
    }
  })
}

/** 读取项目单节点的直出脚本详情与依赖文件摘要（路由与助手同源调用） */
export async function readProjectUnitScriptState(
  deps: RouteDeps,
  project: string,
  id: string,
): Promise<ProjectUnitScriptView | { ok: false; code: number; error: string }> {
  if (project === '' || id === '') return { ok: false, code: 400, error: '需要 dialog、id' }
  return await withLock(project, () => {
    let loaded
    try {
      loaded = load(project)
    } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, code: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: errText(e) }
    }
    const node = loaded.board.nodes.find((n) => n.id === id)
    if (node == null) return { ok: false as const, code: 404, error: '节点不存在：' + id }
    if (node.type !== 'task') return { ok: false as const, code: 400, error: '模块节点不能配置直出脚本（只有任务节点可以）：' + id }
    if (!isSafeUnitScriptFileId(id)) {
      return { ok: false as const, code: 400, error: '节点 id 含路径分隔符或非法字符，不能当脚本文件名：' + id }
    }
    const sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
    let overrideText: string | null = null
    try {
      overrideText = readProjectScriptText(project, id)
    } catch (e) {
      return { ok: false as const, code: 500, error: '读取项目脚本覆盖文件失败：' + errText(e) }
    }
    const hasOverride = overrideText != null && overrideText.trim() !== ''
    const cmd = (node.cmd ?? '').trim()
    const scriptId = scriptIdOfCmd(cmd)
    let libText: string | null = null
    let scriptError = ''
    if (scriptId !== '') {
      const nodesDir = sc != null ? scenarioNodesDir(sc) : ''
      const sDir = snippetDirFor(deps, sc, nodesDir)
      if (sDir === '') {
        if (!hasOverride) scriptError = '未配置节点库脚本目录'
      } else {
        try {
          libText = readLibraryScriptText(sDir, scriptId)
          if (libText == null && !hasOverride) scriptError = '节点库中未找到脚本文件：scripts/' + scriptId + '.js'
        } catch (e) {
          if (!hasOverride) scriptError = errText(e)
        }
      }
    }
    let source = 'none'
    let code = ''
    if (hasOverride) {
      source = 'project-override'
      code = overrideText as string
    } else if (libText != null) {
      source = SCRIPT_CMD_PREFIX + scriptId
      code = libText
    }
    const isScript = node.mode === 'fixed' && (isScriptCmd(cmd) || hasOverride)
    const depsSummary = collectUnitScriptDepsSummary(project, loaded.board, node, { dataRoot: assetRootOf(deps) })
    const vars = listTemplateVars({ project, board: loaded.board, unit: node, scenario: sc, dataRoot: assetRootOf(deps) })
    return {
      ok: true as const,
      id,
      mode: node.mode ?? null,
      cmd,
      isScript,
      source,
      code,
      hasOverride,
      libText: libText ?? '',
      scriptId,
      scriptError,
      path: projectScriptPath(project, id),
      deps: depsSummary,
      products: declaredProductsOf(node),
      vars,
    }
  })
}

/** 保存或切换项目单节点的直出脚本（路由与助手同源调用） */
export async function saveProjectUnitScript(
  deps: RouteDeps,
  opts: {
    project: string
    id: string
    code?: string
    reset?: boolean
    mode?: 'script' | 'fixed' | 'generated'
    actor?: string
  },
): Promise<{
  ok: true
  id: string
  mode: string | null
  cmd: string
  source: string
  bytes: number
  removed: boolean
} | { ok: false; code: number; error: string; extra?: Record<string, unknown> }> {
  const { project, id } = opts
  if (project === '' || id === '') return { ok: false, code: 400, error: '需要 dialog、id' }
  const hasCode = typeof opts.code === 'string'
  const codeText = hasCode ? (opts.code as string) : ''
  const reset = opts.reset === true
  const modeReq = opts.mode
  if (!hasCode && !reset && modeReq === undefined) {
    return { ok: false, code: 400, error: '需要 code / reset / mode 至少一项' }
  }
  if (hasCode && !reset && codeText.trim() !== '') {
    const bytes = Buffer.byteLength(codeText, 'utf8')
    if (bytes > SCRIPT_MAX_BYTES) {
      return {
        ok: false,
        code: 400,
        error: `脚本源码超长：${bytes} 字节，上限 ${SCRIPT_MAX_BYTES} 字节`,
        extra: { bytes, limit: SCRIPT_MAX_BYTES },
      }
    }
    const syn = validateUnitScriptSyntax(codeText)
    if (!syn.ok) {
      return {
        ok: false,
        code: 400,
        error: syn.error ?? '脚本语法校验未通过',
        extra: {
          ...(syn.line != null ? { line: syn.line } : {}),
          ...(syn.column != null ? { column: syn.column } : {}),
        },
      }
    }
  }

  return await withLock(project, () => {
    let loaded
    try {
      loaded = load(project)
    } catch (e) {
      const code = (e as { code?: string }).code
      return { ok: false as const, code: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: errText(e) }
    }
    const node = loaded.board.nodes.find((n) => n.id === id)
    if (node == null) return { ok: false as const, code: 404, error: '节点不存在：' + id }
    if (node.type !== 'task') return { ok: false as const, code: 400, error: '模块节点不能配置直出脚本（只有任务节点可以）：' + id }
    if (node.form != null && (modeReq !== undefined || hasCode)) {
      return { ok: false as const, code: 400, error: '表单节点暂不支持切换为脚本直出' }
    }
    if (!isSafeUnitScriptFileId(id)) {
      return { ok: false as const, code: 400, error: '节点 id 含路径分隔符或非法字符，不能当脚本文件名：' + id }
    }
    if (node.status === 'doing' && modeReq !== undefined) {
      return { ok: false as const, code: 409, error: '这一节正在运行中，先「中止本节」再切换节点类型' }
    }

    let boardChanged = false
    const now = new Date().toISOString()
    const effectiveModeReq = modeReq ?? (hasCode && !reset && codeText.trim() !== '' ? 'script' : undefined)

    // 显式按节点库重置（reset: true）防误删保护：节点库无非空默认脚本时拒绝删除项目本地脚本
    if (reset) {
      const curCmd = (node.cmd ?? '').trim()
      const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_') || 'unit'
      const effectiveCmd = effectiveModeReq === 'script'
        ? (isScriptCmd(curCmd) && scriptIdOfCmd(curCmd) !== '' ? curCmd : (SCRIPT_CMD_PREFIX + safeId))
        : curCmd
      const scriptId = scriptIdOfCmd(effectiveCmd)
      const sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
      const nodesDir = sc != null ? scenarioNodesDir(sc) : ''
      const sDir = snippetDirFor(deps, sc, nodesDir)
      let libText: string | null = null
      if (scriptId !== '' && sDir !== '') {
        try {
          libText = readLibraryScriptText(sDir, scriptId)
        } catch {
          libText = null
        }
      }
      if (libText == null || libText.trim() === '') {
        return { ok: false as const, code: 400, error: '当前节点在节点库中没有默认脚本，无法按节点库重置' }
      }
    }

    if (effectiveModeReq === 'script') {
      const curCmd = (node.cmd ?? '').trim()
      const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_') || 'unit'
      const targetCmd = isScriptCmd(curCmd) && scriptIdOfCmd(curCmd) !== ''
        ? curCmd
        : (SCRIPT_CMD_PREFIX + safeId)
      if (node.mode !== 'fixed' || curCmd !== targetCmd) {
        node.mode = 'fixed'
        node.cmd = targetCmd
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
      // 切到脚本直出时清理残留的固定模板覆盖文件，避免混淆
      try { removeProjectTemplateText(project, id) } catch { /* ignore */ }
    } else if (effectiveModeReq === 'fixed') {
      const curCmd = (node.cmd ?? '').trim()
      const safeId = id.replace(/[^A-Za-z0-9._-]/g, '_') || 'unit'
      const targetCmd = curCmd !== '' && !isScriptCmd(curCmd) ? curCmd : ('snippet:' + safeId)
      if (node.mode !== 'fixed' || curCmd !== targetCmd) {
        node.mode = 'fixed'
        node.cmd = targetCmd
        node.waitsHuman = false
        node.updatedAt = now
        boardChanged = true
      }
      try { removeProjectScriptText(project, id) } catch { /* ignore */ }
    } else if (effectiveModeReq === 'generated') {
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
      save(project, loaded.board, { actor: opts.actor ?? 'human:script' })
    }

    let source = 'project-override'
    let bytes = 0
    let removed = false
    if (reset || (hasCode && codeText.trim() === '')) {
      try {
        removed = removeProjectScriptText(project, id)
      } catch (e) {
        return { ok: false as const, code: 500, error: '删除项目脚本覆盖失败：' + errText(e) }
      }
      source = isScriptCmd(node.cmd) ? String(node.cmd).trim() : 'none'
      appendEvent(project, { kind: 'unit_script', id, bytes: 0, mode: 'reset' })
    } else if (hasCode) {
      try {
        bytes = writeProjectScriptText(project, id, codeText)
      } catch (e) {
        return { ok: false as const, code: 500, error: '写入项目脚本覆盖失败：' + errText(e) }
      }
      source = 'project-override'
      appendEvent(project, { kind: 'unit_script', id, bytes, mode: 'save' })
    } else if (boardChanged) {
      appendEvent(project, { kind: 'unit_script', id, mode: effectiveModeReq ?? node.mode ?? 'generated', action: 'switch' })
    }

    invalidateStateSnapshot(project)
    try { deps.cloudDaemon?.notifyLocalProjectWrite(project) } catch { /* ignore */ }
    return {
      ok: true as const,
      id,
      mode: node.mode ?? null,
      cmd: node.cmd ?? '',
      source,
      bytes,
      removed,
    }
  })
}

/** 项目级纯内存干跑试运行（绝不写盘、绝不改板子；路由与助手同源调用） */
export async function dryRunProjectUnitScript(
  deps: RouteDeps,
  opts: { project: string; id: string; code?: string },
): Promise<ScriptTestRunResponse | { ok: false; code: number; error: string }> {
  const { project, id } = opts
  if (project === '' || id === '') return { ok: false, code: 400, error: '需要 dialog、id' }
  let loaded
  try {
    loaded = load(project)
  } catch (e) {
    const code = (e as { code?: string }).code
    return { ok: false, code: code === 'BOARD_NOT_FOUND' ? 404 : 500, error: errText(e) }
  }
  const node = loaded.board.nodes.find((n) => n.id === id)
  if (node == null) return { ok: false, code: 404, error: '节点不存在：' + id }
  if (node.type !== 'task') return { ok: false, code: 400, error: '模块节点不支持试运行脚本：' + id }

  const sc = resolveBoardScenario(loaded.board, deps.scenarioRoots)
  let code = typeof opts.code === 'string' ? opts.code : ''
  if (code.trim() === '') {
    const ov = readProjectScriptText(project, id)
    if (ov != null && ov.trim() !== '') {
      code = ov
    } else {
      const sid = scriptIdOfCmd(node.cmd)
      if (sid !== '') {
        const nodesDir = sc != null ? scenarioNodesDir(sc) : ''
        const sDir = snippetDirFor(deps, sc, nodesDir)
        const lib = sDir !== '' ? readLibraryScriptText(sDir, sid) : null
        if (lib != null) code = lib
      }
    }
  }
  if (code.trim() === '') {
    return { ok: false, code: 400, error: '脚本内容为空，请先编写脚本再试运行' }
  }

  const mats = existingMaterials(resolveMaterials(project, node, { board: loaded.board, scenario: sc }))
    .map((m) => ({ rel: m.rel, abs: m.abs, name: m.name }))

  const res = await executeUnitScript(code, {
    project,
    board: loaded.board,
    unit: node,
    scenario: sc,
    dataRoot: assetRootOf(deps),
    materials: mats,
    buildXlsxBuffer,
  })

  const mainRel = (node.output ?? '').trim() || `${node.id}.md`
  return {
    ok: res.ok,
    elapsedMs: res.elapsedMs,
    logs: res.logs,
    mainOutput: res.mainOutput != null ? buildOutputPreview(mainRel, res.mainOutput) : null,
    products: res.products.map((p) => buildOutputPreview(p.rel, p.buf)),
    ...(res.error != null ? { error: res.error } : {}),
    ...(res.line != null ? { line: res.line } : {}),
    ...(res.column != null ? { column: res.column } : {}),
  }
}

/** 节点库级纯内存干跑试运行（支持可选 sampleDialog 样本项目；路由与助手同源调用） */
export async function dryRunLibraryNodeScript(
  deps: RouteDeps,
  opts: { dir?: string; key: string; code?: string; sampleDialog?: string },
): Promise<ScriptTestRunResponse | { ok: false; code: number; error: string }> {
  const key = String(opts.key ?? '').trim()
  if (key === '') return { ok: false, code: 400, error: '需要 key（节点库 key）' }
  const target = resolveGlobalLibraryNodesAndSnippets(deps, String(opts.dir ?? '').trim())
  if (!target.ok) return target
  if (target.nodesDir === '') return { ok: false, code: 400, error: '场景没有配置节点库目录（units.nodesDir）' }

  let view
  try {
    view = await readScenarioNodeDetail(target.nodesDir, key, target.snippetDir)
  } catch (e) {
    if (e instanceof LibraryEditError) return { ok: false, code: e.status, error: e.message }
    return { ok: false, code: 500, error: '读节点失败：' + errText(e) }
  }

  const code = typeof opts.code === 'string' && opts.code.trim() !== '' ? opts.code : view.scriptText
  if (code.trim() === '') {
    return { ok: false, code: 400, error: '脚本内容为空，请先编写脚本再试运行' }
  }

  const sampleDialog = String(opts.sampleDialog ?? '').trim()
  if (sampleDialog !== '') {
    if (!existsSync(sampleDialog)) {
      return { ok: false, code: 404, error: '测试样本项目目录不存在：' + sampleDialog }
    }
    let loaded
    try {
      loaded = load(sampleDialog)
    } catch (e) {
      return { ok: false, code: 400, error: '测试样本项目读取失败：' + errText(e) }
    }
    const sampleSc = resolveBoardScenario(loaded.board, deps.scenarioRoots) ?? target.scenario
    const matchedNode = loaded.board.nodes.find((n) => n.type === 'task' && n.id === view.def.id)
      ?? loaded.board.nodes.find((n) => n.type === 'task' && n.title === view.def.title)
    const unitForRun: Unit = matchedNode != null
      ? {
        ...matchedNode,
        ...(view.def.figures.length > 0 && (!Array.isArray(matchedNode.figures) || matchedNode.figures.length === 0)
          ? { figures: [...view.def.figures] }
          : {}),
      }
      : {
        id: view.def.id,
        type: 'task',
        parent: null,
        title: view.def.title,
        status: 'planned',
        mode: 'fixed',
        cmd: view.def.cmd,
        output: view.def.output,
        figures: [...view.def.figures],
        deps: [],
        acceptance: [...view.def.acceptance],
        scope: [],
      }
    const mats = existingMaterials(resolveMaterials(sampleDialog, unitForRun, { board: loaded.board, scenario: sampleSc }))
      .map((m) => ({ rel: m.rel, abs: m.abs, name: m.name }))
    const res = await executeUnitScript(code, {
      project: sampleDialog,
      board: loaded.board,
      unit: unitForRun,
      scenario: sampleSc,
      dataRoot: assetRootOf(deps),
      materials: mats,
      buildXlsxBuffer,
    })
    const mainRel = (unitForRun.output ?? '').trim() || view.def.output || `${view.def.id}.md`
    return {
      ok: res.ok,
      elapsedMs: res.elapsedMs,
      logs: res.logs,
      mainOutput: res.mainOutput != null ? buildOutputPreview(mainRel, res.mainOutput) : null,
      products: res.products.map((p) => buildOutputPreview(p.rel, p.buf)),
      sampleUsed: sampleDialog,
      ...(res.error != null ? { error: res.error } : {}),
      ...(res.line != null ? { line: res.line } : {}),
      ...(res.column != null ? { column: res.column } : {}),
    }
  }

  // 无样本项目：语法校验 + 基于场景示例变量的空依赖内存干跑
  const sampleVars: Record<string, string> = {}
  if (target.scenario != null && target.nodesDir !== '') {
    for (const it of scenarioTemplateVarsOf(target.nodesDir, target.scenario)) {
      sampleVars[it.key] = it.currentValue
    }
  }
  if (!sampleVars['project.name']) sampleVars['project.name'] = '示例项目'
  sampleVars['unit.id'] = view.def.id
  sampleVars['unit.title'] = view.def.title

  const syntheticUnit: Unit = {
    id: view.def.id,
    type: 'task',
    parent: null,
    title: view.def.title,
    status: 'planned',
    mode: 'fixed',
    cmd: view.def.cmd,
    output: view.def.output,
    figures: [...view.def.figures],
    deps: [],
    acceptance: [...view.def.acceptance],
    scope: [],
  }
  const syntheticBoard: Board = {
    formatVersion: 2,
    version: 1,
    plan: { name: sampleVars['project.name'], goal: '' },
    nodes: [syntheticUnit],
  }
  const res = await executeUnitScript(code, {
    project: '',
    board: syntheticBoard,
    unit: syntheticUnit,
    scenario: target.scenario,
    varsOverride: sampleVars,
    materials: [],
    buildXlsxBuffer,
  })
  const mainRel = view.def.output || `${view.def.id}.md`
  return {
    ok: res.ok,
    elapsedMs: res.elapsedMs,
    logs: res.logs,
    mainOutput: res.mainOutput != null ? buildOutputPreview(mainRel, res.mainOutput) : null,
    products: res.products.map((p) => buildOutputPreview(p.rel, p.buf)),
    sampleUsed: '',
    ...(res.error != null ? { error: res.error } : {}),
    ...(res.line != null ? { line: res.line } : {}),
    ...(res.column != null ? { column: res.column } : {}),
  }
}

export function createUnitScriptHandlers(ctx: { deps: RouteDeps }): RouteHandler[] {
  const { deps } = ctx
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/script',
      run: async (_req, res, u) => {
        const project = u.searchParams.get('dialog') ?? ''
        const id = u.searchParams.get('id') ?? ''
        const r = await readProjectUnitScriptState(deps, project, id)
        if (!r.ok) return sendErr(res, r.code, r.error)
        return sendJson(res, 200, r)
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/script',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const modeReq = body.mode === 'script' || body.mode === 'fixed' || body.mode === 'generated'
          ? (body.mode as 'script' | 'fixed' | 'generated')
          : undefined
        if (body.mode !== undefined && modeReq === undefined) {
          return sendErr(res, 400, 'mode 仅支持 script / fixed / generated')
        }
        const r = await saveProjectUnitScript(deps, {
          project,
          id,
          code: typeof body.code === 'string' ? body.code : undefined,
          reset: body.reset === true,
          mode: modeReq,
          actor: 'human:script',
        })
        if (!r.ok) return sendErr(res, r.code, r.error, r.extra)
        return sendJson(res, 200, r)
      },
    },
    {
      match: (method, sub) => method === 'DELETE' && sub === '/unit/script',
      run: async (req, res) => {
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
            return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, errText(e))
          }
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task') return sendErr(res, 400, '模块节点不能配置直出脚本：' + id)
          if (!isSafeUnitScriptFileId(id)) return sendErr(res, 400, '节点 id 非法：' + id)
          let removed = false
          try {
            removed = removeProjectScriptText(project, id)
          } catch (e) {
            return sendErr(res, 500, '删除项目脚本覆盖失败：' + errText(e))
          }
          appendEvent(project, { kind: 'unit_script', id, bytes: 0, mode: 'reset' })
          invalidateStateSnapshot(project)
          return sendJson(res, 200, { ok: true, removed })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/script/test',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const code = typeof body.code === 'string' ? body.code : undefined
        const r = await dryRunProjectUnitScript(deps, { project, id, code })
        if ('code' in r) return sendErr(res, r.code, r.error)
        return sendJson(res, 200, r)
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/library-preset',
      run: async (_req, res, u) => {
        const project = u.searchParams.get('dialog') ?? ''
        const id = u.searchParams.get('id') ?? ''
        const r = await readProjectUnitLibraryPreset(deps, project, id)
        if (!r.ok) return sendErr(res, r.code, r.error)
        return sendJson(res, 200, r)
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/library-reset',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const r = await resetProjectUnitToLibrary(deps, {
          project,
          id,
          actor: 'human:library-reset',
        })
        if (!r.ok) return sendErr(res, r.code, r.error)
        return sendJson(res, 200, r)
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/library/scenario-node/script-test',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const r = await dryRunLibraryNodeScript(deps, {
          dir: typeof body.dir === 'string' ? body.dir.trim() : '',
          key: typeof body.key === 'string' ? body.key.trim() : '',
          code: typeof body.code === 'string' ? body.code : undefined,
          sampleDialog: typeof body.sampleDialog === 'string' ? body.sampleDialog.trim() : undefined,
        })
        if ('code' in r) return sendErr(res, r.code, r.error)
        return sendJson(res, 200, r)
      },
    },
  ]
}
