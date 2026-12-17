/**
 * 节点配置参考素材来源展示与主产物文件名清洗纯函数（零依赖叶子模块，便于前端与单测共用）。
 */

export interface MaterialSourceNodeLike {
  id: string
  title?: string
  headingNum?: string
}

/**
 * 把素材来源节点 ID 格式化为面向用户的中文标签：
 * - 找到对应节点且标题非空：优先带章节编号（如 `来自 2.3 安全设计`），无编号时返回 `来自 建设内容整理`；
 * - 未传或找不到标题：回退 `项目素材库`，绝不裸露 `q10` 等内部代号。
 */
export function formatMaterialSourceLabel(
  nodeId: string | undefined,
  nodes: ReadonlyArray<MaterialSourceNodeLike>,
  headingNums?: Readonly<Record<string, string>>,
): string {
  const id = typeof nodeId === 'string' ? nodeId.trim() : ''
  if (id === '') return '项目素材库'
  const hit = nodes.find((n) => n.id === id)
  const title = typeof hit?.title === 'string' ? hit.title.trim() : ''
  if (title === '') return '项目素材库'
  const rawNum = typeof hit?.headingNum === 'string' && hit.headingNum.trim() !== ''
    ? hit.headingNum.trim()
    : (typeof headingNums?.[id] === 'string' ? headingNums[id].trim() : '')
  const label = rawNum !== '' && !title.startsWith(rawNum + ' ') ? rawNum + ' ' + title : title
  return '来自 ' + label
}

/** 过滤主产物文件名中的路径分隔符与非法文件名字符，保留其余正常字符供内联输入编辑 */
export function sanitizeMainOutputStem(raw: string): string {
  return String(raw ?? '').replace(/[\\/:*?"<>|\r\n\t]/g, '')
}

/**
 * 清理产物相对路径中文件名主体（stem）的首尾多余空格（防止出现 `示例清单 .xlsx` 这类扩展名前残余空格）。
 * 若清理后文件名为空，原样返回 trim 后的路径（交由后续非空校验兜底）。
 */
export function trimProductPathStem(rel: string): string {
  const norm = String(rel ?? '').trim().replace(/\\/g, '/')
  if (norm === '') return ''
  const slash = norm.lastIndexOf('/')
  const dir = slash >= 0 ? norm.slice(0, slash + 1) : ''
  const file = slash >= 0 ? norm.slice(slash + 1) : norm
  const dot = file.lastIndexOf('.')
  const hasExt = dot > 0 || (dot === 0 && /^\.[A-Za-z0-9]+$/.test(file))
  const stem = hasExt ? file.slice(0, dot) : file
  const ext = hasExt ? file.slice(dot) : ''
  const cleanStem = stem.trim()
  return cleanStem !== '' ? dir + cleanStem + ext : norm
}

/**
 * 按中英文实际显示宽度计算产物文件名输入框列宽（ch）：
 * - ASCII 字符（code <= 0x7f）计宽 1，全角 / 中文 / 非 ASCII 字符计宽 2；
 * - 向上取整并加 2 个半角余量，钳位在 [8, 44]，确保中文文件名完整显示不裁字。
 */
export function calcProductStemWidthCh(stem: string): number {
  const s = String(stem ?? '')
  let w = 0
  for (let i = 0; i < s.length; i += 1) {
    w += s.charCodeAt(i) <= 0x7f ? 1 : 2
  }
  return Math.max(8, Math.min(44, Math.ceil(w) + 2))
}

/**
 * 返回产物文件名 CSS Grid 同格镜像占位文本：
 * - 空串 `''` 返回不间断空格 `'\u00A0'`，避免清空输入时镜像宽塌缩到 0px 无法点中；
 * - 非空时原样返回（含用户正在键入的中间/临时空格），配合 `white-space: pre` 与输入框保持像素级同宽。
 */
export function productStemMirrorText(stem: string): string {
  const s = String(stem ?? '')
  return s === '' ? '\u00A0' : s
}

export interface NodeToastRespLike {
  id?: unknown
  node?: { id?: unknown; title?: unknown } | null
  changed?: unknown
  removed?: unknown
}

export interface NodeToastBodyLike {
  id?: unknown
  title?: unknown
  fields?: { title?: unknown } | null
}

/**
 * 解析节点操作（/unit/edit、/unit/move、/unit/add、/unit/remove）Toast 的中文节点标题：
 * 1. resp.node?.title（优先覆盖改名场景）；
 * 2. body?.fields?.title 或 body?.title；
 * 3. 按 resp.node?.id / body?.id / resp.changed?.[0] / resp.removed?.[0] / resp.id 从 nodes 查找中文 title；
 * 4. 全部查不到时返回空串 ''（绝不回退返回 q12 / s039 等内部 ID）。
 */
export function resolveNodeToastTitle(
  resp: NodeToastRespLike | Record<string, unknown> | null | undefined,
  body?: NodeToastBodyLike | Record<string, unknown> | null,
  nodes?: ReadonlyArray<{ id: string; title?: string }>,
): string {
  const r = resp != null && typeof resp === 'object' ? (resp as NodeToastRespLike) : null
  const b = body != null && typeof body === 'object' ? (body as NodeToastBodyLike) : null

  const respNode = r?.node != null && typeof r.node === 'object' ? r.node : null
  if (typeof respNode?.title === 'string' && respNode.title.trim() !== '') {
    return respNode.title.trim()
  }

  const bodyFields = b?.fields != null && typeof b.fields === 'object' ? b.fields : null
  if (typeof bodyFields?.title === 'string' && bodyFields.title.trim() !== '') {
    return bodyFields.title.trim()
  }
  if (typeof b?.title === 'string' && b.title.trim() !== '') {
    return b.title.trim()
  }

  if (Array.isArray(nodes) && nodes.length > 0) {
    const candidateIds: string[] = []
    const pushId = (val: unknown): void => {
      if (typeof val === 'string' && val.trim() !== '') candidateIds.push(val.trim())
    }
    pushId(respNode?.id)
    pushId(b?.id)
    if (Array.isArray(r?.changed) && r.changed.length > 0) pushId(r.changed[0])
    if (Array.isArray(r?.removed) && r.removed.length > 0) pushId(r.removed[0])
    pushId(r?.id)

    for (const cid of candidateIds) {
      const hit = nodes.find((n) => n.id === cid)
      if (typeof hit?.title === 'string' && hit.title.trim() !== '') {
        return hit.title.trim()
      }
    }
  }

  return ''
}
