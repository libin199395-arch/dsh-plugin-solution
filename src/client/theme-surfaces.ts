/**
 * 全工作台三阶语义表面色真源（底布 canvas → 侧栏浮岛 paneSide → 主区浮岛 paneMain，零 DOM / 零 React 依赖）。
 * - canvas：最底层轻柔统一画布，承托四栏全悬浮圆角卡片；
 * - paneSide：项目目录树、助手会话列表、管理弹窗左栏及查找工具条等导航侧栏浮岛表面；
 * - paneMain：节点正文详情区、助手对话主窗及管理弹窗主工作区浮岛表面；
 * - line / hairline：同主题标准分隔线与极淡结构细线。
 */
import type { SwLightPalette } from './light-palette.js'

export type SwThemeSurfaceMode = 'light' | 'dark'
export type SwThemeSurfaceKey = 'dark' | 'default-light' | SwLightPalette

export interface ThemeSurfaceTokens {
  readonly paneSide: string
  readonly paneMain: string
  readonly line: string
}

export interface ThemeSurfaceBundle extends ThemeSurfaceTokens {
  readonly hairline: string
}

export const THEME_SURFACE_TOKENS: Readonly<Record<SwThemeSurfaceKey, ThemeSurfaceTokens>> = {
  dark: {
    paneSide: '#252527',
    paneMain: '#2d2d2f',
    line: '#3c3c40',
  },
  'soft-print': {
    paneSide: '#fcfcfd',
    paneMain: '#ffffff',
    line: '#e6eaf0',
  },
  'warm-print': {
    paneSide: '#faf9f5',
    paneMain: '#fdfcfa',
    line: '#e6e3dc',
  },
  'crisp-slate': {
    paneSide: '#f9fafc',
    paneMain: '#ffffff',
    line: '#d5dce6',
  },
  'default-light': {
    paneSide: '#fcfcfd',
    paneMain: '#ffffff',
    line: '#e8e9ed',
  },
} as const

/** 各主题底层统一画布语义真源（对齐外层窗口顶栏边框色，亮度低于同主题侧栏与主区，无缝托起悬浮岛层次） */
export const THEME_CANVAS_TOKENS: Readonly<Record<SwThemeSurfaceKey, string>> = {
  dark: '#1b1b1d',
  'soft-print': '#f9fafb',
  'warm-print': '#f7f6f2',
  'crisp-slate': '#f4f6f9',
  'default-light': '#f9fafb',
} as const

/** 各主题纸页与幻灯片预览舞台底色语义真源（浅色清晰深于白纸与主浮岛，暗黑呈柔和凹陷炭灰舞台） */
export const THEME_PAPER_STAGE_TOKENS: Readonly<Record<SwThemeSurfaceKey, string>> = {
  dark: '#222224',
  'soft-print': '#ebeef3',
  'warm-print': '#edeae3',
  'crisp-slate': '#e4e9f0',
  'default-light': '#ebeef3',
} as const

/** 各主题极淡结构分割线语义真源（用于悬浮卡片外轮廓与内部轻分隔，降噪不抢眼） */
export const THEME_HAIRLINE_TOKENS: Readonly<Record<SwThemeSurfaceKey, string>> = {
  dark: 'rgba(255,255,255,0.065)',
  'soft-print': 'rgba(15,23,42,0.07)',
  'warm-print': 'rgba(46,45,42,0.08)',
  'crisp-slate': 'rgba(15,23,42,0.07)',
  'default-light': 'rgba(15,23,42,0.07)',
} as const

/** 全悬浮圆角卡片统一几何尺寸常量 */
export const FLOATING_PANE_METRICS = {
  cardRadius: '12px',
  dockGap: '8px',
  handleWidth: '4px',
  handleHeight: '40px',
} as const

/** 深浅两态悬浮卡片双层柔和漫反射投影真源 */
export const THEME_PANE_SHADOW_TOKENS: Readonly<Record<SwThemeSurfaceMode, string>> = {
  light: '0 2px 8px rgba(15,23,42,.055), 0 1px 2px rgba(15,23,42,.035)',
  dark: '0 2px 10px rgba(0,0,0,.32), 0 1px 2px rgba(0,0,0,.22)',
} as const

/** 查询指定明暗模式与浅色调色板对应的标准两阶表面色契约 */
export function getThemeSurfaceTokens(
  themeMode: SwThemeSurfaceMode,
  palette?: SwLightPalette | string | null,
): ThemeSurfaceTokens {
  if (themeMode === 'dark') return THEME_SURFACE_TOKENS.dark
  if (palette === 'soft-print' || palette === 'warm-print' || palette === 'crisp-slate') {
    return THEME_SURFACE_TOKENS[palette]
  }
  return THEME_SURFACE_TOKENS['default-light']
}

/** 查询指定明暗模式与浅色调色板对应的底层画布色 */
export function getThemeCanvasToken(
  themeMode: SwThemeSurfaceMode,
  palette?: SwLightPalette | string | null,
): string {
  if (themeMode === 'dark') return THEME_CANVAS_TOKENS.dark
  if (palette === 'soft-print' || palette === 'warm-print' || palette === 'crisp-slate') {
    return THEME_CANVAS_TOKENS[palette]
  }
  return THEME_CANVAS_TOKENS['default-light']
}

/** 查询指定明暗模式与浅色调色板对应的纸页/幻灯片预览舞台底色 */
export function getThemePaperStageToken(
  themeMode: SwThemeSurfaceMode,
  palette?: SwLightPalette | string | null,
): string {
  if (themeMode === 'dark') return THEME_PAPER_STAGE_TOKENS.dark
  if (palette === 'soft-print' || palette === 'warm-print' || palette === 'crisp-slate') {
    return THEME_PAPER_STAGE_TOKENS[palette]
  }
  return THEME_PAPER_STAGE_TOKENS['default-light']
}

/** 查询指定明暗模式对应的悬浮卡片微投影 */
export function getThemePaneShadowToken(themeMode: SwThemeSurfaceMode): string {
  return themeMode === 'dark' ? THEME_PANE_SHADOW_TOKENS.dark : THEME_PANE_SHADOW_TOKENS.light
}

/** 查询指定明暗模式与浅色调色板对应的极淡结构细线色值 */
export function getThemeHairlineToken(
  themeMode: SwThemeSurfaceMode,
  palette?: SwLightPalette | string | null,
): string {
  if (themeMode === 'dark') return THEME_HAIRLINE_TOKENS.dark
  if (palette === 'soft-print' || palette === 'warm-print' || palette === 'crisp-slate') {
    return THEME_HAIRLINE_TOKENS[palette]
  }
  return THEME_HAIRLINE_TOKENS['default-light']
}

/** 查询指定主题完整的两阶表面色与极淡结构细线组合契约 */
export function getThemeSurfaceBundle(
  themeMode: SwThemeSurfaceMode,
  palette?: SwLightPalette | string | null,
): ThemeSurfaceBundle {
  return {
    ...getThemeSurfaceTokens(themeMode, palette),
    hairline: getThemeHairlineToken(themeMode, palette),
  }
}

const HEX6_RE = /^#[0-9a-f]{6}$/i
const RGBA_HAIRLINE_RE = /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0?\.\d+|1(?:\.0+)?)\s*\)$/i

/** 校验颜色值是否为标准 6 位十六进制色值 */
export function isHexColor6(value: string): boolean {
  return HEX6_RE.test(value)
}

/** 校验极淡结构细线色值是否为低不透明度半透明 rgba（0 < alpha <= 0.15） */
export function isValidHairlineColor(value: string): boolean {
  const m = RGBA_HAIRLINE_RE.exec(value.trim())
  if (m == null) return false
  const r = Number(m[1])
  const g = Number(m[2])
  const b = Number(m[3])
  const a = Number(m[4])
  return r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255 && a > 0 && a <= 0.15
}

/** 计算标准 6 位十六进制色值的相对亮度（0 = 纯黑，1 = 纯白），非法色值返回 NaN */
export function hexRelativeLuminance(hex: string): number {
  if (!HEX6_RE.test(hex)) return Number.NaN
  const r = parseInt(hex.slice(1, 3), 16) / 255
  const g = parseInt(hex.slice(3, 5), 16) / 255
  const b = parseInt(hex.slice(5, 7), 16) / 255
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** 校验一组两阶表面色是否合法、同主题内存在层次差且满足深浅亮度约束 */
export function isValidThemeSurfaceTokens(
  tokens: ThemeSurfaceTokens,
  mode: SwThemeSurfaceMode,
): boolean {
  if (!isHexColor6(tokens.paneSide) || !isHexColor6(tokens.paneMain) || !isHexColor6(tokens.line)) {
    return false
  }
  if (tokens.paneSide.toLowerCase() === tokens.paneMain.toLowerCase()) return false
  const sideLum = hexRelativeLuminance(tokens.paneSide)
  const mainLum = hexRelativeLuminance(tokens.paneMain)
  if (!Number.isFinite(sideLum) || !Number.isFinite(mainLum)) return false
  if (mode === 'dark') return sideLum < 0.2 && mainLum < 0.2 && sideLum < mainLum
  return sideLum > 0.85 && mainLum > 0.9 && sideLum < mainLum
}

/** 校验底布、侧栏、主区三阶亮度顺序：无论深浅均须满足 canvasLum < sideLum < mainLum */
export function isValidThemeCanvasOrder(
  canvas: string,
  tokens: ThemeSurfaceTokens,
  mode: SwThemeSurfaceMode,
): boolean {
  if (!isHexColor6(canvas) || !isValidThemeSurfaceTokens(tokens, mode)) return false
  const canvasLum = hexRelativeLuminance(canvas)
  const sideLum = hexRelativeLuminance(tokens.paneSide)
  const mainLum = hexRelativeLuminance(tokens.paneMain)
  if (!Number.isFinite(canvasLum) || !Number.isFinite(sideLum) || !Number.isFinite(mainLum)) return false
  if (mode === 'dark') return canvasLum < 0.2 && canvasLum < sideLum && sideLum < mainLum
  return canvasLum > 0.8 && canvasLum < sideLum && sideLum < mainLum
}

/** 校验纸页/幻灯片预览舞台底色与画布、主浮岛的亮度层次关系，杜绝「白纸融白底」与暗黑塌陷 */
export function isValidThemePaperStage(
  paperStage: string,
  canvas: string,
  tokens: ThemeSurfaceTokens,
  mode: SwThemeSurfaceMode,
): boolean {
  if (!isHexColor6(paperStage) || !isValidThemeCanvasOrder(canvas, tokens, mode)) return false
  const paperStageLum = hexRelativeLuminance(paperStage)
  const canvasLum = hexRelativeLuminance(canvas)
  const mainLum = hexRelativeLuminance(tokens.paneMain)
  if (!Number.isFinite(paperStageLum) || !Number.isFinite(canvasLum) || !Number.isFinite(mainLum)) {
    return false
  }
  if (mode === 'dark') return canvasLum < paperStageLum && paperStageLum < mainLum && mainLum < 0.2
  return paperStageLum > 0.8 && paperStageLum < canvasLum && canvasLum < mainLum && (mainLum - paperStageLum) >= 0.05
}
