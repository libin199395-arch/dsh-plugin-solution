/**
 * 独立分页与纸张规则（按图名 / 表名关键词识别）纯函数模块（core 层，浏览器/Node 双端共用，零业务硬编码）。
 *
 * 规则由用户在「样式管理 → 图片与标注」中自由配置（保存在各自私有数据根的 format.json），
 * 源码中不硬编码任何具体业务图名或表名。
 */

export type DocFormatPageRuleTarget = 'image' | 'table' | 'both'

export interface DocFormatImagePageRule {
  /** 图名/表名关键词或占位符匹配（支持 `*`/`XXX`/`?` 前后缀与中间匹配，无占位符按包含匹配；多条用逗号、竖线或分号分隔） */
  pattern: string
  /** 匹配对象：'image'（仅图片，历史配置缺省口径） | 'table'（仅表格） | 'both'（图与表） */
  target?: DocFormatPageRuleTarget
  /** 独立页纸张大小 */
  size: 'A3' | 'A4'
  /** 独立页方向 */
  orientation: 'landscape' | 'portrait'
  /** 上下自动分页，独占一页（默认 true） */
  ownPage?: boolean
}

/** 归一化规则匹配对象，非法值回退为 undefined（按历史口径视为 'image'） */
export function normalizePageRuleTarget(raw: unknown): DocFormatPageRuleTarget | undefined {
  return raw === 'image' || raw === 'table' || raw === 'both' ? raw : undefined
}

/** 归一化独立分页规则数组：保留合法的 target 字段，非法值自动忽略回退 undefined */
export function normalizePageRules(raw: unknown): DocFormatImagePageRule[] {
  if (!Array.isArray(raw)) return []
  const out: DocFormatImagePageRule[] = []
  for (const item of raw) {
    if (item == null || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const target = normalizePageRuleTarget(r.target)
    const size: 'A3' | 'A4' = r.size === 'A4' ? 'A4' : 'A3'
    const orientation: 'landscape' | 'portrait' = r.orientation === 'portrait' ? 'portrait' : 'landscape'
    out.push({
      pattern: typeof r.pattern === 'string' ? r.pattern : '',
      ...(target !== undefined ? { target } : {}),
      size,
      orientation,
      ...(typeof r.ownPage === 'boolean' ? { ownPage: r.ownPage } : {}),
    })
  }
  return out
}

const WILDCARD_TOKEN_RE = /(?:[*＊?？]|x{3,})/i
const WILDCARD_PART_RE = /(?:[*＊]+|x{3,})+|([?？])|([.+^${}()|[\]\\])/gi
const CAPTION_PREFIX_RE = /^(?:附图|附表|图|表)\s*[a-z0-9]+(?:[.\-－—][a-z0-9]+)*\s*[:：、.\s]*/i
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|svg|tiff?)$/i

/**
 * 单个规则词条与候选文本的匹配（大小写不敏感）：
 * - 不含占位符（`*`/`＊`/`?`/`？` 或连续 3 个及以上 `x`）→ 保持既有子串包含匹配；
 * - 含占位符 → 合并连续通配段为单个 `.*`、`?`/`？` 转为 `.`、其余元字符转义，按首尾锚定正则精准匹配。
 */
function matchPageRuleToken(candidate: string, token: string): boolean {
  if (candidate === '' || token === '') return false
  if (!WILDCARD_TOKEN_RE.test(token)) {
    return candidate.toLowerCase().includes(token.toLowerCase())
  }
  const body = token.replace(WILDCARD_PART_RE, (m, qMark: string | undefined, meta: string | undefined) => {
    if (qMark != null) return '.'
    if (meta != null) return '\\' + meta
    return '.*'
  })
  return new RegExp('^' + body + '$', 'i').test(candidate)
}

/**
 * 通用独立分页规则匹配（同时支持图片与表格）：
 * - `kind === 'image'` 命中 `target` 为 `undefined | 'image' | 'both'` 的规则，匹配 `caption`（原题注及去前导编号纯题名）与图片文件名（含/不含扩展名）；
 * - `kind === 'table'` 命中 `target` 为 `'table' | 'both'` 的规则，匹配表格 `caption`（原题注及去前导编号纯题名）；
 * - `pattern` 支持多关键词，以中英文逗号（`,`/`，`）、竖线（`|`）或分号（`;`/`；`）分隔；
 * - 每条关键词支持 `*` / `XXX` / `?` 占位符首尾锚定精准匹配，无占位符时沿用子串包含匹配；
 * - 无规则或未命中返回 `null`。
 */
export function matchStandalonePageRule(
  kind: 'image' | 'table',
  caption: string | undefined,
  path: string | undefined,
  rules: readonly DocFormatImagePageRule[] | undefined,
): DocFormatImagePageRule | null {
  if (!Array.isArray(rules) || rules.length === 0) return null
  const cap = String(caption ?? '').trim()
  const rawPath = kind === 'image' ? String(path ?? '').trim() : ''
  const fileName = rawPath !== '' ? (rawPath.split(/[\\/]/).pop()?.trim() ?? '') : ''

  const candidates: string[] = []
  if (cap !== '') {
    candidates.push(cap)
    const cleanCap = cap.replace(CAPTION_PREFIX_RE, '').trim()
    if (cleanCap !== '' && cleanCap !== cap) candidates.push(cleanCap)
  }
  if (kind === 'image' && fileName !== '') {
    candidates.push(fileName)
    const fileStem = fileName.replace(IMAGE_EXT_RE, '').trim()
    if (fileStem !== '' && fileStem !== fileName) candidates.push(fileStem)
  }
  if (candidates.length === 0) return null

  for (const rule of rules) {
    if (rule == null) continue
    const effTarget: DocFormatPageRuleTarget = normalizePageRuleTarget(rule.target) ?? 'image'
    if (kind === 'image' && effTarget === 'table') continue
    if (kind === 'table' && effTarget === 'image') continue
    const pat = String(rule.pattern ?? '').trim()
    if (pat === '') continue
    const tokens = pat.split(/[,，|;；]/).map((s) => s.trim()).filter((s) => s !== '')
    for (const tok of tokens) {
      for (const cand of candidates) {
        if (matchPageRuleToken(cand, tok)) return rule
      }
    }
  }
  return null
}

/**
 * 按图注标题与图片文件名匹配首条命中的独立分页规则（`matchStandalonePageRule('image', ...)` 的兼容薄包装）。
 */
export function matchImagePageRule(
  caption: string | undefined,
  path: string | undefined,
  rules: readonly DocFormatImagePageRule[] | undefined,
): DocFormatImagePageRule | null {
  return matchStandalonePageRule('image', caption, path, rules)
}
