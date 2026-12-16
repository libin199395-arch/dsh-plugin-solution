/**
 * 变量字段内软换行（`#br=`）公共纯核心模块。
 *
 * 语法：`{{key#br=10}}`、`{{key#br=10,18|兜底值}}`
 * 定位：core 层零外部依赖纯函数集，供 `node`（snippet.ts）、`docout`（covermd.ts / deliverable.ts）
 * 与 `client`（coverparse.ts / coverblock-live.ts）三端统一复用。
 */

function normalizeBreaks(breaks: ReadonlyArray<number>): number[] {
  const seen = new Set<number>()
  for (const raw of breaks) {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) continue
    seen.add(raw)
  }
  return [...seen].sort((a, b) => a - b)
}

/**
 * 解析变量键名与可选 `#br=` 折行修饰：
 *  - `project.name#br=10,18` → `{ key: 'project.name', breaks: [10, 18] }`
 *  - 仅保留正整数，自动去重并升序排列；非法/非正数字段安全忽略；
 *  - 普通键 `project.name` → `{ key: 'project.name', breaks: [] }`。
 */
export function parseVarKeyAndBreaks(rawKey: string): { key: string; breaks: number[] } {
  const trimmed = String(rawKey ?? '').trim()
  const m = /^([^#]+?)#br\s*=\s*(.*)$/i.exec(trimmed)
  if (m == null) return { key: trimmed, breaks: [] }
  const key = m[1].trim()
  const parsed: number[] = []
  for (const seg of m[2].split(',')) {
    const t = seg.trim()
    if (!/^\d+$/.test(t)) continue
    const n = Number(t)
    if (Number.isSafeInteger(n) && n > 0) parsed.push(n)
  }
  return { key, breaks: normalizeBreaks(parsed) }
}

/**
 * 规范拼接变量占位符：
 *  - `breaks` 为空时不带 `#br=`（`{{key}}` 或 `{{key|fallback}}`）；
 *  - `breaks` 非空时去重升序拼出 `{{key#br=10,18}}` 或 `{{key#br=10,18|fallback}}`。
 */
export function formatVarToken(
  key: string,
  breaks: ReadonlyArray<number>,
  fallback?: string,
): string {
  const cleanKey = String(key ?? '').trim()
  const norm = normalizeBreaks(breaks)
  const brPart = norm.length > 0 ? '#br=' + norm.join(',') : ''
  const fbPart = fallback !== undefined ? '|' + fallback : ''
  return '{{' + cleanKey + brPart + fbPart + '}}'
}

/**
 * 按 Unicode 码点计数在指定位置后插入段内软换行 `\n`：
 *  - 仅对满足 `0 < pos < chars.length` 的位置生效；
 *  - 超出实际文本长度的断点静默忽略，绝不产生多余空行或抛错。
 */
export function applyVarLineBreaks(text: string, breaks: ReadonlyArray<number>): string {
  const raw = String(text ?? '')
  if (raw === '' || breaks.length === 0) return raw
  const norm = normalizeBreaks(breaks)
  if (norm.length === 0) return raw
  const chars = Array.from(raw)
  const valid = norm.filter((pos) => pos > 0 && pos < chars.length)
  if (valid.length === 0) return raw
  const parts: string[] = []
  let prev = 0
  for (const pos of valid) {
    parts.push(chars.slice(prev, pos).join(''))
    prev = pos
  }
  parts.push(chars.slice(prev).join(''))
  return parts.join('\n')
}

/**
 * 将用户在交互浮层中仅增删换行后的文本与原始文本逐码点比对，反算断点数组 `breaks`：
 *  - 仅允许增删换行符 `\n`（兼容 `\r\n`）；
 *  - 若发现任意非换行字符被修改、删除或新增，返回 `null` 供界面拦截提示；
 *  - 仅保留满足 `0 < pos < baseChars.length` 的去重升序断点。
 */
export function extractBreaksFromBrokenText(baseText: string, brokenText: string): number[] | null {
  const baseChars = Array.from(String(baseText ?? '').replace(/\r\n?/g, '\n'))
  const brokenChars = Array.from(String(brokenText ?? '').replace(/\r\n?/g, '\n'))
  let bi = 0
  const breaks: number[] = []
  for (let i = 0; i < brokenChars.length; i += 1) {
    const ch = brokenChars[i]
    if (bi < baseChars.length && ch === baseChars[bi]) {
      bi += 1
      continue
    }
    if (ch === '\n') {
      if (bi > 0 && bi < baseChars.length) breaks.push(bi)
      continue
    }
    return null
  }
  if (bi !== baseChars.length) return null
  return normalizeBreaks(breaks)
}

/** 当 `0 < pos < totalChars` 时将断点 `pos` 并入断点数组（去重、升序返回）；否则原样返回规范化后的数组。 */
export function addVarBreak(
  breaks: ReadonlyArray<number>,
  pos: number,
  totalChars: number,
): number[] {
  const norm = normalizeBreaks(breaks)
  if (!Number.isSafeInteger(pos) || !Number.isSafeInteger(totalChars) || pos <= 0 || pos >= totalChars) {
    return norm
  }
  return normalizeBreaks([...norm, pos])
}

/** 从断点数组中移除等于 `pos` 的断点，并返回规范化后的升序数组。 */
export function removeVarBreak(breaks: ReadonlyArray<number>, pos: number): number[] {
  return normalizeBreaks(breaks).filter((n) => n !== pos)
}
