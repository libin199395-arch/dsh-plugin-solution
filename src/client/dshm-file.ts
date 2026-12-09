/**
 * HarmonyOS DSHM 原生文件预览 / 定位桥封装与跨平台路径拼接工具。
 *
 * 纪律：
 *  - 每次调用现取 `globalThis.__DSHM_BRIDGES__`，绝不缓存引用（避免壳层重载/重注入后失效）；
 *  - 严格仅返回值 `=== 'ok'` 判成功，任何其他状态码或异常均映射清晰中文原因，绝不伪装成功；
 *  - `joinClientPath` 按基准目录风格自动选 `/`（POSIX / HarmonyOS / macOS）或 `\`（Windows），
 *    消除移动端混合反斜杠路径 Bug。
 */

export interface DshmBridges {
  openFilePreview?: (absPath: string) => string
  openFileLocation?: (absPath: string) => string
}

export type DshmBridgeResult =
  | { ok: true }
  | { ok: false; code: string; error: string }

/** 每次调用实时读取壳层注入的 `__DSHM_BRIDGES__`，不缓存引用 */
export function getDshmBridges(): DshmBridges | undefined {
  const b = (globalThis as { __DSHM_BRIDGES__?: unknown }).__DSHM_BRIDGES__
  if (b == null || typeof b !== 'object') return undefined
  return b as DshmBridges
}

/** 实时检测当前 WebView 是否存在 DSHM 原生文件预览桥 */
export function hasDshmFilePreviewBridge(): boolean {
  return typeof getDshmBridges()?.openFilePreview === 'function'
}

/** 实时检测当前 WebView 是否存在 DSHM 原生文件位置定位桥 */
export function hasDshmFileLocationBridge(): boolean {
  return typeof getDshmBridges()?.openFileLocation === 'function'
}

/**
 * 调用 HarmonyOS DSHM `openFilePreview(absPath)`（PreviewKit 系统文档预览）。
 * 仅返回值 `=== 'ok'` 判成功；其他返回值或异常如实映射中文失败原因。
 */
export function invokeDshmFilePreview(absPath: string): DshmBridgeResult {
  const target = typeof absPath === 'string' ? absPath.trim() : ''
  if (target === '') {
    return { ok: false, code: 'empty', error: '文件路径为空' }
  }
  const bridges = getDshmBridges()
  const fn = bridges?.openFilePreview
  if (typeof fn !== 'function') {
    return {
      ok: false,
      code: 'unavailable',
      error: '当前设备未提供系统文件预览能力，建议点击「下载」后查看',
    }
  }
  let ret: unknown
  try {
    ret = fn.call(bridges, target)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return {
      ok: false,
      code: 'exception',
      error: '调用系统文件预览异常：' + (msg !== '' ? msg : '未知错误'),
    }
  }
  if (ret === 'ok') return { ok: true }
  const code = typeof ret === 'string' && ret !== '' ? ret : String(ret ?? 'unknown')
  if (code === 'empty') {
    return { ok: false, code, error: '文件路径为空' }
  }
  if (code === 'nouri') {
    return {
      ok: false,
      code,
      error: '系统暂无法解析该文件路径，建议点击「下载」后查看',
    }
  }
  return {
    ok: false,
    code,
    error: '系统文件预览打开失败（' + code + '），建议点击「下载」后查看',
  }
}

/** HarmonyOS 公开用户存储目录根路径（系统「文件管理」仅支持定位此目录下路径） */
const DSHM_PUBLIC_STORAGE_ROOT = '/storage/Users/currentUser'

/**
 * 判断绝对路径是否位于 HarmonyOS 公开用户存储目录（`/storage/Users/currentUser` 或其子路径）。
 * 去除首尾空白并合并重复 `/` 后校验；其余应用私有目录（如 `/data/storage/...`）返回 `false`。
 */
export function isDshmPublicStoragePath(absPath: string): boolean {
  if (typeof absPath !== 'string') return false
  const norm = absPath.trim().replace(/\/+/g, '/')
  return norm === DSHM_PUBLIC_STORAGE_ROOT || norm.startsWith(DSHM_PUBLIC_STORAGE_ROOT + '/')
}

/**
 * 调用 HarmonyOS DSHM `openFileLocation(absPath)`（系统文件管理定位公开目录文件）。
 * 仅返回值 `=== 'ok'` 判成功；调用桥前先预检公开目录边界，应用私有目录直接拦截不误跳系统报错。
 */
export function invokeDshmFileLocation(absPath: string): DshmBridgeResult {
  const target = typeof absPath === 'string' ? absPath.trim() : ''
  if (target === '') {
    return { ok: false, code: 'empty', error: '文件路径为空' }
  }
  const bridges = getDshmBridges()
  const fn = bridges?.openFileLocation
  if (typeof fn !== 'function') {
    return {
      ok: false,
      code: 'unavailable',
      error: '当前设备未提供系统文件管理定位能力',
    }
  }
  if (!isDshmPublicStoragePath(target)) {
    return {
      ok: false,
      code: 'private-storage',
      error: '该文件位于应用私有存储目录，系统文件管理暂不支持直接定位；请点击「打开」使用系统预览，或点击「下载」保存到本地公开目录后查看',
    }
  }
  let ret: unknown
  try {
    ret = fn.call(bridges, target)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return {
      ok: false,
      code: 'exception',
      error: '调用系统文件管理定位异常：' + (msg !== '' ? msg : '未知错误'),
    }
  }
  if (ret === 'ok') return { ok: true }
  const code = typeof ret === 'string' && ret !== '' ? ret : String(ret ?? 'unknown')
  if (code === 'empty') {
    return { ok: false, code, error: '文件路径为空' }
  }
  if (code === 'context') {
    return { ok: false, code, error: '系统文件管理上下文不可用，请稍后重试' }
  }
  if (code === 'nouri') {
    return {
      ok: false,
      code,
      error: '该文件位于应用私有存储目录，系统文件管理暂不支持直接定位，可点击「打开」使用系统预览或点击「下载」保存到本地公开目录',
    }
  }
  return {
    ok: false,
    code,
    error: '系统文件管理定位失败（' + code + '）',
  }
}

/**
 * 跨平台客户端路径拼接：
 *  - 若 `baseDir` 以 `/` 开头或含 `/` 且不含 `\`（POSIX / HarmonyOS / macOS），统一使用 `/`；
 *  - 否则使用 `\`（Windows）。
 */
export function joinClientPath(baseDir: string, rel: string): string {
  const isPosix = baseDir.startsWith('/') || (baseDir.includes('/') && !baseDir.includes('\\'))
  const sep = isPosix ? '/' : '\\'
  const cleanBase = baseDir.replace(/[\\/]+$/, '')
  const cleanRel = rel.replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep)
  if (cleanRel === '') {
    if (cleanBase !== '') return cleanBase
    return isPosix && baseDir.startsWith('/') ? '/' : baseDir
  }
  if (cleanBase === '') {
    return isPosix && baseDir.startsWith('/') ? '/' + cleanRel : cleanRel
  }
  return cleanBase + sep + cleanRel
}
