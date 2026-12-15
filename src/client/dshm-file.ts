/**
 * HarmonyOS DSHM 原生文件预览 / 分享 / 定位桥封装与跨平台路径拼接工具。
 *
 * 纪律：
 *  - 每次调用现取 `globalThis.__DSHM_BRIDGES__`，绝不缓存引用（避免壳层重载/重注入后失效）；
 *  - 严格仅返回值 `=== 'ok'` 判成功，任何其他状态码或异常均映射清晰中文原因，绝不伪装成功；
 *  - 移动端/平板端分享走系统预览窗链路：把真实文件绝对路径（绝不传 `file://` URI）交给
 *    `openFilePreview(absPath)`，由 HarmonyOS Preview Kit 系统预览窗左下角自带「分享」拉起 Share Kit；
 *  - `joinClientPath` 按基准目录风格自动选 `/`（POSIX / HarmonyOS / macOS）或 `\`（Windows），
 *    消除移动端混合反斜杠路径 Bug。
 */

export interface DshmBridges {
  openFilePreview?: (absPath: string) => string
  openFileLocation?: (absPath: string) => string
  shareFile?: (absPath: string) => unknown
  shareText?: (text: string) => unknown
  readAloud?: (text: string) => unknown
}

export type DshmBridgeResult =
  | { ok: true; direct?: boolean }
  | { ok: false; code: string; error: string }

/** 系统预览窗拉起成功后的分享引导提示 */
export const DSHM_SHARE_SUCCESS_TOAST = '已打开系统预览，点预览窗左下角「分享」即可发送'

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

/** 实时检测当前 WebView 是否存在 DSHM 一步直弹文件分享桥（shareFile） */
export function hasDshmDirectFileShareBridge(): boolean {
  return typeof getDshmBridges()?.shareFile === 'function'
}

/** 实时检测当前 WebView 是否存在 DSHM 原生系统文本分享桥（shareText） */
export function hasDshmTextShareBridge(): boolean {
  return typeof getDshmBridges()?.shareText === 'function'
}

/** 实时检测当前 WebView 是否存在 DSHM 原生系统听稿朗读桥（readAloud） */
export function hasDshmReadAloudBridge(): boolean {
  return typeof getDshmBridges()?.readAloud === 'function'
}

/**
 * 实时判定当前运行环境是否为移动端（手机）或平板端（HarmonyOS MatePad / iPad / Android 平板）：
 *  1. 只要宿主壳层注入了 `__DSHM_BRIDGES__`（含鸿蒙手机与鸿蒙平板横屏/外接键鼠模式），一律返回 `true`；
 *  2. Windows 桌面端（`Windows NT`，含触屏笔记本或窄窗口）一律返回 `false`，严格保留 PC 端「定位」；
 *  3. 其余按 User-Agent 识别 HarmonyOS / OpenHarmony / ArkWeb / Android / iPhone / iPad / iPod，
 *     并兼容 iPadOS 桌面级 UA（`Macintosh` + `maxTouchPoints > 1`）。
 */
export function isMobileOrTabletShareEnv(opts?: {
  userAgent?: string
  maxTouchPoints?: number
}): boolean {
  if (hasDshmFilePreviewBridge() || getDshmBridges() != null) return true
  const nav = typeof navigator !== 'undefined' ? navigator : undefined
  const ua = typeof opts?.userAgent === 'string'
    ? opts.userAgent
    : (typeof nav?.userAgent === 'string' ? nav.userAgent : '')
  if (ua === '') return false
  if (/Windows NT/i.test(ua)) return false
  if (/\b(?:OpenHarmony|HarmonyOS|ArkWeb|Android|iPhone|iPad|iPod|Mobile)\b/i.test(ua)) {
    return true
  }
  const mtp = typeof opts?.maxTouchPoints === 'number'
    ? opts.maxTouchPoints
    : (typeof nav?.maxTouchPoints === 'number' ? nav.maxTouchPoints : 0)
  if (/Macintosh/i.test(ua) && mtp > 1) return true
  return false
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

/**
 * 移动端 / 平板端文件分享入口：
 *  1. 优先探测 `globalThis.__DSHM_BRIDGES__.shareFile(absPath)`（一步直弹系统分享面板），
 *     成功时返回 `{ ok: true, direct: true }`；
 *  2. 若当前壳层尚未注入 `shareFile`，自动沿用 `openFilePreview(absPath)` 曲线分享链路：
 *     拉起 HarmonyOS Preview Kit 系统预览窗，由预览窗左下角系统自带「分享」按钮调起 Share Kit。
 *  注意：严禁传入 `file://` URI，必须传文件系统绝对路径。
 */
export function invokeDshmFileShare(absPath: string): DshmBridgeResult {
  const target = typeof absPath === 'string' ? absPath.trim() : ''
  if (target === '') {
    return { ok: false, code: 'empty', error: '文件路径为空' }
  }
  if (/^file:\/\//i.test(target)) {
    return {
      ok: false,
      code: 'invalid-uri',
      error: '分享参数必须为文件系统绝对路径，不能直接传入 file:// URI',
    }
  }
  const bridges = getDshmBridges()
  const directFn = bridges?.shareFile
  if (typeof directFn === 'function') {
    let ret: unknown
    try {
      ret = directFn.call(bridges, target)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return {
        ok: false,
        code: 'exception',
        error: '调用系统分享异常：' + (msg !== '' ? msg : '未知错误'),
      }
    }
    if (ret === 'ok' || ret === true || ret === undefined || ret === '') {
      return { ok: true, direct: true }
    }
    if (ret === false) {
      return {
        ok: false,
        code: 'failed',
        error: '调起系统分享失败，建议点击「下载」保存到本地后分享',
      }
    }
    const code = typeof ret === 'string' && ret !== '' ? ret : String(ret ?? 'unknown')
    if (code === 'empty') {
      return { ok: false, code, error: '文件路径为空' }
    }
    if (code === 'nouri') {
      return {
        ok: false,
        code,
        error: '系统无法将该路径转为可分享 URI，建议点击「下载」保存到本地后分享',
      }
    }
    if (code === 'context') {
      return { ok: false, code, error: '系统分享上下文不可用，请稍后重试' }
    }
    if (code === 'cancel' || code === 'cancelled') {
      return { ok: false, code, error: '已取消系统分享' }
    }
    return {
      ok: false,
      code,
      error: '调起系统分享失败（' + code + '），建议点击「下载」保存到本地后分享',
    }
  }

  const fn = bridges?.openFilePreview
  if (typeof fn !== 'function') {
    return {
      ok: false,
      code: 'unavailable',
      error: '当前环境未注入系统预览分享桥（openFilePreview），建议点击「下载」保存到本地后分享',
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
      error: '调用系统预览分享异常：' + (msg !== '' ? msg : '未知错误'),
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
      error: '系统无法将该路径转为可分享 URI，建议点击「下载」保存到本地后分享',
    }
  }
  return {
    ok: false,
    code,
    error: '打开系统预览分享窗失败（' + code + '），建议点击「下载」保存到本地后分享',
  }
}

/**
 * 调用 HarmonyOS DSHM `shareText(text)` 系统文本分享。
 * 返回 `'ok'` / `true` / `undefined` / `''` 判成功；空文本、缺桥、异常及错误码均映射清晰中文原因。
 */
export function invokeDshmTextShare(text: string): DshmBridgeResult {
  const content = typeof text === 'string' ? text.trim() : ''
  if (content === '') {
    return { ok: false, code: 'empty', error: '分享内容为空' }
  }
  const bridges = getDshmBridges()
  const fn = bridges?.shareText
  if (typeof fn !== 'function') {
    return {
      ok: false,
      code: 'unavailable',
      error: '当前设备未提供系统文本分享能力',
    }
  }
  let ret: unknown
  try {
    ret = fn.call(bridges, content)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return {
      ok: false,
      code: 'exception',
      error: '调用系统文本分享异常：' + (msg !== '' ? msg : '未知错误'),
    }
  }
  if (ret === 'ok' || ret === true || ret === undefined || ret === '') {
    return { ok: true }
  }
  if (ret === false) {
    return { ok: false, code: 'failed', error: '调起系统文本分享失败，请稍后重试' }
  }
  const code = typeof ret === 'string' && ret !== '' ? ret : String(ret ?? 'unknown')
  if (code === 'empty') {
    return { ok: false, code, error: '分享内容为空' }
  }
  if (code === 'context') {
    return { ok: false, code, error: '系统分享上下文不可用，请稍后重试' }
  }
  if (code === 'cancel' || code === 'cancelled') {
    return { ok: false, code, error: '已取消系统分享' }
  }
  return {
    ok: false,
    code,
    error: '系统文本分享失败（' + code + '）',
  }
}

/**
 * 调用 HarmonyOS DSHM `readAloud(text)` 系统听稿朗读。
 * 返回 `'ok'` / `true` / `undefined` / `''` 判成功；空文本、缺桥、异常及错误码均映射清晰中文原因。
 */
export function invokeDshmReadAloud(text: string): DshmBridgeResult {
  const content = typeof text === 'string' ? text.trim() : ''
  if (content === '') {
    return { ok: false, code: 'empty', error: '朗读内容为空' }
  }
  const bridges = getDshmBridges()
  const fn = bridges?.readAloud
  if (typeof fn !== 'function') {
    return {
      ok: false,
      code: 'unavailable',
      error: '当前设备未提供系统朗读能力',
    }
  }
  let ret: unknown
  try {
    ret = fn.call(bridges, content)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return {
      ok: false,
      code: 'exception',
      error: '调用系统朗读异常：' + (msg !== '' ? msg : '未知错误'),
    }
  }
  if (ret === 'ok' || ret === true || ret === undefined || ret === '') {
    return { ok: true }
  }
  if (ret === false) {
    return { ok: false, code: 'failed', error: '启动系统朗读失败，请稍后重试' }
  }
  const code = typeof ret === 'string' && ret !== '' ? ret : String(ret ?? 'unknown')
  if (code === 'empty') {
    return { ok: false, code, error: '朗读内容为空' }
  }
  if (code === 'context') {
    return { ok: false, code, error: '系统朗读上下文不可用，请稍后重试' }
  }
  if (code === 'busy') {
    return { ok: false, code, error: '系统正在朗读中，请稍候再试' }
  }
  return {
    ok: false,
    code,
    error: '系统朗读启动失败（' + code + '）',
  }
}

/**
 * 将 Markdown 清洗为适合 `readAloud` 朗读与 `shareText` 分享的整洁纯文本：
 *  - 移除代码块围栏、图片语法 `![alt](url)`、HTML 标签与注释、表格分隔行与竖线噪声、标题 `#` 前缀及加粗/斜体/删除线包裹符；
 *  - 将链接 `[文本](url)` 还原为 `文本`；
 *  - 合并多余空白与连续空行，按 `maxChars` 安全截断（超出时末尾补 `…`）。
 */
export function stripMarkdownForSpeech(raw: string, maxChars = 6000): string {
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  let text = raw.replace(/\r\n?/g, '\n')
  // 移除代码块围栏行（``` / ~~~）
  text = text.replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*$/gm, '')
  // 移除 HTML 注释
  text = text.replace(/<!--[\s\S]*?-->/g, '')
  // 移除图片语法 ![alt](url) 与引用式图片 ![alt][ref]
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, '')
  text = text.replace(/!\[[^\]]*\]\[[^\]]*\]/g, '')
  // 还原链接 [文本](url) 与引用式链接 [文本][ref]
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1')
  // 移除 HTML 标签
  text = text.replace(/<\/?[A-Za-z][^>]*>/g, '')

  const outLines: string[] = []
  for (const rawLine of text.split('\n')) {
    let line = rawLine.trim()
    if (line === '') {
      outLines.push('')
      continue
    }
    // 跳过 Markdown 表格分隔行（如 |---|---| 或 :---:|:---: ）
    if (/^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?$/.test(line)) {
      continue
    }
    // 跳过纯分割线（--- / *** / ___）
    if (/^(?:[-*_]\s*){3,}$/.test(line)) {
      continue
    }
    // 剥离引用前缀 >
    line = line.replace(/^(?:>\s*)+/, '')
    // 剥离标题 # 前缀与尾部装饰 #
    line = line.replace(/^#{1,6}[ \t]+/, '').replace(/[ \t]+#+$/, '')
    // 剥离无序列表项目符
    line = line.replace(/^[-*+][ \t]+/, '')
    // 清理表格竖线噪声：将单元格以中文逗号拼接
    if (line.includes('|')) {
      const cells = line
        .replace(/^\|+/, '')
        .replace(/\|+$/, '')
        .split('|')
        .map((c) => c.trim())
        .filter((c) => c !== '')
      line = cells.join('，')
    }
    // 去除行内代码、加粗、斜体、删除线包裹符
    line = line
      .replace(/`([^`]+)`/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
      .replace(/___([^_]+)___/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/(?<!\*)\*(\S(?:[^*]*?\S)?)\*(?!\*)/g, '$1')
      .replace(/(?<![A-Za-z0-9_])_(\S(?:[^_]*?\S)?)_(?![A-Za-z0-9_])/g, '$1')
      .replace(/[ \t]{2,}/g, ' ')
      .trim()
    outLines.push(line)
  }

  let cleaned = outLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  const limit = Number.isFinite(maxChars) ? Math.floor(maxChars) : 6000
  if (limit > 0 && cleaned.length > limit) {
    if (limit === 1) return '…'
    cleaned = cleaned.slice(0, limit - 1).trimEnd() + '…'
  }
  return cleaned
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
