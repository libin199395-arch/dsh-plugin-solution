/**
 * P2「对话背景」摘要（v0.37.0）：把一段会话日志压成派工包能吃的几段文字。
 *
 * 口径（老板 2026-11-21 拍板）：
 *  - 只摘**用户原话** + AI 回复里的**正文结论**，不要推理过程、不要工具调用；
 *  - 有损就是要明说"可能有损失"，写手别把它当事实依据；
 *  - 硬上限（默认 3k 字），宁可少摘几条，也不要把上下文撑爆。
 *
 * 纯函数：不碰 fs、不 import 任何运行期模块 —— `test/chatctx.mjs` 直接 import 本文件
 * （Node 24 类型擦除，和 redline/tablediff 同一套约束）。
 */

/** 表格单元格标记写作规范摘要（纯常量，供对话上下文与提示词复用，与 tablemerge.ts 解析口径一致） */
export const TABLE_WRITING_SPEC_HINT = [
  '表格单元格受支持标记（预览与 DOCX/PDF 导出均自动剥离）：',
  '- 合并：`【合并左】`（横向跨列）、`【合并上】`（纵向跨行）、`【不合并】`（关闭该列自动纵向合并）；',
  '- 底纹：`【底纹=#RRGGBB】`（如 `【底纹=#7F7F7F】`、`【底纹=#D9D9D9】`）或语义色 `浅灰`/#D9D9D9、`中灰`/#BFBFBF、`深灰`/#7F7F7F、`浅蓝`/#D9E1F2、`浅绿`/#E2EFDA、`浅黄`/#FFF2CC、`浅红`/#FCE4D6、`无`；甘特图进度格优先使用 `【底纹=#7F7F7F】`；',
  '- 框线与样式：`【框线=上:双,下:双,左:无,右:无】`、`【对齐=左|中|右】`、`【垂直=顶|中|底】`、`【字体=黑体】`、`【字号=9pt】`。',
].join('\n')

/** 一条消息抽出来的纯文本（图片/工具/推理全部丢掉） */
export interface ChatItem {
  role: 'user' | 'assistant'
  text: string
}

export interface ChatSummaryOptions {
  /** 输出总字符上限，默认 3000 */
  maxChars?: number
  /** 最多取最近多少条用户消息，默认 12 */
  maxUser?: number
  /** 单条用户消息截断，默认 400 */
  perUser?: number
  /** 单条 AI 结论截断，默认 300 */
  perAssistant?: number
}

const DEFAULT_OPTS = { maxChars: 3000, maxUser: 12, perUser: 400, perAssistant: 300 }

/** 折叠空白：连续空行/行内多空格压成一个空格、行首行尾空格去掉，段落感只靠 bullet 保留 */
export function squeeze(text: string): string {
  return text.replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 截断到 n 个字符（不切在代理对中间：看起来像 emoji 的尾巴直接丢掉） */
export function clip(text: string, n: number): string {
  if (n <= 0) return ''
  if (text.length <= n) return text
  let cut = text.slice(0, n)
  const last = cut.charCodeAt(cut.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1)
  return cut.replace(/\s+$/, '') + '…'
}

/** 消息 content → 纯文本（只认 type==='text'；reasoning / tool / image 一律跳过） */
function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const out: string[] = []
  for (const part of content) {
    if (part == null || typeof part !== 'object') continue
    const p = part as { type?: unknown; text?: unknown }
    if (p.type !== 'text') continue
    if (typeof p.text === 'string' && p.text.trim() !== '') out.push(p.text)
  }
  return out.join('\n')
}

/**
 * 事件 → 有序对话项。
 * 事件形状（实测 2026-11-21）：user/message 的正文在 `data.content[]`；
 * assistant/message 的正文在 `data.message.content[]`（含 reasoning，必须跳过）。
 */
export function chatItemsOf(events: readonly unknown[]): ChatItem[] {
  const out: ChatItem[] = []
  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    const e = raw as { type?: unknown; data?: Record<string, unknown> }
    if (e.type === 'user/message') {
      const text = squeeze(textOfContent(e.data?.content))
      if (text !== '') out.push({ role: 'user', text })
      continue
    }
    if (e.type === 'assistant/message') {
      const msg = e.data?.message as { content?: unknown } | undefined
      const text = squeeze(textOfContent(msg?.content))
      if (text !== '') out.push({ role: 'assistant', text })
    }
  }
  return out
}

/**
 * 会话 → 派工包里的「对话背景」段（空串 = 没东西可摘，调用方就不要加这一段）。
 *
 * 取最近 `maxUser` 条用户消息，每条后面跟至多一条 AI 结论（该轮最后一条非空 assistant）。
 * 超长从**最早**开始砍：近因比远因重要。
 */
export function summarizeChat(events: readonly unknown[], opts: ChatSummaryOptions = {}): string {
  const o = { ...DEFAULT_OPTS, ...opts }
  const items = chatItemsOf(events)
  const userIdxs: number[] = []
  for (let i = 0; i < items.length; i += 1) if (items[i].role === 'user') userIdxs.push(i)
  if (userIdxs.length === 0) return ''

  const keep = userIdxs.slice(Math.max(0, userIdxs.length - o.maxUser))
  const lines: string[] = []
  for (const ui of keep) {
    lines.push('- 你说过：' + clip(items[ui].text, o.perUser))
    // 这一轮的 AI 结论 = 下一个用户消息之前最后一条 assistant
    let lastAssistant = ''
    for (let j = ui + 1; j < items.length && items[j].role !== 'user'; j += 1) {
      if (items[j].role === 'assistant') lastAssistant = items[j].text
    }
    if (lastAssistant !== '') lines.push('  - 当时的结论：' + clip(lastAssistant, o.perAssistant))
  }
  let body = lines.join('\n')
  // 超长：从最早的整条用户消息开始丢（不是从中间切，保证每条都完整）
  while (body.length > o.maxChars && lines.length > 1) {
    lines.splice(0, 2) // 一条用户 + 它可能的结论
    if (lines.length > 0 && lines[0].startsWith('  - ')) lines.splice(0, 1)
    body = lines.join('\n')
  }
  if (body.length > o.maxChars) body = clip(body, o.maxChars)
  return body
}
