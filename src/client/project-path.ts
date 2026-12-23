/**
 * 跨设备（Windows ↔ POSIX/DSHM）项目路径纯前端解析与归一化工具（零外部依赖、不依赖 node:path）。
 */

export interface LocalProjectRef {
  dir: string
  name?: string
}

export interface ResolveLocalProjectDirOptions {
  currentDir?: string | null
  isHome?: boolean
  projects?: ReadonlyArray<LocalProjectRef>
  hintName?: string | null
  /** 可选显式运行环境提示（主要供单测或无 navigator 环境使用） */
  platformHint?: 'win' | 'posix'
}

/** 统一将反斜杠替换为正斜杠并去除末尾多余斜杠（保留根 `/` 或 `C:/`） */
export function normalizeProjPath(p: string | null | undefined): string {
  const raw = String(p ?? '').trim().replace(/\\/g, '/')
  if (raw === '') return ''
  if (raw === '/') return '/'
  if (/^[A-Za-z]:\/+$/.test(raw)) return raw.slice(0, 3)
  return raw.replace(/\/+$/, '')
}

/** 判断是否为 Windows 盘符路径（如 `C:\...` / `D:/...` / `C:`） */
export function isWinDrivePath(p: string | null | undefined): boolean {
  const raw = String(p ?? '').trim().replace(/\\/g, '/')
  return /^[A-Za-z]:(\/|$)/.test(raw)
}

/** 判断是否为 Windows UNC 路径（如 `\\server\share\...`） */
export function isWinUncPath(p: string | null | undefined): boolean {
  const raw = String(p ?? '').trim()
  return /^\\\\[^\\]/.test(raw)
}

/** 判断是否为 POSIX 绝对路径（以单个 `/` 开头，排除 `//`） */
export function isPosixAbsPath(p: string | null | undefined): boolean {
  const raw = String(p ?? '').trim().replace(/\\/g, '/')
  return raw.startsWith('/') && !raw.startsWith('//')
}

/** 归一化比较两个项目目录路径（统一正反斜杠、去末尾斜杠、Windows 盘符路径忽略大小写） */
export function sameProjDir(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (p: string | null | undefined): string => {
    const n = normalizeProjPath(p)
    return isWinDrivePath(n) ? n.toLowerCase() : n
  }
  const na = norm(a)
  const nb = norm(b)
  return na !== '' && na === nb
}

/** 提取末级目录名（与 dialogName 保持同一口径：剥离前导 `YYYY-MM-DD_` 日期前缀） */
export function projFolderBase(raw: string | null | undefined): string {
  const clean = normalizeProjPath(raw)
  if (clean === '' || clean === '/' || /^[A-Za-z]:\/$/.test(clean)) return ''
  const base = clean.split('/').pop() ?? ''
  if (base === '') return ''
  const stripped = base.replace(/^\d{4}-\d{2}-\d{2}_/, '')
  return stripped === '' ? base : stripped
}

/** 提取路径中最后一个 `/projects/<slug>` 段（大小写不敏感匹配；若 `<slug>` 后还有子路径则取一级项目目录名） */
export function extractProjectsSlug(raw: string | null | undefined): string {
  const norm = normalizeProjPath(raw)
  if (norm === '') return ''
  const lower = norm.toLowerCase()
  const marker = '/projects/'
  const idx = lower.lastIndexOf(marker)
  if (idx < 0) return ''
  const rest = norm.slice(idx + marker.length)
  return (rest.split('/')[0] ?? '').trim()
}

function endsWithProjectsSlug(dir: string, slug: string): boolean {
  if (slug === '') return false
  const norm = normalizeProjPath(dir).toLowerCase()
  return norm.endsWith('/projects/' + slug.toLowerCase())
}

function uniqueDirMatches(
  projects: ReadonlyArray<LocalProjectRef>,
  pred: (p: LocalProjectRef) => boolean,
): string[] {
  const out: string[] = []
  for (const p of projects) {
    const dir = String(p?.dir ?? '').trim()
    if (dir === '' || !pred(p)) continue
    if (!out.some((d) => sameProjDir(d, dir))) out.push(dir)
  }
  return out
}

/** 推断当前设备运行环境的路径体系（优先依据本机已知项目列表与 currentDir，其次参考 navigator） */
export function detectLocalOsStyle(
  opts?: Pick<ResolveLocalProjectDirOptions, 'currentDir' | 'isHome' | 'projects' | 'platformHint'>,
): 'win' | 'posix' | 'unknown' {
  if (opts?.platformHint === 'win' || opts?.platformHint === 'posix') return opts.platformHint
  const projects = opts?.projects ?? []
  for (const p of projects) {
    if (isPosixAbsPath(p.dir)) return 'posix'
  }
  for (const p of projects) {
    if (isWinDrivePath(p.dir) || isWinUncPath(p.dir)) return 'win'
  }
  const cur = opts?.isHome === true ? '' : String(opts?.currentDir ?? '').trim()
  if (cur !== '' && cur !== '__home__') {
    if (isPosixAbsPath(cur)) return 'posix'
    if (isWinDrivePath(cur) || isWinUncPath(cur)) return 'win'
  }
  try {
    if (typeof navigator !== 'undefined' && navigator != null) {
      const plat = String(navigator.platform ?? '')
      const ua = String(navigator.userAgent ?? '')
      if (plat !== '' || ua !== '') {
        if (/win/i.test(plat) || /windows/i.test(ua)) return 'win'
        return 'posix'
      }
    }
  } catch { /* ignore */ }
  return 'unknown'
}

/** 判断某路径是否属于与当前设备相反的异构操作系统路径（如 POSIX 设备收到 `C:\...`，或 Windows 设备收到 `/data/...`） */
export function isForeignOsPath(
  rawDir: string | null | undefined,
  opts?: Pick<ResolveLocalProjectDirOptions, 'currentDir' | 'isHome' | 'projects' | 'platformHint'>,
): boolean {
  const trimmed = String(rawDir ?? '').trim()
  if (trimmed === '' || trimmed === '__home__') return false
  const localOs = detectLocalOsStyle(opts)
  if (localOs === 'posix') return isWinDrivePath(trimmed) || isWinUncPath(trimmed)
  if (localOs === 'win') return isPosixAbsPath(trimmed)
  return false
}

/**
 * 将跨设备同步来的项目目录路径解析为本机真实项目目录：
 *  1. 空串：非首页且 currentDir 有效时回退 currentDir；
 *  2. 精确全路径匹配 currentDir / projects；
 *  3. 跨设备映射：按 `/projects/<slug>` > 末级目录名 `projFolderBase` > `hintName` 唯一匹配；
 *  4. 异构 OS 防污染兜底：若属于异构系统路径且未匹配到本机项目，返回 `''` 阻止污染工作台状态。
 */
export function resolveLocalProjectDir(
  rawDir: string | null | undefined,
  opts: ResolveLocalProjectDirOptions = {},
): string {
  const trimmed = String(rawDir ?? '').trim()
  const curDir = opts.isHome === true ? '' : String(opts.currentDir ?? '').trim()
  const validCurDir = curDir !== '' && curDir !== '__home__' ? curDir : ''
  const projects = opts.projects ?? []

  if (trimmed === '') {
    return validCurDir
  }

  // 2. 精确全路径匹配
  if (validCurDir !== '' && sameProjDir(validCurDir, trimmed)) {
    return validCurDir
  }
  for (const p of projects) {
    if (sameProjDir(p.dir, trimmed)) return p.dir
  }

  // 3. 跨设备同步项目匹配
  const slug = extractProjectsSlug(trimmed)
  if (slug !== '') {
    if (validCurDir !== '' && endsWithProjectsSlug(validCurDir, slug)) {
      return validCurDir
    }
    const slugMatches = uniqueDirMatches(projects, (p) => endsWithProjectsSlug(p.dir, slug))
    if (slugMatches.length === 1) return slugMatches[0]
  }

  const folderBase = projFolderBase(trimmed)
  if (folderBase !== '') {
    const baseLower = folderBase.toLowerCase()
    if (validCurDir !== '' && projFolderBase(validCurDir).toLowerCase() === baseLower) {
      return validCurDir
    }
    const baseMatches = uniqueDirMatches(projects, (p) => projFolderBase(p.dir).toLowerCase() === baseLower)
    if (baseMatches.length === 1) return baseMatches[0]
  }

  const hint = String(opts.hintName ?? '').trim()
  if (hint !== '') {
    const exactHintMatches = uniqueDirMatches(projects, (p) => String(p.name ?? '').trim() === hint)
    if (exactHintMatches.length === 1) return exactHintMatches[0]
    const hintLower = hint.toLowerCase()
    const ciHintMatches = uniqueDirMatches(projects, (p) => String(p.name ?? '').trim().toLowerCase() === hintLower)
    if (ciHintMatches.length === 1) return ciHintMatches[0]
  }

  // 4. 异构系统路径防污染兜底
  if (isForeignOsPath(trimmed, opts)) {
    return ''
  }

  return trimmed
}
