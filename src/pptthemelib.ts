/**
 * 私有自定义 PPT 主题库与 `.pptx` 母版配色/Logo 纯 TS 提取器（docout 层）。
 *
 * 架构红线：
 *  - 源码零硬编码任何企业/机构名称与 Logo，所有私有母版与 Logo 均保存在本机 `<dataRoot>/ppt-themes/<id>/`；
 *  - 纯 TS 复用 `src/zip.ts` 与 `src/ooxml.ts`，零 Python / 零 WASM / 零原生二进制，兼容鸿蒙 DSHM；
 *  - 严格路径穿越校验与后缀白名单（`.png` / `.jpg` / `.jpeg` / `.svg`）。
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join, posix, relative, resolve } from 'node:path'

import { writeFileSyncRetry } from './fsretry.js'
import { parseImageInfo } from './ooxml.js'
import {
  CUSTOM_PPT_THEME_ID_RE,
  getPptTheme,
  isBuiltInPptThemeId,
  type PptContentLogoAlign,
  type PptCoverStyle,
  type PptLogoPlacement,
  type PptThemeSpec,
} from './pptschema.js'
import { parseZip } from './zip.js'

export const PPT_THEME_LOGO_MAX_BYTES = 10 * 1024 * 1024

const LOGO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
}

export interface CustomPptThemeRecord {
  spec: PptThemeSpec
  dir: string
  /** 旧版兼容字段（等同 coverLogoAbs） */
  logoAbs?: string
  coverLogoAbs?: string
  endingLogoAbs?: string
  contentLogoAbs?: string
}

export interface ResolvedPptTheme {
  spec: PptThemeSpec
  /** 旧版兼容字段（等同 coverLogoAbs） */
  logoAbs?: string
  coverLogoAbs?: string
  endingLogoAbs?: string
  contentLogoAbs?: string
}

export interface SaveCustomPptThemeInput {
  id?: string
  name: string
  desc?: string
  primary: string
  accent?: string
  coverStyle?: PptCoverStyle
  /** 旧版兼容：Logo 展示范围 */
  logoPlacement?: PptLogoPlacement
  /** 旧版兼容：上传单 Logo（自动映射至封面 Logo） */
  logoDataUrl?: string
  logoFileName?: string
  /** 旧版兼容：清除已有单 Logo（等同 clearCoverLogo） */
  clearLogo?: boolean
  /** 封面页大 Logo（base64 或 data URL） */
  coverLogoDataUrl?: string
  coverLogoFileName?: string
  /** 为 true 时清除已有封面 Logo */
  clearCoverLogo?: boolean
  /** 末页是否自动复用封面 Logo（默认 true；为 false 时使用独立 endingLogo） */
  endingSameAsCover?: boolean
  /** 结束页独立 Logo（base64 或 data URL） */
  endingLogoDataUrl?: string
  endingLogoFileName?: string
  /** 为 true 时清除已有独立结束页 Logo */
  clearEndingLogo?: boolean
  /** 内容页/目录页/过渡页小角标 Logo（base64 或 data URL） */
  contentLogoDataUrl?: string
  contentLogoFileName?: string
  /** 为 true 时清除已有内容页角标 Logo */
  clearContentLogo?: boolean
  /** 内容页角标位置（默认 'right'） */
  contentLogoAlign?: PptContentLogoAlign
}

export type ImportPptThemeResult =
  | { ok: true; theme: PptThemeSpec; extractedLogo: boolean; warnings: string[] }
  | { ok: false; error: string }

export function pptThemesRoot(dataRoot: string): string {
  return join(dataRoot, 'ppt-themes')
}

export function isSafeCustomPptThemeId(id: string): boolean {
  return CUSTOM_PPT_THEME_ID_RE.test(id) && !isBuiltInPptThemeId(id)
}

function newCustomThemeId(): string {
  return 'ct_' + Date.now().toString(36) + '_' + randomBytes(3).toString('hex')
}

function normalizeHexColor(raw: string | undefined, fallback: string): string {
  const s = String(raw ?? '').trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(s)) return '#' + s.toLowerCase()
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return '#' + (s[0] + s[0] + s[1] + s[1] + s[2] + s[2]).toLowerCase()
  }
  return fallback
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex, '#1e3a8a').slice(1)
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return '#' + clamp(r) + clamp(g) + clamp(b)
}

function mixHex(hexA: string, hexB: string, weightB: number): string {
  const [r1, g1, b1] = hexToRgb(hexA)
  const [r2, g2, b2] = hexToRgb(hexB)
  const t = Math.max(0, Math.min(1, weightB))
  return rgbToHex(
    r1 + (r2 - r1) * t,
    g1 + (g2 - g1) * t,
    b1 + (b2 - b1) * t,
  )
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex)
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255
}

function colorSaturation(hex: string): number {
  const [r, g, b] = hexToRgb(hex)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  return max === 0 ? 0 : (max - min) / max
}

/** 根据主色、强调色与封面明暗风格推导协调完整的 PptThemeSpec */
export function buildCustomPptThemeSpec(opts: {
  id: string
  name: string
  desc?: string
  primary: string
  accent?: string
  coverStyle?: PptCoverStyle
  coverBgOverride?: string
  logoRel?: string
  logoPlacement?: PptLogoPlacement
  coverLogoRel?: string
  endingSameAsCover?: boolean
  endingLogoRel?: string
  contentLogoRel?: string
  contentLogoAlign?: PptContentLogoAlign
}): PptThemeSpec {
  const primary = normalizeHexColor(opts.primary, '#1e3a8a')
  const accent = normalizeHexColor(opts.accent ?? primary, primary)
  const coverStyle: PptCoverStyle = opts.coverStyle === 'light' ? 'light' : 'dark'
  const logoPlacement: PptLogoPlacement = opts.logoPlacement === 'all' ? 'all' : 'cover-ending'
  const coverLogoRel = opts.coverLogoRel?.trim() || opts.logoRel?.trim() || undefined
  const endingSameAsCover = opts.endingSameAsCover !== false
  const endingLogoRel = endingSameAsCover
    ? coverLogoRel
    : (opts.endingLogoRel?.trim() || undefined)
  const contentLogoRel = opts.contentLogoRel?.trim() || undefined
  const contentLogoAlign: PptContentLogoAlign = opts.contentLogoAlign === 'left' ? 'left' : 'right'
  const accentSoft = mixHex(accent, '#ffffff', 0.91)
  const accentBorder = mixHex(accent, '#ffffff', 0.72)
  const tableStripeBg = mixHex(accent, '#ffffff', 0.95)
  const desc = (opts.desc ?? '').trim()
    || (coverStyle === 'light' ? '白底浅色封面自定义主题' : '深色封面自定义主题')
  const logoFields: Partial<PptThemeSpec> = {
    logoPlacement,
    endingSameAsCover,
    contentLogoAlign,
    ...(coverLogoRel != null ? { logoRel: coverLogoRel, coverLogoRel } : {}),
    ...(endingLogoRel != null ? { endingLogoRel } : {}),
    ...(contentLogoRel != null ? { contentLogoRel } : {}),
  }

  if (coverStyle === 'light') {
    const coverBg = normalizeHexColor(opts.coverBgOverride, '#ffffff')
    return {
      id: opts.id,
      name: opts.name.trim().slice(0, 40) || '自定义主题',
      desc: desc.slice(0, 120),
      coverStyle: 'light',
      primary,
      topBar: primary,
      accent,
      coverAccent: accent,
      accentSoft,
      accentBorder,
      canvasBg: '#ffffff',
      cardBg: '#ffffff',
      cardBorder: '#e5e7eb',
      textMain: '#1f2329',
      textSub: '#374151',
      textMuted: '#64748b',
      coverBg,
      coverText: '#1f2329',
      coverMuted: '#64748b',
      tableHeaderBg: primary,
      tableStripeBg,
      ...logoFields,
      isCustom: true,
    }
  }

  const coverBg = normalizeHexColor(opts.coverBgOverride, primary)
  return {
    id: opts.id,
    name: opts.name.trim().slice(0, 40) || '自定义主题',
    desc: desc.slice(0, 120),
    coverStyle: 'dark',
    primary,
    topBar: primary,
    accent,
    coverAccent: relativeLuminance(accent) > 0.35 ? accent : mixHex(accent, '#ffffff', 0.25),
    accentSoft,
    accentBorder,
    canvasBg: '#f8fafc',
    cardBg: '#ffffff',
    cardBorder: '#e2e8f0',
    textMain: '#0f172a',
    textSub: '#334155',
    textMuted: '#64748b',
    coverBg,
    coverText: '#ffffff',
    coverMuted: mixHex(coverBg, '#ffffff', 0.78),
    tableHeaderBg: primary,
    tableStripeBg,
    ...logoFields,
    isCustom: true,
  }
}

function safeResolveLogoAbs(themeDir: string, logoRel: string | undefined): string | undefined {
  if (logoRel == null || logoRel.trim() === '') return undefined
  const clean = basename(logoRel.trim())
  if (clean === '' || clean !== logoRel.trim()) return undefined
  const ext = extname(clean).toLowerCase()
  if (LOGO_MIME_BY_EXT[ext] == null) return undefined
  const base = resolve(themeDir)
  const abs = resolve(base, clean)
  const rel = relative(base, abs)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
  try {
    if (existsSync(abs) && statSync(abs).isFile()) return abs
  } catch { /* ignore */ }
  return undefined
}

function parseStoredThemeJson(themeDir: string, id: string): CustomPptThemeRecord | null {
  const jsonPath = join(themeDir, 'theme.json')
  if (!existsSync(jsonPath)) return null
  try {
    const raw = JSON.parse(readFileSync(jsonPath, 'utf8')) as Record<string, unknown>
    const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : id
    const primary = normalizeHexColor(typeof raw.primary === 'string' ? raw.primary : undefined, '#1e3a8a')
    const accent = normalizeHexColor(typeof raw.accent === 'string' ? raw.accent : primary, primary)
    const coverStyle: PptCoverStyle = raw.coverStyle === 'light' ? 'light' : 'dark'
    const logoPlacement: PptLogoPlacement = raw.logoPlacement === 'all' ? 'all' : 'cover-ending'
    // 兼容旧版 logoRel（如 logo.png）自动映射至 coverLogoRel
    const coverLogoRelRaw = (typeof raw.coverLogoRel === 'string' && raw.coverLogoRel.trim() !== '')
      ? raw.coverLogoRel.trim()
      : (typeof raw.logoRel === 'string' && raw.logoRel.trim() !== '' ? raw.logoRel.trim() : undefined)
    const coverLogoAbs = safeResolveLogoAbs(themeDir, coverLogoRelRaw)
    const coverLogoRel = coverLogoAbs != null ? coverLogoRelRaw : undefined

    const endingSameAsCover = raw.endingSameAsCover !== false
    const endingLogoRelRaw = typeof raw.endingLogoRel === 'string' && raw.endingLogoRel.trim() !== ''
      ? raw.endingLogoRel.trim()
      : undefined
    const endingOwnAbs = !endingSameAsCover ? safeResolveLogoAbs(themeDir, endingLogoRelRaw) : undefined
    const endingLogoAbs = endingSameAsCover ? coverLogoAbs : endingOwnAbs
    const endingLogoRel = endingSameAsCover
      ? coverLogoRel
      : (endingOwnAbs != null ? endingLogoRelRaw : undefined)

    const contentLogoRelRaw = typeof raw.contentLogoRel === 'string' && raw.contentLogoRel.trim() !== ''
      ? raw.contentLogoRel.trim()
      : undefined
    const contentLogoAbs = safeResolveLogoAbs(themeDir, contentLogoRelRaw)
    const contentLogoRel = contentLogoAbs != null ? contentLogoRelRaw : undefined
    const contentLogoAlign: PptContentLogoAlign = raw.contentLogoAlign === 'left' ? 'left' : 'right'

    const baseSpec = buildCustomPptThemeSpec({
      id,
      name,
      desc: typeof raw.desc === 'string' ? raw.desc : undefined,
      primary,
      accent,
      coverStyle,
      coverBgOverride: typeof raw.coverBg === 'string' ? raw.coverBg : undefined,
      logoRel: coverLogoRel,
      coverLogoRel,
      endingSameAsCover,
      endingLogoRel,
      contentLogoRel,
      contentLogoAlign,
      logoPlacement,
    })
    return {
      spec: baseSpec,
      dir: themeDir,
      ...(coverLogoAbs != null ? { logoAbs: coverLogoAbs, coverLogoAbs } : {}),
      ...(endingLogoAbs != null ? { endingLogoAbs } : {}),
      ...(contentLogoAbs != null ? { contentLogoAbs } : {}),
    }
  } catch {
    return null
  }
}

/** 列出本机私有数据目录下全部自定义 PPT 主题 */
export function listCustomPptThemes(dataRoot: string): PptThemeSpec[] {
  const root = pptThemesRoot(dataRoot)
  if (!existsSync(root)) return []
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return []
  }
  const out: Array<{ spec: PptThemeSpec; mtimeMs: number }> = []
  for (const name of entries) {
    if (!isSafeCustomPptThemeId(name)) continue
    const dir = join(root, name)
    let st
    try {
      st = statSync(dir)
    } catch { continue }
    if (!st.isDirectory()) continue
    const rec = parseStoredThemeJson(dir, name)
    if (rec == null) continue
    let mtimeMs = st.mtimeMs
    try { mtimeMs = statSync(join(dir, 'theme.json')).mtimeMs } catch { /* ignore */ }
    out.push({ spec: rec.spec, mtimeMs })
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return out.map((x) => x.spec)
}

/** 读取单条自定义 PPT 主题及 Logo 绝对路径 */
export function readCustomPptTheme(dataRoot: string, id: string): CustomPptThemeRecord | null {
  if (!isSafeCustomPptThemeId(id)) return null
  const root = resolve(pptThemesRoot(dataRoot))
  const dir = resolve(root, id)
  const rel = relative(root, dir)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
  if (!existsSync(dir)) return null
  return parseStoredThemeJson(dir, id)
}

/** 解析任意 themeId（内置优先 → 私有自定义主题 → 回退 gov-blue） */
export function resolvePptTheme(
  dataRoot: string,
  themeId: string | undefined | null,
): ResolvedPptTheme {
  if (themeId != null && isBuiltInPptThemeId(themeId)) {
    return { spec: getPptTheme(themeId) }
  }
  if (themeId != null && isSafeCustomPptThemeId(themeId)) {
    const custom = readCustomPptTheme(dataRoot, themeId)
    if (custom != null) {
      return {
        spec: custom.spec,
        ...(custom.logoAbs != null ? { logoAbs: custom.logoAbs } : {}),
        ...(custom.coverLogoAbs != null ? { coverLogoAbs: custom.coverLogoAbs } : {}),
        ...(custom.endingLogoAbs != null ? { endingLogoAbs: custom.endingLogoAbs } : {}),
        ...(custom.contentLogoAbs != null ? { contentLogoAbs: custom.contentLogoAbs } : {}),
      }
    }
  }
  return { spec: getPptTheme('gov-blue') }
}

function decodeLogoInput(
  dataUrl: string,
  fileName?: string,
): { bytes: Buffer; ext: '.png' | '.jpg' | '.jpeg' | '.svg' } | { error: string } {
  const b64 = /^data:[^,]*,/.test(dataUrl) ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl
  let bytes: Buffer
  try {
    bytes = Buffer.from(b64, 'base64')
  } catch {
    return { error: 'Logo 图片 base64 解码失败' }
  }
  if (bytes.length === 0) return { error: 'Logo 图片内容为空' }
  if (bytes.length > PPT_THEME_LOGO_MAX_BYTES) return { error: 'Logo 图片超过 10MB 上限' }

  const info = parseImageInfo(bytes)
  if (info != null) {
    if (info.ext === 'png') return { bytes, ext: '.png' }
    if (info.ext === 'jpeg') return { bytes, ext: '.jpg' }
    if (info.ext === 'svg') return { bytes, ext: '.svg' }
  }
  const extFromName = extname(fileName ?? '').toLowerCase()
  if (extFromName === '.png' || extFromName === '.jpg' || extFromName === '.jpeg' || extFromName === '.svg') {
    return { bytes, ext: extFromName }
  }
  return { error: '仅支持 PNG / JPG / SVG 格式的 Logo 图片' }
}

function removeExistingSlotLogos(themeDir: string, slot: 'cover' | 'ending' | 'content'): void {
  const stems = slot === 'cover'
    ? ['cover-logo', 'logo']
    : (slot === 'ending' ? ['ending-logo'] : ['content-logo'])
  for (const stem of stems) {
    for (const ext of ['.png', '.jpg', '.jpeg', '.svg']) {
      const p = join(themeDir, stem + ext)
      if (existsSync(p)) {
        try { rmSync(p, { force: true }) } catch { /* ignore */ }
      }
    }
  }
}

/** 新建或更新私有自定义 PPT 主题（支持封面/末页/内容页 3 处独立 Logo） */
export function saveCustomPptTheme(dataRoot: string, input: SaveCustomPptThemeInput): CustomPptThemeRecord {
  const name = String(input.name ?? '').trim()
  if (name === '') throw new Error('主题名称不能为空')
  if (name.length > 40) throw new Error('主题名称最长 40 个字')

  const requestedId = (input.id ?? '').trim()
  let id: string
  if (requestedId !== '') {
    if (!isSafeCustomPptThemeId(requestedId)) {
      throw new Error('自定义主题 ID 非法或与内置主题冲突：' + requestedId)
    }
    id = requestedId
  } else {
    id = newCustomThemeId()
  }

  const root = resolve(pptThemesRoot(dataRoot))
  mkdirSync(root, { recursive: true })
  const dir = resolve(root, id)
  const rel = relative(root, dir)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('主题目录路径非法')
  }
  mkdirSync(dir, { recursive: true })

  const existing = parseStoredThemeJson(dir, id)

  // 1) 封面页 Logo（兼容旧 logoDataUrl / clearLogo）
  let coverLogoRel = existing?.spec.coverLogoRel ?? existing?.spec.logoRel
  let coverLogoAbs = existing?.coverLogoAbs ?? existing?.logoAbs
  const coverDataUrl = (input.coverLogoDataUrl ?? input.logoDataUrl ?? '').trim()
  const coverFileName = input.coverLogoFileName ?? input.logoFileName
  if (input.clearCoverLogo === true || input.clearLogo === true) {
    removeExistingSlotLogos(dir, 'cover')
    coverLogoRel = undefined
    coverLogoAbs = undefined
  } else if (coverDataUrl !== '') {
    const decoded = decodeLogoInput(coverDataUrl, coverFileName)
    if ('error' in decoded) throw new Error('封面 Logo：' + decoded.error)
    removeExistingSlotLogos(dir, 'cover')
    const fileName = 'cover-logo' + decoded.ext
    const targetAbs = join(dir, fileName)
    writeFileSyncRetry(targetAbs, decoded.bytes)
    coverLogoRel = fileName
    coverLogoAbs = targetAbs
  }

  // 2) 结束页 Logo（默认 endingSameAsCover = true 自动复用封面 Logo；为 false 时使用独立 ending-logo.<ext>）
  const endingDataUrl = (input.endingLogoDataUrl ?? '').trim()
  const clearEnding = input.clearEndingLogo === true
  const endingSameAsCover = input.endingSameAsCover !== undefined
    ? input.endingSameAsCover !== false
    : (endingDataUrl !== '' ? false : (clearEnding ? false : (existing?.spec.endingSameAsCover ?? true)))

  let ownEndingLogoRel = existing?.spec.endingSameAsCover === false ? existing.spec.endingLogoRel : undefined
  let ownEndingLogoAbs = existing?.spec.endingSameAsCover === false ? existing.endingLogoAbs : undefined
  if (clearEnding) {
    removeExistingSlotLogos(dir, 'ending')
    ownEndingLogoRel = undefined
    ownEndingLogoAbs = undefined
  } else if (endingDataUrl !== '') {
    const decoded = decodeLogoInput(endingDataUrl, input.endingLogoFileName)
    if ('error' in decoded) throw new Error('末页 Logo：' + decoded.error)
    removeExistingSlotLogos(dir, 'ending')
    const fileName = 'ending-logo' + decoded.ext
    const targetAbs = join(dir, fileName)
    writeFileSyncRetry(targetAbs, decoded.bytes)
    ownEndingLogoRel = fileName
    ownEndingLogoAbs = targetAbs
  }
  const endingLogoRel = endingSameAsCover ? coverLogoRel : ownEndingLogoRel
  const endingLogoAbs = endingSameAsCover ? coverLogoAbs : ownEndingLogoAbs

  // 3) 内容页 / 目录页 / 过渡页角标 Logo
  let contentLogoRel = existing?.spec.contentLogoRel
  let contentLogoAbs = existing?.contentLogoAbs
  const contentDataUrl = (input.contentLogoDataUrl ?? '').trim()
  if (input.clearContentLogo === true) {
    removeExistingSlotLogos(dir, 'content')
    contentLogoRel = undefined
    contentLogoAbs = undefined
  } else if (contentDataUrl !== '') {
    const decoded = decodeLogoInput(contentDataUrl, input.contentLogoFileName)
    if ('error' in decoded) throw new Error('内容页角标 Logo：' + decoded.error)
    removeExistingSlotLogos(dir, 'content')
    const fileName = 'content-logo' + decoded.ext
    const targetAbs = join(dir, fileName)
    writeFileSyncRetry(targetAbs, decoded.bytes)
    contentLogoRel = fileName
    contentLogoAbs = targetAbs
  }

  const contentLogoAlign: PptContentLogoAlign = input.contentLogoAlign === 'left'
    ? 'left'
    : (input.contentLogoAlign === 'right' ? 'right' : (existing?.spec.contentLogoAlign ?? 'right'))

  const logoPlacement: PptLogoPlacement = input.logoPlacement === 'all'
    ? 'all'
    : (input.logoPlacement === 'cover-ending'
      ? 'cover-ending'
      : (input.clearContentLogo === true ? 'cover-ending' : (existing?.spec.logoPlacement ?? 'cover-ending')))

  const spec = buildCustomPptThemeSpec({
    id,
    name,
    desc: input.desc,
    primary: input.primary,
    accent: input.accent,
    coverStyle: input.coverStyle,
    logoRel: coverLogoRel,
    coverLogoRel,
    endingSameAsCover,
    endingLogoRel,
    contentLogoRel,
    contentLogoAlign,
    logoPlacement,
  })
  writeFileSyncRetry(
    join(dir, 'theme.json'),
    JSON.stringify({ ...spec, updatedAt: new Date().toISOString() }, null, 2) + '\n',
    'utf8',
  )
  return {
    spec,
    dir,
    ...(coverLogoAbs != null ? { logoAbs: coverLogoAbs, coverLogoAbs } : {}),
    ...(endingLogoAbs != null ? { endingLogoAbs } : {}),
    ...(contentLogoAbs != null ? { contentLogoAbs } : {}),
  }
}

/** 删除私有自定义 PPT 主题 */
export function deleteCustomPptTheme(dataRoot: string, id: string): boolean {
  if (!isSafeCustomPptThemeId(id)) return false
  const root = resolve(pptThemesRoot(dataRoot))
  const dir = resolve(root, id)
  const rel = relative(root, dir)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false
  if (!existsSync(dir)) return false
  rmSync(dir, { recursive: true, force: true })
  return true
}

/** 安全解析自定义主题 Logo 资产绝对路径与 MIME */
export function resolveCustomPptThemeAsset(
  dataRoot: string,
  id: string,
  file: string,
): { abs: string; mime: string } | null {
  if (!isSafeCustomPptThemeId(id)) return null
  const cleanFile = basename(String(file ?? '').trim())
  if (cleanFile === '' || cleanFile !== String(file ?? '').trim()) return null
  const ext = extname(cleanFile).toLowerCase()
  const mime = LOGO_MIME_BY_EXT[ext]
  if (mime == null) return null
  const root = resolve(pptThemesRoot(dataRoot))
  const dir = resolve(root, id)
  const relDir = relative(root, dir)
  if (relDir === '' || relDir.startsWith('..') || isAbsolute(relDir)) return null
  const abs = resolve(dir, cleanFile)
  const relFile = relative(dir, abs)
  if (relFile === '' || relFile.startsWith('..') || isAbsolute(relFile)) return null
  try {
    if (!existsSync(abs) || !statSync(abs).isFile()) return null
  } catch {
    return null
  }
  return { abs, mime }
}

/* ==================== 纯 TS `.pptx` 母版配色 & Logo 提取 ==================== */

interface ThemeSchemeColors {
  dk1?: string
  lt1?: string
  dk2?: string
  lt2?: string
  accent1?: string
  accent2?: string
  accent3?: string
}

function extractTagColor(xml: string, tagName: string): string | undefined {
  const re = new RegExp(`<a:${tagName}\\b[^>]*>([\\s\\S]*?)</a:${tagName}>`, 'i')
  const m = xml.match(re)
  if (m == null) return undefined
  const body = m[1]
  const srgb = body.match(/<a:srgbClr\b[^>]*\bval="([0-9a-fA-F]{6})"/)
  if (srgb != null) return '#' + srgb[1].toLowerCase()
  const sys = body.match(/<a:sysClr\b[^>]*\blastClr="([0-9a-fA-F]{6})"/)
  if (sys != null) return '#' + sys[1].toLowerCase()
  return undefined
}

function parseThemeColorScheme(xml: string): ThemeSchemeColors {
  return {
    dk1: extractTagColor(xml, 'dk1'),
    lt1: extractTagColor(xml, 'lt1'),
    dk2: extractTagColor(xml, 'dk2'),
    lt2: extractTagColor(xml, 'lt2'),
    accent1: extractTagColor(xml, 'accent1'),
    accent2: extractTagColor(xml, 'accent2'),
    accent3: extractTagColor(xml, 'accent3'),
  }
}

function resolveSchemeColor(val: string, scheme: ThemeSchemeColors): string | undefined {
  const key = val.trim().toLowerCase()
  if (key === 'bg1' || key === 'lt1') return scheme.lt1 ?? '#ffffff'
  if (key === 'tx1' || key === 'dk1') return scheme.dk1 ?? '#000000'
  if (key === 'bg2' || key === 'lt2') return scheme.lt2 ?? '#f1f5f9'
  if (key === 'tx2' || key === 'dk2') return scheme.dk2 ?? '#1e293b'
  if (key === 'accent1') return scheme.accent1
  if (key === 'accent2') return scheme.accent2
  if (key === 'accent3') return scheme.accent3
  return undefined
}

function extractBgColorFromSlideXml(xml: string, scheme: ThemeSchemeColors): string | undefined {
  const bgMatch = xml.match(/<p:bg\b[^>]*>([\s\S]*?)<\/p:bg>/i)
  if (bgMatch != null) {
    const bgBody = bgMatch[1]
    const srgb = bgBody.match(/<a:srgbClr\b[^>]*\bval="([0-9a-fA-F]{6})"/)
    if (srgb != null) return '#' + srgb[1].toLowerCase()
    const schemeClr = bgBody.match(/<a:schemeClr\b[^>]*\bval="([^"]+)"/)
    if (schemeClr != null) return resolveSchemeColor(schemeClr[1], scheme)
  }
  return undefined
}

function parseRelsMap(relsXml: string | undefined, baseZipDir: string): Map<string, { type: string; target: string }> {
  const map = new Map<string, { type: string; target: string }>()
  if (relsXml == null) return map
  const relRe = /<Relationship\b([^>]+)\/?>/gi
  for (const m of relsXml.matchAll(relRe)) {
    const attrs = m[1]
    const idM = attrs.match(/\bId="([^"]+)"/)
    const typeM = attrs.match(/\bType="([^"]+)"/)
    const targetM = attrs.match(/\bTarget="([^"]+)"/)
    const targetModeM = attrs.match(/\bTargetMode="([^"]+)"/)
    if (idM == null || targetM == null) continue
    if (targetModeM?.[1]?.toLowerCase() === 'external') continue
    const rawTarget = targetM[1].replace(/\\/g, '/')
    const resolved = rawTarget.startsWith('/')
      ? rawTarget.replace(/^\/+/, '')
      : posix.normalize(posix.join(baseZipDir, rawTarget))
    map.set(idM[1], { type: typeM?.[1] ?? '', target: resolved })
  }
  return map
}

function extractSlideOrderFromZip(files: Map<string, Buffer>): string[] {
  const presBuf = files.get('ppt/presentation.xml')
  const presRelsBuf = files.get('ppt/_rels/presentation.xml.rels')
  if (presBuf != null && presRelsBuf != null) {
    const rels = parseRelsMap(presRelsBuf.toString('utf8'), 'ppt')
    const presXml = presBuf.toString('utf8')
    const ordered: string[] = []
    for (const m of presXml.matchAll(/<p:sldId\b[^>]*\br:id="([^"]+)"/g)) {
      const hit = rels.get(m[1])
      if (hit != null && files.has(hit.target)) ordered.push(hit.target)
    }
    if (ordered.length > 0) return ordered
  }
  return [...files.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0)
      const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0)
      return na - nb
    })
}

function relsPathForXml(xmlPath: string): string {
  const dir = posix.dirname(xmlPath)
  const file = posix.basename(xmlPath)
  return posix.join(dir, '_rels', file + '.rels')
}

interface LogoCandidate {
  zipPath: string
  ext: '.png' | '.jpg' | '.jpeg' | '.svg'
  bytes: Buffer
  score: number
  isBackground: boolean
}

function collectImageEmbedsInXml(xml: string, rels: Map<string, { type: string; target: string }>): Array<{ target: string; isBg: boolean; areaRatio: number }> {
  const out: Array<{ target: string; isBg: boolean; areaRatio: number }> = []
  const bgBlock = xml.match(/<p:bg\b[^>]*>[\s\S]*?<\/p:bg>/i)?.[0] ?? ''
  if (bgBlock !== '') {
    for (const m of bgBlock.matchAll(/\br:embed="([^"]+)"/g)) {
      const rel = rels.get(m[1])
      if (rel != null) out.push({ target: rel.target, isBg: true, areaRatio: 1 })
    }
  }
  const SLIDE_AREA = 12192000 * 6858000
  for (const picM of xml.matchAll(/<p:pic\b[\s\S]*?<\/p:pic>/gi)) {
    const picXml = picM[0]
    const embedM = picXml.match(/\br:embed="([^"]+)"/)
    if (embedM == null) continue
    const rel = rels.get(embedM[1])
    if (rel == null) continue
    const extM = picXml.match(/<a:ext\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/)
    let areaRatio = 0.08
    if (extM != null) {
      const cx = Number(extM[1])
      const cy = Number(extM[2])
      if (Number.isFinite(cx) && Number.isFinite(cy) && cx > 0 && cy > 0) {
        areaRatio = (cx * cy) / SLIDE_AREA
      }
    }
    out.push({ target: rel.target, isBg: areaRatio >= 0.65, areaRatio })
  }
  return out
}

/**
 * 纯 TS 从自有 `.pptx` 母版提取配色方案、封面明暗风格与 Logo 图片，并保存至私有自定义主题库。
 */
export function importPptThemeFromPptx(
  buf: Buffer,
  opts: { dataRoot: string; name: string },
): ImportPptThemeResult {
  const warnings: string[] = []
  let files: Map<string, Buffer>
  try {
    files = parseZip(buf)
  } catch (e) {
    return { ok: false, error: '无法解析 .pptx 压缩包：' + (e instanceof Error ? e.message : String(e)) }
  }
  const hasPptStructure = files.has('ppt/presentation.xml')
    || [...files.keys()].some((k) => /^ppt\/(theme\/theme|slides\/slide)\d+\.xml$/i.test(k))
  if (!hasPptStructure) {
    return { ok: false, error: '文件不是有效的 PowerPoint（.pptx）演示文稿' }
  }

  // 1) 提取 theme1.xml 配色方案
  const themeKey = files.has('ppt/theme/theme1.xml')
    ? 'ppt/theme/theme1.xml'
    : ([...files.keys()].find((k) => /^ppt\/theme\/theme\d+\.xml$/i.test(k)) ?? '')
  const scheme: ThemeSchemeColors = themeKey !== ''
    ? parseThemeColorScheme(files.get(themeKey)!.toString('utf8'))
    : {}
  if (themeKey === '') {
    warnings.push('未检测到 ppt/theme/theme1.xml，已使用默认参考配色')
  }

  // 2) 解析首页与母版背景色，判定 coverStyle（light / dark）
  const slidePaths = extractSlideOrderFromZip(files)
  const firstSlidePath = slidePaths[0]
  const lastSlidePath = slidePaths.length > 1 ? slidePaths[slidePaths.length - 1] : undefined
  const masterPath = files.has('ppt/slideMasters/slideMaster1.xml')
    ? 'ppt/slideMasters/slideMaster1.xml'
    : ([...files.keys()].find((k) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/i.test(k)) ?? '')

  let coverBgDetected: string | undefined
  if (firstSlidePath != null) {
    const s1Xml = files.get(firstSlidePath)!.toString('utf8')
    coverBgDetected = extractBgColorFromSlideXml(s1Xml, scheme)
    if (coverBgDetected == null) {
      const s1Rels = parseRelsMap(files.get(relsPathForXml(firstSlidePath))?.toString('utf8'), posix.dirname(firstSlidePath))
      for (const rel of s1Rels.values()) {
        if (rel.type.endsWith('/slideLayout') && files.has(rel.target)) {
          coverBgDetected = extractBgColorFromSlideXml(files.get(rel.target)!.toString('utf8'), scheme)
          if (coverBgDetected != null) break
        }
      }
    }
  }
  if (coverBgDetected == null && masterPath !== '' && files.has(masterPath)) {
    coverBgDetected = extractBgColorFromSlideXml(files.get(masterPath)!.toString('utf8'), scheme)
  }

  const coverStyle: PptCoverStyle = coverBgDetected == null || relativeLuminance(coverBgDetected) >= 0.62
    ? 'light'
    : 'dark'

  // 推导主色与强调色（避开纯白/纯黑作为主品牌色）
  const isUsableBrandColor = (hex: string | undefined): hex is string => {
    if (hex == null) return false
    const lum = relativeLuminance(hex)
    return lum >= 0.06 && lum <= 0.86
  }
  const vividAccent = [scheme.accent1, scheme.accent2, scheme.dk2, scheme.accent3]
    .find((c) => isUsableBrandColor(c) && colorSaturation(c) >= 0.2)
    ?? [scheme.accent1, scheme.dk2, scheme.accent2].find(isUsableBrandColor)
    ?? '#c81e2b'

  let primary = vividAccent
  let accent = vividAccent
  if (coverStyle === 'dark' && coverBgDetected != null && isUsableBrandColor(coverBgDetected)) {
    primary = coverBgDetected
    accent = isUsableBrandColor(scheme.accent1) ? scheme.accent1 : vividAccent
  } else if (coverStyle === 'light') {
    primary = isUsableBrandColor(scheme.accent1) ? scheme.accent1 : vividAccent
    accent = isUsableBrandColor(scheme.accent1) ? scheme.accent1 : vividAccent
  }

  // 3) 扫描首页 / 母版 / 末页引用图片，智能挑选机构 Logo
  const byTarget = new Map<string, LogoCandidate>()
  const firstRefs = new Set<string>()
  const lastRefs = new Set<string>()
  const masterRefs = new Set<string>()

  const registerXmlImages = (xmlPath: string | undefined, bucket: Set<string>, baseWeight: number): void => {
    if (xmlPath == null || !files.has(xmlPath)) return
    const xml = files.get(xmlPath)!.toString('utf8')
    const rels = parseRelsMap(files.get(relsPathForXml(xmlPath))?.toString('utf8'), posix.dirname(xmlPath))
    for (const ref of collectImageEmbedsInXml(xml, rels)) {
      const target = ref.target
      if (!target.startsWith('ppt/media/')) continue
      const mediaBuf = files.get(target)
      if (mediaBuf == null || mediaBuf.length === 0 || mediaBuf.length > PPT_THEME_LOGO_MAX_BYTES) continue
      const ext = extname(target).toLowerCase()
      if (ext !== '.png' && ext !== '.jpg' && ext !== '.jpeg' && ext !== '.svg') continue
      bucket.add(target)
      const prev = byTarget.get(target)
      const isBg = ref.isBg || (prev?.isBackground ?? false)
      const extBonus = ext === '.svg' || ext === '.png' ? 8 : 0
      const compactBonus = ref.areaRatio > 0 && ref.areaRatio <= 0.25 ? 10 : 0
      const nextScore = (prev?.score ?? 0) + baseWeight + (prev == null ? extBonus + compactBonus : 0)
      byTarget.set(target, {
        zipPath: target,
        ext,
        bytes: mediaBuf,
        score: nextScore,
        isBackground: isBg,
      })
    }
  }

  registerXmlImages(firstSlidePath, firstRefs, 20)
  registerXmlImages(lastSlidePath, lastRefs, 15)
  registerXmlImages(masterPath, masterRefs, 25)

  // 也扫描首页引用的 slideLayout（常见母版 Logo 放在封面版式里）
  if (firstSlidePath != null) {
    const s1Rels = parseRelsMap(files.get(relsPathForXml(firstSlidePath))?.toString('utf8'), posix.dirname(firstSlidePath))
    for (const rel of s1Rels.values()) {
      if (rel.type.endsWith('/slideLayout') && files.has(rel.target)) {
        registerXmlImages(rel.target, masterRefs, 22)
      }
    }
  }

  // 封面/母版与末页共用的非背景图权重最高
  let pickedLogo: LogoCandidate | null = null
  for (const cand of byTarget.values()) {
    if (cand.isBackground) continue
    let totalScore = cand.score
    if ((firstRefs.has(cand.zipPath) || masterRefs.has(cand.zipPath)) && lastRefs.has(cand.zipPath)) {
      totalScore += 50
    }
    if (pickedLogo == null || totalScore > pickedLogo.score) {
      pickedLogo = { ...cand, score: totalScore }
    }
  }

  const themeName = opts.name.trim() !== '' ? opts.name.trim().slice(0, 40) : '导入的母版主题'
  const id = newCustomThemeId()
  const root = resolve(pptThemesRoot(opts.dataRoot))
  mkdirSync(root, { recursive: true })
  const dir = resolve(root, id)
  mkdirSync(dir, { recursive: true })

  let logoRel: string | undefined
  if (pickedLogo != null) {
    const fileName = 'logo' + pickedLogo.ext
    writeFileSyncRetry(join(dir, fileName), pickedLogo.bytes)
    logoRel = fileName
  } else {
    warnings.push('未在封面或母版中检测到可用 Logo 图片，后续可在主题编辑中手动上传')
  }

  const spec = buildCustomPptThemeSpec({
    id,
    name: themeName,
    desc: coverStyle === 'light'
      ? '从 .pptx 母版提取（白底浅色封面）'
      : '从 .pptx 母版提取（深色封面）',
    primary,
    accent,
    coverStyle,
    coverBgOverride: coverBgDetected,
    logoRel,
    logoPlacement: 'cover-ending',
  })

  writeFileSyncRetry(
    join(dir, 'theme.json'),
    JSON.stringify({ ...spec, updatedAt: new Date().toISOString() }, null, 2) + '\n',
    'utf8',
  )

  return {
    ok: true,
    theme: spec,
    extractedLogo: logoRel != null,
    warnings,
  }
}
