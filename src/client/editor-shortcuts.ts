/**
 * 全站编辑态共用键盘快捷键纯函数（零 DOM/React 依赖，供可视化编辑器、表格编辑器与 Markdown 源码框共用）。
 *  - `isModKey`：跨平台主修饰键判定（Windows `Ctrl` / macOS `⌘`，排除 `AltGr`）；
 *  - `shortcutKeyOf`：按物理键 `e.code` 归一化快捷键字符（彻底解决 Windows 中文输入法下 `e.key === 'Process'` 或全角 `【`/`】`/`、` 导致快捷键失效）；
 *  - `isImeComposing`：精准判定是否处于输入法拼字候选态，严禁因 `keyCode === 229` 误杀 `Ctrl/Meta` 组合键；
 *  - `toggleTextareaWrap`：对 `<textarea>` 选区智能切换行内 Markdown 包裹（支持 `**`、`*`、`<u>...</u>`、`~~` 及内外侧反包裹）；
 *  - `stripInlineMarkdownFormatting`：清除行内 Markdown / span 颜色格式标记，保留纯文本；
 *  - `stepFontSizePt`：按常用中文字号阶梯步进调整字号（pt）。
 */

export interface WordFontSizeOption {
  pt: number
  label: string
}

const WORD_FONT_SIZE_CN_NAME: Readonly<Record<string, string>> = {
  '5': '八号',
  '5.5': '七号',
  '6.5': '小六',
  '7.5': '六号',
  '9': '小五',
  '10.5': '五号',
  '12': '小四',
  '14': '四号',
  '15': '小三',
  '16': '三号',
  '18': '小二',
  '22': '二号',
  '24': '小一',
  '26': '一号',
  '36': '小初',
  '42': '初号',
}

/** 统一格式化 Word 标准字号标签（如 `三号 (16pt)`、`五号 (10.5pt)`、`11pt`） */
export function formatWordFontSizeLabel(pt: number): string {
  const rounded = Math.round(pt * 10) / 10
  const key = String(rounded)
  const cn = WORD_FONT_SIZE_CN_NAME[key]
  return cn != null ? `${cn} (${key}pt)` : `${key}pt`
}

const WORD_FONT_SIZE_PTS = [
  5, 5.5, 6.5, 7.5, 8, 9, 10, 10.5, 11, 12, 14, 15, 16, 18, 20, 22, 24, 26, 28, 36, 42, 48, 72,
] as const

/** 全站唯一真源：对照 Word 中文标准字号（八号 5pt ～ 初号 42pt）及常用西文磅值（升序） */
export const WORD_FONT_SIZE_OPTIONS: ReadonlyArray<WordFontSizeOption> = WORD_FONT_SIZE_PTS.map((pt) => ({
  pt,
  label: formatWordFontSizeLabel(pt),
}))

export const DEFAULT_FONT_SIZE_LADDER: readonly number[] = WORD_FONT_SIZE_PTS

/**
 * 全站唯一真源：国标公文（GB/T 9704）与政企方案常用中文字体（按公文与办公高频习惯分组排序）。
 * 正文、封面/配套材料、表格单元格、格式管理与 SVG 编辑器均从此单一真源引用。
 */
export const WORD_CN_FONT_OPTIONS = [
  // 核心公文与正文标准字体
  '宋体',
  '仿宋',
  '仿宋_GB2312',
  '方正仿宋_GBK',
  '黑体',
  '方正黑体_GBK',
  '楷体',
  '楷体_GB2312',
  '方正楷体_GBK',
  '方正小标宋简体',
  '方正小标宋_GBK',
  '华文中宋',
  '华文仿宋',
  '华文楷体',
  '华文宋体',
  // 现代办公与排版常用字体
  '微软雅黑',
  '等线',
  '思源宋体',
  '思源黑体',
  '隶书',
  '幼圆',
] as const

/** 全站唯一真源：常用西文与数字字体 */
export const WORD_WEST_FONT_OPTIONS = [
  'Times New Roman',
  'Arial',
  'Calibri',
  'Cambria',
  'Consolas',
] as const

/** 全站唯一真源：中英文混合字体选项（正文、封面/配套材料、表格单元格与 SVG 共用） */
export const WORD_ALL_FONT_OPTIONS: readonly string[] = [
  ...WORD_CN_FONT_OPTIONS,
  ...WORD_WEST_FONT_OPTIONS,
]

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

/** 判定 `beforeinput` 的 `inputType` 是否为浏览器原生历史撤销/重做（受控 contentEditable 必须拦截，防失步回放重复文本） */
export function isNativeHistoryInputType(inputType: unknown): boolean {
  return inputType === 'historyUndo' || inputType === 'historyRedo'
}

/**
 * 识别跨平台撤销/重做快捷键（兼容 Windows `Ctrl`、macOS `⌘` 与中文 IME `e.code` 物理键）：
 *  - `Mod+Z` -> `'undo'`；
 *  - `Mod+Y` 或 `Mod+Shift+Z` -> `'redo'`；
 *  - 未按主修饰键、带 `Alt`（含 AltGr）或其余按键 -> `null`。
 */
export function isUndoRedoShortcut(
  e: ModKeyEventLike & ShortcutKeyEventLike & { shiftKey?: boolean },
): 'undo' | 'redo' | null {
  if (!isModKey(e) || e.altKey === true) return null
  const k = shortcutKeyOf(e)
  if (k === 'z' && !e.shiftKey) return 'undo'
  if ((k === 'y' && !e.shiftKey) || (k === 'z' && e.shiftKey === true)) return 'redo'
  return null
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

/** 根据 #RRGGBB 相对亮度判定色块明暗等级：深色在暗底加亮描边，极浅色在亮底加深描边 */
export function classifyColorSwatchTone(hex: string): 'dark' | 'light' | 'mid' {
  const norm = parseColorInputToHex(hex)
  if (norm == null) return 'mid'
  const r = parseInt(norm.slice(1, 3), 16)
  const g = parseInt(norm.slice(3, 5), 16)
  const b = parseInt(norm.slice(5, 7), 16)
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  if (lum < 0.26) return 'dark'
  if (lum > 0.84) return 'light'
  return 'mid'
}

/** 归一化工具栏颜色值：空值、none/auto/inherit/transparent 或非法值统一归空，严禁拼成 #NONE */
export function normalizeToolbarColorHex(raw: string | undefined | null): string {
  const s = (raw ?? '').trim()
  if (s === '' || /^(none|auto|inherit|transparent)$/i.test(s)) return ''
  return parseColorInputToHex(s) ?? ''
}

/** 检测富文本容器内当前光标/选区的显式行内文字颜色（不含容器自身计算色），无显式着色返回 '' */
export function detectExplicitSelectionColorHex(containerEl: HTMLElement | null): string {
  if (containerEl == null || typeof window === 'undefined') return ''
  const sel = window.getSelection?.()
  if (sel == null || sel.rangeCount === 0) return ''
  const range = sel.getRangeAt(0)
  if (!containerEl.contains(range.startContainer)) return ''
  let cur: Node | null = range.startContainer
  if (cur.nodeType !== 1) cur = cur.parentElement
  while (cur != null && cur !== containerEl) {
    if (cur.nodeType === 1) {
      const he = cur as HTMLElement
      const inlineColor = he.style?.color?.trim() ?? ''
      if (inlineColor !== '') {
        const parsed = parseColorInputToHex(inlineColor)
        if (parsed != null) return parsed
      }
      if (he.tagName === 'FONT') {
        const attrColor = he.getAttribute('color')?.trim() ?? ''
        if (attrColor !== '') {
          const parsed = parseColorInputToHex(attrColor)
          if (parsed != null) return parsed
        }
      }
    }
    cur = cur.parentElement
  }
  return ''
}
