/**
 * 工作台助手技能查阅与 SVG 矢量图编辑工具：本地技能包渐进式读取（solution_read_skill）与项目 SVG 安全读写（solution_edit_svg）。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { outputAbs } from '../artifact.js'
import { writeFileAtomic } from '../fsretry.js'
import { headingNumbersOf } from '../outline.js'
import { SKILLS_ROOT } from '../scope.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import type { Unit } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { archiveVersion, ensureFirstVersion, listVersions } from '../versions.js'
import { agentCwdOf, assertNotScopedSubagent, formatUnitCandidateLine, hasPathTraversalToken, type HostToolsDeps, isStrictlyWithinDir, projectCandidateSchema, resolveNodeOrModuleInBoard, resolveRegisteredProject, textBlock, uiActionSchema, unitCandidateSchema } from './shared.js'
import { buildConfirmTargetKey, checkImRequiredConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter } from './confirm-guard.js'

interface InstalledSkillEntry {
  name: string
  description: string
  source: 'workbench' | 'dsh'
  dir: string
  mdPath: string
}

function parseSkillSummaryFromMd(mdText: string): string {
  const clean = mdText.replace(/^\uFEFF/, '')
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(clean)
  if (fm != null) {
    const descLine = /^description\s*:\s*(.+)$/m.exec(fm[1])
    if (descLine != null) {
      return descLine[1].trim().replace(/^['"]|['"]$/g, '').slice(0, 260)
    }
  }
  for (const rawLine of clean.split(/\r?\n/)) {
    const t = rawLine.trim()
    if (t === '' || t === '---') continue
    if (t.startsWith('#')) return t.replace(/^#+\s*/, '').trim().slice(0, 200)
    return t.slice(0, 200)
  }
  return ''
}

function collectInstalledSkills(dataRoot: string | undefined): InstalledSkillEntry[] {
  const out: InstalledSkillEntry[] = []
  const seen = new Set<string>()
  const scanRoot = (rootDir: string, source: 'workbench' | 'dsh'): void => {
    const r = rootDir.trim()
    if (r === '' || !existsSync(r)) return
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = readdirSync(r, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const name = String(e.name ?? '').trim()
      if (name === '' || name.startsWith('.') || seen.has(name.toLowerCase())) continue
      const dir = join(r, name)
      const mdPath = join(dir, 'SKILL.md')
      if (!existsSync(mdPath)) continue
      seen.add(name.toLowerCase())
      let description = ''
      try {
        const head = readFileSync(mdPath, 'utf8').slice(0, 4096)
        description = parseSkillSummaryFromMd(head)
      } catch { /* ignore */ }
      out.push({ name, description, source, dir, mdPath })
    }
  }
  if (dataRoot != null && dataRoot.trim() !== '') {
    scanRoot(join(dataRoot.trim(), 'skills'), 'workbench')
  }
  scanRoot(SKILLS_ROOT, 'dsh')
  out.sort((a, b) => a.name.localeCompare(b.name))
  return out
}

function listSkillBundleFiles(skillDir: string, limit = 60): string[] {
  const out: string[] = []
  const skip = new Set(['node_modules', '.git', '__pycache__', '.DS_Store'])
  const walk = (cur: string): void => {
    if (out.length >= limit) return
    let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>
    try {
      entries = readdirSync(cur, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (out.length >= limit) return
      const n = String(e.name ?? '')
      if (n === '' || n.startsWith('.') || skip.has(n)) continue
      const abs = join(cur, n)
      if (e.isDirectory()) {
        walk(abs)
      } else if (e.isFile()) {
        const rel = relative(skillDir, abs).replace(/\\/g, '/')
        if (rel !== 'SKILL.md') out.push(rel)
      }
    }
  }
  walk(skillDir)
  return out
}

export function buildReadSkillTool(deps: HostToolsDeps): ToolDefinition {
  const skillItemSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string', required: true },
      description: { type: 'string', required: true },
      source: { type: 'string', required: true },
      resourceCount: { type: 'integer', required: true },
    },
  } as const

  return defineTool({
    name: 'solution_read_skill',
    description: '列出或读取工作台已安装的技能规范（兼容工作台私有 skills 与 ~/.dsh/skills 宿主技能）。在绘制/修改 SVG 矢量图、编写专业章节或执行特定规范任务前，应先调用本工具查阅对应技能的 SKILL.md 及附带参考/模板文件，严格按技能规范执行。省略 name 时列出全部可用技能；传入 name 读取该技能完整 SKILL.md 与附带文件清单；同时传入 name 与 file 读取技能目录内的具体参考/模板文件。',
    parameters: {
      name: { type: 'string', description: '可选：技能名称（省略时列出全部可用技能）' },
      query: { type: 'string', description: '可选：列出技能时的关键词过滤（如 "svg" / "拓扑" / "架构"）' },
      file: { type: 'string', description: '可选：技能目录内的附带文件相对路径（如 "references/style.md"），仅在传入 name 时有效' },
      offset: { type: 'integer', description: '可选：读取长文件时的字符偏移，默认 0' },
      maxChars: { type: 'integer', description: '可选：单次最大返回字符数，默认 24000，上限 60000' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          error: { type: 'string' },
          mode: { type: 'string' },
          skills: { type: 'array', items: skillItemSchema },
          name: { type: 'string' },
          source: { type: 'string' },
          file: { type: 'string' },
          content: { type: 'string' },
          totalChars: { type: 'integer' },
          offset: { type: 'integer' },
          truncated: { type: 'boolean' },
          nextOffset: { type: 'integer' },
          resources: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        if (!value.ok) return textBlock(`读取技能失败：${value.error ?? '未知错误'}`)
        if (value.mode === 'list') {
          const list = value.skills ?? []
          if (list.length === 0) return textBlock('当前未找到匹配的已安装技能。')
          const lines = [`# 可用技能列表（共 ${list.length} 个）`]
          for (const s of list) {
            lines.push(`- **${s.name}**（${s.source === 'workbench' ? '工作台技能' : 'DSH 技能'}${s.resourceCount > 0 ? ` · 含 ${s.resourceCount} 个附带文件` : ''}）：${s.description || '无简介'}`)
          }
          lines.push('', '提示：传入 `name` 调用 `solution_read_skill` 读取完整 SKILL.md 规范。')
          return textBlock(lines.join('\n'))
        }
        const lines = [
          `# 技能规范：${value.name ?? ''} / ${value.file ?? 'SKILL.md'}`,
          `（总字符 ${value.totalChars ?? 0}，偏移 ${value.offset ?? 0}${value.truncated ? `，已截断，可传 offset=${value.nextOffset ?? 0} 续读` : ''}）`,
          '',
          value.content ?? '',
        ]
        if (value.resources != null && value.resources.length > 0) {
          lines.push('', `## 附带参考/模板文件（共 ${value.resources.length} 个，可传 file 参数读取）`)
          for (const r of value.resources) lines.push(`- ${r}`)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_read_skill', exec)
      const allSkills = collectInstalledSkills(deps.dataRoot)
      const nameQ = String(args.name ?? '').trim()
      const query = String(args.query ?? '').trim().toLowerCase()
      const fileQ = String(args.file ?? '').trim()
      const offset = Math.max(0, Math.floor(Number(args.offset ?? 0) || 0))
      const maxChars = Math.min(60000, Math.max(500, Math.floor(Number(args.maxChars ?? 24000) || 24000)))

      if (nameQ === '') {
        const filtered = query === ''
          ? allSkills
          : allSkills.filter((s) => s.name.toLowerCase().includes(query) || s.description.toLowerCase().includes(query))
        return {
          ok: true,
          mode: 'list',
          skills: filtered.map((s) => ({
            name: s.name,
            description: s.description,
            source: s.source,
            resourceCount: listSkillBundleFiles(s.dir, 60).length,
          })),
        }
      }

      const lower = nameQ.toLowerCase()
      const hit = allSkills.find((s) => s.name.toLowerCase() === lower)
        ?? allSkills.find((s) => s.name.toLowerCase().includes(lower))
      if (hit == null) {
        return {
          ok: false,
          error: `未找到技能「${nameQ}」。当前可用技能：${allSkills.map((s) => s.name).join('、') || '（无）'}`,
        }
      }

      let targetAbs = hit.mdPath
      let targetRel = 'SKILL.md'
      if (fileQ !== '') {
        if (fileQ.startsWith('\\\\') || fileQ.startsWith('//') || hasPathTraversalToken(fileQ) || isAbsolute(fileQ) || /^[A-Za-z]:[\\/]/.test(fileQ)) {
          return { ok: false, error: 'file 参数必须为技能目录内的相对路径，禁止路径穿越' }
        }
        const normRel = fileQ.replace(/\\/g, '/').replace(/^\.\//, '')
        const resolved = resolvePath(join(hit.dir, normRel))
        if (!isStrictlyWithinDir(hit.dir, resolved) || !existsSync(resolved)) {
          return { ok: false, error: `技能「${hit.name}」内不存在文件：${normRel}` }
        }
        targetAbs = resolved
        targetRel = normRel
      }

      try {
        const st = statSync(targetAbs)
        if (!st.isFile()) return { ok: false, error: `目标不是文件：${targetRel}` }
        if (st.size > 512 * 1024) return { ok: false, error: `文件过大（${Math.round(st.size / 1024)} KB），超出单次读取上限 512 KB` }
        const raw = readFileSync(targetAbs, 'utf8')
        const slice = raw.slice(offset, offset + maxChars)
        const truncated = offset + slice.length < raw.length
        const resources = fileQ === '' ? listSkillBundleFiles(hit.dir, 60) : undefined
        return {
          ok: true,
          mode: 'read',
          name: hit.name,
          source: hit.source,
          file: targetRel,
          content: slice,
          totalChars: raw.length,
          offset,
          truncated,
          ...(truncated ? { nextOffset: offset + slice.length } : {}),
          ...(resources != null ? { resources } : {}),
        }
      } catch (e) {
        return { ok: false, error: `读取技能文件失败：${e instanceof Error ? e.message : String(e)}` }
      }
    },
  })
}

function inspectSvgMeta(xml: string): { viewBox: string; width: string; height: string; textCount: number; elemCount: number } {
  const openTag = /<svg\b([^>]*)>/i.exec(xml)?.[1] ?? ''
  const attr = (k: string): string => {
    const m = new RegExp(`\\b${k}\\s*=\\s*["']([^"']+)["']`, 'i').exec(openTag)
    return m?.[1]?.trim() ?? ''
  }
  const textCount = (xml.match(/<text\b/gi) ?? []).length
  const elemCount = (xml.match(/<(?:rect|circle|ellipse|line|polyline|polygon|path|text|g|image)\b/gi) ?? []).length
  return {
    viewBox: attr('viewBox'),
    width: attr('width'),
    height: attr('height'),
    textCount,
    elemCount,
  }
}

const WIN_ONLY_CJK_FONTS = new Set([
  'simsun',
  'nsimsun',
  'simhei',
  'kaiti',
  'fangsong',
  'microsoft yahei',
  'microsoft yahei ui',
  'yahei',
  '微软雅黑',
  '宋体',
  '新宋体',
  '黑体',
  '楷体',
  '仿宋',
])

const MAC_ONLY_CJK_FONTS = new Set([
  'pingfang sc',
  'hiragino sans gb',
  'stheiti',
  'stsong',
  'stkaiti',
  'stfangsong',
])

const HARMONY_ONLY_CJK_FONTS = new Set([
  'harmonyos sans sc',
])

function singlePlatformFontGroupOf(fontLower: string): 'win' | 'mac' | 'harmony' | null {
  if (WIN_ONLY_CJK_FONTS.has(fontLower)) return 'win'
  if (MAC_ONLY_CJK_FONTS.has(fontLower)) return 'mac'
  if (HARMONY_ONLY_CJK_FONTS.has(fontLower)) return 'harmony'
  return null
}

const GENERIC_OR_CROSS_PLATFORM_FONT_TOKENS = new Set([
  'sans-serif',
  'serif',
  'monospace',
  'system-ui',
  'ui-sans-serif',
  'ui-serif',
  'noto sans cjk sc',
  'noto serif cjk sc',
  'noto sans sc',
  'noto serif sc',
  'source han sans sc',
  'source han serif sc',
  'source han sans cn',
  '思源黑体',
  '思源宋体',
  'wenquanyi micro hei',
])

function parseSvgNumericAttr(tagAttrs: string, name: string): number | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tagAttrs)
  if (m == null) return null
  const raw = m[1].trim()
  if (raw === '' || raw.endsWith('%')) return null
  const cleaned = raw.replace(/px$/i, '').trim()
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

/**
 * 对 SVG 源码执行非阻断轻量排版体检（绝不阻断保存，最多返回 3 条提示）：
 *  1. 缺失或非法 4 元数值 `viewBox`；
 *  2. `<rect>` / `<text>` 数值坐标明显超出 `viewBox` 边界（容差 4px）；
 *  3. `font-family` 仅声明单一平台专有中文字体且无跨端回退栈。
 */
export function collectSvgLayoutWarnings(xml: string, meta: { viewBox: string }): string[] {
  const warnings: string[] = []
  const vbRaw = String(meta.viewBox ?? '').trim()
  const vbParts = vbRaw !== '' ? vbRaw.split(/[\s,]+/).filter((s) => s !== '').map(Number) : []
  const validViewBox = vbParts.length === 4
    && vbParts.every((n) => Number.isFinite(n))
    && vbParts[2] > 0
    && vbParts[3] > 0

  if (!validViewBox) {
    warnings.push('未声明合法 4 元数值 viewBox，建议在 <svg> 根标签补充 viewBox="0 0 W H" 以保证 Word 合稿与 PPT 缩放一致')
  } else {
    const [minX, minY, vbW, vbH] = vbParts
    const maxX = minX + vbW
    const maxY = minY + vbH
    const tol = 4
    const bodyXml = xml.replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/gi, '')
    let oobCount = 0
    const samples: string[] = []

    const rectRe = /<rect\b([^>]*)>/gi
    let rm: RegExpExecArray | null
    while ((rm = rectRe.exec(bodyXml)) != null) {
      const attrs = rm[1]
      if (/\btransform\s*=/i.test(attrs)) continue
      const x = parseSvgNumericAttr(attrs, 'x')
      const y = parseSvgNumericAttr(attrs, 'y')
      const w = parseSvgNumericAttr(attrs, 'width')
      const h = parseSvgNumericAttr(attrs, 'height')
      const xOut = x != null && (x < minX - tol || x > maxX + tol)
      const yOut = y != null && (y < minY - tol || y > maxY + tol)
      const xwOut = x != null && w != null && w > 0 && (x + w > maxX + tol)
      const yhOut = y != null && h != null && h > 0 && (y + h > maxY + tol)
      if (xOut || yOut || xwOut || yhOut) {
        oobCount += 1
        if (samples.length < 3) {
          samples.push(`<rect x=${x ?? 0},y=${y ?? 0}${w != null ? `,w=${w}` : ''}${h != null ? `,h=${h}` : ''}>`)
        }
      }
    }

    const textRe = /<text\b([^>]*)>/gi
    let tm: RegExpExecArray | null
    while ((tm = textRe.exec(bodyXml)) != null) {
      const attrs = tm[1]
      if (/\btransform\s*=/i.test(attrs)) continue
      const x = parseSvgNumericAttr(attrs, 'x')
      const y = parseSvgNumericAttr(attrs, 'y')
      const xOut = x != null && (x < minX - tol || x > maxX + tol)
      const yOut = y != null && (y < minY - tol || y > maxY + tol)
      if (xOut || yOut) {
        oobCount += 1
        if (samples.length < 3) {
          samples.push(`<text x=${x ?? 0},y=${y ?? 0}>`)
        }
      }
    }

    if (oobCount > 0) {
      warnings.push(`检测到 ${oobCount} 个 <rect>/<text> 元素坐标超出 viewBox（${vbRaw}）边界（如 ${samples.join('、')}），建议核对坐标避免导出裁切`)
    }
  }

  const singlePlatformFonts: string[] = []
  const seenFontLower = new Set<string>()
  const inspectFontStack = (rawStack: string): void => {
    const tokens = rawStack
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, '').trim())
      .filter((s) => s !== '')
    if (tokens.length === 0) return
    const hasFallback = tokens.length > 1 && tokens.some((t) => GENERIC_OR_CROSS_PLATFORM_FONT_TOKENS.has(t.toLowerCase()))
    if (hasFallback) return
    const groups = tokens.map((t) => singlePlatformFontGroupOf(t.toLowerCase()))
    const firstGroup = groups[0]
    if (firstGroup != null && groups.every((g) => g === firstGroup)) {
      const first = tokens[0]
      const low = first.toLowerCase()
      if (!seenFontLower.has(low)) {
        seenFontLower.add(low)
        singlePlatformFonts.push(first)
      }
    }
  }

  const attrFontRe = /\bfont-family\s*=\s*["']([^"']+)["']/gi
  let fm: RegExpExecArray | null
  while ((fm = attrFontRe.exec(xml)) != null) inspectFontStack(fm[1])
  const cssFontRe = /\bfont-family\s*:\s*([^;"'{}]+)/gi
  let cm: RegExpExecArray | null
  while ((cm = cssFontRe.exec(xml)) != null) inspectFontStack(cm[1])

  if (singlePlatformFonts.length > 0) {
    warnings.push(`font-family 仅声明了单一平台中文字体（${singlePlatformFonts.slice(0, 2).join('、')}），建议补充跨平台中文字体回退栈（如 PingFang SC, Hiragino Sans GB, Noto Sans CJK SC, sans-serif）以兼顾桌面端、鸿蒙移动端与无头光栅化导出`)
  }

  return warnings.slice(0, 3)
}

function validateSvgContent(xml: string): string | null {
  const trimmed = xml.trim()
  if (trimmed === '') return 'SVG 内容不能为空'
  if (!/<svg(?:\s|>)/i.test(trimmed) || !/<\/svg\s*>/i.test(trimmed)) {
    return 'SVG 内容必须包含完整的 <svg ...> 与 </svg> 根标签'
  }
  if (/<script\b/i.test(trimmed) || /javascript\s*:/i.test(trimmed)) {
    return '出于安全策略，SVG 内容禁止包含 <script> 标签或 javascript: 链接'
  }
  if (/\bon[a-z]{2,}\s*=/i.test(trimmed)) {
    return '出于安全策略，SVG 内容禁止包含内联事件处理器属性（如 onload / onclick）'
  }
  if (/<foreignObject\b/i.test(trimmed)) {
    return '出于安全策略，SVG 内容禁止包含 <foreignObject> 标签'
  }
  if (Buffer.byteLength(trimmed, 'utf8') > 4 * 1024 * 1024) {
    return 'SVG 文件体积超过 4 MB 上限'
  }
  return null
}

function extractSvgRefsFromMarkdown(md: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const re = /!\[[^\]]*\]\(\s*([^)\s]+\.svg)(?:\s+"[^"]*")?\s*\)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(md)) != null) {
    const rel = String(m[1] ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '')
    if (rel === '' || /^https?:/i.test(rel) || seen.has(rel.toLowerCase())) continue
    seen.add(rel.toLowerCase())
    out.push(rel)
  }
  return out
}

export function buildEditSvgTool(deps: HostToolsDeps): ToolDefinition {
  const svgPatchEditSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      oldText: { type: 'string', required: true, description: '待替换的原始 SVG 片段（须精确匹配）' },
      newText: { type: 'string', required: true, description: '替换后的新 SVG 片段' },
      replaceAll: { type: 'boolean', description: '可选：默认 false（要求唯一命中）；为 true 时替换全部命中' },
    },
  } as const

  return defineTool({
    name: 'solution_edit_svg',
    description: '安全读取、局部 patch 修改或整图创建/替换方案项目中的 .svg 矢量图（支持独立图节点与章节正文内嵌的 _源/图/*.svg、_源/媒体/*.svg）。技能查阅指引：从零原创设计架构图、网络拓扑图、泳道业务流程图前，应先调用 solution_read_skill 查阅对应绘图技能规范；基于已有位图附件做 1:1 版式矢量化复刻并微调文字，或对既有 .svg 做局部文字 patch 时，直接按原图尺寸/配色还原或直接 patch 即可，无需预先读取完整绘图技能长文。若需新建 .svg 并替换章节正文或 PPT 中的旧位图引用，可在同一轮连续调用 solution_edit_svg 与 solution_edit_unit（及 edit_ppt），系统支持在单张聚合审批清单中按序一键确认落盘。mode="read" 读取完整 SVG 源码；mode="patch" 对已有 SVG 做精准局部替换；mode="replace" 整图新建或覆盖 SVG。在 IM 对话中，patch/replace 强制跨轮 confirmToken 二次确认：首次调用省略 confirmed 仅校验并返回预览、confirmToken 与前端确认按钮，等待用户同意后再落盘。若关联项目板节点，落盘自动备份基线版本、归档新版本、取消已确认并触发工作台实时刷新与云同步。',
    parameters: {
      project: { type: 'string', description: '可选：目标方案项目名称或路径标识（省略时按当前会话目录自动匹配）' },
      unit: { type: 'string', description: '可选（与 file 二选一或合用）：目标图节点或引用该 SVG 的章节节点 unitId / 章节号 / 标题' },
      file: { type: 'string', description: '可选（与 unit 二选一或合用）：项目内 _源/... 或 素材库/... 相对路径（仅限 .svg，如 "_源/图/网络拓扑图.svg"）' },
      mode: { type: 'string', required: true, enum: ['read', 'patch', 'replace'], description: '必填：read=读取 SVG 源码；patch=局部精准替换；replace=整图新建或覆盖' },
      edits: { type: 'array', items: svgPatchEditSchema, description: 'mode="patch" 时必填：局部替换数组（1–100 条）' },
      content: { type: 'string', description: 'mode="replace" 时必填：完整合法的 <svg ...>...</svg> 源码' },
      offset: { type: 'integer', description: 'mode="read" 时可选：字符偏移，默认 0' },
      maxChars: { type: 'integer', description: 'mode="read" 时可选：单次最大返回字符数，默认 24000，上限 60000' },
      dryRun: { type: 'boolean', description: '可选：默认 false；为 true 时仅校验并返回变更摘要，绝不落盘' },
      note: { type: 'string', description: '可选：版本历史备注，默认 "AI 修订 SVG"' },
      confirmed: { type: 'boolean', description: '确认标志：IM 对话中须在用户下一轮明确同意后传 true' },
      confirmToken: { type: 'string', description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          project: { type: 'string' },
          unitId: { type: 'string' },
          title: { type: 'string' },
          fileRel: { type: 'string' },
          mode: { type: 'string' },
          created: { type: 'boolean' },
          dryRun: { type: 'boolean' },
          content: { type: 'string' },
          totalChars: { type: 'integer' },
          offset: { type: 'integer' },
          truncated: { type: 'boolean' },
          nextOffset: { type: 'integer' },
          viewBox: { type: 'string' },
          sizeBefore: { type: 'integer' },
          sizeAfter: { type: 'integer' },
          appliedEdits: { type: 'integer' },
          textCount: { type: 'integer' },
          elemCount: { type: 'integer' },
          version: { type: 'integer' },
          previousVersion: { type: 'integer' },
          warnings: { type: 'array', items: { type: 'string' } },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`SVG 操作失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(formatUnitCandidateLine(u))
          }
          return textBlock(lines.join('\n'))
        }
        if (value.mode === 'read') {
          const lines = [
            `# SVG 源码：${value.fileRel ?? ''}${value.unitId ? `（节点 ${value.unitId}${value.title ? ` · ${value.title}` : ''}）` : ''}`,
            `- viewBox：${value.viewBox || '未声明'} ｜ 文本节点：${value.textCount ?? 0} ｜ 图形元素：${value.elemCount ?? 0} ｜ 总字符：${value.totalChars ?? 0}${value.truncated ? `（已截断，可传 offset=${value.nextOffset ?? 0} 续读）` : ''}`,
            '',
            '```xml',
            value.content ?? '',
            '```',
          ]
          return textBlock(lines.join('\n'))
        }
        const tag = value.needsConfirmation === true
          ? '（待用户确认，未落盘）'
          : (value.dryRun === true ? '（预演 dryRun，未落盘）' : '（已落盘）')
        const lines = [
          value.needsConfirmation === true ? `【待用户确认】${value.preview ?? ''}` : `# SVG ${value.created ? '创建' : '修订'}完成${tag}`,
          `- 文件：${value.fileRel ?? ''}${value.unitId ? `（节点 ${value.unitId}${value.title ? ` · ${value.title}` : ''}）` : ''}`,
          `- 画布 viewBox：${value.viewBox || '未声明'} ｜ 文本节点：${value.textCount ?? 0} ｜ 图形元素：${value.elemCount ?? 0} ｜ 体积：${value.sizeBefore ?? 0} → ${value.sizeAfter ?? 0} 字节`,
        ]
        if (value.appliedEdits != null && value.appliedEdits > 0) {
          lines.push(`- 局部替换：命中并应用 ${value.appliedEdits} 处`)
        }
        if (value.version != null && value.version > 0) {
          lines.push(`- 版本归档：v${value.previousVersion ?? 0} → v${value.version}`)
        }
        if (Array.isArray(value.warnings) && value.warnings.length > 0) {
          for (const w of value.warnings.slice(0, 3)) {
            lines.push(`- 排版提示：${w}`)
          }
        }
        if (value.needsConfirmation === true) {
          lines.push('', formatConfirmPendingFooter(value.confirmToken))
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: (args) => String((args as { mode?: unknown })?.mode ?? '') === 'read',
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_edit_svg', exec)
      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return { ok: false, error: resolvedProj.error, projectCandidates: resolvedProj.candidates }
      }
      const projectDir = resolvedProj.entry.dir
      const mode = String(args.mode ?? '').trim() as 'read' | 'patch' | 'replace'
      if (mode !== 'read' && mode !== 'patch' && mode !== 'replace') {
        return { ok: false, error: 'mode 必须为 read / patch / replace 之一' }
      }
      const unitQuery = String(args.unit ?? '').trim()
      const fileQuery = String(args.file ?? '').trim()
      if (unitQuery === '' && fileQuery === '') {
        return { ok: false, error: '请提供 unit（图节点或引用该图的章节节点）或 file（项目内 _源/... 或 素材库/... 的 .svg 相对路径）' }
      }

      let loaded
      try {
        loaded = load(projectDir)
      } catch (e) {
        return { ok: false, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
      }
      const board = loaded.board
      const nums = headingNumbersOf(board)

      let targetNode: Unit | null = null
      let targetAbs = ''
      let targetRel = ''

      const resolveRelSvg = (rawRel: string): { ok: true; abs: string; rel: string } | { ok: false; error: string } => {
        if (rawRel.startsWith('\\\\') || rawRel.startsWith('//') || hasPathTraversalToken(rawRel)) {
          return { ok: false, error: '文件路径包含非法穿越或 UNC 前缀，已拒绝访问' }
        }
        if (isAbsolute(rawRel) || /^[A-Za-z]:[\\/]/.test(rawRel)) {
          return { ok: false, error: 'file 参数仅支持项目内 _源/... 或 素材库/... 相对路径' }
        }
        const normRel = rawRel.replace(/\\/g, '/').replace(/^\.\//, '')
        if (!normRel.toLowerCase().endsWith('.svg')) {
          return { ok: false, error: `solution_edit_svg 仅支持 .svg 文件：${normRel}` }
        }
        const topSeg = normRel.split('/')[0] ?? ''
        if (topSeg !== '_源' && topSeg !== '素材库') {
          return { ok: false, error: 'file 参数仅允许访问项目内 _源/ 或 素材库/ 目录下的 .svg 文件' }
        }
        const allowedRoot = resolvePath(join(projectDir, topSeg))
        const abs = resolvePath(join(projectDir, normRel))
        if (!isStrictlyWithinDir(allowedRoot, abs)) {
          return { ok: false, error: `目标 .svg 路径越界：${normRel}` }
        }
        return { ok: true, abs, rel: normRel }
      }

      if (unitQuery !== '') {
        const hit = resolveNodeOrModuleInBoard(board, unitQuery, nums)
        if (!hit.ok) {
          return { ok: false, error: hit.error, unitCandidates: hit.candidates }
        }
        if (hit.node.type === 'module') {
          return { ok: false, error: `「${hit.node.title}」是章节目录而非具体节点，请指定具体图节点或章节节点` }
        }
        targetNode = hit.node
        const nodeOutRel = String(hit.node.output ?? '').trim().replace(/\\/g, '/')
        if (fileQuery !== '') {
          const rf = resolveRelSvg(fileQuery)
          if (!rf.ok) return { ok: false, error: rf.error }
          targetAbs = rf.abs
          targetRel = rf.rel
        } else if (nodeOutRel.toLowerCase().endsWith('.svg')) {
          const abs = outputAbs(projectDir, nodeOutRel)
          if (abs === '' || !isStrictlyWithinDir(projectDir, abs)) {
            return { ok: false, error: `节点 SVG 路径无效或越界：${nodeOutRel}` }
          }
          targetAbs = abs
          targetRel = nodeOutRel
        } else {
          // 节点正文是 .md：尝试自动识别其内嵌引用的 .svg
          const mdAbs = outputAbs(projectDir, nodeOutRel)
          if (mdAbs === '' || !existsSync(mdAbs)) {
            return { ok: false, error: `节点「${hit.node.title}」不是独立 .svg 图节点且正文尚未生成，请同时传 file 指定要创建/编辑的 _源/图/xxx.svg 路径` }
          }
          const mdText = readFileSync(mdAbs, 'utf8')
          const refs = extractSvgRefsFromMarkdown(mdText)
          if (refs.length === 0) {
            return { ok: false, error: `节点「${hit.node.title}」正文中未引用 .svg 图片；如需新建 SVG 图并插入正文，请传 file="_源/图/xxx.svg" 创建后再用 solution_edit_unit 插入` }
          }
          if (refs.length > 1) {
            return { ok: false, error: `节点「${hit.node.title}」引用了多张 SVG，请通过 file 参数明确指定其中一张：${refs.join('、')}` }
          }
          const rf = resolveRelSvg(refs[0])
          if (!rf.ok) return { ok: false, error: rf.error }
          targetAbs = rf.abs
          targetRel = rf.rel
        }
      } else {
        const rf = resolveRelSvg(fileQuery)
        if (!rf.ok) return { ok: false, error: rf.error }
        targetAbs = rf.abs
        targetRel = rf.rel
        const normKey = targetRel.toLowerCase()
        targetNode = board.nodes.find((n) => String(n.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === normKey) ?? null
      }

      if (mode === 'read') {
        if (!existsSync(targetAbs)) {
          return { ok: false, error: `SVG 文件不存在：${targetRel}` }
        }
        try {
          const raw = readFileSync(targetAbs, 'utf8')
          const meta = inspectSvgMeta(raw)
          const offset = Math.max(0, Math.floor(Number(args.offset ?? 0) || 0))
          const maxChars = Math.min(60000, Math.max(500, Math.floor(Number(args.maxChars ?? 24000) || 24000)))
          const slice = raw.slice(offset, offset + maxChars)
          const truncated = offset + slice.length < raw.length
          return {
            ok: true,
            mode: 'read',
            project: projectDir,
            ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
            fileRel: targetRel,
            content: slice,
            totalChars: raw.length,
            offset,
            truncated,
            ...(truncated ? { nextOffset: offset + slice.length } : {}),
            viewBox: meta.viewBox,
            textCount: meta.textCount,
            elemCount: meta.elemCount,
          }
        } catch (e) {
          return { ok: false, error: `读取 SVG 失败：${e instanceof Error ? e.message : String(e)}` }
        }
      }

      const existed = existsSync(targetAbs)
      const prevText = existed ? readFileSync(targetAbs, 'utf8') : ''
      const sizeBefore = Buffer.byteLength(prevText, 'utf8')
      let nextText = ''
      let appliedEdits = 0

      if (mode === 'patch') {
        if (!existed) {
          return { ok: false, error: `SVG 文件不存在，无法 patch：${targetRel}（新建请改用 mode="replace"）` }
        }
        const edits = Array.isArray(args.edits) ? (args.edits as Array<{ oldText?: unknown; newText?: unknown; replaceAll?: unknown }>) : []
        if (edits.length === 0 || edits.length > 100) {
          return { ok: false, error: 'mode="patch" 时 edits 必须为 1–100 条非空数组' }
        }
        let cur = prevText
        for (let i = 0; i < edits.length; i += 1) {
          const oldText = String(edits[i]?.oldText ?? '')
          const newText = String(edits[i]?.newText ?? '')
          const replaceAll = edits[i]?.replaceAll === true
          if (oldText === '') return { ok: false, error: `edits[${i}].oldText 不能为空` }
          const firstIdx = cur.indexOf(oldText)
          if (firstIdx < 0) {
            return { ok: false, error: `edits[${i}] 未在 ${targetRel} 中找到匹配片段（请先调用 solution_edit_svg(mode="read") 核对精确 XML 字符）` }
          }
          if (replaceAll) {
            const parts = cur.split(oldText)
            appliedEdits += parts.length - 1
            cur = parts.join(newText)
          } else {
            const secondIdx = cur.indexOf(oldText, firstIdx + oldText.length)
            if (secondIdx >= 0) {
              return { ok: false, error: `edits[${i}] 在 ${targetRel} 中命中多处，请补充更多上下文使其唯一，或传 replaceAll=true` }
            }
            cur = cur.slice(0, firstIdx) + newText + cur.slice(firstIdx + oldText.length)
            appliedEdits += 1
          }
        }
        nextText = cur
      } else {
        const rawContent = String(args.content ?? '').trim()
        if (rawContent === '') {
          return { ok: false, error: 'mode="replace" 时 content 不能为空' }
        }
        nextText = rawContent + '\n'
      }

      const validErr = validateSvgContent(nextText)
      if (validErr != null) {
        return { ok: false, error: validErr }
      }
      if (existed && nextText === prevText) {
        return { ok: false, error: '修改后的 SVG 内容与原文件完全一致，无需写入' }
      }

      const meta = inspectSvgMeta(nextText)
      const warnings = collectSvgLayoutWarnings(nextText, meta)
      const sizeAfter = Buffer.byteLength(nextText, 'utf8')
      const dryRun = args.dryRun === true
      const note = String(args.note ?? '').trim() || 'AI 修订 SVG'

      if (dryRun) {
        return {
          ok: true,
          mode,
          project: projectDir,
          ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
          fileRel: targetRel,
          created: !existed,
          dryRun: true,
          viewBox: meta.viewBox,
          sizeBefore,
          sizeAfter,
          ...(appliedEdits > 0 ? { appliedEdits } : {}),
          textCount: meta.textCount,
          elemCount: meta.elemCount,
          ...(warnings.length > 0 ? { warnings } : {}),
        }
      }

      const svgGuard = checkImRequiredConfirmGuard(
        exec,
        'solution_edit_svg',
        { projectDir, fileRel: targetRel, mode, sizeAfter, hash: createHash('sha256').update(nextText).digest('hex').slice(0, 16) },
        args.confirmed,
        args.confirmToken,
        buildConfirmTargetKey('solution_edit_svg', projectDir, targetRel),
      )
      if (!svgGuard.ok) {
        return {
          ok: true,
          needsConfirmation: true,
          confirmToken: svgGuard.confirmToken,
          mode,
          project: projectDir,
          ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
          fileRel: targetRel,
          created: !existed,
          dryRun: false,
          viewBox: meta.viewBox,
          sizeBefore,
          sizeAfter,
          ...(appliedEdits > 0 ? { appliedEdits } : {}),
          textCount: meta.textCount,
          elemCount: meta.elemCount,
          ...(warnings.length > 0 ? { warnings } : {}),
          preview: `将${existed ? '修改' : '新建'} SVG 矢量图「${targetRel}」（${meta.viewBox ? `viewBox ${meta.viewBox}，` : ''}${meta.elemCount} 个图形元素，${sizeBefore} → ${sizeAfter} 字节）${confirmBlockSuffix(svgGuard)}`,
          uiAction: (() => {
            const svgName = basename(targetRel)
            const svgPrefix = `${existed ? '修改' : '新建'} SVG 矢量图「`
            const svgSuffix = '」'
            const maxNameChars = Math.max(8, 48 - svgPrefix.length - svgSuffix.length)
            const clippedName = svgName.length > maxNameChars ? svgName.slice(0, maxNameChars - 1) + '…' : svgName
            const previewText = `将${existed ? '修改' : '新建'} SVG 矢量图「${targetRel}」（${meta.viewBox ? `viewBox ${meta.viewBox}，` : ''}${meta.elemCount} 个图形元素，${sizeBefore} → ${sizeAfter} 字节）${confirmBlockSuffix(svgGuard)}`
            return {
              kind: 'confirm_action' as const,
              label: '确认执行',
              confirmToken: svgGuard.confirmToken,
              confirmSummary: `${svgPrefix}${clippedName}${svgSuffix}`.slice(0, 48),
              confirmPreview: previewText.slice(0, 160),
              confirmStatus: 'pending' as const,
            }
          })(),
        }
      }

      try {
        const execResult = await withLock(projectDir, () => {
          const curBoard = load(projectDir).board
          const liveNode = targetNode != null
            ? (curBoard.nodes.find((n) => n.id === targetNode!.id) ?? null)
            : null
          const isDirectSvgNode = liveNode != null
            && String(liveNode.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === targetRel.toLowerCase()

          // 1. 读改前先备份磁盘旧字节（供章节内嵌 SVG 归档补存上一版媒体快照）
          let prevBuf: Buffer | null = null
          if (existsSync(targetAbs)) {
            try { prevBuf = readFileSync(targetAbs) } catch { prevBuf = null }
          }

          let prevVer = 0
          if (isDirectSvgNode && liveNode != null && existed) {
            const first = ensureFirstVersion(projectDir, liveNode)
            const curList = listVersions(projectDir, liveNode.id)
            prevVer = curList.versions.length > 0 ? curList.versions[curList.versions.length - 1].n : (first?.n ?? 0)
          }

          mkdirSync(dirname(targetAbs), { recursive: true })
          writeFileAtomic(targetAbs, nextText, 'utf8')
          const nextBuf = Buffer.from(nextText, 'utf8')

          let nextVer = prevVer
          let reportNode: Unit | null = liveNode
          const changedUnits: Array<{ unitId: string; fromVersion: number; toVersion: number }> = []
          if (isDirectSvgNode && liveNode != null) {
            const wasConfirmed = liveNode.confirmed === true
            const arch = archiveVersion(projectDir, liveNode, 'ai', liveNode.attempts ?? 0, { force: true, note })
            if (arch.ok) {
              nextVer = arch.n
              if (!arch.unchanged && prevVer >= 1 && arch.n > prevVer) {
                changedUnits.push({ unitId: liveNode.id, fromVersion: prevVer, toVersion: arch.n })
              }
              if (!arch.unchanged) {
                if (wasConfirmed) {
                  liveNode.confirmed = false
                  liveNode.confirmedVersion = undefined
                  liveNode.reconfirm = 'content'
                }
                liveNode.updatedAt = new Date().toISOString()
                save(projectDir, curBoard, { actor: 'solution:edit-svg' })
                appendEvent(projectDir, { kind: 'unit_version', id: liveNode.id, n: arch.n, outcome: 'ai', via: 'host-tool' })
              }
            }
          } else {
            // 章节正文内嵌 SVG：扫描引用了 targetRel 的 .md 章节节点（若显式传入了 liveNode 且正文存在也纳入）
            const rootAbs = resolvePath(projectDir)
            const normFs = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)
            const targetNorm = normFs(resolvePath(targetAbs))
            const mdReferencesTarget = (mdAbs: string): boolean => {
              let text = ''
              try { text = readFileSync(mdAbs, 'utf8') } catch { return false }
              const mdDir = dirname(mdAbs)
              const re = /!\[[^\]]*\]\(([^)\r\n]+)\)/g
              let m: RegExpExecArray | null
              while ((m = re.exec(text)) !== null) {
                let rawUrl = m[1].trim()
                if (rawUrl.startsWith('<')) {
                  const closeIdx = rawUrl.indexOf('>')
                  if (closeIdx > 1) rawUrl = rawUrl.slice(1, closeIdx).trim()
                } else {
                  rawUrl = rawUrl.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, '').trim()
                }
                rawUrl = rawUrl.replace(/[?#].*$/, '').trim()
                if (rawUrl === '' || /^(?:https?:|data:|mailto:)/i.test(rawUrl)) continue
                let decoded = rawUrl
                try { decoded = decodeURIComponent(rawUrl) } catch { /* 保留原串 */ }
                const cand1 = resolvePath(mdDir, decoded)
                if (isStrictlyWithinDir(rootAbs, cand1) && normFs(cand1) === targetNorm) return true
                const cand2 = resolvePath(rootAbs, decoded)
                if (isStrictlyWithinDir(rootAbs, cand2) && normFs(cand2) === targetNorm) return true
              }
              return false
            }

            const related: Unit[] = []
            const seenIds = new Set<string>()
            if (liveNode != null && liveNode.type === 'task' && liveNode.status !== 'canceled') {
              const liveOutAbs = outputAbs(projectDir, liveNode.output)
              if (liveOutAbs !== '' && existsSync(liveOutAbs)) {
                seenIds.add(liveNode.id)
                related.push(liveNode)
              }
            }
            for (const n of curBoard.nodes) {
              if (n.type !== 'task' || n.status === 'canceled' || seenIds.has(n.id)) continue
              if (n.output == null || n.output === '' || !/\.(md|markdown)$/i.test(n.output)) continue
              const mdAbs = outputAbs(projectDir, n.output)
              if (mdAbs === '' || !existsSync(mdAbs)) continue
              if (!mdReferencesTarget(mdAbs)) continue
              seenIds.add(n.id)
              related.push(n)
            }

            if (related.length > 0) {
              const now = new Date().toISOString()
              let archivedAny = false
              const archivedVersionEvents: Array<{ id: string; n: number }> = []
              for (const n of related) {
                const outAbs = outputAbs(projectDir, n.output)
                if (outAbs === '' || !existsSync(outAbs)) continue
                const first = ensureFirstVersion(
                  projectDir,
                  n,
                  prevBuf != null && prevBuf.length > 0 ? { mediaChanges: [{ rel: targetRel, nextBuf: prevBuf }] } : undefined,
                )
                const beforeList = listVersions(projectDir, n.id)
                const beforeN = beforeList.versions.length > 0
                  ? beforeList.versions[beforeList.versions.length - 1].n
                  : (first?.n ?? 0)
                const arch = archiveVersion(projectDir, n, 'ai', n.attempts ?? 0, {
                  force: true,
                  note,
                  mediaChanges: [{ rel: targetRel, prevBuf, nextBuf }],
                })
                if (arch.ok && !arch.unchanged) {
                  n.updatedAt = now
                  archivedAny = true
                  archivedVersionEvents.push({ id: n.id, n: arch.n })
                  if (beforeN >= 1 && arch.n > beforeN) {
                    changedUnits.push({ unitId: n.id, fromVersion: beforeN, toVersion: arch.n })
                  }
                  if (reportNode == null || reportNode.id === n.id) {
                    reportNode = n
                    prevVer = beforeN
                    nextVer = arch.n
                  } else if (nextVer === 0) {
                    prevVer = beforeN
                    nextVer = arch.n
                  }
                }
              }
              if (archivedAny) {
                save(projectDir, curBoard, { actor: 'solution:edit-svg' })
                for (const evItem of archivedVersionEvents) {
                  appendEvent(projectDir, { kind: 'unit_version', id: evItem.id, n: evItem.n, outcome: 'ai', via: 'host-tool' })
                }
              }
            }
          }
          return { prevVer, nextVer, liveNode: reportNode, changedUnits }
        })

        invalidateStateSnapshot(projectDir)
        deps.cloudDaemon?.notifyLocalProjectWrite(projectDir)

        const { prevVer, nextVer, liveNode, changedUnits } = execResult
        const svgUiAction: ChatUiAction | undefined = liveNode != null
          ? (prevVer >= 1 && nextVer > prevVer
            ? {
              kind: 'open_unit',
              openDiff: true,
              project: projectDir,
              unitId: liveNode.id,
              fromVersion: prevVer,
              toVersion: nextVer,
              ...(changedUnits.length >= 2 ? { changedUnits: changedUnits.slice(0, 60) } : {}),
              label: changedUnits.length >= 2
                ? `查看本次 ${changedUnits.length} 节修改的版本对比 →`
                : `查看「${liveNode.title}」版本对比（v${prevVer} → v${nextVer}）→`,
            }
            : {
              kind: 'open_unit',
              project: projectDir,
              unitId: liveNode.id,
              label: `打开节点「${liveNode.title}」`,
            })
          : undefined
        return {
          ok: true,
          mode,
          project: projectDir,
          ...(liveNode != null ? { unitId: liveNode.id, title: liveNode.title } : {}),
          fileRel: targetRel,
          created: !existed,
          dryRun: false,
          viewBox: meta.viewBox,
          sizeBefore,
          sizeAfter,
          ...(appliedEdits > 0 ? { appliedEdits } : {}),
          textCount: meta.textCount,
          elemCount: meta.elemCount,
          ...(nextVer > 0 ? { version: nextVer, previousVersion: prevVer } : {}),
          ...(warnings.length > 0 ? { warnings } : {}),
          ...(svgUiAction != null ? { uiAction: svgUiAction } : {}),
        }
      } catch (e) {
        return { ok: false, error: `写入 SVG 失败：${e instanceof Error ? e.message : String(e)}` }
      }
    },
  })
}
