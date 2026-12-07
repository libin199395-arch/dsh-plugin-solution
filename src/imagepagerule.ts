/**
 * 独立大图分页与纸张规则（图名关键词识别）纯函数模块（core 层，浏览器/Node 双端共用，零业务硬编码）。
 *
 * 规则由用户在「样式管理 → 图片与标注」中自由配置（保存在各自私有数据根的 format.json），
 * 源码中不硬编码任何具体业务图名。
 */

export interface DocFormatImagePageRule {
  /** 图名/图注关键词匹配（支持子串匹配，多个关键词可用逗号或竖线分隔） */
  pattern: string
  /** 独立页纸张大小 */
  size: 'A3' | 'A4'
  /** 独立页方向 */
  orientation: 'landscape' | 'portrait'
  /** 上下自动分页，独占一页（默认 true） */
  ownPage?: boolean
}

/**
 * 按图注标题与图片文件名匹配首条命中的独立大图分页规则：
 * - `pattern` 支持多关键词，以中英文逗号（`,`/`，`）、竖线（`|`）或分号（`;`/`；`）分隔；
 * - 不区分大小写子串匹配，同时检查 `caption` 与图片文件名（不含目录路径）；
 * - 无规则或未命中返回 `null`。
 */
export function matchImagePageRule(
  caption: string | undefined,
  path: string | undefined,
  rules: readonly DocFormatImagePageRule[] | undefined,
): DocFormatImagePageRule | null {
  if (!Array.isArray(rules) || rules.length === 0) return null
  const cap = String(caption ?? '').trim().toLowerCase()
  const rawPath = String(path ?? '').trim()
  const fileName = rawPath.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  if (cap === '' && fileName === '') return null
  for (const rule of rules) {
    if (rule == null) continue
    const pat = String(rule.pattern ?? '').trim()
    if (pat === '') continue
    const tokens = pat.split(/[,，|;；]/).map((s) => s.trim().toLowerCase()).filter((s) => s !== '')
    for (const tok of tokens) {
      if ((cap !== '' && cap.includes(tok)) || (fileName !== '' && fileName.includes(tok))) {
        return rule
      }
    }
  }
  return null
}
