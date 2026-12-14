/**
 * 改图回填（2026-11-25，老板：图片在面板里改不了，用 Visio 改完还得自己找保存到哪）。
 *
 * 不做「在面板里编辑图片」——图是引擎画出来的 SVG，真改还得靠外部程序。
 * 这里解决的是**回来那一步**：Visio / 画图「另存为」默认落在桌面 / 文档 / 下载，
 * 与其让人记住产物路径，不如保存完点「回填」，由这里去那几个位置找**同名、比原图新**的图片。
 *
 * 只做文件系统：扫目录、算留底路径。板子状态 / 版本归档 / 事件由 `routes.ts` 在项目锁里做。
 */
import { readdirSync, rmSync, statSync, type Dirent, type Stats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** 图片扩展名：与 `GET /content/media` 同一份口径 —— 能在面板里看，才谈得上回填与复用 */
const IMAGE_EXTS = new Set(['svg', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'emf', 'wmf'])

export function imageExtOf(p: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(p)
  return m == null ? '' : m[1].toLowerCase()
}

export function isImagePath(p: string): boolean {
  return IMAGE_EXTS.has(imageExtOf(p))
}

/** 路径归一（Windows 不分大小写）—— 只在比较用，不写盘 */
function norm(x: string): string {
  return process.platform === 'win32' ? x.toLowerCase() : x
}

/** `abs` 是否在 `root` 里（含 root 本身）；两边都先 resolve */
export function isInside(root: string, abs: string): boolean {
  const r = norm(resolve(root))
  const a = norm(resolve(abs))
  return a === r || a.startsWith(r.endsWith(sep) ? r : r + sep)
}

/** 一个"可能是刚另存的新图" */
export interface EditCandidate {
  path: string
  name: string
  bytes: number
  mtimeMs: number
  /** 在哪个常用目录里找到的（给人看的：桌面 / 文档 / 下载 / 项目目录） */
  where: string
}

/** 要回填的那张图（项目内的目标） */
export interface EditTarget {
  /** 项目内相对路径（正斜杠） */
  rel: string
  abs: string
  ext: string
  bytes: number
  mtimeMs: number
}

/**
 * 「另存为」常见的落点。只认一层（不递归）：要翻子目录就用「选择文件」，
 * 别让一次点击变成全盘遍历。中文 Windows 的 OneDrive 目录名是「桌面 / 文档」，一并认。
 */
export function candidateRoots(home: string, env: NodeJS.ProcessEnv = process.env): Array<{ dir: string; where: string }> {
  const roots: Array<{ dir: string; where: string }> = []
  const add = (dir: string, where: string): void => {
    if (dir === '') return
    const low = norm(dir)
    if (roots.some((x) => norm(x.dir) === low)) return
    roots.push({ dir, where })
  }
  add(join(home, 'Desktop'), '桌面')
  add(join(home, 'Documents'), '文档')
  add(join(home, 'Downloads'), '下载')
  add(join(home, 'Pictures'), '图片')
  // OneDrive 把桌面/文档重定向走的情况很常见：环境变量有就用，没有也按默认目录名探一遍
  const oneDrives = [env.OneDrive ?? '', env.OneDriveConsumer ?? '', env.OneDriveCommercial ?? '', join(home, 'OneDrive')]
  for (const one of oneDrives) {
    if (one === '') continue
    add(join(one, 'Desktop'), '桌面')
    add(join(one, '桌面'), '桌面')
    add(join(one, 'Documents'), '文档')
    add(join(one, '文档'), '文档')
  }
  return roots
}

/**
 * 找候选：原图所在目录（项目目录）+ 桌面 / 文档 / 下载 / 图片 里，
 * **文件名相同**（不分大小写）且 **mtime 比原图新** 的图片，按新到旧排。
 *
 * 判据故意这么窄：宁可少列，也不要把"同名的另一张图"或旧文件混进来 ——
 * 回填会直接覆盖产物，列错比列空危险。
 */
export function scanEditCandidates(opts: {
  /** 对话目录（项目根） */
  project: string
  /** 目标图：项目内相对路径或绝对路径 */
  rel: string
  /** 用户主目录（测试可传假 home） */
  home: string
  env?: NodeJS.ProcessEnv
  limit?: number
}): { target: EditTarget; candidates: EditCandidate[] } {
  const project = resolve(opts.project)
  const abs = isAbsolute(opts.rel) ? resolve(opts.rel) : resolve(project, opts.rel)
  const name = basename(abs)
  const ext = imageExtOf(abs)
  let bytes = 0
  let mtimeMs = 0
  try {
    const st = statSync(abs)
    if (st.isFile()) { bytes = st.size; mtimeMs = st.mtimeMs }
  } catch { /* 原图不在：目标照样给出来（路由会先拒掉），候选按"有文件就算新"（mtime=0） */ }

  const target: EditTarget = {
    rel: relative(project, abs).split('\\').join('/'),
    abs,
    ext,
    bytes,
    mtimeMs,
  }

  const limit = Math.max(1, Math.min(64, opts.limit ?? 24))
  const seen = new Set<string>([norm(abs)])
  const found: EditCandidate[] = []
  const roots = [{ dir: dirname(abs), where: '项目目录' }, ...candidateRoots(opts.home, opts.env)]
  for (const root of roots) {
    let entries: Dirent[] = []
    try {
      entries = readdirSync(root.dir, { withFileTypes: true })
    } catch { continue }
    for (const e of entries) {
      if (!e.isFile()) continue
      if (e.name.toLowerCase() !== name.toLowerCase()) continue
      const p = join(root.dir, e.name)
      const key = norm(p)
      if (seen.has(key)) continue
      let st: Stats | null = null
      try { st = statSync(p) } catch { continue }
      if (!st.isFile()) continue
      // 只认"改过之后另存"的那份：不比原图新的一律不列（原图自己上面已经排除了）
      if (st.mtimeMs <= mtimeMs) continue
      seen.add(key)
      found.push({ path: p, name: e.name, bytes: st.size, mtimeMs: st.mtimeMs, where: root.where })
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return { target, candidates: found.slice(0, limit) }
}

/**
 * 回填前把旧图留一份底：`.plan-board/prev-media/<时间戳>__<项目内路径打平>.svg`。
 * 节点产物的旧内容另有「版本记录」（`.versions/`），这份是给**正文引用的图**和"覆盖错了"兜底的。
 */
export function mediaBackupPath(project: string, abs: string, at: number = Date.now()): string {
  const flat = relative(resolve(project), resolve(abs)).replace(/[\\/:*?"<>|]+/g, '_')
  return join(project, '.plan-board', 'prev-media', String(at) + '__' + flat)
}

/** 留底目录只留最近 `keep` 份（按时间戳文件名排序就够，不用 stat） */
export function prunePrevMedia(project: string, keep = 60): void {
  const dir = join(project, '.plan-board', 'prev-media')
  let list: string[] = []
  try { list = readdirSync(dir) } catch { return }
  if (list.length <= keep) return
  list.sort()
  for (const name of list.slice(0, list.length - keep)) {
    try { rmSync(join(dir, name), { force: true }) } catch { /* 删不掉最多多占一点空间 */ }
  }
}
