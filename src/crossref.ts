/**
 * 跨对话取材检查：所有对话住在同一个工作区（`<工作区根>/对话/<日期>_<名称>/`），
 * 于是 A 对话的产物里引用 B 对话的文件路径时，这条引用「看起来完全合法、实际是串项目」。
 * 这里在判定阶段把它挑出来，理由可直接当返工意见用。
 *
 * 职责边界（别越过）：纯逻辑 —— 不碰路由、不碰 driver、不读盘、不抛错。
 * 只认文本里写出来的路径与目录名，判断不了「这份材料到底算不算本项目」—— 那是人的事。
 *
 * 约定（改之前先读）：
 *  1. 切分是简化版：路径里带中文或空格极罕见，所以先按空白与中文标点切段，再在段内找起点。
 *     一个 token 只取一个候选（从最靠前的起点截到 token 末尾），不追求万能识别。
 *  2. 一切比较不区分大小写（Windows），但 target 保留原文大小写 —— 它是给人看的。
 *  3. 当前对话自己的路径 = 正常自引用，一律放过；`..` 必须解析后真跳出对话才算 parent。
 *  4. 同类命中按 target 去重：同一处引用写三遍也只报一次。
 *  5. 别的对话目录名若只出现在已报过的路径里，不再单报一条 dialog —— 那是同一处引用。
 */

/** 一条跨对话引用。 */
export interface ForeignRef {
  /** 命中的原文片段（截前后各 40 字） */
  excerpt: string
  /** 被引用路径/目录名的绝对或相对形态（尽力规范化，取不到就原样） */
  target: string
  /** 'path' = 绝对路径；'dialog' = 别的对话目录名；'parent' = 指向对话外的上级引用 */
  kind: 'path' | 'dialog' | 'parent'
}

/** 一次检查的结论：refs 为空即 ok。 */
export interface CrossRefReport {
  ok: boolean
  refs: ForeignRef[]
  /** 供返工理由直接用的中文句子（每条一句，最多 5 条） */
  reasons: string[]
}

/** excerpt 前后各截多少字。 */
const EXCERPT_PAD = 40

/** reasons 上限：理由一长就没人看，只留前几条。 */
const MAX_REASONS = 5

/** 目录名长度下限：「方案」「材料」这类短词在正文里到处都是，属误伤。 */
const MIN_DIALOG_NAME = 4

/** 候选在原文里的位置，用于判断「这个名字是不是已经包含在某条路径里了」。 */
interface Span {
  start: number
  end: number
}

/**
 * 切分字符：空白 + 中文标点 + 成对括号与引号。
 *
 * 注意 `:` **不在**其中（盘符要用），全角 `：` 在；`/` 与 `\` 也在（它们是路径本身）。
 * 每次调用新建实例，避免共享 lastIndex。
 */
function breakRe(): RegExp {
  return /[\s,，。；;、（）()「」【】〔〕《》〈〉“”‘’'"`<>|：！!？?\[\]{}]+/g
}

/** 按切分字符把文本切成 token，保留每段在原文里的起点（excerpt 要用）。 */
function tokensOf(text: string): Array<{ start: number; text: string }> {
  const out: Array<{ start: number; text: string }> = []
  const rx = breakRe()
  let pos = 0
  let m: RegExpExecArray | null = rx.exec(text)
  while (m != null) {
    if (m.index > pos) out.push({ start: pos, text: text.slice(pos, m.index) })
    pos = m.index + m[0].length
    m = rx.exec(text)
  }
  if (pos < text.length) out.push({ start: pos, text: text.slice(pos) })
  return out
}

/** 盘符形态：`C:` 或 `C:/xxx`。 */
const DRIVE_HEAD = /^([A-Za-z]:)(?:\/([\s\S]*))?$/

/** UNC 形态：`//server/share/xxx`。 */
const UNC_HEAD = /^\/\/([^/]+)\/([^/]+)(?:\/([\s\S]*))?$/

/**
 * 规范化成「斜杠形态 + 解析掉 . 与 ..」，保留大小写。
 *
 * 锚点（盘符 / UNC 共享名 / 根）之内的 `..` 会真的回退，越过锚点就停住 ——
 * Windows 不会把 `C:\` 的上级变成别的盘，UNC 同理。
 */
function normalizePath(input: string): string {
  const raw = input.trim().replace(/\\/g, '/')
  if (raw === '') return ''

  let head = ''
  let rest = raw
  let abs = false
  const drive = DRIVE_HEAD.exec(raw)
  const unc = UNC_HEAD.exec(raw)
  if (drive != null) {
    head = drive[1]
    rest = drive[2] ?? ''
    abs = true
  } else if (unc != null) {
    head = '//' + unc[1] + '/' + unc[2]
    rest = unc[3] ?? ''
    abs = true
  } else if (raw.startsWith('/')) {
    abs = true
  }

  const parts: string[] = []
  for (const seg of rest.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0) parts.pop()
      continue
    }
    parts.push(seg)
  }

  const body = parts.join('/')
  if (head !== '') return body === '' ? head + '/' : head + '/' + body
  if (abs) return body === '' ? '/' : '/' + body
  return body
}

/**
 * 把引用文本解析成绝对形态；解析不出来返回 null（调用方按「拿不到」处理）。
 *
 * 相对形态一律以当前对话目录为基准 —— 产物里的相对路径本来就是这个含义。
 */
function resolvePath(dialog: string, raw: string): string | null {
  const p = raw.trim().replace(/\\/g, '/')
  if (p === '') return null
  if (/^[A-Za-z]:(\/|$)/.test(p) || p.startsWith('/')) return normalizePath(p)
  const base = normalizePath(dialog)
  if (base === '') return null
  return normalizePath(base + '/' + p)
}

/** p 是否在 root 之内（含相等）。带分隔符比较，`对话2` 不能冒充 `对话` 的子路径。 */
function isUnder(root: string, p: string): boolean {
  if (root === '') return false
  const r = root.toLowerCase()
  const q = p.toLowerCase()
  if (q === r) return true
  return q.startsWith(r.endsWith('/') ? r : r + '/')
}

/**
 * 一段 token 里候选路径的起点；-1 = 这 token 没有路径。
 *
 * 判序有讲究：
 *  - 以 `..` / `.` 开头的整段都算候选（相对路径只能整段解析）；
 *  - 盘符要求前面不是字母，否则 `http://x` 里的 `p:/` 会被当成 `P:` 盘；
 *  - UNC 的 `\\` 可以在段中出现（前面粘了汉字）；
 *  - 其余含 `../` 的整段交给解析器判断（`a/../b` 这种）。
 */
function candidateStartOf(token: string): number {
  if (/^\.\.?[\\/]/.test(token)) return 0
  const drive = /(?<![A-Za-z])[A-Za-z]:[\\/]/.exec(token)
  if (drive != null) return drive.index
  const unc = token.indexOf('\\\\')
  if (unc >= 0) return unc
  if (/\.\.[\\/]/.test(token)) return 0
  return -1
}

/** 命中处的原文片段：前后各 40 字，换行压成空格，免得理由里出现多行。 */
function excerptAt(text: string, start: number, end: number): string {
  const from = Math.max(0, start - EXCERPT_PAD)
  const to = Math.min(text.length, end + EXCERPT_PAD)
  return text.slice(from, to).replace(/\s+/g, ' ').trim()
}

/** 一条引用对应的一句返工理由。 */
function reasonOf(ref: ForeignRef): string {
  if (ref.kind === 'parent') return '引用了对话目录之外的路径：' + ref.target
  if (ref.kind === 'dialog') return '引用了别的对话的目录：' + ref.target + '（跨对话取材，改为引用本项目材料或删掉）'
  return '引用了别的对话的产物：' + ref.target + '（跨对话取材，改为引用本项目材料或删掉）'
}

/**
 * 找出文本里跨对话取材的引用。
 *
 * @param input.text 待检查的产物正文（空文本直接放过）
 * @param input.dialog 当前对话目录绝对路径
 * @param input.dialogsRoot 对话根目录绝对路径；空则只查 `..` 与目录名（没根就说不清「哪个是本项目」）
 * @param input.otherDialogNames 其它对话的目录名（可选，用于识别「只写目录名」的引用）
 */
export function findForeignRefs(input: {
  text: string
  dialog: string
  dialogsRoot: string
  otherDialogNames?: string[]
}): CrossRefReport {
  const text = input.text ?? ''
  if (text.trim() === '') return { ok: true, refs: [], reasons: [] }

  const dialogKey = normalizePath(input.dialog ?? '')
  const rootKey = normalizePath(input.dialogsRoot ?? '')
  const refs: ForeignRef[] = []
  const seen = new Set<string>()
  const spans: Span[] = []

  /** 去重后收下一条；路径类命中顺手记下原文位置，供目录名判定避重。 */
  const keep = (ref: ForeignRef, span?: Span): void => {
    const key = ref.target.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    refs.push(ref)
    if (span != null) spans.push(span)
  }

  // 1. 绝对路径与 `..` 上跳：逐 token 找候选
  for (const token of tokensOf(text)) {
    const at = candidateStartOf(token.text)
    if (at < 0) continue

    const raw = token.text.slice(at)
    const resolved = resolvePath(input.dialog ?? '', raw)
    if (resolved == null) continue

    // 当前对话自己的产物：正常自引用，放过（比较不区分大小写）
    if (isUnder(dialogKey, resolved)) continue

    const span: Span = { start: token.start + at, end: token.start + token.text.length }
    const excerpt = excerptAt(text, span.start, span.end)

    // 落在对话根之下却是别人的目录 → 跨对话取材
    if (rootKey !== '' && isUnder(rootKey, resolved)) {
      keep({ excerpt, target: resolved, kind: 'path' }, span)
      continue
    }

    // 含 `..` 且解析后跳出当前对话（没 dialog 就判断不了「跳出」）
    if (dialogKey !== '' && /(^|[\\/])\.\.([\\/]|$)/.test(raw)) {
      keep({ excerpt, target: resolved, kind: 'parent' }, span)
    }
  }

  // 2. 只写目录名的引用：别处对话的名字出现在正文里
  const curName = dialogKey === '' ? '' : dialogKey.slice(dialogKey.lastIndexOf('/') + 1).toLowerCase()
  const lowerText = text.toLowerCase()
  const names = Array.isArray(input.otherDialogNames) ? input.otherDialogNames : []
  for (const item of names) {
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (name.length < MIN_DIALOG_NAME) continue
    const lower = name.toLowerCase()
    if (lower === curName) continue

    const idx = lowerText.indexOf(lower)
    if (idx < 0) continue

    // 命中处其实是当前对话名（`……_甲` 只是 `……_甲方` 的前缀）：宁可漏报也不误判成本项目串项目
    if (curName !== '' && lowerText.startsWith(curName, idx)) continue

    // 名字只出现在已报过的路径里 → 已经有更精确的 path 报告，不重复占理由名额
    if (spans.some((s) => idx < s.end && idx + name.length > s.start)) continue

    keep({ excerpt: excerptAt(text, idx, idx + name.length), target: name, kind: 'dialog' })
  }

  return { ok: refs.length === 0, refs, reasons: refs.slice(0, MAX_REASONS).map(reasonOf) }
}
