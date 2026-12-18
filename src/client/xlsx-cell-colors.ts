/**
 * 在线 Excel 编辑器单元格显示配色纯函数（零外部依赖，可直接被 Node 单测导入验证）。
 *
 * 解决深色/浅色主题下单元格真实底色与文字色的对比度冲突问题：
 *  - 浅亮底色（如 #FFFF00 / #FFF2CC / #C6EFCE）在深色模式下若未指定深色字体，自动切换为高对比深色文字 `#0f172a`；
 *  - 深暗底色在未指定浅色字体时自动切换为高对比浅色文字 `#f8fafc`；
 *  - 无显式底色时，深色主题下忽略 Excel 默认纯黑字体色避免黑底黑字。
 */

export interface ResolvedCellDisplayColors {
  /** 单元格显式纯色背景（`#RRGGBB`），无显式底色时为 `undefined` */
  background: string | undefined
  /** 计算后的高对比度可读文字颜色（`#RRGGBB` 或主题 CSS 变量） */
  color: string
}

/** 计算 `#RRGGBB` 的感知相对亮度（0–1，按 BT.601 权重） */
export function hexRelativeLuminance(hex: string): number | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (m == null) return null
  const body = m[1]
  const r = parseInt(body.slice(0, 2), 16) / 255
  const g = parseInt(body.slice(2, 4), 16) / 255
  const b = parseInt(body.slice(4, 6), 16) / 255
  return 0.299 * r + 0.587 * g + 0.114 * b
}

function normalizeCssHex6(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!/^#[0-9a-fA-F]{6}$/.test(trimmed)) return undefined
  return trimmed.toUpperCase()
}

/**
 * 解析在线 Excel 表格单元格的最终可读背景色与文字色。
 */
export function resolveCellDisplayColors(
  fill: string | undefined,
  fontColor: string | undefined,
  isDark: boolean,
): ResolvedCellDisplayColors {
  const normFill = normalizeCssHex6(fill)
  const normFont = normalizeCssHex6(fontColor)

  if (normFill != null) {
    const bgLum = hexRelativeLuminance(normFill) ?? 0.5
    const fontLum = normFont != null ? hexRelativeLuminance(normFont) : null
    if (bgLum >= 0.58) {
      // 浅亮底色（如 #FFFF00 / #FFF2CC / #C6EFCE）：未显式指定深色字体时强制使用深色文字 #0f172a
      if (normFont == null || (fontLum != null && fontLum >= 0.58)) {
        return { background: normFill, color: '#0f172a' }
      }
      return { background: normFill, color: normFont }
    }
    if (bgLum < 0.35) {
      // 深暗底色：未显式指定浅色字体时强制使用浅色文字 #f8fafc
      if (normFont == null || (fontLum != null && fontLum < 0.35)) {
        return { background: normFill, color: '#f8fafc' }
      }
      return { background: normFill, color: normFont }
    }
    return {
      background: normFill,
      color: normFont ?? (bgLum >= 0.5 ? '#0f172a' : '#f8fafc'),
    }
  }

  if (normFont != null) {
    const fontLum = hexRelativeLuminance(normFont) ?? 0.5
    if (isDark && fontLum < 0.25) {
      return { background: undefined, color: 'var(--sw-ink)' }
    }
    if (!isDark && fontLum > 0.85) {
      return { background: undefined, color: 'var(--sw-ink)' }
    }
    return { background: undefined, color: normFont }
  }
  return { background: undefined, color: 'var(--sw-ink)' }
}
