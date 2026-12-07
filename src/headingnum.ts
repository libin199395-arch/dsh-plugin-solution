/**
 * 标题编号去重唯一真源（前后端共用，零 Node 依赖）。
 *
 * 用于在 Word `<w:numPr>` 自动编号与前端预览/目录编号拼接前，
 * 剥离标题文本开头已手写的章节/条款编号，彻底杜绝 `第1章 第 1 章 项目概述`、`1.1 1.1 背景` 等双编号。
 */

const LEADING_HEADING_NUMBER_PATTERNS: readonly RegExp[] = [
  // 第1章 / 第 1 章 / 第一章 / 第十二节（后接标点或空白）
  /^第\s*[0-9一二三四五六七八九十百千零〇]+\s*[章节篇部条](?:\s*[、.．:：]\s*|\s+)/,
  // 多级数字编号：1.1 / 1.2.3（后接标点或空白）
  /^\d+(?:\.\d+)+\s*(?:[、.．:：]\s*|\s+)/,
  // 单级数字编号：1. / 1、 / 1) / 1） / `1 `（避免误伤 `2026年` / `5G网络` / `3D视觉`）
  /^\d+\s*(?:[、.．)）]\s*|\s+)/,
  // 中文公文编号：一、 / 二. / （一） / (一) / （1） / (1)
  /^[一二三四五六七八九十百]+\s*[、.．]\s*/,
  /^[（(]\s*(?:[一二三四五六七八九十百]+|\d+)\s*[）)]\s*/,
]

/**
 * 剥离标题文本开头的手写编号。
 *  - 支持连续剥离重复叠加（如 `第1章 第 1 章 项目概述` → `项目概述`）；
 *  - 若剥离后内容为空（整行仅含编号），保留原文本不清空；
 *  - 无手写编号时原样返回（去除首尾多余空白）。
 */
export function stripLeadingHeadingNumber(text: string): string {
  const raw = String(text ?? '')
  let cur = raw.trim()
  if (cur === '') return raw
  for (let pass = 0; pass < 3; pass += 1) {
    let changed = false
    for (const re of LEADING_HEADING_NUMBER_PATTERNS) {
      const m = re.exec(cur)
      if (m != null && m[0].length > 0 && m[0].length < cur.length) {
        cur = cur.slice(m[0].length).trimStart()
        changed = true
        break
      }
    }
    if (!changed) break
  }
  return cur === '' ? raw.trim() : cur
}
