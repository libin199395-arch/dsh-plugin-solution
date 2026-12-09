/**
 * 全站编辑态共用键盘快捷键纯函数（零 DOM/React 依赖，供可视化编辑器、表格编辑器与 Markdown 源码框共用）。
 *  - `isModKey`：跨平台主修饰键判定（Windows `Ctrl` / macOS `⌘`，排除 `AltGr`）；
 *  - `shortcutKeyOf`：按物理键 `e.code` 归一化快捷键字符（彻底解决 Windows 中文输入法下 `e.key === 'Process'` 或全角 `【`/`】`/`、` 导致快捷键失效）；
 *  - `isImeComposing`：精准判定是否处于输入法拼字候选态，严禁因 `keyCode === 229` 误杀 `Ctrl/Meta` 组合键；
 *  - `toggleTextareaWrap`：对 `<textarea>` 选区智能切换行内 Markdown 包裹（支持 `**`、`*`、`<u>...</u>`、`~~` 及内外侧反包裹）；
 *  - `stripInlineMarkdownFormatting`：清除行内 Markdown / span 颜色格式标记，保留纯文本；
 *  - `stepFontSizePt`：按常用中文字号阶梯步进调整字号（pt）。
 */

export const DEFAULT_FONT_SIZE_LADDER = [8, 9, 10.5, 12, 14, 15, 16, 18, 20, 22, 26, 36] as const

export interface ModKeyEventLike {
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
}

export interface ShortcutKeyEventLike {
  key?: string
  code?: string
}

export interface ImeKeyEventLike extends ModKeyEventLike {
  isComposing?: boolean
  keyCode?: number
}

export interface TextareaWrapResult {
  value: string
  start: number
  end: number
}

/** 统一判定主快捷键修饰键：Windows `Ctrl` 或 macOS `⌘`，排除 `Alt`（避免误伤 AltGr 输入符号） */
export function isModKey(e: ModKeyEventLike): boolean {
  return Boolean((e.ctrlKey || e.metaKey) && !e.altKey)
}

/**
 * 全站统一快捷键物理键归一化：
 *  - 优先按 `e.code` 解析 `KeyA..KeyZ` → `'a'..'z'`、`Digit0..Digit9` → `'0'..'9'` 及常见物理符号/功能键；
 *  - 无论 Windows 中文输入法（微软拼音/搜狗等）是否开启、`e.key` 是否为 `'Process'` 或全角符号，都能稳定命中；
 *  - 其余按键回退 `(e.key ?? '').toLowerCase()`。
 */
export function shortcutKeyOf(e: ShortcutKeyEventLike): string {
  const code = e.code
  if (typeof code === 'string' && code !== '') {
    const keyMatch = /^Key([A-Z])$/.exec(code)
    if (keyMatch != null) return keyMatch[1].toLowerCase()
    const digitMatch = /^Digit([0-9])$/.exec(code)
    if (digitMatch != null) return digitMatch[1]
    if (code === 'BracketLeft') return '['
    if (code === 'BracketRight') return ']'
    if (code === 'Backslash') return '\\'
    if (code === 'Enter' || code === 'NumpadEnter') return 'enter'
    if (code === 'Escape') return 'escape'
  }
  return (e.key ?? '').toLowerCase()
}

/**
 * 精准判定当前按键是否处于输入法拼字候选框期间：
 *  - `refComposing === true`（处于 `compositionstart..compositionend` 之间）始终返回 `true`；
 *  - 按下 `Ctrl/Meta`（且非 `Alt`）主修饰键时，严禁因为 Windows IME 空闲态的 `keyCode === 229` 或 `isComposing` 误杀快捷键；
 *  - 非修饰键按常规 `e.isComposing === true || e.keyCode === 229` 判定。
 */
export function isImeComposing(e: ImeKeyEventLike, refComposing = false): boolean {
  if (refComposing) return true
  if (isModKey(e)) return false
  return e.isComposing === true || e.keyCode === 229
}

function countTrailingChars(text: string, endPos: number, ch: string): number {
  let n = 0
  for (let i = endPos - 1; i >= 0 && text[i] === ch; i -= 1) n += 1
  return n
}

function countLeadingChars(text: string, startPos: number, ch: string): number {
  let n = 0
  for (let i = startPos; i < text.length && text[i] === ch; i += 1) n += 1
  return n
}

function hasSingleStarInside(inner: string): boolean {
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] !== '*') continue
    let run = 1
    while (i + run < inner.length && inner[i + run] === '*') run += 1
    if (run % 2 === 1) return true
    i += run - 1
  }
  return false
}

/**
 * 对 `<textarea>` 选区 `[start, end]` 智能切换行内包裹标记（支持 `**`、`*`、`<u>`/`</u>`、`~~`）。
 *  - 优先识别选区外紧邻的成对标记并执行取消包裹；
 *  - 其次识别选区自身首尾的成对标记并执行取消包裹（避免误拆跨段双标记）；
 *  - 未包裹时执行包裹并保持原文字选中；空选区时插入空标记并将光标落在中间。
 */
export function toggleTextareaWrap(
  value: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string = prefix,
): TextareaWrapResult {
  const len = value.length
  const s = Math.max(0, Math.min(Math.trunc(Number.isFinite(start) ? start : 0), len))
  const e = Math.max(s, Math.min(Math.trunc(Number.isFinite(end) ? end : s), len))
  const pLen = prefix.length
  const sLen = suffix.length
  if (pLen === 0 && sLen === 0) return { value, start: s, end: e }

  const isSingleStar = prefix === '*' && suffix === '*'
  const selected = value.slice(s, e)

  // 1) 选区外侧紧邻已包裹：取消外侧标记
  const outerMatched = s >= pLen
    && e + sLen <= len
    && value.slice(s - pLen, s) === prefix
    && value.slice(e, e + sLen) === suffix
  const outerValid = outerMatched && (
    !isSingleStar
    || (countTrailingChars(value, s, '*') % 2 === 1 && countLeadingChars(value, e, '*') % 2 === 1)
  )
  if (outerValid) {
    return {
      value: value.slice(0, s - pLen) + selected + value.slice(e + sLen),
      start: s - pLen,
      end: e - pLen,
    }
  }

  // 2) 选区自身首尾已包裹：取消内侧首尾标记
  const innerMatched = selected.length >= pLen + sLen
    && selected.startsWith(prefix)
    && selected.endsWith(suffix)
  if (innerMatched) {
    const inner = selected.slice(pLen, selected.length - sLen)
    const innerValid = isSingleStar
      ? (countLeadingChars(selected, 0, '*') % 2 === 1
        && countTrailingChars(selected, selected.length, '*') % 2 === 1
        && !hasSingleStarInside(inner))
      : !inner.includes(suffix)
    if (innerValid) {
      return {
        value: value.slice(0, s) + inner + value.slice(e),
        start: s,
        end: s + inner.length,
      }
    }
  }

  // 3) 未包裹：执行包裹（空选区光标落入标记中间，有选区保持文字选中）
  return {
    value: value.slice(0, s) + prefix + selected + suffix + value.slice(e),
    start: s + pLen,
    end: e + pLen,
  }
}

/**
 * 清除选区内的常见 Markdown / 内联 HTML 行内格式标记：
 * `**...**`、`*...*`、`<u>...</u>`、`~~...~~`、`<span style="...">...</span>`，保留纯文本。
 */
export function stripInlineMarkdownFormatting(text: string): string {
  if (text === '') return ''
  let cur = text
  for (let pass = 0; pass < 10; pass += 1) {
    const next = cur
      .replace(/<span\b[^>]*style\s*=\s*(?:"[^"]*"|'[^']*')[^>]*>([\s\S]*?)<\/span>/gi, '$1')
      .replace(/<u>([\s\S]*?)<\/u>/gi, '$1')
      .replace(/~~([\s\S]*?)~~/g, '$1')
      .replace(/\*\*([\s\S]*?)\*\*/g, '$1')
      .replace(/(^|[^*])\*([^*\s](?:[^*]*?[^*\s])?)\*(?!\*)/g, '$1$2')
    if (next === cur) break
    cur = next
  }
  return cur
}

/**
 * 按常用中文字号阶梯（默认 `[8, 9, 10.5, 12, 14, 15, 16, 18, 20, 22, 26, 36]`）上下步进一档。
 *  - 超出范围时夹紧到阶梯边界；当前值落在两档之间时步进到紧邻的目标档。
 */
export function stepFontSizePt(
  currentPt: number,
  delta: 1 | -1,
  ladder: readonly number[] = DEFAULT_FONT_SIZE_LADDER,
): number {
  const stops = ladder
    .filter((n) => Number.isFinite(n) && n > 0)
    .slice()
    .sort((a, b) => a - b)
  if (stops.length === 0) return currentPt
  if (!Number.isFinite(currentPt)) return stops[0]
  const eps = 1e-6
  if (delta > 0) {
    for (const pt of stops) {
      if (pt > currentPt + eps) return pt
    }
    return stops[stops.length - 1]
  }
  for (let i = stops.length - 1; i >= 0; i -= 1) {
    if (stops[i] < currentPt - eps) return stops[i]
  }
  return stops[0]
}

/**
 * 结合当前显式字号 `value` 与默认基准字号 `defaultSizePt` 计算点击 `A+` / `A−` 后的目标字号。
 * 当 `value` 为 `undefined`（「默认」）时，以 `defaultSizePt`（缺省 `12`）作为首次步进基准。
 */
export function resolveFontSizeStep(
  value: number | undefined,
  defaultSizePt: number | undefined,
  delta: 1 | -1,
  ladder: readonly number[] = DEFAULT_FONT_SIZE_LADDER,
): number {
  const base = value != null && Number.isFinite(value) && value > 0
    ? value
    : (defaultSizePt != null && Number.isFinite(defaultSizePt) && defaultSizePt > 0 ? defaultSizePt : 12)
  return stepFontSizePt(base, delta, ladder)
}

/**
 * 计算当前字号（或默认基准字号）在阶梯上的边界状态，用于控制 `A−` / `A+` 按钮禁用态。
 */
export function getFontSizeStepBounds(
  value: number | undefined,
  defaultSizePt: number | undefined,
  ladder: readonly number[] = DEFAULT_FONT_SIZE_LADDER,
): { currentPt: number; canDecrease: boolean; canIncrease: boolean } {
  const base = value != null && Number.isFinite(value) && value > 0
    ? value
    : (defaultSizePt != null && Number.isFinite(defaultSizePt) && defaultSizePt > 0 ? defaultSizePt : 12)
  const dec = stepFontSizePt(base, -1, ladder)
  const inc = stepFontSizePt(base, 1, ladder)
  return {
    currentPt: base,
    canDecrease: dec < base - 1e-6,
    canIncrease: inc > base + 1e-6,
  }
}

/**
 * 通用颜色文本解析纯函数：
 * 支持 `#RRGGBB` / `RRGGBB`、`#RGB` / `RGB`、`rgb(r, g, b)`、`r, g, b`、`r，g，b`、`r g b`（三个 0..255 整数），
 * 统一转为大写 `#RRGGBB`；非法或越界输入返回 `null`。
 */
export function parseColorInputToHex(raw: string): string | null {
  const s = raw.trim()
  if (s === '') return null
  const hex6 = /^#?([0-9a-fA-F]{6})$/.exec(s)
  if (hex6 != null) return '#' + hex6[1].toUpperCase()
  const hex3 = /^#?([0-9a-fA-F]{3})$/.exec(s)
  if (hex3 != null) {
    const h3 = hex3[1].toUpperCase()
    return '#' + h3[0] + h3[0] + h3[1] + h3[1] + h3[2] + h3[2]
  }
  const rgb = /^(?:rgb\s*\(\s*)?(\d{1,3})(?:\s*[,，]\s*|\s+)(\d{1,3})(?:\s*[,，]\s*|\s+)(\d{1,3})(?:\s*\))?$/i.exec(s)
  if (rgb != null) {
    const hasOpen = /^rgb\s*\(/i.test(s)
    const hasClose = /\)$/.test(s)
    if (hasOpen !== hasClose) return null
    const r = Number(rgb[1])
    const g = Number(rgb[2])
    const b = Number(rgb[3])
    if (r < 0 || r > 255 || g < 0 || g > 255 || b < 0 || b > 255) return null
    const ch = (n: number): string => n.toString(16).padStart(2, '0').toUpperCase()
    return '#' + ch(r) + ch(g) + ch(b)
  }
  return null
}

/**
 * 将新颜色写入最近使用色列表（LRU 去重置顶，规范化为大写 `#RRGGBB`，上限默认 8 条；非法输入原样返回）。
 */
export function pushRecentColor(list: readonly string[], raw: string, cap = 8): string[] {
  const hex = parseColorInputToHex(raw)
  if (hex == null) return [...list]
  const limit = Math.max(1, Math.floor(cap))
  const next: string[] = [hex]
  for (const item of list) {
    const norm = parseColorInputToHex(item)
    if (norm != null && norm !== hex && !next.includes(norm)) {
      next.push(norm)
      if (next.length >= limit) break
    }
  }
  return next.slice(0, limit)
}

/**
 * 格式化色块悬浮提示，例如 `#7F1923 (RGB 127, 25, 35)`。
 */
export function formatHexWithRgbTitle(hex: string): string {
  const norm = parseColorInputToHex(hex)
  if (norm == null) return hex.trim()
  const r = parseInt(norm.slice(1, 3), 16)
  const g = parseInt(norm.slice(3, 5), 16)
  const b = parseInt(norm.slice(5, 7), 16)
  return `${norm} (RGB ${r}, ${g}, ${b})`
}
