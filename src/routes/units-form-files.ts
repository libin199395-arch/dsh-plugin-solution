/**
 * 节点表单、冻结、补充记录与文件操作组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 包含：/unit/form/draft、/unit/form（GET/POST）、/unit/form/schema、/unit/freeze、
 * /unit/notes、/unit/note/delete、/unit/note、/unit/from-clipboard、/unit/dir、
 * /unit/open-dir、/unit/open-file、/unit/download-file、/unit/upload-artifact、/unit/edit-candidates、/unit/replace-media。
 */
import { createHash } from 'node:crypto'
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync,
  rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import {
  basename as baseName, dirname, extname, isAbsolute, join,
  relative as relativePath, resolve as resolvePath, sep as pathSep,
} from 'node:path'
import { writeFileSyncRetry } from '../fsretry.js'
import {
  candidateRoots, imageExtOf, isImagePath, isInside, mediaBackupPath,
  prunePrevMedia, scanEditCandidates,
} from '../editmedia.js'
import {
  checkReservedFormKeys, displayStage, hasFreezeEvidence, lint, parseUnitForm, readyUnits,
  type Board, type Unit, type UnitForm,
} from '../schema.js'
import { appendEvent, boardFile, load, readAllEvents, save, withLock } from '../store.js'
import { outputInsideProject } from '../scope.js'
import { resolveBoardScenario, resolveFrom, type Scenario } from '../scenario.js'
import { cardDirAbs, figureCardDirAbs, outputAbs } from '../packet.js'
import { openLibrary } from '../briefkit.js'
import { archiveVersion, ensureFirstVersion, isSafeVersionId, listVersions } from '../versions.js'
import { inflight } from '../control.js'
import type { FormTables } from '../api.js'
import {
  LIB_INDEX_FILE, LIB_TRASH, MATERIAL_HOW, libraryDir, resolveLibraryKey, resolveMaterials,
} from '../materials.js'
import { classifyClipboard, clipboardScript, splitTextPaths } from '../clipboard.js'
import { listCovers, readCoverJson, readProjectCoverMd, resolveCoverPreview, saveProjectCover } from '../coverlib.js'
import {
  formDraftFile, formOutputAbs, formOutputRel, formValuesFile,
  readFormDraft, readFormFullValues, readFormValues, readStoredFormData, renderInfoList, summaryOf,
  validateFormValues, writeStoredFormData,
} from '../form.js'
import {
  baselineFile, changeFile, dataRows, diffManifests, freezeIssues, isStale,
  manifestSha, parseManifest, propagationOf, readStoredBaseline, ringsOf,
  snapshotFile, snapshotXlsxFile,
} from '../manifest.js'
import {
  SAFE_OPEN_EXTS, assetRootOf, errText, isUncPath, normPathOf, openDirWithSystem, openFileWithSystem, projectOf,
  readBody, resolveDshmBridgeFilePath, sameOrigin, sendErr, sendJson, shareMaterialsOf, shouldUseClientBridge, storeStatus, targetOf, withinDir,
  type RouteDeps, type RouteHandler,
} from './shared.js'
export { openDirWithSystem } from './shared.js'
import { importPathsInto } from './materials.js'
import { invalidateStateSnapshot } from './state.js'
import { editXlsxFile, XlsxEditError, type XlsxEditOp } from '../xlsxedit.js'
import { ensureXlsxSidecar, parseXlsxFile, type XlsxWorkbook } from '../xlsxparse.js'

export interface UnitsFormFilesCtx {
  deps: RouteDeps
}

/** 闸门里的一个未完成前置（GET /unit/form 与 409 回显共用同一形状） */
interface GateBlocked { id: string; title: string; status: string; stage: string }

/**
 * 前置闸门（R1，方案 §7.2）：`deps` 里没完成的节点。
 * 表单节点不走派工池（schema.ts readyUnits 直接排除），所以 deps 对它天然无效 ——
 * 必须在提交口自己判一次，否则"先填 q20、q10 永远躺着"就是当前这块板子的状态。
 *
 * P2-6：悬空依赖（byId 里找不到）不再被静默过滤掉 —— 它同样挡提交，并补一条可定位的
 * `{ status: 'missing', stage: '依赖不存在' }`，否则 409 只会说"先完成"却点不出是哪个 id。
 * 与 readyUnits / readyScriptedUnits 同口径（找不到 = 没 settled）。
 */
function blockedDepsOf(board: Board, node: Unit): GateBlocked[] {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const out: GateBlocked[] = []
  for (const d of node.deps ?? []) {
    const dep = byId.get(d)
    if (dep == null) {
      out.push({ id: d, title: '（依赖不存在）', status: 'missing', stage: '依赖不存在' })
      continue
    }
    // P0-2：canceled = 这件事不用做了 ≠ 没做完。只挡真正的未完成。
    if (dep.status === 'done' || dep.status === 'canceled') continue
    out.push({ id: dep.id, title: dep.title, status: dep.status, stage: displayStage(dep) })
  }
  return out
}

/**
 * 409 的人话理由：点名缺哪个前置、它现在什么状态、已填内容不丢。
 * 悬空依赖没有"当前状态"可说（板子里根本没这个节点），单独一句点名 id，别混进"先完成 …（当前状态）"里。
 */
const gateMessage = (blocked: GateBlocked[]): string => {
  const known = blocked.filter((d) => d.status !== 'missing')
  const missing = blocked.filter((d) => d.status === 'missing')
  const parts: string[] = []
  if (known.length > 0) {
    parts.push('先完成 ' + known.map((d) => d.title + '（' + d.id + '），当前状态：' + d.stage).join('、'))
  }
  if (missing.length > 0) {
    parts.push('先修这些悬空依赖：' + missing.map((d) => d.id + '（依赖不存在，板子里没有这个节点）').join('、'))
  }
  return '这个表单还不能提交：' + parts.join('；') + '。已填内容不会丢，前置完成后回来直接提交。'
}

/** 读上一版快照当 diff 的基准；快照缺失 / 坏了返回 null（= 首次冻结语义，不谎报 kind） */
function readSnapshotTable(project: string, version: number) {
  if (version < 1) return null
  const f = snapshotFile(project, version)
  if (!existsSync(f)) return null
  try {
    return parseManifest(readFileSync(f, 'utf8'))
  } catch { return null }
}

/** 板子里记的场景（按逻辑引用 id → name 实时解析，读不出来 → null）；表单/版本类端点共用 */
export function scenarioOfBoard(board: Board, scenarioRoots: string[]): Scenario | null {
  return resolveBoardScenario(board, scenarioRoots)
}

/**
 * 封面库里的名称（v0.58.0）：表单 `cover.type` 的选项改成**动态**的封面库列表。
 * 库读不到就返回空数组（调用方回落表单自带的 options，旧行为不变）。
 */
function coverNamesOf(dataRoot: string): string[] {
  try { return listCovers(dataRoot).map((c) => c.name) } catch { return [] }
}

/**
 * 把生效表单里的 `cover.type` 选项换成封面库实时列表（服务端保证，不只靠界面）。
 *
 * 严格只取当前封面库列表 `names`，不再把节点库静态 JSON 里的 `field.options` 拼回去
 * （封面库删空时 `options` 就是 `[]`）；仅当当前项目已有落盘副本且其 `currentValue` 不在库中时
 * 放行这 1 个当前已选值，保证老项目修改其他字段不报错。
 */
function withCoverOptions(form: UnitForm, names: string[], currentValue = ''): UnitForm {
  const field = form.fields.find((f) => f.key === 'cover.type')
  if (field == null) return form
  const next = [...names]
  const cur = currentValue.trim()
  if (cur !== '' && !next.includes(cur)) next.push(cur)
  return { ...form, fields: form.fields.map((f) => (f.key === 'cover.type' ? { ...f, options: next } : f)) }
}

/** 当前项目已落盘保存的封面名（仅当项目已有 `_源/封面.md` 副本时放行，避免删库后残留旧选项） */
function savedProjectCoverName(project: string, listed: Record<string, string>): string {
  if (readProjectCoverMd(project) == null) return ''
  const fromList = String(listed['cover.type'] ?? '').trim()
  if (fromList !== '') return fromList
  return String(readCoverJson(project)?.name ?? '').trim()
}

/**
 * 表单节点的「生效表单」以**节点库**为准（2026-11-24，老板在现有项目里改表单）。
 *
 * 为什么不是板子里的快照：表单是**问卷模板**（问哪些问题、顺序、默认值），不是项目内容；
 * 老板改完库里的 `form` 再打开现有项目的表单，期望立刻看到新问题，而不是每个项目都跑一遍
 * 「采纳库变更」。板子里的 `form` 继续留着做旧客户端兜底与 handler 判定。
 *
 * 库读不到 / 没有该节点的 form → 回落板子快照，不阻断（表单照样能填）。
 */
export function effectiveFormOf(scenario: Scenario | null, node: Unit): UnitForm | null {
  if (node.form == null) return null
  if (node.formCustom === true) return node.form
  if (scenario == null) return node.form
  const dirRaw = scenario.units.nodesDir.trim()
  if (dirRaw === '') return node.form
  const dir = isAbsolute(dirRaw) ? resolvePath(dirRaw) : resolveFrom(scenario.dir, dirRaw)
  const key = openLibrary(scenario)?.bindings?.[node.id] ?? ''
  if (key === '') return node.form
  try {
    const raw = JSON.parse(readFileSync(join(dir, ...key.split('/')) + '.json', 'utf8')) as { form?: unknown }
    if (raw.form == null) return node.form
    return parseUnitForm(raw.form, '节点库 ' + key + ' 的 form')
  } catch { return node.form }
}

/**
 * 表单语义内容确定性序列化：仅比较规范化后的 `{ values, tables }`（按键名排序，忽略时间戳 `at`），
 * 避免仅因 `renderInfoList` 头部时间变化而在未修改任何内容时制造假版本。
 */
function canonicalFormSemantic(values: Record<string, string>, tables: FormTables): string {
  const normValues: Record<string, string> = {}
  for (const k of Object.keys(values).sort()) {
    const v = values[k]
    if (typeof v === 'string' && v !== '') normValues[k] = v
  }
  const normTables: Record<string, Array<Record<string, string>>> = {}
  for (const tk of Object.keys(tables).sort()) {
    const rows = tables[tk]
    if (!Array.isArray(rows) || rows.length === 0) continue
    normTables[tk] = rows.map((row) => {
      const sortedRow: Record<string, string> = {}
      for (const ck of Object.keys(row).sort()) {
        const cv = row[ck]
        if (typeof cv === 'string' && cv !== '') sortedRow[ck] = cv
      }
      return sortedRow
    })
  }
  return JSON.stringify({ values: normValues, tables: normTables })
}

export function createUnitsFormFilesHandlers(ctx: UnitsFormFilesCtx): RouteHandler[] {
  const { deps } = ctx
  return [
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/from-clipboard',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        return await withLock(project, async () => {
          // 剪贴板三形态：文件列表 / 位图（存 PNG 进素材库）/ 文本（逐行认路径）
          // 关键修复：`r.code !== 0` 或 stderr 有内容时把**真实原因**回给前端，
          // 不再一律说"剪贴板里没有文件"（调研 §4.2 / §⑧-12）。
          const lib = libraryDir(project)
          mkdirSync(lib, { recursive: true })
          // 文件名用**本地时间**（UTC 会让用户看到 06-16 这种对不上的时间）
          const nowD = new Date()
          const p2 = (n: number): string => String(n).padStart(2, '0')
          const stamp = String(nowD.getFullYear()) + p2(nowD.getMonth() + 1) + p2(nowD.getDate()) + '-' + p2(nowD.getHours()) + p2(nowD.getMinutes()) + p2(nowD.getSeconds())
          const pngPath = join(lib, '剪贴板-' + stamp + '.png')
          const r = await deps.spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', clipboardScript(pngPath)], project)
          const c = classifyClipboard(r)
          if (!c.ok) {
            appendEvent(project, { kind: 'clipboard', id, error: c.error, code: r.code, stderr: String(r.stderr ?? '').slice(0, 500) })
            return sendErr(res, 400, c.error, { form: 'error', code: r.code })
          }
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          let paths: string[] = []
          let noteAppended = false
          if (c.form === 'files') {
            paths = c.paths
            if (paths.length === 0) return sendErr(res, 400, '剪贴板里的文件列表是空的。')
          } else if (c.form === 'image') {
            // 以脚本自报的路径为准（脚本才是"写到哪"的权威；pngPath 只是我们给它的建议落点）
            const savedPng = c.pngPath !== '' ? c.pngPath : pngPath
            if (!existsSync(savedPng)) return sendErr(res, 500, '剪贴板里是图片，但 PNG 没有落盘：' + savedPng)
            paths = [savedPng]
          } else if (c.form === 'text') {
            const split = splitTextPaths(c.text)
            paths = split.paths.filter((p) => { try { return existsSync(p) } catch { return false } })
            // 不是路径的文字当"补充说明"追加进交代（不覆盖原 note，截断 500 字）
            const rest = split.rest.join('\n').trim()
            if (rest !== '') {
              const add = '剪贴板补充：' + rest.slice(0, 500)
              node.note = (node.note ?? '').trim() === '' ? add : ((node.note ?? '').trim() + '\n\n' + add)
              noteAppended = true
            }
            if (paths.length === 0 && !noteAppended) {
              return sendErr(res, 400, '剪贴板里是文字，但既没有可导入的文件路径、也没有可保存的说明。原文：' + c.text.slice(0, 200))
            }
          }
          const imp = paths.length === 0
            ? { added: [], failed: [], duplicates: [] }
            : importPathsInto(project, node, paths, c.form === 'image' ? MATERIAL_HOW.clipImage : MATERIAL_HOW.clipFile)
          node.updatedAt = new Date().toISOString()
          const saved = save(project, loaded.board, { actor: 'human:clipboard' })
          appendEvent(project, { kind: 'unit_import', id, via: 'clipboard', form: c.form, added: imp.added, failed: imp.failed, duplicates: imp.duplicates, noteAppended, version: saved.version })
          // stderr 有内容但形态识别成功 → 不当失败，但把它带回前端（诊断比静默好）
          const warn = String(r.stderr ?? '').replace(/\s+/g, ' ').trim()
          return sendJson(res, 200, {
            ok: true, form: c.form, added: imp.added, failed: imp.failed, duplicates: imp.duplicates, noteAppended,
            warn: warn === '' ? undefined : warn.slice(0, 300),
            materials: resolveMaterials(project, node),
          })
        })
      },
    },
    // 列一个目录（文件选择器被宿主挡住时的核心兜底：原生对话框选目录 → 这里列文件 → 勾选导入）
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/dir',
      run: async (req, res, u) => {
        const project = projectOf(u)
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const raw = (u.searchParams.get('dir') ?? '').trim()
        if (raw !== '' && isUncPath(raw)) return sendErr(res, 400, 'dir 不允许使用网络共享路径')
        const defaulted = raw === ''
        const target = resolvePath(defaulted ? libraryDir(project) : (isAbsolute(raw) ? raw : join(project, raw)))
        // 越界校验（C5 / F-08）：与 /unit/open-dir 同一口径 —— resolve 之后按目录前缀比较（Windows 大小写不敏感）。
        // 只许列"对话目录内（或 dialogsRoot 内）"的目录；`C:\Windows`、`..\..` 一律 403。
        const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)
        // 2026-11-25（老板：素材库里的 索引.md 不该出现在附件列表）：索引是台账，不是可关联附件
        const libRoot = resolvePath(libraryDir(project))
        const atLibRoot = norm(target) === norm(libRoot)
        const root = resolvePath(project)
        const dialogsRoot = deps.dialogsRoot !== '' ? resolvePath(deps.dialogsRoot) : ''
        const inside = (p: string, base: string): boolean =>
          base !== '' && (norm(p) === norm(base) || norm(p).startsWith(norm(base) + pathSep))
        if (!inside(target, root) && !inside(target, dialogsRoot)) {
          return sendErr(res, 403, '路径越界：只能列对话目录内的目录（' + root + '）', { path: target })
        }
        if (!existsSync(target)) {
          // 缺省 = 素材库：它是材料正规落点，不存在就建出来再回空清单（否则新对话一打开就是 404）
          if (!defaulted) return sendErr(res, 404, '目录不存在：' + target)
          try { mkdirSync(target, { recursive: true }) } catch (e) {
            return sendErr(res, 500, '素材库建不出来：' + (e instanceof Error ? e.message : String(e)))
          }
        }
        let isDir = false
        try { isDir = statSync(target).isDirectory() } catch { isDir = false }
        if (!isDir) return sendErr(res, 400, '不是目录：' + target)
        const entries: Array<{ name: string; path: string; isDir: boolean; bytes: number }> = []
        let truncated = false
        try {
          for (const name of readdirSync(target).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))) {
            if (atLibRoot && name === LIB_INDEX_FILE) continue
            if (entries.length >= 300) { truncated = true; break }
            const abs = join(target, name)
            try {
              const st = statSync(abs)
              entries.push({ name, path: abs, isDir: st.isDirectory(), bytes: st.isDirectory() ? 0 : st.size })
            } catch { /* 读不到的项跳过 */ }
          }
        } catch (e) {
          return sendErr(res, 400, '目录读不到：' + (e instanceof Error ? e.message : String(e)))
        }
        // 目录在前、文件在后（面板按这个顺序画）
        entries.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, 'zh-Hans-CN') : (a.isDir ? -1 : 1)))
        const parent = dirname(target)
        return sendJson(res, 200, { ok: true, path: target, parent: parent === target ? '' : parent, library: libraryDir(project), entries, truncated })
      },
    },
    /**
     * 打开「素材库」到资源管理器（v0.14.0）。
     *
     * 这是材料入口里**唯一不依赖浏览器/宿主对话框能力**的一条路：
     * `input[type=file]`、拖放、pickDirectory 在本 shell 都不可靠，但"打开文件夹让用户把
     * 文件丢进去"是 OS 级能力。点完立刻返回，不等 explorer 退出（它是壳进程，可能一直不退出）。
     *
     * 安全：只允许打开**对话目录内**的目录 —— 显式 dir 先 resolve 再做前缀校验，
     * `C:\Windows` / `..\..` 一律 403，避免把任意路径喂给 spawn。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/open-dir',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        let projectIsDir = false
        try { projectIsDir = existsSync(project) && statSync(project).isDirectory() } catch { projectIsDir = false }
        if (!projectIsDir) return sendErr(res, 400, '对话目录不存在：' + project)
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')

        const which = typeof body.which === 'string' && body.which !== '' ? body.which : '素材库'
        const explicit = typeof body.dir === 'string' ? body.dir.trim() : ''
        const selectRaw = typeof body.select === 'string' && body.select.trim() !== ''
          ? body.select.trim()
          : (typeof body.path === 'string' ? body.path.trim() : '')
        const root = resolvePath(project)
        const norm = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)
        const isInsideRoot = (p: string): boolean => norm(p) === norm(root) || norm(p).startsWith(norm(root) + pathSep)

        // 可选 select / path：在 Windows 资源管理器里直接高亮选中目标文件（explorer.exe /select,<abs>）
        if (selectRaw !== '') {
          if (isUncPath(selectRaw)) return sendErr(res, 400, 'select 不允许使用网络共享路径')
          if (!isAbsolute(selectRaw)) return sendErr(res, 400, 'select 必须是绝对路径')
          const selTarget = resolvePath(selectRaw)
          if (!isInsideRoot(selTarget)) {
            return sendErr(res, 403, '路径越界：只能定位对话目录内的文件（' + root + '）', { path: selTarget })
          }
          if (!existsSync(selTarget)) {
            return sendErr(res, 404, '文件或目录不存在：' + selTarget, { path: selTarget })
          }
          const platform = deps.platform ?? process.platform
          if (shouldUseClientBridge(body, platform)) {
            deps.log('open-dir /select (dshm-bridge) ' + selTarget)
            return sendJson(res, 200, { ok: true, via: 'dshm-bridge', path: selTarget, selected: true })
          }
          const opened = await openDirWithSystem(selTarget, project, 'select', deps, undefined, platform)
          if (!opened.ok) return sendErr(res, opened.code, opened.error, { path: selTarget })
          return sendJson(res, 200, { ok: true, path: selTarget, selected: true })
        }

        let target = ''
        if (explicit !== '') {
          if (isUncPath(explicit)) return sendErr(res, 400, 'dir 不允许使用网络共享路径')
          if (!isAbsolute(explicit)) return sendErr(res, 400, 'dir 必须是绝对路径')
          target = resolvePath(explicit)
        } else if (which === '素材库') {
          target = resolvePath(libraryDir(project))
        } else {
          return sendErr(res, 400, 'which 只支持「素材库」：' + which)
        }

        // 越界校验：resolve 之后按目录前缀比较（Windows 大小写不敏感）
        if (!isInsideRoot(target)) {
          return sendErr(res, 403, '路径越界：只能打开对话目录内的目录（' + root + '）', { path: target })
        }

        let targetIsDir = false
        try { targetIsDir = existsSync(target) && statSync(target).isDirectory() } catch { targetIsDir = false }
        let fallbackRoot = false
        if (!targetIsDir) {
          // 素材库是正规落点，没有就建出来；显式指定 `成果` 目录尚未创建时允许按需退回项目根目录，其它目录如实回 404
          if (explicit !== '') {
            if (body.fallbackRoot === true) {
              target = root
              fallbackRoot = true
            } else {
              return sendErr(res, 404, '目录不存在：' + target, { path: target })
            }
          } else {
            try { mkdirSync(target, { recursive: true }) } catch (e) {
              return sendErr(res, 500, '素材库建不出来：' + (e instanceof Error ? e.message : String(e)), { path: target })
            }
          }
        }

        const platform = deps.platform ?? process.platform
        if (shouldUseClientBridge(body, platform)) {
          deps.log('open-dir (dshm-bridge) ' + target)
          return sendJson(res, 200, { ok: true, via: 'dshm-bridge', path: target, ...(fallbackRoot ? { fallbackRoot: true } : {}) })
        }
        const opened = await openDirWithSystem(target, project, 'dir', deps, undefined, platform)
        if (!opened.ok) return sendErr(res, opened.code, opened.error, { path: target })
        return sendJson(res, 200, { ok: true, path: target, ...(fallbackRoot ? { fallbackRoot: true } : {}) })
      },
    },
    /**
     * 打开一个**文件**（v0.45.21，老板：合稿完还得自己去找文件）。
     *
     * 与 `/unit/open-dir` 同一套校验：有效项目板、绝对路径、resolve 后必须落在对话目录内、
     * 必须存在且是文件、扩展名必须在安全文档/图片白名单内；通过 Base64 传参给 PowerShell
     * `Start-Process`（不经 cmd.exe，防止 `&` 等字符注入与启动 `.bat`/`.exe` 等可执行文件）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/open-file',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const raw = typeof body.path === 'string' ? body.path.trim() : ''
        if (raw === '') return sendErr(res, 400, '需要 path（文件绝对路径）')
        if (!isAbsolute(raw)) return sendErr(res, 400, 'path 必须是绝对路径')
        const target = resolvePath(raw)
        const root = resolvePath(project)
        const norm = (x: string): string => (process.platform === 'win32' ? x.toLowerCase() : x)
        const inside = norm(target).startsWith(norm(root) + pathSep)
        if (!inside) return sendErr(res, 403, '路径越界：只能打开对话目录内的文件（' + root + '）', { path: target })
        const ext = extname(target).toLowerCase()
        if (!SAFE_OPEN_EXTS.has(ext)) {
          return sendErr(res, 400, '不支持直接打开该类型文件：' + (ext === '' ? '（无扩展名）' : ext), { path: target })
        }
        let stat: { isFile(): boolean } | null = null
        try { stat = statSync(target) } catch { stat = null }
        if (stat == null || !stat.isFile()) return sendErr(res, 404, '文件不存在或不是文件：' + target, { path: target })
        const platform = deps.platform ?? process.platform
        const forShare = body.share === true
        if (shouldUseClientBridge(body, platform)) {
          const staged = resolveDshmBridgeFilePath(target, { forShare, log: deps.log })
          deps.log((forShare ? 'share-file' : 'open-file') + ' (dshm-bridge) ' + staged.path)
          return sendJson(res, 200, {
            ok: true,
            via: 'dshm-bridge',
            path: staged.path,
            ...(forShare ? { share: true, published: staged.published } : {}),
          })
        }
        const launched = openFileWithSystem(target, project, deps, 'open-file', platform)
        if (!launched.ok) return sendErr(res, launched.code, launched.error, { path: target })
        return sendJson(res, 200, { ok: true, path: target })
      },
    },
    /**
     * 安全下载项目内文件（手机/平板/非 Windows 设备可直接下载并用本机 WPS / Office 查看）。
     * 沿用 /unit/open-file 同级校验：有效项目板、withinDir 防路径穿越 + realpathSync 防符号链接越界、
     * 禁止下载 .plan-board/ 内部状态文件，按扩展名返回准确 Content-Type 与 RFC 5987 中文文件名。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/download-file',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const rawRel = (u.searchParams.get('rel') ?? '').trim()
        if (rawRel === '') return sendErr(res, 400, '需要 rel（项目内相对路径）')
        if (rawRel.includes('\0') || isAbsolute(rawRel) || /^[A-Za-z]:/.test(rawRel)) {
          return sendErr(res, 403, '路径越界：仅支持下载项目目录内的相对路径文件')
        }
        const root = resolvePath(project)
        const abs = resolvePath(root, rawRel)
        if (!withinDir(abs, root) || normPathOf(abs) === normPathOf(root)) {
          return sendErr(res, 403, '路径越界：只能下载项目目录内的文件')
        }
        const relFromRoot = relativePath(root, abs).replace(/\\/g, '/')
        if (relFromRoot === '' || relFromRoot.startsWith('..') || isAbsolute(relFromRoot)) {
          return sendErr(res, 403, '路径越界：只能下载项目目录内的文件')
        }
        if ((relFromRoot.split('/')[0]?.toLowerCase() ?? '') === '.plan-board') {
          return sendErr(res, 403, '禁止下载内部状态目录 .plan-board/ 下的文件')
        }
        let stat: { isFile(): boolean } | null = null
        try { stat = statSync(abs) } catch { stat = null }
        if (stat == null || !stat.isFile()) return sendErr(res, 404, '文件不存在或不是普通文件：' + rawRel)

        let realRoot = root
        let realAbs = abs
        try {
          realRoot = realpathSync(root)
          realAbs = realpathSync(abs)
        } catch {
          return sendErr(res, 404, '文件不存在或无法读取：' + rawRel)
        }
        if (!withinDir(realAbs, realRoot) || normPathOf(realAbs) === normPathOf(realRoot)) {
          return sendErr(res, 403, '路径越界：禁止通过符号链接下载项目目录外的文件')
        }
        const realRel = relativePath(realRoot, realAbs).replace(/\\/g, '/')
        if ((realRel.split('/')[0]?.toLowerCase() ?? '') === '.plan-board') {
          return sendErr(res, 403, '禁止下载内部状态目录 .plan-board/ 下的文件')
        }

        const DOWNLOAD_MIME: Record<string, string> = {
          '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          '.pdf': 'application/pdf',
          '.md': 'text/markdown; charset=utf-8',
          '.txt': 'text/plain; charset=utf-8',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.gif': 'image/gif',
          '.webp': 'image/webp',
          '.svg': 'image/svg+xml',
          '.json': 'application/json; charset=utf-8',
          '.csv': 'text/csv; charset=utf-8',
          '.zip': 'application/zip',
        }
        const ext = extname(realAbs).toLowerCase()
        const mime = DOWNLOAD_MIME[ext] ?? 'application/octet-stream'
        const fileName = baseName(abs)
        const asciiFallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || ('download' + ext)
        const contentDisposition = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`
        const buf = readFileSync(realAbs)
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': String(buf.length),
          'Content-Disposition': contentDisposition,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(buf)
        return
      },
    },
    /*
     * v0.39.0（老板：表单预填/已填内容一关窗就没了）：
     * 表单草稿 —— 边填边存到 `.plan-board/form-draft/<id>.json`，关窗不丢，下次打开接着填；
     * 提交成功后删掉。GET /unit/form 会把草稿并到清单预填值上面（草稿优先）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/form/draft',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        if (!isSafeVersionId(id)) return sendErr(res, 400, '节点 id 非法：' + id)
        const raw = body.values
        if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return sendErr(res, 400, '需要 values（对象）')
        const values: Record<string, string> = {}
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          if (typeof v !== 'string') continue
          values[k] = v.slice(0, 20000)
        }
        const tables: Record<string, Array<Record<string, string>>> = {}
        if (body.tables != null && typeof body.tables === 'object' && !Array.isArray(body.tables)) {
          for (const [k, arr] of Object.entries(body.tables as Record<string, unknown>)) {
            if (!Array.isArray(arr)) continue
            const rows: Array<Record<string, string>> = []
            for (const item of arr.slice(0, 500)) {
              if (item == null || typeof item !== 'object' || Array.isArray(item)) continue
              const row: Record<string, string> = {}
              for (const [ck, cv] of Object.entries(item as Record<string, unknown>)) {
                if (typeof cv === 'string') row[ck] = cv.slice(0, 5000)
                else if (typeof cv === 'number' || typeof cv === 'boolean') row[ck] = String(cv)
              }
              rows.push(row)
            }
            tables[k] = rows
          }
        }
        const file = formDraftFile(project, id)
        try {
          mkdirSync(dirname(file), { recursive: true })
          writeFileSyncRetry(file, JSON.stringify({
            at: new Date().toISOString(),
            values,
            ...(Object.keys(tables).length > 0 ? { tables } : {}),
          }, null, 2), 'utf8')
        } catch (e) {
          return sendErr(res, 500, '写草稿失败：' + errText(e))
        }
        return sendJson(res, 200, { ok: true })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/form',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const id = u.searchParams.get('id') ?? ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        let loaded
        try {
          loaded = load(project)
        } catch (e) {
          const code = (e as { code?: string }).code
          return sendErr(res, code === 'BOARD_NOT_FOUND' ? 404 : 500, e instanceof Error ? e.message : String(e))
        }
        const node = loaded.board.nodes.find((n) => n.id === id)
        if (node == null) return sendErr(res, 404, '节点不存在：' + id)
        if (node.form == null) return sendErr(res, 400, '节点 ' + id + ' 不是表单节点（没有 form）')
        // 2026-11-24：表单以节点库为准（改库后现有项目立刻看到新问题）；库读不到回落板子快照
        // v0.58.0：封面类型选项换成**封面库当前列表**（导入新封面后不用重启就能选）
        const rawForm = effectiveFormOf(scenarioOfBoard(loaded.board, deps.scenarioRoots), node)
        if (rawForm == null) return sendErr(res, 400, '节点 ' + id + ' 不是表单节点（没有 form）')
        // 预填以**无损真值 JSON / 表单产物**为准，而不是解析 answer 文本
        const outRel = formOutputRel(node)
        const storedFull = readFormFullValues(project, rawForm, id, outRel)
        const listed = storedFull.values
        const form = withCoverOptions(rawForm, coverNamesOf(assetRootOf(deps)), savedProjectCoverName(project, listed))
        // v0.39.0：上次没提交的草稿盖在真值预填上面（草稿优先）——关窗/切走再回来能接着填
        const draft = readFormDraft(project, id)
        const values: Record<string, string> = { ...listed, ...(draft?.values ?? {}) }
        const tables: Record<string, Array<Record<string, string>>> = { ...storedFull.tables, ...(draft?.tables ?? {}) }
        // v0.41.0：字段声明了 default（如运维费率取规范中间值）且前面几路都没有 → 带上默认值
        for (const f of form.fields) {
          if (f.type === 'table') {
            if (!Array.isArray(tables[f.key])) tables[f.key] = []
            continue
          }
          if (f.default == null || f.default === '') continue
          if (values[f.key] == null || String(values[f.key]).trim() === '') values[f.key] = f.default
        }
        // v0.58.0：封面类型没选过时，默认选封面库第一个（仅当本表单声明了 cover.type）
        const coverField = form.fields.find((f) => f.key === 'cover.type')
        if (coverField != null && (values['cover.type'] ?? '').trim() === '' && (coverField.options?.length ?? 0) > 0) {
          const curName = String(readCoverJson(project)?.name ?? '').trim()
          values['cover.type'] = curName !== '' && (coverField.options ?? []).includes(curName)
            ? curName
            : String(coverField.options?.[0])
        }
        // 打开弹窗就把「能不能提交」告诉前端（R1）：ok=false 时按钮禁用 + 顶部黄条，输入框不禁用
        const gateBlocked = blockedDepsOf(loaded.board, node)
        return sendJson(res, 200, {
          ok: true, id, form, values, tables, path: outRel,
          output: outRel, answer: node.answer ?? null, status: node.status,
          formCustom: node.formCustom === true,
          gate: { ok: gateBlocked.length === 0, blocked: gateBlocked },
          /** 有值 = 这次打开恢复了一份没提交的草稿（前端据此提示） */
          draftAt: draft?.at ?? null,
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/form/schema',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        if (body.form == null) return sendErr(res, 400, '需要 form（表单结构）')
        let parsedForm: UnitForm
        try {
          parsedForm = parseUnitForm(body.form, '节点 ' + id + ' 的 form')
        } catch (e) {
          return sendErr(res, 400, errText(e))
        }
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再保存：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task' || node.form == null) return sendErr(res, 400, '节点 ' + id + ' 不是表单节点（没有 form）')
          const prevForm = effectiveFormOf(scenarioOfBoard(loaded.board, deps.scenarioRoots), node) ?? node.form
          const reservedIssues = checkReservedFormKeys(id, prevForm, parsedForm)
          if (reservedIssues.length > 0) {
            return sendErr(res, 400, reservedIssues.join('；'))
          }
          const at = new Date().toISOString()
          node.form = parsedForm
          node.formCustom = true
          node.updatedAt = at
          const saved = save(project, loaded.board, { actor: 'human:form-schema' })
          appendEvent(project, { kind: 'board_edit', id, fields: ['form'], version: saved.version })
          invalidateStateSnapshot(project)
          return sendJson(res, 200, {
            ok: true,
            id,
            form: parsedForm,
            hadSubmitted: node.status === 'done',
            note: node.status === 'done' ? '表单结构已更新（已保留原有填写数据，可重新核对提交）' : '',
            version: saved.version,
          })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/form',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再填：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.type !== 'task' || node.form == null) return sendErr(res, 400, '节点 ' + id + ' 不是表单节点（没有 form）')
          const outRel = formOutputRel(node)
          const rawForm = effectiveFormOf(scenarioOfBoard(loaded.board, deps.scenarioRoots), node) ?? node.form
          const listed = readFormValues(project, rawForm, outRel, id)
          const form = withCoverOptions(rawForm, coverNamesOf(assetRootOf(deps)), savedProjectCoverName(project, listed))
          // 前置闸门（R1，方案 §7.2）：放在查询/形态判定之后、validateFormValues **之前**
          const gateBlocked = blockedDepsOf(loaded.board, node)
          if (gateBlocked.length > 0) {
            return sendErr(res, 409, gateMessage(gateBlocked), {
              gated: true, code: 'GATED',
              blocked: gateBlocked,
              values: body.values ?? {},
              tables: body.tables ?? {},
              gate: { ok: false, blocked: gateBlocked },
            })
          }
          const check = validateFormValues(form, body.values, body.tables)
          if (!check.ok) {
            return sendErr(res, 400, check.issues.map((x) => x.error).join('；'), {
              field: check.issues[0]?.key ?? '', fields: check.issues,
            })
          }
          const at = new Date().toISOString()
          const coverName = String(check.values['cover.type'] ?? '').trim()
          if (coverName !== '') {
            try {
              const curName = String(readCoverJson(project)?.name ?? '').trim()
              const hasCopy = readProjectCoverMd(project) != null
              if (!hasCopy || curName !== coverName) {
                const pv = resolveCoverPreview(project, assetRootOf(deps), coverName, check.values)
                if (pv.source === 'library' && pv.md.trim() !== '') {
                  saveProjectCover(project, assetRootOf(deps), pv.id ?? coverName, pv.md)
                }
              }
            } catch (e) {
              deps.log('cover materialize failed: ' + errText(e))
            }
          }
          const fvFile = formValuesFile(project, id)
          const prevStored = readStoredFormData(project, id)
          let prevFormBuf: Buffer | null = null
          try {
            if (existsSync(fvFile) && statSync(fvFile).isFile()) prevFormBuf = readFileSync(fvFile)
          } catch { prevFormBuf = null }
          const abs = formOutputAbs(project, node)
          const hadArtifactBefore = existsSync(abs)
          node.output = outRel

          const semanticSame = prevStored != null
            && hadArtifactBefore
            && canonicalFormSemantic(prevStored.values, prevStored.tables) === canonicalFormSemantic(check.values, check.tables)

          if (semanticSame) {
            // 情况 A（内容实质未变）：不重写产物（避免改时间戳），清理草稿，版本链为空时补建 v1（含 formSnapshot）
            try { rmSync(formDraftFile(project, id), { force: true }) } catch { /* 删不掉不影响提交 */ }
            if (listVersions(project, id).versions.length === 0) {
              ensureFirstVersion(project, node)
            }
            node.answer = summaryOf(form, check.values, check.tables)
            node.status = 'done'
            node.confirmed = true
            if (node.outputVersion != null) node.confirmedVersion = node.outputVersion.n
            node.reconfirm = 'none'
            node.waitsHuman = false
            delete node.phase
            const ev = (Array.isArray(node.evidence) ? node.evidence : []) as unknown[]
            if (!ev.some((x) => typeof x === 'object' && x !== null && (x as { check?: unknown }).check === 'form')) {
              node.evidence = [...ev, { check: 'form', path: outRel, ok: true, at }]
            }
            node.updatedAt = at
            const saved = save(project, loaded.board, { actor: 'human:form' })
            const unlocked = loaded.board.nodes.filter((n) => (n.deps ?? []).includes(id) && (n.status === 'planned' || n.status === 'ready')).length
            const ready = readyUnits(loaded.board).length
            const outVer = node.outputVersion?.n ?? 0
            deps.log('unit form ' + id + ' unchanged ' + outRel + ' v' + String(outVer))
            return sendJson(res, 200, {
              ok: true, id, path: outRel, keys: form.fields.map((f) => f.key), values: check.values, tables: check.tables,
              unlocked, ready, version: saved.version, backedUp: null, unchanged: true, outputVersion: outVer,
            })
          }

          // 情况 B（首次提交或内容有实质变化）：
          // 存量项目升级后首次修改表单时，若磁盘产物已存在且版本链为空，先将改前内容归档为 v1（含旧 formSnapshot）
          if (hadArtifactBefore && listVersions(project, id).versions.length === 0) {
            ensureFirstVersion(project, node)
          }

          // 双态落盘：① 无损结构化 JSON；② 可读 Markdown 产物（独立 output 路径）
          writeStoredFormData(project, id, { at, values: check.values, tables: check.tables })
          mkdirSync(dirname(abs), { recursive: true })
          let backedUp: string | null = null
          if (hadArtifactBefore) {
            try {
              const prev = readFileSync(abs, 'utf8')
              if (!prev.includes('由工作台表单生成')) {
                backedUp = abs + '.bak-form-' + at.replace(/[-:]/g, '').slice(0, 15)
                copyFileSync(abs, backedUp)
              }
            } catch { /* 读不到就不备份，写盘照做 */ }
          }
          writeFileSyncRetry(abs, renderInfoList({
            form, values: check.values, tables: check.tables, unitId: id, unitTitle: node.title, at,
          }), 'utf8')
          // v0.39.0：提交成功 → 草稿作废
          try { rmSync(formDraftFile(project, id), { force: true }) } catch { /* 删不掉不影响提交 */ }

          let nextFormBuf: Buffer | null = null
          try {
            if (existsSync(fvFile) && statSync(fvFile).isFile()) nextFormBuf = readFileSync(fvFile)
          } catch { nextFormBuf = null }

          const arch = archiveVersion(project, node, 'manual', 0, {
            clearConfirm: false,
            force: true,
            now: at,
            note: typeof body.note === 'string' ? body.note : undefined,
            ...(nextFormBuf != null && nextFormBuf.length > 0 ? { formChange: { prevBuf: prevFormBuf, nextBuf: nextFormBuf } } : {}),
          })

          // ① 节点：答案=可读摘要，状态直接 done
          node.answer = summaryOf(form, check.values, check.tables)
          node.output = outRel
          node.status = 'done'
          node.confirmed = true
          if (arch.ok) node.confirmedVersion = arch.n
          node.reconfirm = 'none'
          node.waitsHuman = false
          delete node.phase
          // ② 证据：只留最近一条 form 证据
          const ev = (Array.isArray(node.evidence) ? node.evidence : []) as unknown[]
          node.evidence = [...ev.filter((x) => !(typeof x === 'object' && x !== null && (x as { check?: unknown }).check === 'form')),
            { check: 'form', path: outRel, ok: true, at }]
          node.updatedAt = at

          const saved = save(project, loaded.board, { actor: 'human:form' })
          const outVer = arch.ok ? arch.n : (node.outputVersion?.n ?? 0)
          appendEvent(project, {
            kind: 'unit_form', id, keys: form.fields.map((f) => f.key), path: outRel, version: saved.version,
            ...(arch.ok ? { outputVersion: arch.n } : {}),
          })
          const unlocked = loaded.board.nodes.filter((n) => (n.deps ?? []).includes(id) && (n.status === 'planned' || n.status === 'ready')).length
          const ready = readyUnits(loaded.board).length
          deps.log('unit form ' + id + ' saved ' + outRel + ' keys=' + form.fields.length + ' ready=' + ready + ' v' + saved.version + ' outV=' + String(outVer))
          return sendJson(res, 200, {
            ok: true, id, path: outRel, keys: form.fields.map((f) => f.key), values: check.values, tables: check.tables,
            unlocked, ready, version: saved.version, backedUp, unchanged: false, outputVersion: outVer,
          })
        })
      },
    },
    /**
     * 冻结清单（v0.13.0，方案 §5.6）。一次原子操作：
     *   校验 → 算 sha → 比上一版（**相同则不升版**）→ 存快照 → 写基线 → 节点 done+confirmed
     *   → 记事件 → 按 kind 分档退下游（value 8 个 / structure 27+47 / nature 12 / label 按名字命中）。
     *
     * 幂等是硬要求：内容没变重复点冻结不许制造假的新版本，否则每点一次全库 stale，告警就废了。
     * 冻结本身**不起派工**（不调 runWave）——"退谁"只改状态，什么时候重跑由人/下一轮决定。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/freeze',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再冻结：', { code: 'BOARD_INVALID', errors: loaded.errors })
          const board = loaded.board
          // T-11：冻结会连带改一批节点并写盘，必须防跨进程覆盖
          const seen = board.version
          const node = board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          const rel = (node.output ?? '').trim()
          if (rel === '') return sendErr(res, 400, '节点 ' + id + ' 没有产物路径（output），没法冻结')
          // 只读 node.output 这一份：q10 只交表（方案 §4.4 的"一单元一产物"）
          const abs = outputAbs(project, rel)
          // T-09：越界（output 写了 .. 或指向对话目录外）返回空串 —— 别拿它去拼错误文案
          if (abs === '') return sendErr(res, 400, '产物路径越界，先改节点 output：' + rel)
          const isMdOut = /\.md$/i.test(rel)
          if (!existsSync(abs)) return sendErr(res, 400, (isMdOut ? '清单还没生成：' : '产物还没生成：') + abs)
          /**
           * 2026-11-22：q10 改成只交 xlsx。冻结分两条路：
           *  - `.md`：照旧按《层级还原表》解析出 sha/rows（四档差量保留）；
           *  - 其它（`.xlsx` 等）：**只按文件字节算 sha**，不解析表格——Excel 里没有"哪一列是金额"这种
           *    稳定结构，硬解析只会像 13 列那样把维护成本堆起来。差量退化为"变了/没变"，
           *    下游靠 `stale`（sha 不同）标口径旧，不自动退。
           */
          const isMd = /\.md$/i.test(rel)
          let text = ''
          let table: ReturnType<typeof parseManifest> = null
          let rows: ReturnType<typeof dataRows> = []
          let sha = ''
          if (isMd) {
            try { text = readFileSync(abs, 'utf8') } catch (e) {
              return sendErr(res, 400, '清单读不到：' + (e instanceof Error ? e.message : String(e)))
            }
            table = parseManifest(text)
            const issues = freezeIssues(table)
            if (issues.length > 0) return sendErr(res, 400, issues.join('；'), { issues, path: rel })
            rows = dataRows(table)
            sha = manifestSha(table)
          } else {
            let buf: Buffer
            try { buf = readFileSync(abs) } catch (e) {
              return sendErr(res, 400, '产物读不到：' + (e instanceof Error ? e.message : String(e)))
            }
            if (buf.length === 0) return sendErr(res, 400, '产物是空文件（0 字节）：' + rel, { path: rel })
            sha = createHash('sha256').update(buf).digest('hex').slice(0, 8)
          }
          const prevStored = readStoredBaseline(project)
          const at = new Date().toISOString()

          // —— 幂等（方案 §5.6 步 4）：内容没变 → 不升版、不快照、不动下游，只把节点补成一致 ——
          if (prevStored != null && prevStored.sha === sha) {
            const hasFreezeEv = Array.isArray(node.evidence)
              && node.evidence.some((x) => typeof x === 'object' && x !== null && (x as { check?: unknown }).check === 'freeze')
            const needRepair = node.status !== 'done' || node.confirmed !== true || node.baseline?.sha !== sha || !hasFreezeEv
            if (needRepair) {
              const frozenAt = prevStored.frozenAt !== '' ? prevStored.frozenAt : at
              node.status = 'done'
              node.confirmed = true
              node.reconfirm = 'none'
              delete node.phase
              node.baseline = { version: prevStored.version, sha, at: frozenAt }
              // F-20：noop 修复顺手补齐 freeze evidence，保持节点语义完整
              const ev = (Array.isArray(node.evidence) ? node.evidence : []) as unknown[]
              node.evidence = [
                ...ev.filter((x) => !(typeof x === 'object' && x !== null && (x as { check?: unknown }).check === 'freeze')),
                { check: 'freeze', path: rel, ok: true, at: frozenAt, note: 'v' + prevStored.version + ' ' + sha + ' ' + rows.length + '行' },
              ]
              node.updatedAt = at
              try {
                save(project, board, { actor: 'human:freeze', expectVersion: seen })
              } catch (e) {
                return sendErr(res, storeStatus(e), '板子写入失败：' + (e instanceof Error ? e.message : String(e)))
              }
            }
            appendEvent(project, { kind: 'unit_freeze', id, version: prevStored.version, sha, rows: rows.length, change: 'none', noop: true })
            return sendJson(res, 200, {
              ok: true, noop: true, id, path: rel,
              baseline: { version: prevStored.version, sha, items: rows.length, at: prevStored.frozenAt !== '' ? prevStored.frozenAt : at },
              changed: { kind: 'none', value: [], structure: [], label: [], nature: [] },
              rows: { value: [], structure: [], label: [], nature: [] },
              stale: { count: 0, planned: [], reconfirm: [], flagged: [] },
              version: prevStored.version,
            })
          }

          // —— F-20：先在内存准备好整份板子改动并 lint()，确认无误再写快照/基线，save 失败则回滚基线 ——
          const prevVersion = prevStored?.version ?? 0
          const version = prevVersion + 1
          const prevTable = readSnapshotTable(project, prevVersion)
          const diff = isMd ? diffManifests(prevTable, table) : diffManifests(null, null)

          // —— 分档退下游（只改状态，不起派工）——
          const sc = resolveBoardScenario(board, deps.scenarioRoots)
          const rings = ringsOf(board, sc != null ? cardDirAbs(sc) : deps.driver.cardDir, sc != null ? figureCardDirAbs(sc) : '')
          const prop = propagationOf({ kind: diff.kind, diff, board, rings, curRows: rows, curRoles: table?.roles ?? {} })
          for (const pid of prop.planned) {
            const n = board.nodes.find((x) => x.id === pid)
            if (n == null || n.status === 'doing' || n.status === 'canceled') continue
            n.status = 'planned'
            n.phase = 'rework'
            n.owner = null
            n.lease = null
            n.lastReject = null
            // F-20：退回下游节一并清掉旧 baseline / confirmed / confirmedVersion（保留冻结节点的 baseline）
            n.confirmed = false
            delete n.confirmedVersion
            if (!hasFreezeEvidence(n)) delete n.baseline
            n.updatedAt = at
          }
          for (const rid of prop.reconfirm) {
            const n = board.nodes.find((x) => x.id === rid)
            if (n == null || n.status !== 'done') continue
            n.reconfirm = 'content'
            n.updatedAt = at
          }

          // —— 节点：done + confirmed + 基线引用 + freeze 证据（重复冻结只留一条）——
          node.status = 'done'
          node.confirmed = true
          // v0.25.0：留底就是清单节点的"确认" —— 必须顺手清掉待重确认，
          // 否则会留下 q10 那种 confirmed=true + reconfirm=content 的假待重确认。
          node.reconfirm = 'none'
          delete node.phase
          node.baseline = { version, sha, at }
          node.updatedAt = at
          const ev = (Array.isArray(node.evidence) ? node.evidence : []) as unknown[]
          node.evidence = [
            ...ev.filter((x) => !(typeof x === 'object' && x !== null && (x as { check?: unknown }).check === 'freeze')),
            { check: 'freeze', path: rel, ok: true, at, note: 'v' + version + ' ' + sha + ' ' + rows.length + '行' },
          ]

          // F-20：先 lint() 板子再落盘，避免板子校验失败却已污染快照/基线.json
          const preLint = lint(board)
          if (preLint.errors.length > 0) {
            return sendErr(res, 409, '冻结后的节点表校验未通过，未落盘：', { code: 'BOARD_INVALID', errors: preLint.errors })
          }

          // 派生 stale：done 且登记过基线、但那一版已经不是当前这一版（fail-open：没登记的不算）
          const flagged = board.nodes.filter((n) => isStale(n, sha)).map((n) => n.id)

          // 备份旧 基线.json 以便写盘/save 失败时回滚
          const bFile = baselineFile(project)
          const prevBaselineRaw = existsSync(bFile) ? readFileSync(bFile) : null
          const rollbackBaseline = (): void => {
            try {
              if (prevBaselineRaw != null) writeFileSyncRetry(bFile, prevBaselineRaw)
              else if (existsSync(bFile)) unlinkSync(bFile)
            } catch { /* 回滚失败不掩盖原始错误 */ }
          }

          // —— 升版：快照 → 变更单 → 基线 ——
          try {
            mkdirSync(dirname(snapshotFile(project, version)), { recursive: true })
            if (isMd) {
              writeFileSyncRetry(snapshotFile(project, version), text, 'utf8')
              // 交付件（同基名 .xlsx）一起留底：卡 §1 要求两份产物同一次生成，冻结该记住这一版交付的 Excel
              const xlsxAbs = abs.replace(/\.md$/i, '.xlsx')
              if (existsSync(xlsxAbs)) {
                try { writeFileSyncRetry(snapshotXlsxFile(project, version), readFileSync(xlsxAbs)) } catch { /* xlsx 被占用时不拖垮冻结 */ }
              }
            } else {
              // 非 md 产物：整份留底，扩展名跟着产物走（q10 的 .xlsx）
              const ext = (/\.[A-Za-z0-9]+$/.exec(rel) ?? ['.bin'])[0].toLowerCase()
              writeFileSyncRetry(snapshotFile(project, version).replace(/\.md$/i, ext), readFileSync(abs))
            }
            writeFileSyncRetry(bFile, JSON.stringify({
              version, sha, frozenAt: at, frozenBy: 'human:freeze', rows: rows.length,
              prev: prevStored != null ? { version: prevStored.version, sha: prevStored.sha } : null,
            }, null, 2) + '\n', 'utf8')
            if (prevVersion > 0) {
              mkdirSync(dirname(changeFile(project, prevVersion, version)), { recursive: true })
              writeFileSyncRetry(changeFile(project, prevVersion, version), JSON.stringify({
                from: prevVersion, to: version, at, kind: diff.kind,
                added: diff.added, removed: diff.removed, changed: diff.changed,
                value: diff.value, structure: diff.structure, label: diff.label, nature: diff.nature,
              }, null, 2) + '\n', 'utf8')
            }
          } catch (e) {
            rollbackBaseline()
            return sendErr(res, 500, '基线写盘失败：' + (e instanceof Error ? e.message : String(e)))
          }

          let saved
          try {
            saved = save(project, board, { actor: 'human:freeze', expectVersion: seen })
          } catch (e) {
            rollbackBaseline()
            return sendErr(res, storeStatus(e), '板子写入失败：' + (e instanceof Error ? e.message : String(e)))
          }
          appendEvent(project, {
            kind: 'unit_freeze', id, version, sha, rows: rows.length, change: diff.kind,
            planned: prop.planned.length, reconfirm: prop.reconfirm.length, stale: flagged.length,
            boardVersion: saved.version,
          })
          // 响应里的分档（v0.13.0 与前端对齐）：
          //   changed.* = **节点 id**（前端拿它做"已自动重生成 N 个 / 待你确认 N 个"的文案）；
          //   rows.*    = 清单**行键**（项号|建设内容项|二级模块，排查时定位到具体行）。
          // 每档只填"这一次 kind 决定的那一类"，不会把四类混在一起让人猜。
          const changed = {
            kind: diff.kind,
            value: diff.kind === 'value' ? prop.planned : [],
            structure: diff.kind === 'structure' ? prop.reconfirm : [],
            label: diff.kind === 'label' ? prop.planned : [],
            nature: diff.kind === 'nature' ? prop.planned : [],
          }
          const rowKeys = { value: diff.value, structure: diff.structure, label: diff.label, nature: diff.nature }
          deps.log('unit freeze ' + id + ' v' + version + ' ' + sha + ' kind=' + diff.kind +
            ' planned=' + prop.planned.length + ' reconfirm=' + prop.reconfirm.length + ' stale=' + flagged.length)
          return sendJson(res, 200, {
            ok: true, noop: false, id, path: rel,
            baseline: { version, sha, items: rows.length, at },
            changed,
            rows: rowKeys,
            stale: { count: flagged.length, planned: prop.planned, reconfirm: prop.reconfirm, flagged },
            version: saved.version,
          })
        })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/notes',
      run: async (req, res, u) => {
        const project = u.searchParams.get('dialog') ?? ''
        const id = u.searchParams.get('id') ?? ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        const all = readAllEvents(project)
        /**
         * 2026-11-24（老板：历史记录里要能删）：事件流是 append-only 的，删除不重写文件，
         * 而是记一条 `unit_note_deleted { id, at }`；读的时候把被删掉的那条过滤掉。
         * `at` 就是原事件的 `ts`（ISO，毫秒级），同节点的两条记录不会同毫秒。
         */
        const killed = new Set(all
          .filter((e) => (e as { kind?: string }).kind === 'unit_note_deleted' && (e as { id?: string }).id === id)
          .map((e) => String((e as { at?: string }).at ?? '')))
        const list = all
          .filter((e) => (e as { kind?: string }).kind === 'unit_note' && (e as { id?: string }).id === id)
          .filter((e) => !killed.has(String((e as { ts?: string }).ts ?? '')))
          .map((e) => {
            const ev = e as { ts?: string; text?: string; attachments?: unknown }
            const raw = Array.isArray(ev.attachments) ? ev.attachments : []
            const attachments = raw
              .map((x) => x as { name?: unknown; bytes?: unknown; sha1?: unknown })
              .filter((x) => typeof x.name === 'string' && x.name !== '')
              .map((x) => ({ name: String(x.name), bytes: Number(x.bytes ?? 0) || 0, sha1: String(x.sha1 ?? '') }))
            return {
              at: String(ev.ts ?? ''),
              text: String(ev.text ?? ''),
              attachments,
              // 老事件（v0.16.0 之前）没有 attachments 字段：前端据此显示「该条无附件记录」，
              // 不去猜着把节点现有的材料补绑到某条历史里（猜错比不显示更糟）
              legacy: !Array.isArray(ev.attachments),
            }
          })
          // 只有文字也没有附件的事件才算空记录；纯附件记录（parent 让"只发文件不写字"也算一条）必须留下
          .filter((x) => x.text.trim() !== '' || x.attachments.length > 0)
        return sendJson(res, 200, { ok: true, notes: list })
      },
    },
    /**
     * 删除一条补充记录（2026-11-24，老板：增加对历史会话的删除功能，在历史聊天记录里）。
     * 只记墓碑、不改历史事件；删掉的那条不会再出现在面板，也不会再进派工包（packet.notesOfEvents 同步过滤）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/note/delete',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const at = typeof body.at === 'string' ? body.at : ''
        if (project === '' || id === '' || at === '') return sendErr(res, 400, '需要 dialog、id、at')
        return await withLock(project, () => {
          const all = readAllEvents(project)
          const already = all.some((e) => (e as { kind?: string }).kind === 'unit_note_deleted' && (e as { id?: string }).id === id && (e as { at?: string }).at === at)
          const hit = all
            .find((e) => (e as { kind?: string }).kind === 'unit_note' && (e as { id?: string }).id === id && (e as { ts?: string }).ts === at)
          if (already || hit == null) return sendErr(res, 404, '这条记录不存在（可能已经删过了）')
          appendEvent(project, { kind: 'unit_note_deleted', id, at })
          // 如果板子上的 node.note 仍保留着被删掉的旧文本，按剩余有效 notes 的最后一条刷新（无剩余记录则置空 ''）
          const killed = new Set(all
            .filter((e) => (e as { kind?: string }).kind === 'unit_note_deleted' && (e as { id?: string }).id === id)
            .map((e) => String((e as { at?: string }).at ?? '')))
          killed.add(at)
          const deletedText = String((hit as { text?: string }).text ?? '')
          const loaded = load(project)
          if (loaded.errors.length === 0) {
            const node = loaded.board.nodes.find((n) => n.id === id)
            if (node != null && deletedText !== '' && (node.note ?? '') === deletedText) {
              const remainTexts = all
                .filter((e) => (e as { kind?: string }).kind === 'unit_note' && (e as { id?: string }).id === id)
                .filter((e) => !killed.has(String((e as { ts?: string }).ts ?? '')))
                .map((e) => String((e as { text?: string }).text ?? ''))
                .filter((t) => t.trim() !== '')
              const nextNote = remainTexts.length > 0 ? remainTexts[remainTexts.length - 1] : ''
              if ((node.note ?? '') !== nextNote) {
                node.note = nextNote
                node.updatedAt = new Date().toISOString()
                save(project, loaded.board, { actor: 'human:note:delete' })
              }
            }
          }
          invalidateStateSnapshot(project)
          return sendJson(res, 200, { ok: true, id, at })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/note',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        const note = typeof body.note === 'string' ? body.note : ''
        // v0.16.0：一条交代可以带附件（素材库内的文件名）——附件和文字绑在同一条历史里，
        // 发送时一起登记进 node.inputs（去重），事件里存 attachments 供面板画卡片。
        const files = Array.isArray(body.files)
          ? [...new Set((body.files as unknown[]).map((x) => String(x ?? '').trim()).filter((x) => x !== ''))].slice(0, 30)
          : []
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          // 附件校验：名字必须落在素材库内、且文件真的在（缺失要点名，不许静默丢）
          const attachments: Array<{ name: string; bytes: number; sha1: string }> = []
          const missing: string[] = []
          for (const raw of files) {
            const name = resolveLibraryKey(project, raw)
            if (name == null) { missing.push(raw + '（不是素材库里的文件名）'); continue }
            if (name === LIB_INDEX_FILE || name === LIB_TRASH) { missing.push(name + '（不是素材）'); continue }
            const abs = join(libraryDir(project), name)
            let ok = false
            let bytes = 0
            try { const st = statSync(abs); ok = st.isFile(); bytes = st.size } catch { ok = false }
            if (!ok) { missing.push(name + '（素材库里没有这个文件）'); continue }
            let sha1 = ''
            try { sha1 = createHash('sha1').update(readFileSync(abs)).digest('hex') } catch { sha1 = '' }
            attachments.push({ name, bytes, sha1 })
          }
          if (missing.length > 0) return sendErr(res, 400, '这些附件没法挂上：' + missing.join('；'), { missing })
          for (const a of attachments) {
            const rel = join('素材库', a.name)
            const inputs = Array.isArray(node.inputs) ? node.inputs : []
            if (!inputs.includes(rel)) node.inputs = [...inputs, rel]
          }
          // 材料分发（2026-11-16）：q20 上挂的资源表材料同步给 96–99（场景 materials.from/to 说了算）
          const shared = shareMaterialsOf(loaded.board, id, new Date().toISOString(), deps.scenarioRoots)
          // 只发附件不写字：不动原来的交代正文（空字符串不能把 note 清掉）
          if (note.trim() !== '') node.note = note.slice(0, 4000)
          node.updatedAt = new Date().toISOString()
          const saved = save(project, loaded.board, { actor: 'human:note' })
          appendEvent(project, { kind: 'unit_note', id, text: node.note, attachments, shared, version: saved.version })
          return sendJson(res, 200, {
            ok: true, note: node.note ?? '', version: saved.version, attachments, shared,
            inputs: Array.isArray(node.inputs) ? node.inputs : [],
          })
        })
      },
    },
    /**
     * V1.0：上传产物（0 派工）。body: { dialog, id, name, data(base64/dataURL) }
     * 扩展名必须与 output 一致；写手在跑 → 拒绝；旧版先归档；审稿记 skipped/upload。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/upload-artifact',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        const raw = typeof body.data === 'string' ? body.data : ''
        const rawNote = typeof body.note === 'string' ? body.note.trim() : ''
        if (id === '' || raw === '') return sendErr(res, 400, '需要 id 与 data')
        let buf: Buffer
        try { buf = Buffer.from(raw.replace(/^data:[^;]+;base64,/, ''), 'base64') } catch (e) { return sendErr(res, 400, 'base64 解码失败：' + errText(e)) }
        if (buf.length === 0) return sendErr(res, 400, '空文件')
        if (buf.length > 200 * 1024 * 1024) return sendErr(res, 413, '文件超过 200 MiB')
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再上传：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          if (node.status === 'doing' || inflight(project).some((x) => x.id === id)) {
            return sendErr(res, 409, '这一节正在跑，先「中止本节」再上传产物')
          }
          const rel = String(node.output ?? '')
          if (rel === '') return sendErr(res, 400, '这一节没有产物路径')
          if (!outputInsideProject(project, rel)) return sendErr(res, 400, '产物路径不在项目内')
          const ext = extname(rel).toLowerCase()
          if (name !== '' && extname(name).toLowerCase() !== ext) {
            return sendErr(res, 400, '扩展名必须与产物一致（' + ext + '）')
          }
          const abs = outputAbs(project, rel)
          if (abs === '') return sendErr(res, 400, '产物路径不在项目内')
          // F-11：旧文件未入链先补记 v1；原子替换 abs 后强制归档 manual 新版，失败回滚；finally 清临时文件
          const hadPrev = existsSync(abs)
          const prevBytes = hadPrev ? readFileSync(abs) : null
          if (hadPrev) {
            try {
              const first = ensureFirstVersion(project, node)
              if (first != null && !first.ok) {
                deps.log('upload-artifact ensureFirstVersion failed id=' + id + ': ' + String(first.error))
              }
            } catch (e) {
              deps.log('upload-artifact ensureFirstVersion crashed id=' + id + ': ' + errText(e))
            }
          }
          mkdirSync(dirname(abs), { recursive: true })
          const tmp = join(dirname(abs), '.work', 'upload-' + String(Date.now()) + '-' + String(Math.random()).slice(2, 8) + ext)
          let arch: ReturnType<typeof archiveVersion>
          try {
            mkdirSync(dirname(tmp), { recursive: true })
            writeFileSync(tmp, buf)
            renameSync(tmp, abs)
            const uploadNote = rawNote !== '' ? rawNote : ('上传替换：' + (name !== '' ? name : baseName(rel)))
            arch = archiveVersion(project, node, 'manual', node.attempts ?? 0, { force: true, note: uploadNote })
            if (!arch.ok) {
              try {
                if (prevBytes != null) writeFileSync(abs, prevBytes)
                else rmSync(abs, { force: true })
              } catch { /* 回滚尽力而为 */ }
              return sendErr(res, 500, '归档新版本失败（已回滚产物）：' + String(arch.error))
            }
          } catch (e) {
            try {
              if (prevBytes != null) writeFileSync(abs, prevBytes)
              else rmSync(abs, { force: true })
            } catch { /* 回滚尽力而为 */ }
            return sendErr(res, 500, '写入产物失败：' + errText(e))
          } finally {
            try { rmSync(tmp, { force: true }) } catch { /* 临时文件可能已 rename 走 */ }
          }
          const at = new Date().toISOString()
          node.status = 'done'
          node.phase = undefined
          node.owner = null
          node.lease = null
          node.lastReject = null
          node.review = { at, by: 'upload', items: [], state: 'skipped', reason: 'upload' }
          node.evidence = Array.isArray(node.evidence) ? node.evidence : []
          node.evidence.push({ check: 'file', path: rel, ok: true, at, note: 'upload · ' + String(buf.length) + 'B' })
          node.updatedAt = at
          const saved = save(project, loaded.board, { actor: 'human:upload' })
          appendEvent(project, { kind: 'upload_artifact', id, bytes: buf.length, version: saved.version, n: arch.n })
          appendEvent(project, { kind: 'unit_version', id, n: arch.n, outcome: 'manual', unchanged: false, source: 'upload' })
          return sendJson(res, 200, {
            ok: true, id, bytes: buf.length, version: saved.version,
            n: arch.n, sha1: arch.sha1, outputVersion: node.outputVersion,
          })
        })
      },
    },
    /**
     * 改图回填 · 第 1 步：找候选（2026-11-25，老板：Visio 改完还得自己找保存到哪）。
     *
     * 去「原图目录 + 桌面 / 文档 / 下载 / 图片」里找**同名、比原图新**的图片 ——
     * Visio / 画图「另存为」默认就落这些地方。找到的只是**建议**，回填前人还看得见路径。
     * 只列一层目录（不递归），参数口径见 `src/editmedia.ts`。
     */
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/edit-candidates',
      run: async (req, res, u) => {
        const project = projectOf(u)
        const rel = (u.searchParams.get('rel') ?? '').trim()
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要有效的 dialog')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        if (rel === '') return sendErr(res, 400, '需要 rel（项目内图片路径）')
        if (isUncPath(rel)) return sendErr(res, 400, 'rel 不允许使用网络共享路径')
        const root = resolvePath(project)
        const abs = isAbsolute(rel) ? resolvePath(rel) : resolvePath(join(root, rel))
        if (!isInside(root, abs)) return sendErr(res, 403, '路径越界：只能回填项目目录内的图片', { path: abs })
        if (!isImagePath(abs)) return sendErr(res, 400, '只支持图片文件（svg/png/jpg/gif/webp/bmp/tiff）：' + rel)
        let st: ReturnType<typeof statSync> | null = null
        try { st = statSync(abs) } catch { st = null }
        if (st == null || !st.isFile()) return sendErr(res, 404, '图片不存在：' + rel, { path: abs })
        const r = scanEditCandidates({ project: root, rel: abs, home: homedir(), limit: 24 })
        return sendJson(res, 200, { ok: true, target: r.target, candidates: r.candidates })
      },
    },
    /**
     * 改图回填 · 第 2 步：把选中的图片写回项目（2026-11-25）。
     *
     * 两种来源：`from` = 本机绝对路径（候选列表点一下就走这条，不经过浏览器读文件）；
     * `data` = 上传的 base64（拖进来 / 选文件）。两条最终都落到同一个项目内路径。
     *
     * 写的是某个节点的产物（`node.output` 指到同一路径）→ 顺带归档一个 manual 版本、标 done、
     * 写 evidence（与「直接上传节点产物」同一口径，只是不要求文件名一致、允许任意来源路径）；
     * 写的是正文里引用的图（`_源/图/xxx.svg`）→ 只换文件，不动板子。
     * 旧图一律留底到 `.plan-board/prev-media/`（产物另有版本记录，两份互不替代）。
     */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/replace-media',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const rel = typeof body.rel === 'string' ? body.rel.trim() : ''
        if (rel === '') return sendErr(res, 400, '需要 rel（项目内图片路径）')
        if (isUncPath(rel)) return sendErr(res, 400, 'rel 不允许使用网络共享路径')
        const from = typeof body.from === 'string' ? body.from.trim() : ''
        const raw = typeof body.data === 'string' ? body.data : ''
        if (from === '' && raw === '') return sendErr(res, 400, '需要 from（本机图片绝对路径）或 data（图片字节）')
        const root = resolvePath(project)
        const target = isAbsolute(rel) ? resolvePath(rel) : resolvePath(join(root, rel))
        if (!isInside(root, target)) return sendErr(res, 403, '路径越界：只能回填项目目录内的图片', { path: target })
        if (target === root) return sendErr(res, 400, 'rel 不能是对话目录本身')
        if (!isImagePath(target)) return sendErr(res, 400, '只支持图片文件（svg/png/jpg/gif/webp/bmp/tiff）：' + rel)
        const ext = imageExtOf(target)
        let buf: Buffer
        let origin = ''
        if (from !== '') {
          if (isUncPath(from)) return sendErr(res, 400, 'from 不允许使用网络共享路径')
          if (!isAbsolute(from)) return sendErr(res, 400, 'from 必须是绝对路径')
          const src = resolvePath(from)
          // F-08：from 仅允许落在项目目录或常用候选根目录（桌面/文档/下载/图片）内，拒绝任意本机路径读取
          const allowedFrom = isInside(root, src) || candidateRoots(homedir()).some((c) => isInside(c.dir, src))
          if (!allowedFrom) {
            return sendErr(res, 403, '来源路径超出允许范围：只能从项目目录或桌面/文档/下载/图片回填', { path: src })
          }
          let ss: ReturnType<typeof statSync> | null = null
          try { ss = statSync(src) } catch { ss = null }
          if (ss == null || !ss.isFile()) return sendErr(res, 404, '找不到要回填的文件：' + from, { path: src })
          if (normPathOf(src) === normPathOf(target)) return sendErr(res, 400, '这就是当前这张图，没有变化')
          if (!isImagePath(src)) return sendErr(res, 400, '只收图片文件：' + from)
          if (imageExtOf(src) !== ext) {
            return sendErr(res, 400, '扩展名不一致：这张图是 .' + ext + '，回填的是 .' + imageExtOf(src) + '。请另存成 .' + ext + ' 再回填')
          }
          if (ss.size === 0) return sendErr(res, 400, '文件是空的：' + from)
          if (ss.size > 25 * 1024 * 1024) return sendErr(res, 413, '图片超过 25MB：' + from)
          try { buf = readFileSync(src) } catch (e) { return sendErr(res, 500, '读要回填的文件失败：' + errText(e)) }
          origin = src
        } else {
          const uploadName = typeof body.name === 'string' ? body.name.trim() : ''
          if (uploadName !== '') {
            const upExt = imageExtOf(uploadName)
            if (upExt === '' || upExt !== ext) {
              return sendErr(
                res,
                400,
                '扩展名不一致：这张图是 .' + ext + '，上传的是 ' + (upExt === '' ? uploadName : '.' + upExt) + '。请另存成 .' + ext + ' 再回填',
              )
            }
          }
          try { buf = Buffer.from(raw.replace(/^data:[^;]+;base64,/, ''), 'base64') } catch (e) { return sendErr(res, 400, 'base64 解码失败：' + errText(e)) }
          if (buf.length === 0) return sendErr(res, 400, '空文件')
          if (buf.length > 25 * 1024 * 1024) return sendErr(res, 413, '图片超过 25MB')
          const validImageMagic = (e: string, b: Buffer): boolean => {
            if (e === 'svg') {
              const head = b.subarray(0, Math.min(b.length, 4096)).toString('utf8').replace(/^\uFEFF/, '')
              return /<svg(?:\s|>|\/)/i.test(head)
            }
            if (e === 'png') return b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
            if (e === 'jpg' || e === 'jpeg') return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
            if (e === 'gif') {
              const s = b.subarray(0, 6).toString('ascii')
              return s === 'GIF87a' || s === 'GIF89a'
            }
            if (e === 'webp') return b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP'
            if (e === 'bmp') return b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d
            if (e === 'tif' || e === 'tiff') {
              return b.length >= 4 && (
                (b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00)
                || (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a)
              )
            }
            return false
          }
          if (!validImageMagic(ext, buf)) {
            return sendErr(res, 400, '文件内容与扩展名 .' + ext + ' 不匹配（请确认是合法的 ' + ext.toUpperCase() + ' 图片）')
          }
        }
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再回填：', { errors: loaded.errors })
          const relOut = relativePath(project, target).split('\\').join('/')
          let prevBuf: Buffer | null = null
          if (existsSync(target)) {
            try { prevBuf = readFileSync(target) } catch { prevBuf = null }
          }
          const nextSha1 = createHash('sha1').update(buf).digest('hex')
          if (prevBuf != null && createHash('sha1').update(prevBuf).digest('hex') === nextSha1) {
            return sendJson(res, 200, { ok: true, rel: relOut, bytes: buf.length, unchanged: true, version: null })
          }
          const targetNorm = normPathOf(target)
          // 1. 优先匹配 node.output 直接等于 target 的节点（原 hit）
          const hit = loaded.board.nodes.find((n) => n.type === 'task' && n.output !== ''
            && outputAbs(project, n.output) !== ''
            && normPathOf(outputAbs(project, n.output)) === targetNorm)
          if (hit != null && hit.status === 'doing') return sendErr(res, 409, '这一节正在跑，先「中止本节」再回填图')

          // 2. 若未直接命中，收集 body.nodeId 与正文引用了该图片的 .md 任务节点
          const mdReferencesTarget = (mdAbs: string): boolean => {
            let text = ''
            try { text = readFileSync(mdAbs, 'utf8') } catch { return false }
            const mdDir = dirname(mdAbs)
            const re = /!\[[^\]]*\]\(([^)\r\n]+)\)/g
            let m: RegExpExecArray | null
            while ((m = re.exec(text)) !== null) {
              let rawUrl = m[1].trim()
              if (rawUrl.startsWith('<')) {
                const closeIdx = rawUrl.indexOf('>')
                if (closeIdx > 1) rawUrl = rawUrl.slice(1, closeIdx).trim()
              } else {
                rawUrl = rawUrl.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim()
              }
              rawUrl = rawUrl.replace(/[?#].*$/, '').trim()
              if (rawUrl === '' || /^(?:https?:|data:|mailto:)/i.test(rawUrl)) continue
              let decoded = rawUrl
              try { decoded = decodeURIComponent(rawUrl) } catch { /* 保留原串 */ }
              const cand1 = resolvePath(mdDir, decoded)
              if (isInside(root, cand1) && normPathOf(cand1) === targetNorm) return true
              const cand2 = resolvePath(root, decoded)
              if (isInside(root, cand2) && normPathOf(cand2) === targetNorm) return true
            }
            return false
          }

          const related: typeof loaded.board.nodes = []
          if (hit == null) {
            const seenIds = new Set<string>()
            const reqNodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : ''
            if (reqNodeId !== '') {
              const reqNode = loaded.board.nodes.find((n) => n.id === reqNodeId && n.type === 'task' && n.status !== 'canceled')
              if (reqNode != null) {
                if (reqNode.status === 'doing') return sendErr(res, 409, '这一节正在跑，先「中止本节」再回填图')
                seenIds.add(reqNode.id)
                related.push(reqNode)
              }
            }
            for (const n of loaded.board.nodes) {
              if (n.type !== 'task' || n.status === 'canceled' || seenIds.has(n.id)) continue
              if (n.output == null || n.output === '' || !/\.(md|markdown)$/i.test(n.output)) continue
              const mdAbs = outputAbs(project, n.output)
              if (mdAbs === '' || !existsSync(mdAbs)) continue
              if (!mdReferencesTarget(mdAbs)) continue
              if (n.status === 'doing') return sendErr(res, 409, '引用这张图的节点正在跑，先「中止本节」再回填图')
              seenIds.add(n.id)
              related.push(n)
            }
          }

          if (existsSync(target)) {
            try {
              const backup = mediaBackupPath(project, target)
              mkdirSync(dirname(backup), { recursive: true })
              copyFileSync(target, backup)
              prunePrevMedia(project, 60)
            } catch { /* 留底失败不挡回填：版本记录里还有一份 */ }
          }
          try {
            mkdirSync(dirname(target), { recursive: true })
            // 先写临时文件再 rename：中途失败不会留下半张图（rename 覆盖在 Windows 上也是原子的）
            const tmp = join(dirname(target), '.' + baseName(target) + '.bf-' + String(Date.now()))
            writeFileSync(tmp, buf)
            renameSync(tmp, target)
          } catch (e) {
            return sendErr(res, 500, '写图片失败：' + errText(e))
          }

          const editNote = '编辑图片：' + baseName(relOut)
          if (hit != null) {
            const arch = archiveVersion(project, hit, 'manual', hit.attempts ?? 0, { note: editNote })
            if (!arch.ok) return sendErr(res, 500, '图已写入，但归档版本失败：' + String(arch.error))
            const at = new Date().toISOString()
            hit.status = 'done'
            hit.phase = undefined
            hit.lastReject = null
            hit.review = { at, by: 'upload', items: [], state: 'skipped', reason: 'upload' }
            hit.evidence = Array.isArray(hit.evidence) ? hit.evidence : []
            hit.evidence.push({ check: 'file', path: relOut, ok: true, at, note: '回填改图 · ' + String(buf.length) + 'B' })
            hit.updatedAt = at
            const saved = save(project, loaded.board, { actor: 'human:edit-image' })
            appendEvent(project, {
              kind: 'media_replace', id: hit.id, rel: relOut, bytes: buf.length,
              from: origin === '' ? 'upload' : origin, version: saved.version, n: arch.unchanged ? 0 : arch.n,
            })
            invalidateStateSnapshot(project)
            return sendJson(res, 200, {
              ok: true, rel: relOut, bytes: buf.length, artifact: hit.id,
              version: arch.unchanged ? null : arch.n, unchanged: arch.unchanged,
              versions: [{ id: hit.id, n: arch.n, unchanged: arch.unchanged }],
            })
          }

          if (related.length === 0) {
            appendEvent(project, { kind: 'media_replace', rel: relOut, bytes: buf.length, from: origin === '' ? 'upload' : origin })
            invalidateStateSnapshot(project)
            return sendJson(res, 200, { ok: true, rel: relOut, bytes: buf.length, artifact: null, version: null, versions: [] })
          }

          const at = new Date().toISOString()
          const archivedList: Array<{ id: string; n: number; unchanged: boolean }> = []
          for (const n of related) {
            const outAbs = outputAbs(project, n.output)
            if (outAbs === '' || !existsSync(outAbs)) continue
            ensureFirstVersion(
              project,
              n,
              prevBuf != null && prevBuf.length > 0 ? { mediaChanges: [{ rel: relOut, nextBuf: prevBuf }] } : undefined,
            )
            const arch = archiveVersion(project, n, 'manual', n.attempts ?? 0, {
              force: true,
              note: editNote,
              mediaChanges: [{ rel: relOut, prevBuf, nextBuf: buf }],
            })
            if (!arch.ok) return sendErr(res, 500, '图已写入，但归档节点 ' + n.id + ' 版本失败：' + String(arch.error))
            n.updatedAt = at
            archivedList.push({ id: n.id, n: arch.n, unchanged: arch.unchanged })
          }
          if (archivedList.length === 0) {
            appendEvent(project, { kind: 'media_replace', rel: relOut, bytes: buf.length, from: origin === '' ? 'upload' : origin })
            invalidateStateSnapshot(project)
            return sendJson(res, 200, { ok: true, rel: relOut, bytes: buf.length, artifact: null, version: null, versions: [] })
          }
          const saved = save(project, loaded.board, { actor: 'human:edit-image' })
          const primary = archivedList[0]
          appendEvent(project, {
            kind: 'media_replace', id: primary.id, rel: relOut, bytes: buf.length,
            from: origin === '' ? 'upload' : origin, version: saved.version, n: primary.unchanged ? 0 : primary.n,
            nodes: archivedList.map((x) => ({ id: x.id, n: x.n })),
          })
          invalidateStateSnapshot(project)
          return sendJson(res, 200, {
            ok: true, rel: relOut, bytes: buf.length, artifact: primary.id,
            version: primary.unchanged ? null : primary.n, unchanged: primary.unchanged,
            versions: archivedList,
          })
        })
      },
    },
    /** Prompt 266 / Prompt 431：在线读取 .xlsx 节点产物或独立项目表格结构化网格（严格白名单与 realpath 防逃逸校验） */
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/xlsx',
      run: async (_req, res, u) => {
        const project = projectOf(u)
        if (project === '') return sendErr(res, 400, '需要 project/dialog（项目目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const id = (u.searchParams.get('id') ?? '').trim()
        const fileRelRaw = (u.searchParams.get('fileRel') ?? '').trim()
        if (id === '' && fileRelRaw === '') return sendErr(res, 400, '需要 id（节点 ID）或 fileRel（项目内 _源/... 或 成果/... 相对路径）')

        let loaded
        try { loaded = load(project) } catch (e) { return sendErr(res, 500, '读取项目板失败：' + errText(e)) }
        const root = resolvePath(project)
        let node: Unit | null = null
        let rel = ''
        let abs = ''
        let allowedRoot = root

        if (id !== '') {
          const hit = loaded.board.nodes.find((n) => n.id === id)
          if (hit == null) return sendErr(res, 404, '节点不存在：' + id)
          node = hit
          rel = String(node.output ?? '').trim().replace(/\\/g, '/')
          if (rel === '' || !rel.toLowerCase().endsWith('.xlsx')) {
            return sendErr(res, 400, '该节点产物不是 .xlsx 文件：' + (rel || '（空）'))
          }
          abs = resolvePath(outputAbs(project, rel))
        } else {
          if (isUncPath(fileRelRaw) || isAbsolute(fileRelRaw) || /^[A-Za-z]:[\\/]/.test(fileRelRaw)) {
            return sendErr(res, 403, '路径非法：fileRel 仅支持项目内 _源/... 或 成果/... 相对路径')
          }
          const normRel = fileRelRaw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/')
          if (normRel.split('/').some((s) => s === '..') || !normRel.toLowerCase().endsWith('.xlsx')) {
            return sendErr(res, 400, 'fileRel 必须为合法的项目内 .xlsx 相对路径：' + fileRelRaw)
          }
          const topSeg = normRel.split('/')[0] ?? ''
          if (topSeg !== '_源' && topSeg !== '成果') {
            return sendErr(res, 403, '仅允许读取项目内 _源/ 或 成果/ 目录下的 .xlsx 文件')
          }
          rel = normRel
          allowedRoot = resolvePath(join(project, topSeg))
          abs = resolvePath(join(project, normRel))
          const normKey = normRel.toLowerCase()
          node = loaded.board.nodes.find(
            (n) => n.type === 'task' && n.status !== 'canceled'
              && String(n.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === normKey,
          ) ?? null
        }

        if (!withinDir(abs, root) || !withinDir(abs, allowedRoot) || normPathOf(abs) === normPathOf(root)) {
          return sendErr(res, 403, '路径越界：仅允许读取项目目录内的 .xlsx 产物')
        }
        const relFromRoot = relativePath(root, abs).replace(/\\/g, '/')
        if ((relFromRoot.split('/')[0]?.toLowerCase() ?? '') === '.plan-board') {
          return sendErr(res, 403, '禁止读取内部状态目录 .plan-board/ 下的文件')
        }
        let st: { isFile(): boolean } | null = null
        try { st = statSync(abs) } catch { st = null }
        if (st == null || !st.isFile()) return sendErr(res, 404, 'Excel 文件不存在：' + rel)
        try {
          const realRoot = realpathSync(root)
          const realAllowed = realpathSync(allowedRoot)
          const realAbs = realpathSync(abs)
          if (!withinDir(realAbs, realRoot) || !withinDir(realAbs, realAllowed) || normPathOf(realAbs) === normPathOf(realRoot)) {
            return sendErr(res, 403, '路径越界：禁止通过符号链接读取项目外文件')
          }
          const realRel = relativePath(realRoot, realAbs).replace(/\\/g, '/')
          if ((realRel.split('/')[0]?.toLowerCase() ?? '') === '.plan-board') {
            return sendErr(res, 403, '禁止读取内部状态目录 .plan-board/ 下的文件')
          }
        } catch {
          return sendErr(res, 404, 'Excel 文件无法读取：' + rel)
        }

        const serializeWb = (wb: XlsxWorkbook) => wb.sheets.map((sh) => ({
          name: sh.name,
          rowsCount: Math.max(0, sh.maxRow + 1),
          colsCount: Math.max(0, sh.maxCol + 1),
          merges: sh.merges,
          cells: sh.rows.flatMap((row) =>
            [...row.cells.values()].map((c) => ({
              ref: c.ref,
              r: c.r,
              c: c.c,
              t: c.t,
              raw: c.raw,
              text: c.text,
              ...(c.formula != null ? { formula: c.formula } : {}),
              ...(c.fill != null ? { fill: c.fill } : {}),
              ...(c.fontColor != null ? { fontColor: c.fontColor } : {}),
              ...(c.bold === true ? { bold: true } : {}),
            })),
          ),
        }))

        try {
          const wb = parseXlsxFile(abs)
          return sendJson(res, 200, {
            ok: true,
            ...(node != null ? { id: node.id } : {}),
            title: node != null ? node.title : baseName(rel),
            outputRel: rel,
            sheets: serializeWb(wb),
          })
        } catch (e) {
          return sendErr(res, 500, '解析 .xlsx 失败：' + errText(e))
        }
      },
    },
    /** Prompt 266 / Prompt 431：工作台 0 Token 原位保真编辑 .xlsx 节点产物或独立项目表格（自动版本归档、刷新侧车并触发云同步） */
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/xlsx/edit',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        if (project === '') return sendErr(res, 400, '需要 project/dialog（项目目录绝对路径）')
        if (!existsSync(boardFile(project))) return sendErr(res, 404, '这个目录里没有项目板')
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const fileRelRaw = typeof body.fileRel === 'string' ? body.fileRel.trim() : ''
        if (id === '' && fileRelRaw === '') return sendErr(res, 400, '需要 id（节点 ID）或 fileRel（项目内 _源/... 或 成果/... 相对路径）')
        const operations = Array.isArray(body.operations) ? (body.operations as XlsxEditOp[]) : []
        if (operations.length === 0) return sendErr(res, 400, 'operations 不能为空')
        const note = typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim().slice(0, 120) : '工作台在线编辑 Excel'

        const serializeWb = (wb: XlsxWorkbook) => wb.sheets.map((sh) => ({
          name: sh.name,
          rowsCount: Math.max(0, sh.maxRow + 1),
          colsCount: Math.max(0, sh.maxCol + 1),
          merges: sh.merges,
          cells: sh.rows.flatMap((row) =>
            [...row.cells.values()].map((c) => ({
              ref: c.ref,
              r: c.r,
              c: c.c,
              t: c.t,
              raw: c.raw,
              text: c.text,
              ...(c.formula != null ? { formula: c.formula } : {}),
              ...(c.fill != null ? { fill: c.fill } : {}),
              ...(c.fontColor != null ? { fontColor: c.fontColor } : {}),
              ...(c.bold === true ? { bold: true } : {}),
            })),
          ),
        }))

        try {
          const out = await withLock(project, () => {
            const loaded = load(project)
            const root = resolvePath(project)
            let node: Unit | null = null
            let rel = ''
            let abs = ''
            let allowedRoot = root

            if (id !== '') {
              const hit = loaded.board.nodes.find((n) => n.id === id)
              if (hit == null) return { errCode: 404 as const, error: '节点不存在：' + id }
              node = hit
              rel = String(node.output ?? '').trim().replace(/\\/g, '/')
              if (rel === '' || !rel.toLowerCase().endsWith('.xlsx')) {
                return { errCode: 400 as const, error: '该节点产物不是 .xlsx 文件：' + (rel || '（空）') }
              }
              abs = resolvePath(outputAbs(project, rel))
            } else {
              if (isUncPath(fileRelRaw) || isAbsolute(fileRelRaw) || /^[A-Za-z]:[\\/]/.test(fileRelRaw)) {
                return { errCode: 403 as const, error: '路径非法：fileRel 仅支持项目内 _源/... 或 成果/... 相对路径' }
              }
              const normRel = fileRelRaw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/')
              if (normRel.split('/').some((s) => s === '..') || !normRel.toLowerCase().endsWith('.xlsx')) {
                return { errCode: 400 as const, error: 'fileRel 必须为合法的项目内 .xlsx 相对路径：' + fileRelRaw }
              }
              const topSeg = normRel.split('/')[0] ?? ''
              if (topSeg !== '_源' && topSeg !== '成果') {
                return { errCode: 403 as const, error: '仅允许编辑项目内 _源/ 或 成果/ 目录下的 .xlsx 文件' }
              }
              rel = normRel
              allowedRoot = resolvePath(join(project, topSeg))
              abs = resolvePath(join(project, normRel))
              const normKey = normRel.toLowerCase()
              node = loaded.board.nodes.find(
                (n) => n.type === 'task' && n.status !== 'canceled'
                  && String(n.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === normKey,
              ) ?? null
            }

            if (!withinDir(abs, root) || !withinDir(abs, allowedRoot) || normPathOf(abs) === normPathOf(root)) {
              return { errCode: 403 as const, error: '路径越界：仅允许编辑项目目录内的 .xlsx 产物' }
            }
            const relFromRoot = relativePath(root, abs).replace(/\\/g, '/')
            if ((relFromRoot.split('/')[0]?.toLowerCase() ?? '') === '.plan-board') {
              return { errCode: 403 as const, error: '禁止编辑内部状态目录 .plan-board/ 下的文件' }
            }
            if (!existsSync(abs) || !statSync(abs).isFile()) {
              return { errCode: 404 as const, error: 'Excel 文件不存在：' + rel }
            }
            const realRoot = realpathSync(root)
            const realAllowed = realpathSync(allowedRoot)
            const realAbs = realpathSync(abs)
            if (!withinDir(realAbs, realRoot) || !withinDir(realAbs, realAllowed) || normPathOf(realAbs) === normPathOf(realRoot)) {
              return { errCode: 403 as const, error: '路径越界：禁止通过符号链接编辑项目外文件' }
            }
            const realRel = relativePath(realRoot, realAbs).replace(/\\/g, '/')
            if ((realRel.split('/')[0]?.toLowerCase() ?? '') === '.plan-board') {
              return { errCode: 403 as const, error: '禁止编辑内部状态目录 .plan-board/ 下的文件' }
            }

            if (node != null) ensureFirstVersion(project, node)
            const edited = editXlsxFile(abs, operations, { dryRun: false })
            let version: number | null = null
            if (node != null) {
              const arch = archiveVersion(project, node, 'manual', node.attempts ?? 0, { force: true, note })
              version = arch.ok ? arch.n : null
              if (node.confirmed === true) {
                node.confirmed = false
                node.updatedAt = new Date().toISOString()
                save(project, loaded.board, { actor: 'human:edit-xlsx' })
              }
            }
            try {
              ensureXlsxSidecar(project, abs)
            } catch { /* 侧车刷新失败不阻断保存 */ }
            return {
              errCode: null,
              nodeId: node?.id ?? '',
              rel,
              version,
              edited,
            }
          })

          if (out.errCode != null) return sendErr(res, out.errCode, out.error)
          invalidateStateSnapshot(project)
          try { deps.cloudDaemon?.notifyLocalProjectWrite(project) } catch { /* ignore */ }
          return sendJson(res, 200, {
            ok: true,
            ...(out.nodeId !== '' ? { id: out.nodeId } : {}),
            outputRel: out.rel,
            version: out.version,
            modifiedSheets: out.edited.modifiedSheets,
            changedCells: out.edited.changedCells,
            recalculatedFormulas: out.edited.recalculatedFormulas,
            diffs: out.edited.diffs,
            warnings: out.edited.warnings,
            sheets: serializeWb(out.edited.workbook),
          })
        } catch (e) {
          const code = e instanceof XlsxEditError ? 400 : 500
          return sendErr(res, code, errText(e))
        }
      },
    },
  ]
}
