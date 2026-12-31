/**
 * 取材范围（V1.0）：**唯一**计算"这一节能读什么、按什么顺序读"的地方。
 *
 * 口径（2026-11-23 定；2026-11-26 放宽写范围）：
 *  - 允许读：本节产物、本节 `.work/`、本节材料、上一版（仅打回）、上游 `deps` 产物、本节技能目录；
 *    技能必须自包含（引擎、模板、参考都在本目录内），不展开 SKILL.md 里的 `../` 引用；
 *  - 允许写：项目目录内均可写，仅禁止写出项目目录外以及禁止写 `.plan-board/` 和 `素材库/`（审稿子代理仍保持只读不变）；
 *  - 读侧仍按上述白名单隔离；
 *  - 必读顺序：材料 → 上一版（打回）→ 上游（按 deps 声明顺序）。
 *
 * 消费者（必须同源）：
 *  1. `readscope.buildReadScope()` —— 拍平成闸门用的 roots/files；
 *  2. `packet.ts` 段 3 —— 渲染必读清单；
 *  3. `denialOf()` —— 拒绝文案用 `denyText`。
 *
 * 纯函数 + 只读磁盘（existsSync），不写盘、不碰网络。
 */
import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, posix as pathPosix, resolve } from 'node:path'

import { outputAbs } from './artifact.js'
import { resolveExternalDeps } from './externaldeps.js'
import { formOutputRel } from './form.js'
import { extractKnowledgeIdFromMaterialPath, knowledgeAssetsDirOfMaterialPath } from './knowledge.js'
import { extractOriginalIdFromMaterialPath } from './originals.js'
import type { Unit } from './schema.js'
import { resolveXlsxSidecarPath } from './xlsxparse.js'

/** 一个必读项：标题（人看）+ 绝对路径 + 是否存在 */
export interface ScopeEntry {
  label: string
  abs: string
  exists: boolean
  /** 仅上游依赖条目携带：对应的板子节点 ID */
  nodeId?: string
}

export interface ScopeSpec {
  /** 段 3 的三段，顺序即读取顺序 */
  must: { materials: ScopeEntry[]; prev?: ScopeEntry; upstreams: ScopeEntry[] }
  /** 闸门用：允许读的目录 / 文件（绝对路径） */
  readRoots: string[]
  readFiles: string[]
  /** 闸门用：允许写的目录 / 文件（绝对路径） */
  writeRoots: string[]
  writeFiles: string[]
  /** 闸门用：禁止写的目录（绝对路径，优先级高于 writeRoots，例如 .plan-board/、素材库/） */
  writeDenyRoots: string[]
  /** 闸门用：禁止写的具体文件（绝对路径，优先级高于 writeRoots，例如其他任务节点产物与表单产物） */
  writeDenyFiles?: string[]
  /** 本节允许的技能名（同时用于 skill 工具白名单） */
  skills: string[]
  /** 命中工作台私有版本的技能映射（skillName -> 私有 SKILL.md 绝对路径）；存在时禁止调用全局 skill 工具 */
  privateSkillFiles?: Record<string, string>
  /** F-13：只读模式（审稿子代理：清空写范围与技能，禁写与 shell） */
  readOnly?: boolean
  /** 拒绝文案（与 allow 同源，别另写一句） */
  denyText: string
}

export interface ScopeInput {
  /** 项目根（绝对） */
  project: string
  unit: Pick<Unit, 'id' | 'output' | 'figures' | 'products' | 'deps' | 'externalDeps' | 'skills' | 'lastReject'>
  /** 板子上的全部节点（把 deps 的 id 换成产物路径，并收集其他任务节点产物用于防误覆盖禁写） */
  nodes: ReadonlyArray<Pick<Unit, 'id' | 'output' | 'type' | 'form'> & Partial<Pick<Unit, 'figures' | 'products'>>>
  /** 本节材料（绝对路径，已解析） */
  materials?: readonly string[]
  /** true = 打回重做，上一版进必读 */
  redo?: boolean
  /** false = 不给上游（审稿只读产物 + 材料）；缺省 true */
  includeUpstreams?: boolean
  /** F-13：true = 只读模式（审稿子代理：禁写、禁 shell、清空技能） */
  readOnly?: boolean
  /** 私有工作台数据根目录（可选；用于放行 `<dataRoot>/skills/<name>`） */
  dataRoot?: string
}

/** 技能根目录（与宿主约定一致；宿主设了 `DSH_HOME` 就跟随它，否则 `~/.dsh`） */
export const SKILLS_ROOT = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'skills')

/** 解析工作台私有技能的 SKILL.md 绝对路径；不存在或参数非法时返回空串 */
export function resolvePrivateSkillMd(name: string, dataRoot?: string): string {
  const n = String(name ?? '').trim()
  const dr = String(dataRoot ?? '').trim()
  if (n === '' || dr === '' || /[\\/]/.test(n) || n.includes('..')) return ''
  const md = resolve(dr, 'skills', n, 'SKILL.md')
  return existsSync(md) ? md : ''
}

/**
 * 解析单个声明技能允许读取的目录列表：
 * - 若 `<dataRoot>/skills/<name>`（或其下 `SKILL.md`）存在，仅放行私有目录，从权限层彻底隔绝全局同名旧副本；
 * - 否则回退放行宿主默认 `<SKILLS_ROOT>/<name>`（向下兼容纯全局技能）。
 */
export function skillDirsOf(name: string, dataRoot?: string): string[] {
  const n = String(name ?? '').trim()
  if (n === '' || /[\\/]/.test(n) || n.includes('..')) return []
  const dr = String(dataRoot ?? '').trim()
  if (dr !== '') {
    const privDir = resolve(dr, 'skills', n)
    if (resolvePrivateSkillMd(n, dr) !== '' || existsSync(privDir)) {
      return [privDir]
    }
  }
  return [resolve(SKILLS_ROOT, n)]
}

/** 本节临时目录：产物同目录下的 `.work/<unitId>/`（未传合法 unitId 时回退 `.work/`；合稿跳过、成功后清理） */
export function workDirOf(project: string, output: string | undefined, unitId?: string): string {
  const rel = String(output ?? '').trim()
  if (rel === '') return ''
  const abs = outputAbs(project, rel)
  if (abs === '') return ''
  const base = join(dirname(abs), '.work')
  const safeUnitId = String(unitId ?? '').trim()
  if (safeUnitId === '' || /[\\/]/.test(safeUnitId) || safeUnitId.includes('..')) {
    return base
  }
  return join(base, safeUnitId)
}

const UNC_PREFIX_RE = /^(?:\\\\|\/\/)([^\\/]+)[\\/]([^\\/]+)(.*)$/

function lexicalScopePath(p: string): string {
  const raw = String(p ?? '').trim()
  if (raw === '') return ''
  const unc = UNC_PREFIX_RE.exec(raw)
  if (unc != null) {
    const restRaw = unc[3].replace(/\\/g, '/')
    const restNorm = restRaw === '' ? '' : pathPosix.normalize(restRaw.startsWith('/') ? restRaw : '/' + restRaw)
    const cleanRest = restNorm === '/' ? '' : restNorm.replace(/\/+$/, '')
    return `//${unc[1]}/${unc[2]}${cleanRest}`.toLowerCase()
  }
  return resolve(raw).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function canonicalScopePathInner(p: string, depth: number): string {
  const raw = String(p ?? '').trim()
  if (raw === '') return ''
  const unc = UNC_PREFIX_RE.exec(raw)
  if (unc != null) {
    return lexicalScopePath(raw)
  }
  const lexical = resolve(raw)
  const normOut = (s: string): string => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  if (depth > 16) return normOut(lexical)
  try {
    let cur = lexical
    const tail: string[] = []
    while (true) {
      if (existsSync(cur)) {
        const real = realpathSync(cur)
        const joined = tail.length > 0 ? join(real, ...tail.reverse()) : real
        return normOut(joined)
      }
      // 悬空符号链接/目录联接：existsSync 为 false，但 lstatSync 可识别其目标并继续追踪真实路径
      let linkTarget: string | null = null
      try {
        const lst = lstatSync(cur)
        if (lst.isSymbolicLink()) {
          linkTarget = readlinkSync(cur)
        }
      } catch { /* 不存在或不可访问则继续向上查找 */ }
      if (linkTarget != null) {
        const resolvedTarget = resolve(dirname(cur), linkTarget)
        const nextPath = tail.length > 0 ? join(resolvedTarget, ...tail.reverse()) : resolvedTarget
        return canonicalScopePathInner(nextPath, depth + 1)
      }
      const parent = dirname(cur)
      if (parent === cur) {
        return normOut(lexical)
      }
      tail.push(basename(cur))
      cur = parent
    }
  } catch {
    return normOut(lexical)
  }
}

/**
 * 安全真实路径归一（防 symlink / Windows Junction 穿透）：
 *  - UNC 路径（`\\server\share...` / `//server/share...`）保持 `//server/share...` 词法归一，避免无谓 SMB 探测；
 *  - 本地路径先词法 `resolve`，向上定位首个存在的前缀执行 `realpathSync`（同时追踪悬空符号链接目标），
 *    再拼接尚未创建的子路径段，统一转正斜杠、去尾斜杠并转小写；异常时保守回退词法路径。
 */
export function canonicalScopePath(p: string): string {
  return canonicalScopePathInner(p, 0)
}

/** 产物必须落在项目内（绝对路径也不行，且校验真实路径防 symlink/junction 穿透） */
export function outputInsideProject(project: string, output: string | undefined): boolean {
  const rel = String(output ?? '').trim()
  if (rel === '') return false
  const abs = outputAbs(project, rel)
  const root = resolve(project)
  const aLex = lexicalScopePath(abs)
  const rLex = lexicalScopePath(root)
  if (aLex === '' || rLex === '' || !aLex.startsWith(rLex + '/')) return false
  const aCan = canonicalScopePath(abs)
  const rCan = canonicalScopePath(root)
  return aCan !== '' && rCan !== '' && aCan.startsWith(rCan + '/')
}

/** deps 产物路径（与 packet 同口径：表单节点 → formOutputRel；其它 → 自己的 output） */
export function upstreamPathsOf(project: string, unit: Pick<Unit, 'deps'>, nodes: ScopeInput['nodes']): Array<{ id: string; abs: string }> {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const out: Array<{ id: string; abs: string }> = []
  const seen = new Set<string>()
  for (const id of unit.deps ?? []) {
    const dep = byId.get(id)
    if (dep == null || dep.type !== 'task') continue
    const abs = dep.form != null ? outputAbs(project, formOutputRel(dep)) : outputAbs(project, String(dep.output ?? ''))
    if (abs === '') continue
    const key = abs.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id, abs })
  }
  return out
}

export function scopeOf(input: ScopeInput): ScopeSpec {
  const project = input.project
  const output = outputAbs(project, String(input.unit.output ?? ''))
  const work = workDirOf(project, input.unit.output, input.unit.id)

  const materials: ScopeEntry[] = (input.materials ?? [])
    .map((x) => String(x ?? '').trim())
    .filter((x) => x !== '')
    .map((raw) => {
      const abs = isAbsolute(raw) ? raw : resolve(project, raw)
      const kbId = extractKnowledgeIdFromMaterialPath(abs)
      const origId = kbId == null ? extractOriginalIdFromMaterialPath(abs) : null
      return {
        label: kbId != null ? '知识库' : (origId != null ? '原件' : '素材'),
        abs,
        exists: existsSync(abs),
        ...(kbId != null ? { nodeId: 'kb:' + kbId } : (origId != null ? { nodeId: 'orig:' + origId } : {})),
      }
    })

  const prevPath = input.redo === true ? String(input.unit.lastReject?.prevOutput ?? '').trim() : ''
  const prev: ScopeEntry | undefined = prevPath === ''
    ? undefined
    : { label: '上一版', abs: prevPath, exists: existsSync(prevPath) }

  const upstreams: ScopeEntry[] = (input.includeUpstreams === false ? [] : upstreamPathsOf(project, input.unit, input.nodes))
    .map((u) => ({ label: '上游', abs: u.abs, exists: existsSync(u.abs), nodeId: u.id }))

  // 跨项目只读上游依赖：仅将通过 realpath 校验且真实存在的文件纳入只读白名单（绝不进写范围）
  if (input.includeUpstreams !== false && Array.isArray(input.unit.externalDeps) && input.unit.externalDeps.length > 0) {
    const seenUp = new Set<string>(upstreams.map((u) => canonicalScopePath(u.abs)))
    const extResolved = resolveExternalDeps(project, input.unit.externalDeps, {
      currentProject: project,
      dataRoot: input.dataRoot,
    })
    for (const ext of extResolved) {
      for (const f of ext.files) {
        if (!f.exists || f.abs === '') continue
        const key = canonicalScopePath(f.abs)
        if (key === '' || seenUp.has(key)) continue
        seenUp.add(key)
        upstreams.push({ label: '跨项目上游', abs: f.abs, exists: true })
      }
    }
  }

  const readOnly = input.readOnly === true
  const skills = !readOnly && Array.isArray(input.unit.skills)
    ? input.unit.skills.map(String).map((s) => s.trim()).filter((s) => s !== '')
    : []
  /**
   * 技能目录：只放行声明技能自己的目录。
   * 技能必须自包含（引擎、模板、参考都在本目录内）；
   * 不再展开 SKILL.md 里的 `../<兄弟技能>/`，避免一个技能把读取范围带到别的技能目录。
   */
  const skillDirs: string[] = []
  const seenSkillDir = new Set<string>()
  const skillNameSet = new Set<string>()
  const privateSkillFiles: Record<string, string> = {}
  for (const name of skills) {
    const dirs = skillDirsOf(name, input.dataRoot)
    if (dirs.length === 0) continue
    skillNameSet.add(name)
    const privMd = resolvePrivateSkillMd(name, input.dataRoot)
    if (privMd !== '') privateSkillFiles[name] = privMd
    for (const dir of dirs) {
      const key = dir.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
      if (seenSkillDir.has(key)) continue
      seenSkillDir.add(key)
      skillDirs.push(dir)
    }
  }

  // 附属产物（图等）：与 output 一样算本节产物，读写都放行
  const figuresAbs = (Array.isArray(input.unit.figures) ? input.unit.figures : [])
    .map((f) => String(f ?? '').trim())
    .filter((f) => f !== '')
    .map((f) => outputAbs(project, f))
    .filter((x) => x !== '')
  // 2026-11-25：附加产物（一节点多产物）与 output / figures 同一套读写放行
  const productsAbs = (Array.isArray(input.unit.products) ? input.unit.products : [])
    .map((f) => String(f ?? '').trim())
    .filter((f) => f !== '')
    .map((f) => outputAbs(project, f))
    .filter((x) => x !== '')
  // 2026-12-07（Prompt 143）：为素材与上游中的 .xlsx 自动放行 _源/解析缓存/<basename>-<sha1>.xlsx.md 预解析侧车（写手与审稿只读均适用）
  const xlsxSidecars: string[] = []
  const seenSidecar = new Set<string>()
  for (const entry of [...materials, ...upstreams]) {
    if (!entry.exists) continue
    const sc = resolveXlsxSidecarPath(project, entry.abs)
    if (sc == null) continue
    const key = sc.toLowerCase()
    if (seenSidecar.has(key)) continue
    seenSidecar.add(key)
    xlsxSidecars.push(sc)
  }
  const readFiles = [
    output,
    prevPath,
    ...figuresAbs,
    ...productsAbs,
    ...materials.map((m) => m.abs),
    ...upstreams.map((u) => u.abs),
    ...xlsxSidecars,
  ].filter((x) => x !== '')
  // F-27：打回/重做时会把本节素材快照到 `_源/材料快照/<unit.id>/`，同步放行该只读目录，避免子代理读快照被闸门拦截
  const uid = String(input.unit.id ?? '').trim()
  const snapshotRoot = !readOnly && input.unit.lastReject != null && uid !== '' && !/[\\/]/.test(uid) && !uid.includes('..')
    ? join(project, '_源', '材料快照', uid)
    : ''
  const kbAssetDirs = materials
    .map((m) => knowledgeAssetsDirOfMaterialPath(m.abs))
    .filter((d): d is string => d != null)
  const readRoots = readOnly
    ? [...kbAssetDirs]
    : [work, snapshotRoot, ...skillDirs, ...kbAssetDirs].filter((x) => x !== '')
  // 2026-11-26（配了必检、多写不拦）：写手在项目目录内均可写，仅禁止写出项目目录外及 .plan-board/、素材库/；审稿保持只读
  // Prompt 726：同时将板子上所有其他任务节点已声明的产物加入文件级禁写清单（writeDenyFiles），防止跨节点覆盖
  const projectRoot = String(project ?? '').trim() === '' ? '' : resolve(project)
  const writeFiles: string[] = []
  const writeRoots = readOnly || projectRoot === '' ? [] : [projectRoot]
  const writeDenyRoots = readOnly || projectRoot === ''
    ? []
    : [join(projectRoot, '.plan-board'), join(projectRoot, '素材库')]
  const writeDenyFiles: string[] = []
  if (!readOnly && projectRoot !== '') {
    const ownWriteKeys = new Set<string>()
    for (const ownAbs of [output, ...figuresAbs, ...productsAbs]) {
      if (String(ownAbs ?? '').trim() === '') continue
      const lex = lexicalScopePath(ownAbs)
      const can = canonicalScopePath(ownAbs)
      if (lex !== '') ownWriteKeys.add(lex)
      if (can !== '') ownWriteKeys.add(can)
    }
    const seenDenyFile = new Set<string>()
    const addDenyFile = (absPath: string): void => {
      const clean = String(absPath ?? '').trim()
      if (clean === '') return
      const lex = lexicalScopePath(clean)
      const can = canonicalScopePath(clean)
      if ((lex !== '' && ownWriteKeys.has(lex)) || (can !== '' && ownWriteKeys.has(can))) return
      const dedupKey = can !== '' ? can : lex
      if (dedupKey === '' || seenDenyFile.has(dedupKey)) return
      seenDenyFile.add(dedupKey)
      writeDenyFiles.push(clean)
    }
    const selfId = String(input.unit.id ?? '')
    for (const n of input.nodes) {
      if (n == null || n.type !== 'task') continue
      if (String(n.id ?? '') === selfId) continue
      if (n.form != null) {
        addDenyFile(outputAbs(project, formOutputRel(n)))
      }
      const outRel = String(n.output ?? '').trim()
      if (outRel !== '') {
        addDenyFile(outputAbs(project, outRel))
      }
      if (Array.isArray(n.figures)) {
        for (const f of n.figures) {
          const rel = String(f ?? '').trim()
          if (rel !== '') addDenyFile(outputAbs(project, rel))
        }
      }
      if (Array.isArray(n.products)) {
        for (const p of n.products) {
          const rel = String(p ?? '').trim()
          if (rel !== '') addDenyFile(outputAbs(project, rel))
        }
      }
    }
  }

  const denyText = readOnly
    ? '审稿只读范围外：只允许读「本节生成内容 / 上游依赖产物 / 本节关联素材」（请勿继续搜索其他路径，缺参考直接标「无法核对（缺参考）」）'
    : '取材范围外：本节只允许读「本节产物 / .work / 本节材料 / 上一版（仅打回）/ 上游依赖产物 / 本节技能目录」（请勿继续重试搜索其他路径，直接基于已有信息写作并将缺失项写入【待确认】）'
  return {
    must: { materials, prev, upstreams },
    readRoots,
    readFiles,
    writeRoots,
    writeFiles,
    writeDenyRoots,
    writeDenyFiles,
    skills: readOnly ? [] : [...skillNameSet],
    ...(!readOnly && Object.keys(privateSkillFiles).length > 0 ? { privateSkillFiles } : {}),
    ...(readOnly ? { readOnly: true } : {}),
    denyText,
  }
}

/** 允许读的绝对路径（按真实路径归一核验，拒绝指向允许根目录外的 symlink/junction） */
export function canRead(spec: ScopeSpec, abs: string): boolean {
  const raw = String(abs ?? '').trim()
  if (raw === '') return false
  const target = canonicalScopePath(raw)
  if (target === '') return false
  for (const f of spec.readFiles) {
    if (String(f ?? '').trim() === '') continue
    if (canonicalScopePath(f) === target) return true
  }
  for (const r of spec.readRoots) {
    if (String(r ?? '').trim() === '') continue
    const root = canonicalScopePath(r)
    if (root !== '' && (target === root || target.startsWith(root + '/'))) return true
  }
  return false
}

/** 判断绝对路径是否命中单文件禁写清单（词法 + 真实路径双重核验，防 symlink / 目录联接指向兄弟节点产物绕过） */
export function isDeniedWriteFile(spec: ScopeSpec, abs: string): boolean {
  const raw = String(abs ?? '').trim()
  if (raw === '') return false
  const list = spec.writeDenyFiles ?? []
  if (list.length === 0) return false
  const targetLex = lexicalScopePath(raw)
  const targetCan = canonicalScopePath(raw)
  if (targetLex === '' && targetCan === '') return false
  for (const f of list) {
    if (String(f ?? '').trim() === '') continue
    const denyLex = lexicalScopePath(f)
    const denyCan = canonicalScopePath(f)
    if (
      (denyLex !== '' && targetLex !== '' && targetLex === denyLex)
      || (denyCan !== '' && targetCan !== '' && targetCan === denyCan)
    ) {
      return true
    }
  }
  return false
}

/** 允许写的绝对路径（禁止目录与禁止文件优先级高于允许目录；词法与真实路径双重核验） */
export function canWrite(spec: ScopeSpec, abs: string): boolean {
  if (spec.readOnly === true) return false
  const raw = String(abs ?? '').trim()
  if (raw === '') return false
  const targetLex = lexicalScopePath(raw)
  const target = canonicalScopePath(raw)
  if (target === '') return false
  for (const d of spec.writeDenyRoots ?? []) {
    if (String(d ?? '').trim() === '') continue
    const denyLex = lexicalScopePath(d)
    const denyCan = canonicalScopePath(d)
    if (
      (denyLex !== '' && (targetLex === denyLex || targetLex.startsWith(denyLex + '/')))
      || (denyCan !== '' && (target === denyCan || target.startsWith(denyCan + '/')))
    ) {
      return false
    }
  }
  if (isDeniedWriteFile(spec, raw)) return false
  for (const f of spec.writeFiles) {
    if (String(f ?? '').trim() === '') continue
    if (canonicalScopePath(f) === target) return true
  }
  for (const r of spec.writeRoots) {
    if (String(r ?? '').trim() === '') continue
    const root = canonicalScopePath(r)
    if (root !== '' && (target === root || target.startsWith(root + '/'))) return true
  }
  return false
}
