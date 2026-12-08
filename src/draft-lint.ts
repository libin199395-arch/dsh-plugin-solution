/**
 * 写手落盘即时确定性校验（core 层，Prompt 189）。
 *
 * 特点：0 Token、0 外部进程、纯 TS 毫秒级同步执行，供 `tools/post-execute` 瀑布钩子实时调用，
 * 将常见的「事后打回重跑」前移为「同会话当场自修」。
 */
import { recalculateMarkdownTables } from './formula.js'

export type DraftLintCode =
  | 'TEMPLATE_PLACEHOLDER'
  | 'LEADING_HEADING'
  | 'FORMULA_ERROR'
  | 'SHORT_DRAFT'

export interface DraftLintIssue {
  code: DraftLintCode
  message: string
  detail?: string
}

export interface DraftLintOptions {
  /** 有效正文最小字节数（剔除空白后，UTF-8 字节），默认 100；传 0 可禁用 */
  minBytes?: number
  /** 是否禁止正文首行出现 # / ## 级大标题，默认 true */
  disallowLeadingHeading?: boolean
}

const FORMULA_ERROR_TOKENS = ['#DIV/0!', '#REF!', '#CYCLE!', '#NUM!', '#VALUE!', '#NAME?'] as const

/**
 * 去除代码围栏（``` / ~~~）与行内反引号片段（保留换行数），避免把代码示例里的
 * `{{var}}`、`TBD` 或 `#REF!` 误判为正文残留占位符/公式错误。
 */
function stripCodeRegions(markdown: string): string {
  const lines = markdown.split(/\r?\n/)
  const out: string[] = []
  let fenceChar = ''
  let fenceLen = 0

  for (const line of lines) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (fenceChar === '') {
      if (m != null) {
        fenceChar = m[1][0]
        fenceLen = m[1].length
        out.push('')
        continue
      }
      // 剥离行内反引号片段（保留非代码部分）
      out.push(line.replace(/`[^`\r\n]*`/g, ' '))
    } else {
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`)
      if (closeRe.test(line)) {
        fenceChar = ''
        fenceLen = 0
      }
      out.push('')
    }
  }
  return out.join('\n')
}

/**
 * 对刚落盘的 Markdown 草稿执行 4 项确定性检查：
 *  1. 残留模板占位符：`{{...}}`、`【待补充】`、`[待补充]`、`TBD`（豁免代码块内示例）；
 *  2. 首行大标题违规：正文首个非空行出现 `# ` 或 `## ` 级大标题；
 *  3. 表格公式坏值：复用 `recalculateMarkdownTables` 校验带公式表格并扫描残留公式错误标记；
 *  4. 异常短稿拦截：剔除空白后有效正文小于阈值（默认 100 字节）。
 */
export function lintWrittenDraft(markdown: string, opts?: DraftLintOptions): DraftLintIssue[] {
  const raw = String(markdown ?? '')
  const issues: DraftLintIssue[] = []
  const minBytes = typeof opts?.minBytes === 'number' && Number.isFinite(opts.minBytes)
    ? Math.max(0, Math.floor(opts.minBytes))
    : 100
  const disallowLeadingHeading = opts?.disallowLeadingHeading !== false

  const prose = stripCodeRegions(raw)

  // 1) 残留模板占位符（跳过代码块与行内代码）
  const placeholderHits: string[] = []
  const addHit = (token: string): void => {
    const clean = token.trim()
    if (clean !== '' && !placeholderHits.includes(clean) && placeholderHits.length < 6) {
      placeholderHits.push(clean)
    }
  }
  for (const m of prose.matchAll(/\{\{[^{}\r\n]{1,80}\}\}/g)) addHit(m[0])
  for (const m of prose.matchAll(/【待补充】|\[待补充\]/g)) addHit(m[0])
  for (const m of prose.matchAll(/\bTBD\b/gi)) addHit(m[0])
  if (placeholderHits.length > 0) {
    issues.push({
      code: 'TEMPLATE_PLACEHOLDER',
      message: `检测到未替换的模板占位符或待补充标记：${placeholderHits.join('、')}，请补全真实内容后再保存`,
      detail: placeholderHits.join(', '),
    })
  }

  // 2) 首行大标题违规（首个非空行出现 # / ## 级标题）
  if (disallowLeadingHeading) {
    const firstLine = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== '')
    if (firstLine != null && /^#{1,2}\s+\S/.test(firstLine)) {
      issues.push({
        code: 'LEADING_HEADING',
        message: '正文首行不应出现 # / ## 级大标题（合稿时会自动编排章节标题），请删除或降级为三级及以下标题',
        detail: firstLine.slice(0, 80),
      })
    }
  }

  // 3) 表格公式坏值（调用 formula.ts 重算校验 + 扫描非代码区残留错误标记）
  const recalc = recalculateMarkdownTables(raw)
  const formulaErrs: string[] = []
  for (const err of recalc.errors) {
    const item = `表#${err.tableIndex + 1} ${err.coord}（${err.error}）`
    if (!formulaErrs.includes(item) && formulaErrs.length < 8) formulaErrs.push(item)
  }
  const proseAfterRecalc = stripCodeRegions(recalc.text)
  for (const tok of FORMULA_ERROR_TOKENS) {
    if (proseAfterRecalc.includes(tok) && !formulaErrs.some((x) => x.includes(tok))) {
      formulaErrs.push(tok)
    }
  }
  if (formulaErrs.length > 0) {
    issues.push({
      code: 'FORMULA_ERROR',
      message: `检测到表格公式计算错误：${formulaErrs.join('、')}，请修正公式引用或除数后重新保存`,
      detail: formulaErrs.join(', '),
    })
  }

  // 4) 异常短稿拦截（剔除纯空白后按 UTF-8 字节数计）
  if (minBytes > 0) {
    const compact = raw.replace(/\s+/g, '')
    const effectiveBytes = Buffer.byteLength(compact, 'utf8')
    if (effectiveBytes < minBytes) {
      issues.push({
        code: 'SHORT_DRAFT',
        message: `正文有效内容过短（去空白后仅 ${effectiveBytes} 字节，低于 ${minBytes} 字节阈值），请补充完整实质内容`,
        detail: `${effectiveBytes}/${minBytes}`,
      })
    }
  }

  return issues
}

/** 渲染简洁清晰的写后自检反馈文案（附加至 tools/post-execute 上下文） */
export function formatDraftLintFeedback(issues: readonly DraftLintIssue[]): string {
  if (issues.length === 0) return ''
  const lines = [
    '[工作台写后自检提示]',
    '刚落盘的正文命中以下确定性检查项，请在当前会话直接修正并重新保存，完成后再结束本节：',
    ...issues.map((it, idx) => `${idx + 1}. [${it.code}] ${it.message}`),
  ]
  return lines.join('\n')
}
