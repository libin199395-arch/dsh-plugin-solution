/**
 * 「从节点库添加」精准判重与安全 ID / 产物路径分配纯函数（零 React/DOM/node:* 依赖，供前端与原生单测直接复用）。
 */

const UNIT_ID_RE = /^[A-Za-z][A-Za-z0-9_-]*$/
const LIB_TITLE_PREFIX_RE = /^(?:第[一二三四五六七八九十百千零〇\d]+[章节篇部分条项]|(?:\d+\.)+\d+[、.．]?|\d+[、.．]|[一二三四五六七八九十百千零〇]+[、.．]|[（(][一二三四五六七八九十百千零〇\d]+[）)][、.．]?)\s*/

export interface BoardUnitLite {
  id: string
  parent?: string | null
  type?: string
  title?: string
  card?: string
  output?: string
}

export interface LibMatchCandidate {
  id: string
  title: string
  card?: string
}

export interface LibAllocDef {
  id?: string
  title?: string
  mode?: string | null
  card?: string
  output?: string
  form?: unknown
}

export interface LibAllocResult {
  id: string
  output: string
  reallocated: boolean
  outputReallocated: boolean
}

/** 标题归一化：去 Markdown `#` 与常见编号前缀（第X章/1.2.3/一、/（一）等）、压空白、小写归一；避免剥成空串 */
export function normalizeLibNodeTitle(raw: string | null | undefined): string {
  let cur = String(raw ?? '')
    .replace(/\r$/, '')
    .trim()
    .replace(/^#{1,9}\s+/, '')
    .replace(/[\s\u3000]+/g, ' ')
  for (let pass = 0; pass < 3; pass += 1) {
    const next = cur.replace(LIB_TITLE_PREFIX_RE, '').trim()
    if (next === '' || next === cur) break
    cur = next
  }
  return cur.replace(/[\s\u3000]+/g, ' ').trim().toLowerCase()
}

/**
 * 精准判定节点库条目是否真正「已在项目中」：
 *  - 仅遍历 `u.type !== 'module'` 的任务节点；
 *  - 满足以下任一条件才判定为已在项目中：
 *    a) `u.id === item.id` 且（标题归一化一致，或 `u.card` 与 `item.card` / `item.title` 匹配）；
 *    b) `u.card` 非空并与 `item.card` 精确匹配 且 标题归一化一致；
 *  - 严禁仅因 `u.id === item.id`（例如存量导入项目占用了同名 `s026` ID 但标题与 `card` 完全无关）误判为已在项目中。
 */
export function isLibraryNodeInProject(
  item: LibMatchCandidate,
  boardUnits: readonly BoardUnitLite[],
): boolean {
  const itemId = String(item.id ?? '').trim()
  const itemTitleNorm = normalizeLibNodeTitle(item.title)
  const itemCardRaw = String(item.card ?? '').trim()
  const itemCardNorm = normalizeLibNodeTitle(itemCardRaw)

  for (const u of boardUnits) {
    if (u.type === 'module') continue
    const uId = String(u.id ?? '').trim()
    const uTitleNorm = normalizeLibNodeTitle(u.title)
    const uCardRaw = String(u.card ?? '').trim()
    const uCardNorm = normalizeLibNodeTitle(uCardRaw)

    const titleMatched = itemTitleNorm !== '' && uTitleNorm !== '' && uTitleNorm === itemTitleNorm
    const cardExactMatched = uCardRaw !== '' && itemCardRaw !== '' && uCardRaw === itemCardRaw
    const cardMatchesItem = uCardRaw !== '' && (
      cardExactMatched
      || (itemCardNorm !== '' && uCardNorm !== '' && uCardNorm === itemCardNorm)
      || (itemTitleNorm !== '' && uCardNorm !== '' && uCardNorm === itemTitleNorm)
    )

    if (itemId !== '' && uId === itemId && (titleMatched || cardMatchesItem)) {
      return true
    }
    if (cardExactMatched && titleMatched) {
      return true
    }
  }
  return false
}

function normOutputKey(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '').trim().toLowerCase()
}

function safeTitleSlug(title: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/[\s\u3000]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 40)
  return cleaned !== '' ? cleaned : '节'
}

/**
 * 为待添加的节点库定义分配安全不冲突的节点 `id` 与 `output` 路径：
 *  - 若 `def.id` 未被 `boardUnits` 占用，优先沿用原 `def.id`（保持场景项目既有行为 100% 一致）；
 *  - 若 `def.id` 已被项目中无关节点占用，自动分配 `${baseId}_2` / `${baseId}_3`…（满足 `ID_RE` 且不撞车）；
 *  - 按 Windows 大小写不敏感口径检查 `output` 冲突；冲突或 ID 重分配时基于 `finalId` 生成唯一产物路径。
 */
export function allocateLibraryNodeIdAndOutput(
  def: LibAllocDef,
  title: string,
  boardUnits: readonly BoardUnitLite[],
): LibAllocResult {
  const usedIds = new Set<string>()
  const usedOutputs = new Set<string>()
  for (const u of boardUnits) {
    const id = String(u.id ?? '').trim()
    if (id !== '') usedIds.add(id)
    const outKey = normOutputKey(String(u.output ?? ''))
    if (outKey !== '') usedOutputs.add(outKey)
  }

  const rawId = String(def.id ?? '').trim()
  const sanitized = rawId.replace(/[^A-Za-z0-9_-]/g, '_')
  const baseId = UNIT_ID_RE.test(rawId)
    ? rawId
    : (UNIT_ID_RE.test(sanitized) ? sanitized : ('n_' + (sanitized.replace(/^_+/, '') || 'node')))

  let finalId = baseId
  let reallocated = rawId !== '' && finalId !== rawId
  if (usedIds.has(finalId) || !UNIT_ID_RE.test(finalId)) {
    reallocated = true
    let found = ''
    for (let seq = 2; seq <= 9999; seq += 1) {
      const cand = baseId + '_' + String(seq)
      if (UNIT_ID_RE.test(cand) && !usedIds.has(cand)) {
        found = cand
        break
      }
    }
    if (found === '') {
      found = baseId + '_' + Date.now().toString(36)
    }
    finalId = found
  }

  const rawOut = typeof def.output === 'string' ? def.output.trim().replace(/\\/g, '/') : ''
  const isForm = def.form != null || def.mode === 'question'
  const slug = safeTitleSlug(title.trim() || String(def.title ?? '').trim() || finalId)

  const buildUniqueOutput = (fid: string): string => {
    const baseStem = isForm ? ('_源/表单_' + fid) : ('_源/内容源/节/' + fid + '_' + slug)
    const first = baseStem + '.md'
    if (!usedOutputs.has(normOutputKey(first))) return first
    for (let seq = 2; seq <= 9999; seq += 1) {
      const cand = baseStem + '_' + String(seq) + '.md'
      if (!usedOutputs.has(normOutputKey(cand))) return cand
    }
    return baseStem + '_' + Date.now().toString(36) + '.md'
  }

  if (!reallocated && rawOut !== '' && !usedOutputs.has(normOutputKey(rawOut))) {
    return { id: finalId, output: rawOut, reallocated: false, outputReallocated: false }
  }

  const finalOutput = buildUniqueOutput(finalId)
  return {
    id: finalId,
    output: finalOutput,
    reallocated,
    outputReallocated: normOutputKey(finalOutput) !== normOutputKey(rawOut),
  }
}
