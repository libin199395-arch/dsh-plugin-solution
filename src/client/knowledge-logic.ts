/**
 * 全局知识库纯函数逻辑模块（零 React 依赖，供前端组件与 Node 单元测试直接复用）：
 *  - 多关键词分词（支持半角/全角空格）与跨标题/标签/摘要/原文件名/拼音首字母缩写匹配；
 *  - 零第三方依赖 ICU 拼音首字母提取与通讯录 A-Z # 排序。
 */
import type { KnowledgeItemMeta } from '../api.js'

export const KNOWLEDGE_PRESET_TAGS: readonly string[] = [
  '政务云现状',
  '网络与安全',
  '业主单位概况',
  '政策法规依据',
  '应用系统现状',
  '数据资源现状',
  '运维与服务保障',
]

const KB_PINYIN_COLLATOR: Intl.Collator = (() => {
  try { return new Intl.Collator('zh-Hans-CN-u-co-pinyin') } catch { return new Intl.Collator('zh-CN') }
})()

const KB_PINYIN_ANCHORS: ReadonlyArray<readonly [string, string]> = [
  ['A', '阿'], ['B', '丷'], ['C', '嚓'], ['D', '咑'], ['E', '妸'],
  ['F', '发'], ['G', '旮'], ['H', '哈'], ['J', '丌'], ['K', '咔'],
  ['L', '垃'], ['M', '呣'], ['N', '嗯'], ['O', '喔'], ['P', '妑'],
  ['Q', '七'], ['R', '呥'], ['S', '仨'], ['T', '他'], ['W', '屲'],
  ['X', '夕'], ['Y', '丫'], ['Z', '帀'],
]

const KB_POLYPHONE_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['行业', 'H'], ['调优', 'T'], ['调研', 'T'], ['调整', 'T'], ['调试', 'T'],
  ['长期', 'C'], ['长远', 'C'], ['重保', 'Z'], ['重复', 'C'], ['重新', 'C'],
  ['重庆', 'C'], ['会计', 'K'], ['厦门', 'X'],
]

function kbCharInitial(ch: string): string {
  if (/^[A-Za-z]$/.test(ch)) return ch.toUpperCase()
  const cp = ch.codePointAt(0) ?? 0
  if (cp >= 0xff21 && cp <= 0xff3a) return String.fromCharCode(cp - 0xff21 + 65)
  if (cp >= 0xff41 && cp <= 0xff5a) return String.fromCharCode(cp - 0xff41 + 65)
  if (!/\p{Script=Han}/u.test(ch)) return '#'
  if (KB_PINYIN_COLLATOR.compare(ch, '阿') < 0 || KB_PINYIN_COLLATOR.compare(ch, '咗') > 0) return '#'
  let letter = 'A'
  for (const [L, anchor] of KB_PINYIN_ANCHORS) {
    if (KB_PINYIN_COLLATOR.compare(ch, anchor) >= 0) letter = L
    else break
  }
  return letter
}

export function kbPinyinInitialOf(text: string): string {
  const clean = String(text ?? '').trim().replace(/^[\s([{（【《「『"'“‘·•\-—_]+/, '')
  if (clean === '') return '#'
  for (const [prefix, letter] of KB_POLYPHONE_PREFIXES) {
    if (clean.startsWith(prefix)) return letter
  }
  return kbCharInitial(clean[0])
}

export function kbPinyinInitialsSequenceOf(text: string): string {
  const clean = String(text ?? '').trim()
  if (clean === '') return ''
  let out = ''
  let i = 0
  while (i < clean.length) {
    let matched = false
    for (const [prefix, letter] of KB_POLYPHONE_PREFIXES) {
      if (clean.startsWith(prefix, i)) {
        out += letter
        const second = kbCharInitial(prefix[1])
        if (second !== '#') out += second
        i += prefix.length
        matched = true
        break
      }
    }
    if (matched) continue
    const ch = clean[i]
    const init = kbCharInitial(ch)
    if (init !== '#') out += init
    else if (/^[0-9]$/.test(ch)) out += ch
    i += 1
  }
  return out.toLowerCase()
}

export function compareKnowledgeItemsByPinyin(
  a: Pick<KnowledgeItemMeta, 'id' | 'title'>,
  b: Pick<KnowledgeItemMeta, 'id' | 'title'>,
): number {
  const la = kbPinyinInitialOf(a.title)
  const lb = kbPinyinInitialOf(b.title)
  const ra = la.length === 1 && la >= 'A' && la <= 'Z' ? la.charCodeAt(0) - 65 : 26
  const rb = lb.length === 1 && lb >= 'A' && lb <= 'Z' ? lb.charCodeAt(0) - 65 : 26
  if (ra !== rb) return ra - rb
  const c = KB_PINYIN_COLLATOR.compare(a.title, b.title)
  return c !== 0 ? c : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

export function splitKnowledgeSearchTerms(raw: string): string[] {
  return String(raw ?? '').trim().toLowerCase().split(/[\s\u3000]+/).filter((t) => t !== '')
}

export function matchesKnowledgeSearchTerms(
  item: Pick<KnowledgeItemMeta, 'id' | 'title' | 'tags' | 'summary' | 'rawFileName' | 'sourceProjectName'>,
  terms: readonly string[],
  fullTextHit?: boolean,
): boolean {
  if (terms.length === 0) return true
  if (fullTextHit === true) return true
  const pyInit = kbPinyinInitialsSequenceOf(item.title)
  const tagStr = Array.isArray(item.tags) ? item.tags.join(' ') : ''
  const hay = [
    item.title,
    pyInit,
    tagStr,
    item.summary,
    item.rawFileName ?? '',
    item.sourceProjectName ?? '',
    item.id,
  ].filter((x) => x !== '').join(' ').toLowerCase()
  return terms.every((tk) => hay.includes(tk))
}
