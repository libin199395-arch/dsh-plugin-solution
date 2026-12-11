/**
 * 素材组路由（从 routes.ts 搬出，纯搬运：路径、字段名、状态码、文案、执行顺序均未改）。
 *
 * 用法：本文件导出「匹配器 + 处理函数」列表，routes.ts 在素材组原来的位置按原顺序逐条问：
 *   const materialHit = materialsHandlers.find((h) => h.match(req.method ?? '', sub))
 *   if (materialHit != null) { await materialHit.run(req, res, u); return }
 *
 * 列表顺序 = 原来 routes.ts 里的 if 顺序：
 *   /unit/materials → /unit/material/meta → /unit/material → /unit/material/rename
 *   → /unit/material/delete → /unit/material/restore → /unit/import → /unit/upload
 * match 只判断「方法 + 路径」；处理函数体原样搬入，return / 副作用顺序不变。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from 'node:fs'
import { basename as baseName, isAbsolute, join, relative as relativePath, resolve as resolvePath } from 'node:path'
import type { Board } from '../schema.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { isSafeInstructionId } from '../instruction.js'
import {
  LIB_INDEX_FILE, LIB_TRASH, MATERIAL_ACTION, MATERIAL_HOW, collectMaterials, libraryDir, libraryNameOf, materialsDir,
  placeInLibrary, markFinalMaterial, readIndex, recordFlow, recordImport, recordRename, resolveLibraryKey, resolveMaterials,
} from '../materials.js'
import {
  materialNameIssue, readBody, sameOrigin, sendErr, sendJson, shareMaterialsOf, targetOf,
  type Req, type Res,
} from './shared.js'
import { invalidateStateSnapshot } from './state.js'

/**
 * 本组路由目前不依赖 mountRoutes 闭包里的任何东西（deps / runs / assembles 都用不到），
 * ctx 先留空，保持与「同目录其他路由组」一致的调用形态。
 */
export interface MaterialsCtx {}

export interface MaterialsHandler {
  match: (method: string, sub: string) => boolean
  run: (req: Req, res: Res, u: URL) => Promise<void> | void
}

/* ---------------- 素材库改名/删除的 inputs 联动（v0.16.0） ---------------- */

/** 素材库键（`<unitId>/<file>` 或 `<file>`）：拆分/校验。V1.0 起允许一层节点目录。 */
const libKeyParts = (s: string): string[] => s.replace(/\\/g, '/').split('/').filter((x) => x !== '')
const libKeyDir = (s: string): string => {
  const parts = libKeyParts(s)
  return parts.length > 1 ? parts[0] : ''
}
const libKeyBase = (s: string): string => libKeyParts(s).slice(-1)[0] ?? ''
const joinLibKey = (dir: string, base: string): string => (dir === '' ? base : dir + '/' + base)

/**
 * F-03：素材库键安全解析 —— 统一 `/rename` / `/delete` / `/restore` 的越界门禁。
 * 校验 1–2 段、逐段过 `materialNameIssue`、禁 `.` / `..` / `LIB_INDEX_FILE` / `LIB_TRASH`、
 * 禁绝对路径，并用 `resolvePath` + `relativePath` 确认解析结果严格落在 `素材库/` 内。
 */
function resolveSafeLibPath(
  project: string,
  rawKey: string,
): { ok: true; key: string; parts: string[]; abs: string; base: string } | { ok: false; error: string } {
  const normKey = rawKey.replace(/\\/g, '/').trim()
  if (normKey === '' || normKey.startsWith('/') || isAbsolute(rawKey)) {
    return { ok: false, error: '文件名非法：' + rawKey }
  }
  const parts = libKeyParts(normKey)
  if (parts.length === 0 || parts.length > 2) {
    return { ok: false, error: '素材库路径最多一层节点目录：<unitId>/<文件名>' }
  }
  for (const part of parts) {
    if (part === '.' || part === '..') return { ok: false, error: '文件名非法：' + rawKey }
    if (part === LIB_INDEX_FILE || part === LIB_TRASH) {
      return { ok: false, error: '不能操作索引文件或回收站目录：' + part }
    }
    const issue = materialNameIssue(part)
    if (issue !== '') return { ok: false, error: issue }
  }
  const lib = resolvePath(libraryDir(project))
  const abs = resolvePath(lib, ...parts)
  const rel = relativePath(lib, abs)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    return { ok: false, error: '素材库路径越界：' + rawKey }
  }
  const key = parts.join('/')
  return { ok: true, key, parts, abs, base: parts[parts.length - 1] }
}

/** 换掉 input 路径里的文件名，保留原来的写法（相对/绝对、反斜杠/正斜杠） */
function inputWithName(dialog: string, raw: string, to: string): string {
  const v = String(raw).trim()
  if (isAbsolute(v.replace(/\\/g, '/'))) return join(libraryDir(dialog), to)
  const slash = v.includes('\\') ? '\\' : '/'
  const segs = v.replace(/\\/g, '/').split('/').filter((x) => x !== '')
  if (segs.length === 0) return join('素材库', to)
  segs[segs.length - 1] = to
  return segs.join(slash)
}

/**
 * 改名时同步**所有**节点的 `node.inputs`（不光是发起改名的那个节点）。
 * 不同步的后果：节点材料断链，派工时子代理拿到一个不存在的路径。
 */
function renameInputsInBoard(board: Board, dialog: string, from: string, to: string): Array<{ id: string; from: string; to: string }> {
  const out: Array<{ id: string; from: string; to: string }> = []
  for (const n of board.nodes) {
    const list = Array.isArray(n.inputs) ? n.inputs : []
    let dirty = false
    const next = list.map((raw) => {
      if (libraryNameOf(dialog, String(raw)) !== from) return String(raw)
      const repl = inputWithName(dialog, String(raw), to)
      dirty = true
      out.push({ id: n.id, from: String(raw), to: repl })
      return repl
    })
    if (!dirty) continue
    n.inputs = [...new Set(next)]
    n.updatedAt = new Date().toISOString()
  }
  return out
}

/** 删除（移入回收站）时把引用摘掉；返回受影响的节点 id */
function removeInputsInBoard(board: Board, dialog: string, name: string): string[] {
  const ids: string[] = []
  for (const n of board.nodes) {
    const list = Array.isArray(n.inputs) ? n.inputs : []
    const next = list.filter((raw) => libraryNameOf(dialog, String(raw)) !== name)
    if (next.length === list.length) continue
    n.inputs = next
    n.updatedAt = new Date().toISOString()
    ids.push(n.id)
  }
  return ids
}

/** 索引里「来自节点」列可能是多个 id（顿号/逗号分隔） */
const splitNodeList = (s: string): string[] =>
  String(s ?? '').split(/[、,，\s]+/).map((x) => x.trim()).filter((x) => x !== '')

/** 节点视角的轻量视图（collectMaterials 用；板子坏了返回空） */
function materialNodesOf(project: string): Array<{ id: string; title: string; inputs?: string[] }> {
  try {
    const loaded = load(project)
    return loaded.board.nodes.map((n) => ({ id: n.id, title: n.title, inputs: Array.isArray(n.inputs) ? n.inputs : [] }))
  } catch { return [] }
}

/**
 * 把一批绝对路径导入素材库并登记到节点（供 /unit/import 与 /unit/from-clipboard 共用）。
 *
 * v0.16.0：
 *  - 落库走 `placeInLibrary`（同内容不新建、同名不同内容自动 `-v2`）；
 *  - 索引写**两段式**（台账按指纹一行 + 流水每次一行），带 `how` / `originPath`；
 *  - 同内容且已入账 → 流水写「重复导入」，不再产生新文件。
 */
export function importPathsInto(project: string, node: Board['nodes'][number], rawPaths: string[], how: string): { added: string[]; failed: string[]; duplicates: string[] } {
  const added: string[] = []
  const failed: string[] = []
  const duplicates: string[] = []
  const dir = libraryDir(project)
  mkdirSync(dir, { recursive: true })
  for (const raw of rawPaths) {
    const src = raw.trim().replace(/^"|"$/g, '')
    if (src === '') continue
    try {
      if (!existsSync(src)) { failed.push(src + '（找不到文件）'); continue }
      // 已在素材库里的文件（剪贴板位图落点）：只登记、不再复制一份
      const inLib = resolveLibraryKey(project, src)
      if (inLib != null) {
        const rel = join('素材库', inLib)
        const inputs = Array.isArray(node.inputs) ? node.inputs : []
        if (!inputs.includes(rel)) node.inputs = [...inputs, rel]
        if (!added.includes(inLib)) added.push(inLib)
        continue
      }
      if (statSync(src).isDirectory()) {
        // 目录：只展开一层文件（与约定目录的扫描口径一致）
        let names: string[] = []
        try { names = readdirSync(src) } catch { names = [] }
        let n = 0
        for (const name of names.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))) {
          const abs = join(src, name)
          try { if (!statSync(abs).isFile()) continue } catch { continue }
          if (importPathsInto(project, node, [abs], how).added.length > 0) n += 1
        }
        if (n === 0) failed.push(src + '（目录里没有可直接导入的文件）')
        continue
      }
      const buf = readFileSync(src)
      if (buf.length > 200 * 1024 * 1024) { failed.push(src + '（超过 200MB）'); continue }
      const placed = placeInLibrary(project, baseName(src), buf, node.id)
      // 只有"没新建文件 + 索引里本来就记过"才算重复导入；剪贴板位图第一次登记仍是「导入」
      const known = readIndex(project).flow.some((r) => r.file === placed.name && (r.action === MATERIAL_ACTION.import || r.action === MATERIAL_ACTION.duplicate))
      const duplicate = placed.duplicate && known
      recordImport(project, {
        file: placed.name, sha1: placed.sha1, bytes: placed.bytes, nodeId: node.id,
        how, originPath: src, duplicate,
      })
      if (duplicate) { if (!duplicates.includes(placed.name)) duplicates.push(placed.name) }
      const rel = join('素材库', placed.name)
      const inputs = Array.isArray(node.inputs) ? node.inputs : []
      if (!inputs.includes(rel)) node.inputs = [...inputs, rel]
      if (!added.includes(placed.name)) added.push(placed.name)
    } catch (e) {
      failed.push(src + '（' + (e instanceof Error ? e.message : String(e)) + '）')
    }
  }
  return { added, failed, duplicates }
}

export function createMaterialsHandlers(ctx: MaterialsCtx): MaterialsHandler[] {
  return [
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/materials',
      run: async (req, res, u) => {
        const project = u.searchParams.get('dialog') ?? ''
        if (project === '' || !existsSync(project)) return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        let nodes: Array<{ id: string; title: string; inputs?: string[] }> = []
        try {
          const loaded = load(project)
          nodes = loaded.board.nodes.map((n) => ({ id: n.id, title: n.title, inputs: Array.isArray(n.inputs) ? n.inputs : [] }))
        } catch { nodes = [] } // 板子坏了不影响看库（只是没有节点视角）
        const lib = collectMaterials(project, { nodes })
        return sendJson(res, 200, { ok: true, library: lib.library, items: lib.items, deleted: lib.deleted, nodes: lib.nodes })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/material/meta',
      run: async (req, res, u) => {
        const project = u.searchParams.get('dialog') ?? ''
        const name = u.searchParams.get('name') ?? ''
        if (project === '' || name === '') return sendErr(res, 400, '需要 dialog、name')
        let nodes: Array<{ id: string; title: string; inputs?: string[] }> = []
        try {
          const loaded = load(project)
          nodes = loaded.board.nodes.map((n) => ({ id: n.id, title: n.title, inputs: Array.isArray(n.inputs) ? n.inputs : [] }))
        } catch { nodes = [] }
        const lib = collectMaterials(project, { nodes })
        const item = lib.items.find((x) => x.name === name) ?? null
        if (item == null) return sendErr(res, 404, '素材库里没有这个文件：' + name, { library: lib.library })
        return sendJson(res, 200, { ok: true, item, library: lib.library })
      },
    },
    {
      match: (method, sub) => method === 'GET' && sub === '/unit/material',
      run: async (req, res, u) => {
        const project = u.searchParams.get('dialog') ?? ''
        // id 可省（v0.16.0）：素材库管理页签里的缩略图不属于某一个节点，只按素材库找
        const id = u.searchParams.get('id') ?? ''
        const name = u.searchParams.get('name') ?? ''
        if (project === '' || name === '') return sendErr(res, 400, '需要 dialog、name')
        // 越界校验（C5）：name 只许是"素材库里的一个文件名"。不拦的话 `..\..\x` 会被 join 拼出
        // 对话目录外，existsSync 一命中就是本机任意文件读（loopback 挡不住浏览器顶层导航）。
        const nameKey = name.replace(/\\/g, '/')
        const nameParts = libKeyParts(nameKey)
        if (nameParts.length === 0 || nameParts.length > 2) return sendErr(res, 400, '素材库路径最多一层节点目录：<unitId>/<文件名>')
        for (const part of nameParts) {
          const bad = materialNameIssue(part)
          if (bad !== '') return sendErr(res, 400, bad, { name })
        }
        // id 同样会拼进路径（`_源/输入/<id>/`）：不许带分隔符/上跳，否则 name 校验也挡不住 root 本身越界
        if (id !== '' && !isSafeInstructionId(id)) return sendErr(res, 400, '节点 id 含路径分隔符或非法字符：' + id)
        // 材料可能在两处：旧兼容层 `_源/输入/<id>/` 与统一的 `素材库/`（图片缩略图靠这条路由）
        const candidates = id === '' ? [libraryDir(project)] : [materialsDir(project, id), libraryDir(project)]
        let abs = ''
        for (const dir of candidates) {
          const root = resolvePath(dir)
          const p = resolvePath(root, ...nameParts)
          // 双重保险：即使上面的字符校验漏了，解析结果也必须仍在目标目录内
          const rel = relativePath(root, p)
          if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue
          if (existsSync(p)) { abs = p; break }
        }
        if (abs === '') return sendErr(res, 404, '材料不存在：' + name)
        const ext = name.toLowerCase().slice(name.lastIndexOf('.'))
        /**
         * T-15（2026-11-17）：同源 XSS 面。
         * `.svg` 里能写 `<script>`，`.pdf` 也能带脚本；以前直接回 `image/svg+xml` / `application/pdf`
         * 且不带 `nosniff` —— 浏览器顶层打开素材 URL 就等于在插件源上执行上传的文件。
         * 现在：只有真·位图内联；svg / pdf / 其它一律 `application/octet-stream` + 附件下载。
         */
        const INLINE_IMAGE: Record<string, string> = {
          '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
        }
        const inlineMime = INLINE_IMAGE[ext] ?? ''
        const buf = readFileSync(abs)
        const headers: Record<string, string> = {
          'content-type': inlineMime !== '' ? inlineMime : 'application/octet-stream',
          'content-length': String(buf.length),
          'cache-control': 'no-store',
          // 别让浏览器"猜"类型（猜成 text/html 就成了 XSS）
          'x-content-type-options': 'nosniff',
        }
        if (inlineMime === '') {
          // RFC 5987：中文文件名用 filename*，别把中文直接塞进 filename 触发响应头编码问题
          headers['content-disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(name)
        }
        res.writeHead(200, headers)
        res.end(buf)
        return
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/material/final',
      run: async (req, res) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        const final = body.final === true
        if (project === '' || id === '' || name === '') return sendErr(res, 400, '需要 dialog、id、name')
        const key = resolveLibraryKey(project, name)
        if (key == null) return sendErr(res, 404, '素材库里没有这个文件：' + name)
        if (libKeyDir(key) !== id) return sendErr(res, 400, '只能标记本节目录（素材库/' + id + '/）里的材料')
        const loaded = load(project)
        if (loaded.board.nodes.every((n) => n.id !== id)) return sendErr(res, 404, '节点不存在：' + id)
        const list = markFinalMaterial(project, id, key, final)
        appendEvent(project, { kind: 'material_final', id, name: key, final, finals: list.length })
        invalidateStateSnapshot(project)
        return sendJson(res, 200, { ok: true, name: key, final, finals: list })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/material/rename',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const from = typeof body.from === 'string' ? body.from.trim() : ''
        const to = typeof body.to === 'string' ? body.to.trim() : ''
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (from === '' || to === '') return sendErr(res, 400, '需要 from、to（素材库内的文件名）')
        const fromSafe = resolveSafeLibPath(project, from)
        if (!fromSafe.ok) return sendErr(res, 400, fromSafe.error)
        const toRaw = to.replace(/\\/g, '/')
        const toRawParts = libKeyParts(toRaw)
        const toCombined = toRawParts.length > 1 || toRaw.startsWith('/') || isAbsolute(to)
          ? to
          : joinLibKey(libKeyDir(fromSafe.key), toRaw)
        const toSafe = resolveSafeLibPath(project, toCombined)
        if (!toSafe.ok) return sendErr(res, 400, toSafe.error)
        const fromKey = fromSafe.key
        const toKey = toSafe.key
        if (fromKey === toKey) return sendErr(res, 400, '新名字和旧名字一样：' + fromKey)
        const lib = libraryDir(project)
        const fromAbs = fromSafe.abs
        let fromIsFile = false
        try { fromIsFile = existsSync(fromAbs) && statSync(fromAbs).isFile() } catch { fromIsFile = false }
        if (!fromIsFile) return sendErr(res, 404, '素材库里没有这个文件：' + fromKey)
        const extOf = (s: string): string => {
          const i = s.lastIndexOf('.')
          return i > 0 ? s.slice(i).toLowerCase() : ''
        }
        if (extOf(fromSafe.base) !== extOf(toSafe.base)) {
          return sendErr(res, 400, '扩展名必须一致：' + (extOf(fromSafe.base) === '' ? '（无扩展名）' : extOf(fromSafe.base)) + ' → ' + (extOf(toSafe.base) === '' ? '（无扩展名）' : extOf(toSafe.base)))
        }
        const toAbs = toSafe.abs
        mkdirSync(join(lib, ...toSafe.parts.slice(0, -1)), { recursive: true })
        if (existsSync(toAbs)) return sendErr(res, 409, '同名文件已经存在：' + toKey + '（同内容再导入不会新建文件；不同内容请让系统自动加 -v2）')
        return await withLock(project, () => {
          let loaded
          try {
            loaded = load(project)
          } catch (e) {
            return sendErr(res, 500, '节点表读不到，没改名：' + (e instanceof Error ? e.message : String(e)))
          }
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再改名：', { errors: loaded.errors })
          try {
            renameSync(fromAbs, toAbs)
          } catch (e) {
            return sendErr(res, 500, '改名失败（文件没动）：' + (e instanceof Error ? e.message : String(e)))
          }
          const inputsUpdated = renameInputsInBoard(loaded.board, project, fromKey, toKey)
          const changed = [...new Set(inputsUpdated.map((x) => x.id))]
          if (changed.length > 0) {
            try {
              save(project, loaded.board, { actor: 'human:material-rename' })
            } catch (e) {
              try { renameSync(toAbs, fromAbs) } catch { /* ignore */ }
              return sendErr(res, 500, '保存节点表失败，已回滚改名：' + (e instanceof Error ? e.message : String(e)))
            }
          }
          recordRename(project, { from: fromKey, to: toKey })
          appendEvent(project, { kind: 'material_rename', from: fromKey, to: toKey, nodes: changed })
          const item = collectMaterials(project, { nodes: materialNodesOf(project) }).items.find((x) => x.name === toKey) ?? null
          return sendJson(res, 200, { ok: true, from: fromKey, to: toKey, inputsUpdated, item })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/material/delete',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        const safe = resolveSafeLibPath(project, name)
        if (!safe.ok) return sendErr(res, 400, safe.error)
        const key = safe.key
        const base = safe.base
        const lib = libraryDir(project)
        const src = safe.abs
        let isFile = false
        try { isFile = existsSync(src) && statSync(src).isFile() } catch { isFile = false }
        if (!isFile) return sendErr(res, 404, '素材库里没有这个文件：' + key)
        return await withLock(project, () => {
          let loaded
          try {
            loaded = load(project)
          } catch (e) {
            return sendErr(res, 500, '节点表读不到，没删除：' + (e instanceof Error ? e.message : String(e)))
          }
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再删除：', { errors: loaded.errors })
          // 回收站里的重名 → 插时间戳（同一天删两次也不会互相覆盖）
          const trash = join(lib, LIB_TRASH)
          mkdirSync(trash, { recursive: true })
          const dot = base.lastIndexOf('.')
          const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
          let movedName = base
          if (existsSync(join(trash, movedName))) {
            movedName = dot > 0 ? base.slice(0, dot) + '-' + stamp + base.slice(dot) : base + '-' + stamp
          }
          const movedAbs = join(trash, movedName)
          try {
            renameSync(src, movedAbs)
          } catch (e) {
            return sendErr(res, 500, '移到回收站失败（文件没动）：' + (e instanceof Error ? e.message : String(e)))
          }
          const inputsRemoved = removeInputsInBoard(loaded.board, project, key)
          if (inputsRemoved.length > 0) {
            try {
              save(project, loaded.board, { actor: 'human:material-delete' })
            } catch (e) {
              try { renameSync(movedAbs, src) } catch { /* ignore */ }
              return sendErr(res, 500, '保存节点表失败，已回滚删除：' + (e instanceof Error ? e.message : String(e)))
            }
          }
          const movedRel = join('素材库', LIB_TRASH, movedName)
          recordFlow(project, {
            action: MATERIAL_ACTION.remove, file: key, nodeId: inputsRemoved.join('、'),
            how: MATERIAL_HOW.panel, originPath: movedRel,
          })
          appendEvent(project, { kind: 'material_delete', name: key, movedTo: movedRel, nodes: inputsRemoved })
          return sendJson(res, 200, { ok: true, name: key, movedTo: movedRel, inputsRemoved, restorable: true })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/material/restore',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const name = typeof body.name === 'string' ? body.name.trim() : ''
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (name === '') return sendErr(res, 400, '需要 name（原文件名或回收站里的文件名）')
        const reqSafe = resolveSafeLibPath(project, name)
        if (!reqSafe.ok) return sendErr(res, 400, reqSafe.error)
        const key = reqSafe.key
        const base = reqSafe.base
        const lib = libraryDir(project)
        const trash = resolvePath(lib, LIB_TRASH)
        // ① 先按回收站里的实际文件名找；② 否则按原文件名做后缀匹配（`xxx-2026...png`）
        let inTrash = ''
        if (existsSync(join(trash, base))) inTrash = base
        else {
          const dot = base.lastIndexOf('.')
          const stem = dot > 0 ? base.slice(0, dot) : base
          const ext = dot > 0 ? base.slice(dot) : ''
          let cands: string[] = []
          try { cands = readdirSync(trash) } catch { cands = [] }
          const hit = cands.filter((n) => n === base || n.startsWith(stem + '-') || (ext !== '' && n.endsWith(ext) && n.replace(ext, '').startsWith(stem + '-'))).sort()
          inTrash = hit.length > 0 ? hit[hit.length - 1] : ''
        }
        if (inTrash === '') return sendErr(res, 404, '回收站（_已删除）里没有这个文件：' + key)
        if (materialNameIssue(inTrash) !== '') return sendErr(res, 400, '回收站文件名非法：' + inTrash)
        const inTrashAbs = resolvePath(trash, inTrash)
        const inTrashRel = relativePath(trash, inTrashAbs)
        if (inTrashRel === '' || inTrashRel.startsWith('..') || isAbsolute(inTrashRel)) {
          return sendErr(res, 400, '回收站路径越界：' + inTrash)
        }
        const idx = readIndex(project)
        // 找回当初的删除流水：目标名 + 被摘引用的节点
        const del = [...idx.flow].reverse().find((r) => r.action === MATERIAL_ACTION.remove && (r.file === key || r.originPath.endsWith(inTrash)))
        const targetRaw = del?.file ?? key
        const targetSafe = resolveSafeLibPath(project, targetRaw)
        if (!targetSafe.ok) return sendErr(res, 400, targetSafe.error)
        const target = targetSafe.key
        if (existsSync(targetSafe.abs)) return sendErr(res, 409, '素材库里已经有同名文件了：' + target + '（先改名再恢复，免得覆盖）')
        return await withLock(project, () => {
          let loaded
          try {
            loaded = load(project)
          } catch (e) {
            return sendErr(res, 500, '节点表读不到，没恢复：' + (e instanceof Error ? e.message : String(e)))
          }
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再恢复：', { errors: loaded.errors })
          try {
            mkdirSync(join(lib, ...targetSafe.parts.slice(0, -1)), { recursive: true })
            renameSync(inTrashAbs, targetSafe.abs)
          } catch (e) {
            return sendErr(res, 500, '从回收站移回失败（文件没动）：' + (e instanceof Error ? e.message : String(e)))
          }
          const wanted = splitNodeList(del?.nodeId ?? '')
          const restored: string[] = []
          const rel = join('素材库', target)
          for (const id of wanted) {
            const node = loaded.board.nodes.find((n) => n.id === id)
            if (node == null) continue
            const list = Array.isArray(node.inputs) ? node.inputs : []
            if (list.some((x) => String(x) === rel)) continue
            node.inputs = [...list, rel]
            node.updatedAt = new Date().toISOString()
            restored.push(id)
          }
          if (restored.length > 0) {
            try {
              save(project, loaded.board, { actor: 'human:material-restore' })
            } catch (e) {
              try { renameSync(targetSafe.abs, inTrashAbs) } catch { /* ignore */ }
              return sendErr(res, 500, '保存节点表失败，已回滚恢复：' + (e instanceof Error ? e.message : String(e)))
            }
          }
          recordFlow(project, {
            action: MATERIAL_ACTION.restore, file: target, nodeId: restored.join('、'),
            how: MATERIAL_HOW.panel, originPath: join('素材库', LIB_TRASH, inTrash),
          })
          appendEvent(project, { kind: 'material_restore', name: target, from: inTrash, nodes: restored })
          return sendJson(res, 200, { ok: true, name: target, inputsRestored: restored })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/import',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const paths = Array.isArray(body.paths) ? body.paths.map((x) => String(x)).filter((x) => x.trim() !== '') : []
        if (project === '' || id === '') return sendErr(res, 400, '需要 dialog、id')
        if (paths.length === 0) return sendErr(res, 400, '需要 paths（绝对路径，一行一个）')
        // 「选材」页签勾选导入 vs 手输/粘贴路径：索引里的「方式」列要能区分（不放默认值就一律记路径导入）
        const howRaw = typeof body.how === 'string' ? body.how : ''
        const how = howRaw === MATERIAL_HOW.library || howRaw === 'pick' || howRaw === 'library' ? MATERIAL_HOW.library : MATERIAL_HOW.path
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          const r = importPathsInto(project, node, paths, how)
          node.updatedAt = new Date().toISOString()
          const saved = save(project, loaded.board, { actor: 'human:import' })
          appendEvent(project, { kind: 'unit_import', id, how, added: r.added, failed: r.failed, duplicates: r.duplicates, version: saved.version })
          return sendJson(res, 200, { ok: true, added: r.added, failed: r.failed, duplicates: r.duplicates, materials: resolveMaterials(project, node) })
        })
      },
    },
    {
      match: (method, sub) => method === 'POST' && sub === '/unit/upload',
      run: async (req, res, u) => {
        if (!sameOrigin(req)) return sendErr(res, 403, '跨站请求被拒绝')
        const body = await readBody(req, 300 * 1024 * 1024)
        if (body == null) return sendErr(res, 400, 'JSON 体非法')
        const project = targetOf(body)
        const id = typeof body.id === 'string' ? body.id : ''
        const rawName = typeof body.name === 'string' ? body.name : ''
        const dataUrl = typeof body.data === 'string' ? body.data : ''
        if (project === '') return sendErr(res, 400, '需要 dialog（对话目录绝对路径）')
        if (id === '') return sendErr(res, 400, '需要 id（节点 id）')
        if (dataUrl === '') return sendErr(res, 400, '需要 data（base64 或 data URL）')
        // 文件名只保留最后一段，去掉路径分隔符与非法字符
        const clean = baseName(rawName) || '材料.bin'
        const b64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl
        let buf: Buffer
        try { buf = Buffer.from(b64, 'base64') } catch { return sendErr(res, 400, 'base64 解码失败') }
        if (buf.length === 0) return sendErr(res, 400, '文件是空的')
        if (buf.length > 200 * 1024 * 1024) return sendErr(res, 413, '单个文件超过 200MB 上限，请直接放到「素材库」目录里')
        // v0.16.0：`stage=true` / `stageOnly=true` = 只落进素材库、**先不登记到节点**（面板的暂存区，等一次"发送"再绑）
        const stageOnly = body.stage === true || body.stageOnly === true
        return await withLock(project, () => {
          const loaded = load(project)
          if (loaded.errors.length > 0) return sendErr(res, 409, '节点表校验未通过，先修这些再挂材料：', { errors: loaded.errors })
          const node = loaded.board.nodes.find((n) => n.id === id)
          if (node == null) return sendErr(res, 404, '节点不存在：' + id)
          // 同内容不新建、同名不同内容自动 -v2（版本语义统一在 placeInLibrary 里）
          // V1.0：材料落 `<素材库>/<unitId>/`，scope 只放行本节这个目录
          const placed = placeInLibrary(project, clean, buf, id)
          if (body.final === true) markFinalMaterial(project, id, placed.name, true)
          const known = readIndex(project).flow.some((r) => r.file === placed.name && (r.action === MATERIAL_ACTION.import || r.action === MATERIAL_ACTION.duplicate))
          recordImport(project, {
            file: placed.name, sha1: placed.sha1, bytes: placed.bytes, nodeId: id,
            how: MATERIAL_HOW.clipFile, originPath: '（浏览器上传：' + clean + '）', duplicate: placed.duplicate && known,
          })
          const rel = join('素材库', placed.name)
          let shared: string[] = []
          if (!stageOnly) {
            const inputs = Array.isArray(node.inputs) ? node.inputs : []
            if (!inputs.includes(rel)) node.inputs = [...inputs, rel]
            node.updatedAt = new Date().toISOString()
            // 材料分发（2026-11-16）：q20 收的四张资源表 → 96–99 一起取材
            shared = shareMaterialsOf(loaded.board, id, node.updatedAt)
            save(project, loaded.board, { actor: 'human:upload' })
          }
          appendEvent(project, { kind: 'unit_upload', id, name: placed.name, bytes: placed.bytes, staged: stageOnly, duplicate: placed.duplicate, shared })
          return sendJson(res, 200, {
            ok: true, name: placed.name, bytes: placed.bytes, sha1: placed.sha1,
            duplicate: placed.duplicate, staged: stageOnly, shared,
            materials: resolveMaterials(project, node),
          })
        })
      },
    },
  ]
}
