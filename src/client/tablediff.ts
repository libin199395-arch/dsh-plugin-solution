/**
 * 导入比对 · 表格行模型（v0.32.1）。
 *
 * 比对文本里的表格是 Markdown 管道表（一行一 `<tr>`）。v0.32.0 只按"整行 same/del/ins"
 * 着色：一行里改了一个字，整行就退回段落红字。这里把"连续管道行"抽成可组合的行/格模型：
 *
 *  - **整行新增/删除** → 每格整格蓝/红（`kind='ins'/'del'`）；
 *  - **一行被替换** → 按 `|` 拆格，逐格比：一样就同文，不一样就格内逐字红/蓝（`kind='replace'`）；
 *  - **列数不同** → 多出来的格整格标增/删，不假装对齐。
 *
 * 纯函数、无 React、无 DOM、**无运行期 import**（`redline.js` 只作类型引用），
 * 因此 `test/tablediff.mjs` 可以直接 `import('../src/client/tablediff.ts')`（Node 24 类型擦除）。
 * 逐字 diff 由调用方注入（`DiffFn`），避免本模块依赖 redline 的运行期实现。
 */
import type { RedlineBlock, RedlineSegment } from './redline.js'

export interface TblCell {
  /** 显示文本：replace 格取右侧（新版）文本，其余取本侧原文 */
  text: string
  kind: 'same' | 'del' | 'ins' | 'replace'
  /** null = 整格同侧，直接显示 text；有值 = 两侧都有这格，按片段渲染 */
  segs: RedlineSegment[] | null
}

export interface TblRow {
  /** 原始行文本（表头识别与分隔行判断用；replace 行取右侧） */
  src: string
  kind: 'same' | 'del' | 'ins' | 'replace'
  cells: TblCell[]
}

export type DiffFn = (left: string, right: string) => RedlineSegment[]

/** Markdown 管道表识别（轻量；只认 `| a | b |` + 分隔行） */
export const isTableRow = (s: string): boolean => /^\s*\|.*\|?\s*$/.test(s)
export const isTableSep = (s: string): boolean => {
  const t = s.trim()
  return /^\|?[\s:|-]+\|?$/.test(t) && t.includes('-')
}
export const tableCells = (s: string): string[] =>
  s.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((x) => x.trim())

const cellsOf = (text: string, kind: 'same' | 'del' | 'ins'): TblCell[] =>
  tableCells(text).map((c) => ({ text: c, kind, segs: null }))

export const rowOf = (text: string, kind: 'same' | 'del' | 'ins'): TblRow =>
  ({ src: text, kind, cells: cellsOf(text, kind) })

/** 一行被替换：按 `|` 拆格逐格比对 */
export function mergeRow(leftText: string, rightText: string, diff: DiffFn): TblRow {
  const lc = tableCells(leftText)
  const rc = tableCells(rightText)
  const n = Math.max(lc.length, rc.length)
  const cells: TblCell[] = []
  for (let k = 0; k < n; k += 1) {
    const l = lc[k]
    const r = rc[k]
    if (l != null && r != null) {
      cells.push(l === r
        ? { text: l, kind: 'same', segs: null }
        : { text: r, kind: 'replace', segs: diff(l, r) })
    } else if (l != null) cells.push({ text: l, kind: 'del', segs: null })
    else cells.push({ text: r ?? '', kind: 'ins', segs: null })
  }
  return { src: rightText, kind: 'replace', cells }
}

/** 修订块取"参照文本"：新增看右、其余看左 */
export const blockText = (b: RedlineBlock): string => (b.kind === 'ins' ? b.right : b.left).join('\n')

/**
 * 从第 start 块开始收一段连续管道行 → 表格行；不足两行（表头 + 分隔行）返回 null。
 * replace 块只有**两侧都还是管道行**才按格拆，否则交回段落红字（不把"段落变表格"误画成表）。
 */
export function tableRunOf(
  blocks: RedlineBlock[],
  start: number,
  diff: DiffFn,
): { rows: TblRow[]; end: number } | null {
  const first = blocks[start]
  if (first == null || !isTableRow(blockText(first))) return null
  const rows: TblRow[] = []
  let j = start
  while (j < blocks.length) {
    const b = blocks[j]
    const lt = b.left.join('\n')
    const rt = b.right.join('\n')
    if (b.kind === 'replace') {
      if (!isTableRow(lt) || !isTableRow(rt)) break
      rows.push(mergeRow(lt, rt, diff))
    } else {
      const t = b.kind === 'ins' ? rt : lt
      if (!isTableRow(t)) break
      rows.push(rowOf(t, b.kind))
    }
    j += 1
  }
  return rows.length >= 2 ? { rows, end: j } : null
}
