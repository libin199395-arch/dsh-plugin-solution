/**
 * 浅色模式三套可切换高可读配色风格纯函数与元数据（零 React 依赖，供客户端组件与 Node 单元测试共用）。
 */

export type SwLightPalette = 'soft-print' | 'warm-print' | 'crisp-slate'

export const SW_LIGHT_PALETTE_KEY = 'sw-light-palette'
export const SW_PALETTE_CHANGE_EVENT = 'sw-palette-change'

export interface LightPaletteOption {
  id: SwLightPalette
  label: string
  sub: string
  paper: string
  ink: string
}

export const LIGHT_PALETTE_OPTIONS: ReadonlyArray<LightPaletteOption> = [
  { id: 'soft-print', label: '柔和印刷', sub: '纸白 · 炭墨柔字', paper: '#fcfcfd', ink: '#2b3037' },
  { id: 'warm-print', label: '暖白纸墨', sub: '暖纸 · 护眼书墨', paper: '#faf9f6', ink: '#2e2d2a' },
  { id: 'crisp-slate', label: '清爽钢灰', sub: '飞书 / GitHub 风', paper: '#ebeef3', ink: '#0f172a' },
]

export function isSwLightPalette(v: unknown): v is SwLightPalette {
  return v === 'soft-print' || v === 'warm-print' || v === 'crisp-slate'
}

export function readStoredLightPalette(storage?: Pick<Storage, 'getItem'> | null): SwLightPalette {
  try {
    const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    const v = store?.getItem(SW_LIGHT_PALETTE_KEY)
    return isSwLightPalette(v) ? v : 'soft-print'
  } catch {
    return 'soft-print'
  }
}

export function writeLightPalette(palette: SwLightPalette, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const store = storage === undefined ? (typeof localStorage !== 'undefined' ? localStorage : null) : storage
    store?.setItem(SW_LIGHT_PALETTE_KEY, palette)
  } catch { /* 忽略 */ }
}

export function syncDocumentLightPalette(
  palette: SwLightPalette | null,
  docEl?: Pick<HTMLElement, 'setAttribute' | 'removeAttribute'> | null,
): void {
  try {
    const el = docEl === undefined ? (typeof document !== 'undefined' ? document.documentElement : null) : docEl
    if (el == null) return
    if (palette == null) el.removeAttribute('data-sw-palette')
    else el.setAttribute('data-sw-palette', palette)
  } catch { /* 忽略 */ }
}
