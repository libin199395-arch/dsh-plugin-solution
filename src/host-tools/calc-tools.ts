/**
 * 纯 TS 只读财务/数学计算与目标求解工具 `solution_eval_calc`（adapter 层）。
 *
 * 复用 `src/formula.ts` 的词法器、财务函数（NPV / IRR）与精度舍入函数：
 *  - 零第三方运行时依赖，严禁 `eval` / `new Function` / 文件系统 / 网络访问；
 *  - 支持三种模式：`expressions`（批量参数化算式）、`series`（多期财务序列推演与 Markdown 预览）、
 *    `goal_seek`（均匀采样变号区间定位 + 二分法目标反推求解）。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import {
  cleanFloat,
  computeIrr,
  computeNpv,
  roundDownTowardZero,
  roundHalfAwayFromZero,
  roundUpAwayFromZero,
  tokenizeFormula,
  type FormulaErrorCode,
  type Token,
} from '../formula.js'
import { assertNotScopedSubagent, textBlock } from './shared.js'

export const CALC_MAX_PERIODS = 60
export const CALC_MAX_EXPRESSIONS = 80
export const CALC_MAX_ITERATIONS = 120
export const CALC_MAX_EXPR_CHARS = 2000
const CALC_MAX_AST_DEPTH = 64
const CALC_MAX_SERIES_LEN = 2000
const CALC_GOAL_SEEK_SAMPLES = 64

type CalcAst =
  | { kind: 'num'; value: number }
  | { kind: 'bool'; value: boolean }
  | { kind: 'var'; name: string }
  | { kind: 'unary'; op: '+' | '-'; expr: CalcAst }
  | { kind: 'percent'; expr: CalcAst }
  | { kind: 'binary'; op: string; left: CalcAst; right: CalcAst }
  | { kind: 'call'; name: string; args: CalcAst[] }
  | { kind: 'array'; items: CalcAst[] }

type CalcVal = number | boolean | number[]

interface CalcEvalEnv {
  getVar: (name: string) => CalcVal | undefined
  getPrev?: (name: string, lag: number) => number | undefined
}

export interface CalcExpressionSpec {
  name: string
  expr: string
  decimals?: number
}

export interface CalcSeriesRowSpec {
  name: string
  expr: string
  decimals?: number
  includeTotal?: boolean
  totalMode?: 'sum' | 'last' | 'none'
}

export interface CalcGoalSeekSpec {
  variable: string
  targetExpr: string
  targetValue: number
  min: number
  max: number
  tolerance?: number
  maxIter?: number
  decimals?: number
}

export interface CalcExpressionOutputItem {
  name: string
  value: number
  formatted: string
}

export interface CalcSeriesRowOutput {
  name: string
  values: number[]
  total?: number
  totalMode: 'sum' | 'last' | 'none'
}

export interface CalcSummaryOutputItem {
  name: string
  value: number
  formatted: string
}

export interface CalcExpressionsResult {
  ok: true
  mode: 'expressions'
  results: CalcExpressionOutputItem[]
  values: Record<string, number>
}

export interface CalcSeriesResult {
  ok: true
  mode: 'series'
  periods: number
  rows: CalcSeriesRowOutput[]
  summary: CalcSummaryOutputItem[]
  markdownTable: string
}

export interface CalcGoalSeekResult {
  ok: true
  mode: 'goal_seek'
  converged: boolean
  variable: string
  targetExpr: string
  targetValue: number
  solution?: number
  achievedValue?: number
  error?: number
  iterations: number
  bracketNote?: string
  endpoints: {
    min: number
    minValue?: number
    max: number
    maxValue?: number
  }
  periods?: number
  rows?: CalcSeriesRowOutput[]
  summary?: CalcSummaryOutputItem[]
  results?: CalcExpressionOutputItem[]
  markdownTable?: string
}

export type CalcEvalResult =
  | CalcExpressionsResult
  | CalcSeriesResult
  | CalcGoalSeekResult
  | { ok: false; mode?: string; error: string }

function parseCalcAst(expr: string): { ok: true; ast: CalcAst } | { ok: false; error: string } {
  const raw = String(expr ?? '').trim()
  if (raw === '') return { ok: false, error: '表达式不能为空' }
  if (raw.length > CALC_MAX_EXPR_CHARS) {
    return { ok: false, error: `表达式长度超过上限（${CALC_MAX_EXPR_CHARS} 字符）` }
  }
  const toks = tokenizeFormula(raw, { allowUnicodeIdent: true, allowBrackets: true })
  if (typeof toks === 'string') {
    return { ok: false, error: `表达式词法错误（${toks}）：${raw}` }
  }
  let pos = 0
  let depth = 0
  let parseErr: string | null = null

  const peek = (): Token => toks[pos] ?? { kind: 'eof', text: '', pos: raw.length }
  const next = (): Token => {
    const t = peek()
    if (pos < toks.length) pos += 1
    return t
  }
  const enter = (): boolean => {
    depth += 1
    if (depth > CALC_MAX_AST_DEPTH) {
      parseErr = `表达式嵌套深度超过上限（${CALC_MAX_AST_DEPTH}）`
      return false
    }
    return true
  }
  const leave = (): void => { depth -= 1 }

  const parseComparison = (): CalcAst => {
    if (!enter()) return { kind: 'num', value: 0 }
    try {
      let left = parseAddSub()
      while (parseErr == null && peek().kind === 'op' && ['=', '<>', '!=', '<', '<=', '>', '>='].includes(peek().text)) {
        const op = next().text
        const right = parseAddSub()
        left = { kind: 'binary', op, left, right }
      }
      return left
    } finally { leave() }
  }
  const parseAddSub = (): CalcAst => {
    if (!enter()) return { kind: 'num', value: 0 }
    try {
      let left = parseMulDiv()
      while (parseErr == null && peek().kind === 'op' && (peek().text === '+' || peek().text === '-')) {
        const op = next().text
        const right = parseMulDiv()
        left = { kind: 'binary', op, left, right }
      }
      return left
    } finally { leave() }
  }
  const parseMulDiv = (): CalcAst => {
    if (!enter()) return { kind: 'num', value: 0 }
    try {
      let left = parseUnary()
      while (parseErr == null && peek().kind === 'op' && (peek().text === '*' || peek().text === '/')) {
        const op = next().text
        const right = parseUnary()
        left = { kind: 'binary', op, left, right }
      }
      return left
    } finally { leave() }
  }
  const parseUnary = (): CalcAst => {
    if (!enter()) return { kind: 'num', value: 0 }
    try {
      if (peek().kind === 'op' && (peek().text === '+' || peek().text === '-')) {
        const op = next().text as '+' | '-'
        const inner = parseUnary()
        return { kind: 'unary', op, expr: inner }
      }
      return parsePower()
    } finally { leave() }
  }
  const parsePower = (): CalcAst => {
    if (!enter()) return { kind: 'num', value: 0 }
    try {
      let left = parsePostfix()
      while (parseErr == null && peek().kind === 'op' && peek().text === '^') {
        next()
        const right = parseUnary()
        left = { kind: 'binary', op: '^', left, right }
      }
      return left
    } finally { leave() }
  }
  const parsePostfix = (): CalcAst => {
    let node = parsePrimary()
    while (parseErr == null && peek().kind === 'percent') {
      next()
      node = { kind: 'percent', expr: node }
    }
    return node
  }
  const parsePrimary = (): CalcAst => {
    if (parseErr != null) return { kind: 'num', value: 0 }
    const t = peek()
    if (t.kind === 'num') {
      next()
      const n = Number(t.text)
      if (!Number.isFinite(n)) {
        parseErr = `非法数值字面量：${t.text}`
        return { kind: 'num', value: 0 }
      }
      return { kind: 'num', value: n }
    }
    if (t.kind === 'bool') {
      next()
      return { kind: 'bool', value: t.text === 'TRUE' }
    }
    if (t.kind === 'lparen') {
      next()
      const inner = parseComparison()
      if (parseErr != null) return inner
      if (peek().kind !== 'rparen') {
        parseErr = `缺少右括号：${raw}`
        return { kind: 'num', value: 0 }
      }
      next()
      return inner
    }
    if (t.kind === 'lbracket') {
      if (!enter()) return { kind: 'num', value: 0 }
      try {
        next()
        const items: CalcAst[] = []
        if (peek().kind !== 'rbracket') {
          while (parseErr == null) {
            items.push(parseComparison())
            if (peek().kind === 'comma') {
              next()
              continue
            }
            break
          }
        }
        if (parseErr != null) return { kind: 'num', value: 0 }
        if (peek().kind !== 'rbracket') {
          parseErr = `数组字面量缺少右方括号 "]"：${raw}`
          return { kind: 'num', value: 0 }
        }
        next()
        return { kind: 'array', items }
      } finally { leave() }
    }
    if (t.kind === 'ident') {
      next()
      if (peek().kind === 'lparen') {
        next()
        const args: CalcAst[] = []
        if (peek().kind !== 'rparen') {
          while (parseErr == null) {
            args.push(parseComparison())
            if (peek().kind === 'comma') {
              next()
              continue
            }
            break
          }
        }
        if (parseErr != null) return { kind: 'num', value: 0 }
        if (peek().kind !== 'rparen') {
          parseErr = `函数 ${t.text} 缺少右括号`
          return { kind: 'num', value: 0 }
        }
        next()
        return { kind: 'call', name: t.text.toUpperCase(), args }
      }
      return { kind: 'var', name: t.text }
    }
    parseErr = `语法错误（意外符号 "${t.text || 'EOF'}"）：${raw}`
    return { kind: 'num', value: 0 }
  }

  if (peek().kind === 'eof') return { ok: false, error: '表达式不能为空' }
  const ast = parseComparison()
  if (parseErr != null) return { ok: false, error: parseErr }
  if (peek().kind !== 'eof') {
    return { ok: false, error: `表达式末尾存在多余符号 "${peek().text}"：${raw}` }
  }
  return { ok: true, ast }
}

function asNumber(v: CalcVal, ctxLabel: string): number {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error(`${ctxLabel} 产生非有限数值`)
    return v
  }
  if (typeof v === 'boolean') return v ? 1 : 0
  throw new Error(`${ctxLabel} 期望标量数值，但得到数组序列（请使用 SUM / AVERAGE / LAST / FIRST / MIN / MAX / NPV / IRR / PAYBACK 等聚合函数处理序列）`)
}

function asBool(v: CalcVal): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  return v.length > 0
}

function flattenNumbers(vals: CalcVal[], fnName: string): number[] {
  const out: number[] = []
  for (const v of vals) {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (!Number.isFinite(x)) throw new Error(`${fnName} 包含非有限数值`)
        out.push(x)
      }
    } else {
      out.push(asNumber(v, fnName))
    }
    if (out.length > CALC_MAX_SERIES_LEN) {
      throw new Error(`${fnName} 元素数量超过上限（${CALC_MAX_SERIES_LEN}）`)
    }
  }
  return out
}

function isFormulaErrorObj(v: number | { kind: 'error'; code: FormulaErrorCode }): v is { kind: 'error'; code: FormulaErrorCode } {
  return typeof v === 'object' && v != null && v.kind === 'error'
}

function evalCalcAst(node: CalcAst, env: CalcEvalEnv): CalcVal {
  switch (node.kind) {
    case 'num':
      return node.value
    case 'bool':
      return node.value
    case 'var': {
      const hit = env.getVar(node.name)
      if (hit === undefined) {
        throw new Error(`未定义变量或序列名「${node.name}」`)
      }
      return hit
    }
    case 'unary': {
      const val = asNumber(evalCalcAst(node.expr, env), `一元运算 ${node.op}`)
      return node.op === '-' ? -val : val
    }
    case 'percent': {
      const val = asNumber(evalCalcAst(node.expr, env), '百分号运算')
      return val / 100
    }
    case 'binary': {
      const lv = asNumber(evalCalcAst(node.left, env), `二元运算 ${node.op}`)
      const rv = asNumber(evalCalcAst(node.right, env), `二元运算 ${node.op}`)
      switch (node.op) {
        case '+': return lv + rv
        case '-': return lv - rv
        case '*': return lv * rv
        case '/': {
          if (Math.abs(rv) === 0) throw new Error('除数为 0（#DIV/0!）')
          const q = lv / rv
          if (!Number.isFinite(q)) throw new Error('除法产生非有限数值')
          return q
        }
        case '^': {
          const p = Math.pow(lv, rv)
          if (!Number.isFinite(p)) throw new Error('幂运算产生非有限数值（#NUM!）')
          return p
        }
        case '=': return Math.abs(lv - rv) < 1e-12
        case '<>':
        case '!=': return Math.abs(lv - rv) >= 1e-12
        case '<': return lv < rv - 1e-12
        case '<=': return lv <= rv + 1e-12
        case '>': return lv > rv + 1e-12
        case '>=': return lv >= rv - 1e-12
        default:
          throw new Error(`不支持的运算符：${node.op}`)
      }
    }
    case 'call':
      return evalCalcCall(node.name, node.args, env)
    case 'array':
      return flattenNumbers(node.items.map((item) => evalCalcAst(item, env)), '数组字面量')
  }
}

function evalCalcCall(name: string, argNodes: CalcAst[], env: CalcEvalEnv): CalcVal {
  // 短路函数与期次延迟引用
  if (name === 'IF') {
    if (argNodes.length < 2 || argNodes.length > 3) throw new Error('IF 需要 2 或 3 个参数：IF(条件, 真值, [假值])')
    const cond = asBool(evalCalcAst(argNodes[0], env))
    if (cond) return evalCalcAst(argNodes[1], env)
    return argNodes.length === 3 ? evalCalcAst(argNodes[2], env) : 0
  }
  if (name === 'AND') {
    if (argNodes.length === 0) throw new Error('AND 至少需要 1 个参数')
    for (const a of argNodes) {
      if (!asBool(evalCalcAst(a, env))) return false
    }
    return true
  }
  if (name === 'OR') {
    if (argNodes.length === 0) throw new Error('OR 至少需要 1 个参数')
    for (const a of argNodes) {
      if (asBool(evalCalcAst(a, env))) return true
    }
    return false
  }
  if (name === 'NOT') {
    if (argNodes.length !== 1) throw new Error('NOT 需要 1 个参数')
    return !asBool(evalCalcAst(argNodes[0], env))
  }
  if (name === 'PREV' || name === 'LAG') {
    if (env.getPrev == null) throw new Error(`${name}() 仅可在 series / goal_seek 多期行表达式中使用`)
    if (name === 'PREV') {
      if (argNodes.length < 1 || argNodes.length > 3) {
        throw new Error('PREV 需要 1–3 个参数：PREV(行名, [首期默认值]) 或 PREV(行名, 滞后期数, 默认值)')
      }
      const target = argNodes[0]
      if (target.kind !== 'var') throw new Error('PREV 第 1 参数必须是行名或输入序列名')
      if (argNodes.length === 3) {
        const lag = Math.trunc(asNumber(evalCalcAst(argNodes[1], env), 'PREV 滞后期数'))
        if (lag < 1 || lag > CALC_MAX_PERIODS) throw new Error(`PREV 滞后期数需在 1–${CALC_MAX_PERIODS} 之间`)
        const fallback = asNumber(evalCalcAst(argNodes[2], env), 'PREV 默认值')
        const prev = env.getPrev(target.name, lag)
        return prev !== undefined ? prev : fallback
      }
      const fallback = argNodes.length === 2 ? asNumber(evalCalcAst(argNodes[1], env), 'PREV 默认值') : 0
      const prev = env.getPrev(target.name, 1)
      return prev !== undefined ? prev : fallback
    }
    if (argNodes.length < 2 || argNodes.length > 3) throw new Error('LAG 需要 2–3 个参数：LAG(行名, 滞后期数, [默认值])')
    const target = argNodes[0]
    if (target.kind !== 'var') throw new Error('LAG 第 1 参数必须是行名或输入序列名')
    const lag = Math.trunc(asNumber(evalCalcAst(argNodes[1], env), 'LAG 滞后期数'))
    if (lag < 1 || lag > CALC_MAX_PERIODS) throw new Error(`LAG 滞后期数需在 1–${CALC_MAX_PERIODS} 之间`)
    const fallback = argNodes.length === 3 ? asNumber(evalCalcAst(argNodes[2], env), 'LAG 默认值') : 0
    const prev = env.getPrev(target.name, lag)
    return prev !== undefined ? prev : fallback
  }

  const args = argNodes.map((a) => evalCalcAst(a, env))

  switch (name) {
    case 'SUM': {
      const nums = flattenNumbers(args, 'SUM')
      let s = 0
      for (const n of nums) s += n
      return s
    }
    case 'AVERAGE':
    case 'AVG': {
      const nums = flattenNumbers(args, name)
      if (nums.length === 0) throw new Error(`${name} 至少需要 1 个数值`)
      let s = 0
      for (const n of nums) s += n
      return s / nums.length
    }
    case 'MIN': {
      const nums = flattenNumbers(args, 'MIN')
      if (nums.length === 0) throw new Error('MIN 至少需要 1 个数值')
      let m = nums[0]
      for (let i = 1; i < nums.length; i += 1) if (nums[i] < m) m = nums[i]
      return m
    }
    case 'MAX': {
      const nums = flattenNumbers(args, 'MAX')
      if (nums.length === 0) throw new Error('MAX 至少需要 1 个数值')
      let m = nums[0]
      for (let i = 1; i < nums.length; i += 1) if (nums[i] > m) m = nums[i]
      return m
    }
    case 'COUNT': {
      const nums = flattenNumbers(args, 'COUNT')
      return nums.length
    }
    case 'ROUND': {
      if (args.length < 1 || args.length > 2) throw new Error('ROUND 需要 1–2 个参数：ROUND(数值, [小数位])')
      const x = asNumber(args[0], 'ROUND')
      const d = args.length === 2 ? asNumber(args[1], 'ROUND 小数位') : 0
      return roundHalfAwayFromZero(x, d)
    }
    case 'ROUNDUP': {
      if (args.length < 1 || args.length > 2) throw new Error('ROUNDUP 需要 1–2 个参数')
      const x = asNumber(args[0], 'ROUNDUP')
      const d = args.length === 2 ? asNumber(args[1], 'ROUNDUP 小数位') : 0
      return roundUpAwayFromZero(x, d)
    }
    case 'ROUNDDOWN': {
      if (args.length < 1 || args.length > 2) throw new Error('ROUNDDOWN 需要 1–2 个参数')
      const x = asNumber(args[0], 'ROUNDDOWN')
      const d = args.length === 2 ? asNumber(args[1], 'ROUNDDOWN 小数位') : 0
      return roundDownTowardZero(x, d)
    }
    case 'ABS': {
      if (args.length !== 1) throw new Error('ABS 需要 1 个参数')
      return Math.abs(asNumber(args[0], 'ABS'))
    }
    case 'SQRT': {
      if (args.length !== 1) throw new Error('SQRT 需要 1 个参数')
      const x = asNumber(args[0], 'SQRT')
      if (x < 0) throw new Error('SQRT 参数不能为负（#NUM!）')
      return Math.sqrt(x)
    }
    case 'POW':
    case 'POWER': {
      if (args.length !== 2) throw new Error(`${name} 需要 2 个参数`)
      const r = Math.pow(asNumber(args[0], name), asNumber(args[1], name))
      if (!Number.isFinite(r)) throw new Error(`${name} 产生非有限数值`)
      return r
    }
    case 'EXP': {
      if (args.length !== 1) throw new Error('EXP 需要 1 个参数')
      const r = Math.exp(asNumber(args[0], 'EXP'))
      if (!Number.isFinite(r)) throw new Error('EXP 溢出（#NUM!）')
      return r
    }
    case 'LN': {
      if (args.length !== 1) throw new Error('LN 需要 1 个参数')
      const x = asNumber(args[0], 'LN')
      if (x <= 0) throw new Error('LN 参数必须大于 0（#NUM!）')
      return Math.log(x)
    }
    case 'LOG10': {
      if (args.length !== 1) throw new Error('LOG10 需要 1 个参数')
      const x = asNumber(args[0], 'LOG10')
      if (x <= 0) throw new Error('LOG10 参数必须大于 0（#NUM!）')
      return Math.log10(x)
    }
    case 'LOG': {
      if (args.length < 1 || args.length > 2) throw new Error('LOG 需要 1–2 个参数')
      const x = asNumber(args[0], 'LOG')
      const base = args.length === 2 ? asNumber(args[1], 'LOG 底数') : 10
      if (x <= 0 || base <= 0 || base === 1) throw new Error('LOG 参数非法（#NUM!）')
      return Math.log(x) / Math.log(base)
    }
    case 'INT':
    case 'FLOOR': {
      if (args.length !== 1) throw new Error(`${name} 需要 1 个参数`)
      return Math.floor(asNumber(args[0], name))
    }
    case 'CEIL':
    case 'CEILING': {
      if (args.length !== 1) throw new Error(`${name} 需要 1 个参数`)
      return Math.ceil(asNumber(args[0], name))
    }
    case 'MOD': {
      if (args.length !== 2) throw new Error('MOD 需要 2 个参数')
      const a = asNumber(args[0], 'MOD')
      const b = asNumber(args[1], 'MOD')
      if (b === 0) throw new Error('MOD 除数为 0（#DIV/0!）')
      return a - b * Math.floor(a / b)
    }
    case 'SIGN': {
      if (args.length !== 1) throw new Error('SIGN 需要 1 个参数')
      const x = asNumber(args[0], 'SIGN')
      return x > 0 ? 1 : (x < 0 ? -1 : 0)
    }
    case 'NPV': {
      if (args.length < 2) throw new Error('NPV 至少需要 2 个参数：NPV(折现率, 现金流序列或各项现金流...)')
      const rate = asNumber(args[0], 'NPV 折现率')
      const flows = flattenNumbers(args.slice(1), 'NPV')
      if (flows.length === 0) throw new Error('NPV 现金流序列不能为空')
      const res = computeNpv(rate, flows)
      if (isFormulaErrorObj(res)) throw new Error(`NPV 计算错误（${res.code}）`)
      return res
    }
    case 'IRR': {
      if (args.length === 0) throw new Error('IRR 需要现金流参数：IRR(现金流序列, [初始猜测值])')
      let flows: number[]
      let guess = 0.1
      if (args.length === 1 && Array.isArray(args[0])) {
        flows = flattenNumbers([args[0]], 'IRR')
      } else if (args.length === 2 && Array.isArray(args[0]) && typeof args[1] === 'number') {
        flows = flattenNumbers([args[0]], 'IRR')
        guess = asNumber(args[1], 'IRR 初始猜测值')
      } else {
        flows = flattenNumbers(args, 'IRR')
      }
      const res = computeIrr(flows, guess)
      if (isFormulaErrorObj(res)) throw new Error(`IRR 无法收敛或现金流无正负变号（${res.code}）`)
      return res
    }
    case 'PAYBACK': {
      if (args.length === 0) throw new Error('PAYBACK 需要现金流参数：PAYBACK(现金流序列)')
      const flows = flattenNumbers(args, 'PAYBACK')
      if (flows.length === 0) throw new Error('PAYBACK 现金流序列不能为空')
      let cum = 0
      let sawNegative = false
      for (let t = 0; t < flows.length; t += 1) {
        const flow = flows[t]
        const prevCum = cum
        cum += flow
        if (cum < 0) {
          sawNegative = true
          continue
        }
        if (!sawNegative) {
          return 0
        }
        if (flow <= 0) return t
        const prevT = Math.max(0, t - 1)
        const pb = prevT + Math.abs(prevCum) / flow
        if (!Number.isFinite(pb)) throw new Error('PAYBACK 计算产生非有限数值')
        return pb
      }
      throw new Error('PAYBACK 静态投资回收期无法计算：全计算期内累计净现金流未转正')
    }
    case 'PMT': {
      if (args.length < 3 || args.length > 5) throw new Error('PMT 需要 3–5 个参数：PMT(利率, 期数, 现值, [终值], [期初类型0/1])')
      const rate = asNumber(args[0], 'PMT 利率')
      const nper = asNumber(args[1], 'PMT 期数')
      const pv = asNumber(args[2], 'PMT 现值')
      const fv = args.length >= 4 ? asNumber(args[3], 'PMT 终值') : 0
      const type = args.length >= 5 && asNumber(args[4], 'PMT 类型') !== 0 ? 1 : 0
      if (nper === 0) throw new Error('PMT 期数不能为 0（#NUM!）')
      if (Math.abs(rate) < 1e-12) return -(pv + fv) / nper
      const pvif = Math.pow(1 + rate, nper)
      let pmt = (rate / (pvif - 1)) * -(pv * pvif + fv)
      if (type === 1) pmt /= (1 + rate)
      if (!Number.isFinite(pmt)) throw new Error('PMT 计算产生非有限数值')
      return pmt
    }
    case 'CONCAT':
    case 'SERIES': {
      return flattenNumbers(args, name)
    }
    case 'SLICE': {
      if (args.length < 2 || args.length > 3) throw new Error('SLICE 需要 2–3 个参数：SLICE(序列, 起始1-based, [结束1-based])')
      if (!Array.isArray(args[0])) throw new Error('SLICE 第 1 参数必须是数组序列')
      const start1 = Math.trunc(asNumber(args[1], 'SLICE 起始位'))
      const end1 = args.length === 3 ? Math.trunc(asNumber(args[2], 'SLICE 结束位')) : args[0].length
      const sIdx = Math.max(0, start1 - 1)
      const eIdx = Math.max(sIdx, Math.min(args[0].length, end1))
      return args[0].slice(sIdx, eIdx)
    }
    case 'AT': {
      if (args.length !== 2) throw new Error('AT 需要 2 个参数：AT(序列, 1-based索引)')
      if (!Array.isArray(args[0])) throw new Error('AT 第 1 参数必须是数组序列')
      const idx = Math.trunc(asNumber(args[1], 'AT 索引')) - 1
      if (idx < 0 || idx >= args[0].length) throw new Error(`AT 索引越界（1–${args[0].length}）`)
      return args[0][idx]
    }
    case 'FIRST': {
      if (args.length !== 1 || !Array.isArray(args[0]) || args[0].length === 0) {
        throw new Error('FIRST 需要非空数组序列')
      }
      return args[0][0]
    }
    case 'LAST': {
      if (args.length !== 1 || !Array.isArray(args[0]) || args[0].length === 0) {
        throw new Error('LAST 需要非空数组序列')
      }
      return args[0][args[0].length - 1]
    }
    default:
      throw new Error(`不支持的函数：${name}()`)
  }
}

function applyDecimals(value: number, decimals?: number): number {
  const cleaned = cleanFloat(value)
  if (decimals == null) return cleaned
  const d = Math.max(-6, Math.min(10, Math.trunc(decimals)))
  return cleanFloat(roundHalfAwayFromZero(cleaned, d))
}

function formatCalcNumber(value: number, decimals?: number): string {
  const v = applyDecimals(value, decimals)
  if (decimals != null && decimals >= 0) {
    return v.toFixed(Math.min(10, Math.trunc(decimals)))
  }
  return String(v)
}

function normalizeVarsMap(raw: unknown): { ok: true; vars: Map<string, number | number[]> } | { ok: false; error: string } {
  const vars = new Map<string, number | number[]>()
  if (raw == null) return { ok: true, vars }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'vars 必须是键值对对象（值为有限数字或数字数组）' }
  }
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > 200) return { ok: false, error: 'vars 变量数量超过上限（200）' }
  for (const [k, v] of entries) {
    const key = k.trim()
    if (key === '') continue
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return { ok: false, error: `变量「${key}」的值不是有限数字` }
      vars.set(key, v)
    } else if (Array.isArray(v)) {
      if (v.length > CALC_MAX_SERIES_LEN) return { ok: false, error: `数组变量「${key}」长度超过上限（${CALC_MAX_SERIES_LEN}）` }
      const nums: number[] = []
      for (let i = 0; i < v.length; i += 1) {
        const x = v[i]
        if (typeof x !== 'number' || !Number.isFinite(x)) {
          return { ok: false, error: `数组变量「${key}」第 ${i + 1} 项不是有限数字` }
        }
        nums.push(x)
      }
      vars.set(key, nums)
    } else {
      return { ok: false, error: `变量「${key}」必须是有限数字或数字数组` }
    }
  }
  return { ok: true, vars }
}

function normalizeInputsMap(
  raw: unknown,
  periods: number,
): { ok: true; inputs: Map<string, number[]> } | { ok: false; error: string } {
  const inputs = new Map<string, number[]>()
  if (raw == null) return { ok: true, inputs }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'inputs 必须是键值对对象（值为长度为 periods 的数字数组）' }
  }
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > 80) return { ok: false, error: 'inputs 序列数量超过上限（80）' }
  for (const [k, v] of entries) {
    const key = k.trim()
    if (key === '') continue
    if (!Array.isArray(v)) return { ok: false, error: `输入序列「${key}」必须是数字数组` }
    if (v.length !== periods) {
      return { ok: false, error: `输入序列「${key}」长度为 ${v.length}，与 periods=${periods} 不一致` }
    }
    const nums: number[] = []
    for (let i = 0; i < v.length; i += 1) {
      const x = v[i]
      if (typeof x !== 'number' || !Number.isFinite(x)) {
        return { ok: false, error: `输入序列「${key}」第 ${i + 1} 期不是有限数字` }
      }
      nums.push(x)
    }
    inputs.set(key, nums)
  }
  return { ok: true, inputs }
}

function buildSeriesMarkdownTable(
  periods: number,
  rows: readonly CalcSeriesRowOutput[],
  rowDecimals: readonly (number | undefined)[],
): string {
  const showTotal = rows.some((r) => r.totalMode !== 'none')
  const headers = ['项目', ...Array.from({ length: periods }, (_, i) => `第${i + 1}期`), ...(showTotal ? ['合计/期末'] : [])]
  const sep = ['---', ...Array.from({ length: periods }, () => '---:'), ...(showTotal ? ['---:'] : [])]
  const lines = [
    '| ' + headers.join(' | ') + ' |',
    '| ' + sep.join(' | ') + ' |',
  ]
  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx]
    const dec = rowDecimals[idx]
    const cells = [
      row.name.replace(/\|/g, '\\|'),
      ...row.values.map((v) => formatCalcNumber(v, dec)),
    ]
    if (showTotal) {
      cells.push(row.total != null ? formatCalcNumber(row.total, dec) : '-')
    }
    lines.push('| ' + cells.join(' | ') + ' |')
  }
  return lines.join('\n')
}

/** 模式 1：批量参数化算式求值 */
export function evalCalcExpressions(
  rawVars: unknown,
  rawExpressions: readonly CalcExpressionSpec[],
): CalcExpressionsResult | { ok: false; mode: 'expressions'; error: string } {
  if (!Array.isArray(rawExpressions) || rawExpressions.length === 0) {
    return { ok: false, mode: 'expressions', error: 'expressions 模式至少需要 1 条表达式' }
  }
  if (rawExpressions.length > CALC_MAX_EXPRESSIONS) {
    return { ok: false, mode: 'expressions', error: `表达式数量超过上限（最多 ${CALC_MAX_EXPRESSIONS} 条）` }
  }
  const varsRes = normalizeVarsMap(rawVars)
  if (!varsRes.ok) return { ok: false, mode: 'expressions', error: varsRes.error }

  const scope = new Map<string, CalcVal>(varsRes.vars)
  const results: CalcExpressionOutputItem[] = []
  const values: Record<string, number> = {}

  for (let i = 0; i < rawExpressions.length; i += 1) {
    const item = rawExpressions[i]
    const name = String(item?.name ?? '').trim() || `expr_${i + 1}`
    const expr = String(item?.expr ?? '').trim()
    const parsed = parseCalcAst(expr)
    if (!parsed.ok) return { ok: false, mode: 'expressions', error: `表达式「${name}」解析失败：${parsed.error}` }
    let val: number
    try {
      const rawVal = evalCalcAst(parsed.ast, { getVar: (k) => scope.get(k) })
      val = asNumber(rawVal, `表达式「${name}」`)
    } catch (e) {
      return {
        ok: false,
        mode: 'expressions',
        error: `表达式「${name}」求值失败：${e instanceof Error ? e.message : String(e)}`,
      }
    }
    const rounded = applyDecimals(val, item.decimals)
    scope.set(name, rounded)
    values[name] = rounded
    results.push({ name, value: rounded, formatted: formatCalcNumber(rounded, item.decimals) })
  }

  return { ok: true, mode: 'expressions', results, values }
}

interface CompiledSeriesPlan {
  periods: number
  inputs: Map<string, number[]>
  rows: Array<{
    name: string
    ast: CalcAst
    decimals?: number
    totalMode: 'sum' | 'last' | 'none'
  }>
  summary: Array<{
    name: string
    ast: CalcAst
    decimals?: number
  }>
}

function compileSeriesPlan(
  periodsRaw: unknown,
  rawInputs: unknown,
  rawRows: readonly CalcSeriesRowSpec[],
  rawSummary: readonly CalcExpressionSpec[] | undefined,
): { ok: true; plan: CompiledSeriesPlan } | { ok: false; error: string } {
  const periods = typeof periodsRaw === 'number' && Number.isInteger(periodsRaw) ? periodsRaw : 0
  if (periods < 1 || periods > CALC_MAX_PERIODS) {
    return { ok: false, error: `periods 必须为 1–${CALC_MAX_PERIODS} 的整数` }
  }
  if (!Array.isArray(rawRows) || rawRows.length === 0) {
    return { ok: false, error: 'rows 至少需要 1 行序列定义' }
  }
  const summaryList = Array.isArray(rawSummary) ? rawSummary : []
  if (rawRows.length + summaryList.length > CALC_MAX_EXPRESSIONS) {
    return { ok: false, error: `rows + summary 总条目数超过上限（最多 ${CALC_MAX_EXPRESSIONS} 条）` }
  }
  const inputsRes = normalizeInputsMap(rawInputs, periods)
  if (!inputsRes.ok) return inputsRes

  const compiledRows: CompiledSeriesPlan['rows'] = []
  for (let i = 0; i < rawRows.length; i += 1) {
    const r = rawRows[i]
    const name = String(r?.name ?? '').trim()
    if (name === '') return { ok: false, error: `第 ${i + 1} 行缺少 name` }
    const parsed = parseCalcAst(String(r?.expr ?? ''))
    if (!parsed.ok) return { ok: false, error: `行「${name}」表达式解析失败：${parsed.error}` }
    const totalMode: 'sum' | 'last' | 'none' = r.totalMode != null
      ? r.totalMode
      : (r.includeTotal === false ? 'none' : 'sum')
    compiledRows.push({ name, ast: parsed.ast, decimals: r.decimals, totalMode })
  }

  const compiledSummary: CompiledSeriesPlan['summary'] = []
  for (let i = 0; i < summaryList.length; i += 1) {
    const s = summaryList[i]
    const name = String(s?.name ?? '').trim() || `summary_${i + 1}`
    const parsed = parseCalcAst(String(s?.expr ?? ''))
    if (!parsed.ok) return { ok: false, error: `汇总指标「${name}」表达式解析失败：${parsed.error}` }
    compiledSummary.push({ name, ast: parsed.ast, decimals: s.decimals })
  }

  return {
    ok: true,
    plan: {
      periods,
      inputs: inputsRes.inputs,
      rows: compiledRows,
      summary: compiledSummary,
    },
  }
}

function executeCompiledSeries(
  plan: CompiledSeriesPlan,
  vars: Map<string, number | number[]>,
): {
  rows: CalcSeriesRowOutput[]
  summary: CalcSummaryOutputItem[]
  summaryEnv: Map<string, CalcVal>
} {
  const rowArrays = new Map<string, number[]>()
  for (const r of plan.rows) rowArrays.set(r.name, new Array<number>(plan.periods).fill(0))

  for (let t = 0; t < plan.periods; t += 1) {
    const periodMap = new Map<string, number>()
    for (const [k, arr] of plan.inputs) periodMap.set(k, arr[t])

    for (const r of plan.rows) {
      const val = evalCalcAst(r.ast, {
        getVar: (name) => {
          if (periodMap.has(name)) return periodMap.get(name)
          if (name === 'T') return t + 1
          return vars.get(name)
        },
        getPrev: (name, lag) => {
          const prevIdx = t - lag
          if (prevIdx < 0) return undefined
          const computed = rowArrays.get(name)
          if (computed != null) return computed[prevIdx]
          const inp = plan.inputs.get(name)
          if (inp != null) return inp[prevIdx]
          return undefined
        },
      })
      const num = applyDecimals(asNumber(val, `第 ${t + 1} 期行「${r.name}」`), r.decimals)
      rowArrays.get(r.name)![t] = num
      periodMap.set(r.name, num)
    }
  }

  const rowsOut: CalcSeriesRowOutput[] = []
  const summaryEnv = new Map<string, CalcVal>(vars)
  for (const [k, arr] of plan.inputs) summaryEnv.set(k, arr)
  for (const r of plan.rows) {
    const arr = rowArrays.get(r.name)!
    summaryEnv.set(r.name, arr)
    let total: number | undefined
    if (r.totalMode === 'sum') {
      let sum = 0
      for (const x of arr) sum += x
      total = applyDecimals(sum, r.decimals)
    } else if (r.totalMode === 'last') {
      total = arr[arr.length - 1]
    }
    rowsOut.push({
      name: r.name,
      values: arr,
      ...(total !== undefined ? { total } : {}),
      totalMode: r.totalMode,
    })
  }

  const summaryOut: CalcSummaryOutputItem[] = []
  for (const s of plan.summary) {
    const raw = evalCalcAst(s.ast, { getVar: (k) => summaryEnv.get(k) })
    const num = applyDecimals(asNumber(raw, `汇总指标「${s.name}」`), s.decimals)
    summaryEnv.set(s.name, num)
    summaryOut.push({ name: s.name, value: num, formatted: formatCalcNumber(num, s.decimals) })
  }

  return { rows: rowsOut, summary: summaryOut, summaryEnv }
}

/** 模式 2：多期财务/经济序列推演 */
export function evalCalcSeries(
  periods: unknown,
  rawVars: unknown,
  rawInputs: unknown,
  rawRows: readonly CalcSeriesRowSpec[],
  rawSummary?: readonly CalcExpressionSpec[],
): CalcSeriesResult | { ok: false; mode: 'series'; error: string } {
  const varsRes = normalizeVarsMap(rawVars)
  if (!varsRes.ok) return { ok: false, mode: 'series', error: varsRes.error }
  const planRes = compileSeriesPlan(periods, rawInputs, rawRows, rawSummary)
  if (!planRes.ok) return { ok: false, mode: 'series', error: planRes.error }

  try {
    const { rows, summary } = executeCompiledSeries(planRes.plan, varsRes.vars)
    const markdownTable = buildSeriesMarkdownTable(
      planRes.plan.periods,
      rows,
      planRes.plan.rows.map((r) => r.decimals),
    )
    return {
      ok: true,
      mode: 'series',
      periods: planRes.plan.periods,
      rows,
      summary,
      markdownTable,
    }
  } catch (e) {
    return { ok: false, mode: 'series', error: e instanceof Error ? e.message : String(e) }
  }
}

/** 模式 3：目标反推求解（均匀采样定位变号区间 + 二分法收敛） */
export function evalCalcGoalSeek(params: {
  vars?: unknown
  periods?: unknown
  inputs?: unknown
  rows?: readonly CalcSeriesRowSpec[]
  summary?: readonly CalcExpressionSpec[]
  expressions?: readonly CalcExpressionSpec[]
  goalSeek: CalcGoalSeekSpec
}): CalcGoalSeekResult | { ok: false; mode: 'goal_seek'; error: string } {
  const gs = params.goalSeek
  if (gs == null || typeof gs !== 'object') {
    return { ok: false, mode: 'goal_seek', error: 'goal_seek 模式必须提供 goalSeek 参数对象' }
  }
  const variable = String(gs.variable ?? '').trim()
  if (variable === '') return { ok: false, mode: 'goal_seek', error: 'goalSeek.variable 不能为空' }
  const targetExpr = String(gs.targetExpr ?? '').trim()
  if (targetExpr === '') return { ok: false, mode: 'goal_seek', error: 'goalSeek.targetExpr 不能为空' }
  if (typeof gs.targetValue !== 'number' || !Number.isFinite(gs.targetValue)) {
    return { ok: false, mode: 'goal_seek', error: 'goalSeek.targetValue 必须是有限数字' }
  }
  if (typeof gs.min !== 'number' || !Number.isFinite(gs.min) || typeof gs.max !== 'number' || !Number.isFinite(gs.max)) {
    return { ok: false, mode: 'goal_seek', error: 'goalSeek.min 与 goalSeek.max 必须是有限数字' }
  }
  if (gs.min >= gs.max) {
    return { ok: false, mode: 'goal_seek', error: `goalSeek 搜索区间非法：要求 min < max（当前 min=${gs.min}, max=${gs.max}）` }
  }
  const tolerance = gs.tolerance != null
    ? Math.max(1e-12, Math.min(1, Number(gs.tolerance)))
    : 1e-6
  const maxIterRaw = gs.maxIter != null ? Math.trunc(Number(gs.maxIter)) : 80
  if (!Number.isFinite(maxIterRaw) || maxIterRaw < 1 || maxIterRaw > CALC_MAX_ITERATIONS) {
    return { ok: false, mode: 'goal_seek', error: `goalSeek.maxIter 必须为 1–${CALC_MAX_ITERATIONS} 的整数` }
  }

  const targetAstRes = parseCalcAst(targetExpr)
  if (!targetAstRes.ok) {
    return { ok: false, mode: 'goal_seek', error: `goalSeek.targetExpr 解析失败：${targetAstRes.error}` }
  }

  const varsRes = normalizeVarsMap(params.vars)
  if (!varsRes.ok) return { ok: false, mode: 'goal_seek', error: varsRes.error }

  const hasSeries = params.periods != null || (Array.isArray(params.rows) && params.rows.length > 0)
  let seriesPlan: CompiledSeriesPlan | null = null
  let compiledExprs: Array<{ name: string; ast: CalcAst; decimals?: number }> | null = null

  if (hasSeries) {
    const sp = compileSeriesPlan(params.periods, params.inputs, params.rows ?? [], params.summary)
    if (!sp.ok) return { ok: false, mode: 'goal_seek', error: sp.error }
    seriesPlan = sp.plan
  } else if (Array.isArray(params.expressions) && params.expressions.length > 0) {
    if (params.expressions.length > CALC_MAX_EXPRESSIONS) {
      return { ok: false, mode: 'goal_seek', error: `expressions 数量超过上限（最多 ${CALC_MAX_EXPRESSIONS} 条）` }
    }
    compiledExprs = []
    for (let i = 0; i < params.expressions.length; i += 1) {
      const it = params.expressions[i]
      const name = String(it?.name ?? '').trim() || `expr_${i + 1}`
      const parsed = parseCalcAst(String(it?.expr ?? ''))
      if (!parsed.ok) return { ok: false, mode: 'goal_seek', error: `表达式「${name}」解析失败：${parsed.error}` }
      compiledExprs.push({ name, ast: parsed.ast, decimals: it.decimals })
    }
  }

  interface EvalPoint {
    achieved: number
    diff: number
    rows?: CalcSeriesRowOutput[]
    summary?: CalcSummaryOutputItem[]
    results?: CalcExpressionOutputItem[]
  }

  const evaluateAt = (x: number): EvalPoint | null => {
    const scopeVars = new Map<string, number | number[]>(varsRes.vars)
    scopeVars.set(variable, x)
    try {
      if (seriesPlan != null) {
        const exec = executeCompiledSeries(seriesPlan, scopeVars)
        const rawTarget = evalCalcAst(targetAstRes.ast, { getVar: (k) => exec.summaryEnv.get(k) })
        const achieved = asNumber(rawTarget, 'goalSeek.targetExpr')
        return {
          achieved,
          diff: achieved - gs.targetValue,
          rows: exec.rows,
          summary: exec.summary,
        }
      }
      const envMap = new Map<string, CalcVal>(scopeVars)
      const resultsOut: CalcExpressionOutputItem[] = []
      if (compiledExprs != null) {
        for (const e of compiledExprs) {
          const val = applyDecimals(asNumber(evalCalcAst(e.ast, { getVar: (k) => envMap.get(k) }), e.name), e.decimals)
          envMap.set(e.name, val)
          resultsOut.push({ name: e.name, value: val, formatted: formatCalcNumber(val, e.decimals) })
        }
      }
      const rawTarget = evalCalcAst(targetAstRes.ast, { getVar: (k) => envMap.get(k) })
      const achieved = asNumber(rawTarget, 'goalSeek.targetExpr')
      return {
        achieved,
        diff: achieved - gs.targetValue,
        ...(resultsOut.length > 0 ? { results: resultsOut } : {}),
      }
    } catch {
      return null
    }
  }

  // 1. 均匀采样定位变号区间（兼容区间左/右端 IRR 无解等边界情形）
  const samples: Array<{ x: number; pt: EvalPoint }> = []
  let minValue: number | undefined
  let maxValue: number | undefined
  let bestHit: { x: number; pt: EvalPoint } | null = null

  for (let i = 0; i <= CALC_GOAL_SEEK_SAMPLES; i += 1) {
    const x = i === CALC_GOAL_SEEK_SAMPLES
      ? gs.max
      : gs.min + ((gs.max - gs.min) * i) / CALC_GOAL_SEEK_SAMPLES
    const pt = evaluateAt(x)
    if (pt == null) continue
    if (i === 0) minValue = cleanFloat(pt.achieved)
    if (i === CALC_GOAL_SEEK_SAMPLES) maxValue = cleanFloat(pt.achieved)
    samples.push({ x, pt })
    if (bestHit == null || Math.abs(pt.diff) < Math.abs(bestHit.pt.diff)) {
      bestHit = { x, pt }
    }
  }

  const buildFullResponse = (
    converged: boolean,
    solX: number | undefined,
    pt: EvalPoint | null,
    iterations: number,
    bracketNote?: string,
  ): CalcGoalSeekResult => {
    let finalX = solX
    let finalPt = pt
    if (converged && solX != null && gs.decimals != null) {
      const roundedX = applyDecimals(solX, gs.decimals)
      const reEval = evaluateAt(roundedX)
      if (reEval != null) {
        finalX = roundedX
        finalPt = reEval
      }
    } else if (finalX != null) {
      finalX = cleanFloat(finalX)
    }
    const markdownTable = seriesPlan != null && finalPt?.rows != null
      ? buildSeriesMarkdownTable(seriesPlan.periods, finalPt.rows, seriesPlan.rows.map((r) => r.decimals))
      : undefined
    return {
      ok: true,
      mode: 'goal_seek',
      converged,
      variable,
      targetExpr,
      targetValue: gs.targetValue,
      ...(finalX != null ? { solution: finalX } : {}),
      ...(finalPt != null ? { achievedValue: cleanFloat(finalPt.achieved), error: cleanFloat(finalPt.diff) } : {}),
      iterations,
      ...(bracketNote ? { bracketNote } : {}),
      endpoints: {
        min: gs.min,
        ...(minValue !== undefined ? { minValue } : {}),
        max: gs.max,
        ...(maxValue !== undefined ? { maxValue } : {}),
      },
      ...(seriesPlan != null ? { periods: seriesPlan.periods } : {}),
      ...(finalPt?.rows != null ? { rows: finalPt.rows } : {}),
      ...(finalPt?.summary != null ? { summary: finalPt.summary } : {}),
      ...(finalPt?.results != null ? { results: finalPt.results } : {}),
      ...(markdownTable != null ? { markdownTable } : {}),
    }
  }

  if (samples.length === 0) {
    return buildFullResponse(
      false,
      undefined,
      null,
      0,
      `区间 [${gs.min}, ${gs.max}] 内全部采样点均无有效解（例如现金流全负导致 IRR 不可求），请扩大或调整搜索范围`,
    )
  }

  // 若采样点已满足容差，直接收敛
  if (bestHit != null && Math.abs(bestHit.pt.diff) <= tolerance) {
    return buildFullResponse(true, bestHit.x, bestHit.pt, 1)
  }

  // 寻找相邻变号区间
  let bracket: [{ x: number; pt: EvalPoint }, { x: number; pt: EvalPoint }] | null = null
  for (let i = 1; i < samples.length; i += 1) {
    const a = samples[i - 1]
    const b = samples[i]
    if ((a.pt.diff > 0 && b.pt.diff < 0) || (a.pt.diff < 0 && b.pt.diff > 0)) {
      bracket = [a, b]
      break
    }
  }

  if (bracket == null) {
    const first = samples[0]
    const last = samples[samples.length - 1]
    return buildFullResponse(
      false,
      bestHit?.x,
      bestHit?.pt ?? null,
      0,
      `区间 [${gs.min}, ${gs.max}] 内未检测到目标值 ${gs.targetValue} 的变号区间`
        + `（有效范围 ${cleanFloat(first.x)}→${cleanFloat(first.pt.achieved)} 至 ${cleanFloat(last.x)}→${cleanFloat(last.pt.achieved)}），请扩大 min/max 后重试`,
    )
  }

  // 2. 二分法精确收敛
  let lo = bracket[0].x
  let loDiff = bracket[0].pt.diff
  let hi = bracket[1].x
  let curBestX = Math.abs(bracket[0].pt.diff) <= Math.abs(bracket[1].pt.diff) ? bracket[0].x : bracket[1].x
  let curBestPt = Math.abs(bracket[0].pt.diff) <= Math.abs(bracket[1].pt.diff) ? bracket[0].pt : bracket[1].pt
  let iters = 0

  for (let iter = 1; iter <= maxIterRaw; iter += 1) {
    iters = iter
    const mid = (lo + hi) / 2
    const pt = evaluateAt(mid)
    if (pt == null) break
    if (Math.abs(pt.diff) < Math.abs(curBestPt.diff)) {
      curBestX = mid
      curBestPt = pt
    }
    if (Math.abs(pt.diff) <= tolerance || Math.abs(hi - lo) <= 1e-12 * Math.max(1, Math.abs(lo), Math.abs(hi))) {
      return buildFullResponse(Math.abs(curBestPt.diff) <= Math.max(tolerance, 1e-5), curBestX, curBestPt, iters)
    }
    if ((loDiff > 0 && pt.diff > 0) || (loDiff < 0 && pt.diff < 0)) {
      lo = mid
      loDiff = pt.diff
    } else {
      hi = mid
    }
  }

  return buildFullResponse(Math.abs(curBestPt.diff) <= Math.max(tolerance, 1e-5), curBestX, curBestPt, iters)
}

const calcExprItemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true, description: '结果变量名（可供后续表达式引用）' },
    expr: { type: 'string', required: true, description: '纯算术/财务表达式（如 "SUM(cashflows)"、"IRR(net_cf)"、"NPV(0.05, inflows) + initial"）' },
    decimals: { type: 'integer', description: '可选：结果四舍五入保留小数位数' },
  },
} as const

const calcSeriesRowSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true, description: '行名称/序列变量名（可在同行之后的行及 summary 中引用）' },
    expr: { type: 'string', required: true, description: '单期表达式（可引用标量 vars、当期 inputs/已算行、上期值 PREV(rowName, 0) 与 1-based 期序号 T）' },
    decimals: { type: 'integer', description: '可选：每期结果保留小数位数' },
    includeTotal: { type: 'boolean', description: '可选：是否计算合计列（默认 true）' },
    totalMode: { type: 'string', enum: ['sum', 'last', 'none'], description: '可选：汇总方式（sum=各期求和，last=取期末值，none=不汇总）' },
  },
} as const

/** 构造纯 TS 只读财务/数学计算与目标求解工具 `solution_eval_calc` */
export function buildEvalCalcTool(): ToolDefinition {
  return defineTool({
    name: 'solution_eval_calc',
    description: '纯内存只读数学/财务测算与目标反推（Goal Seek）工具，免二次确认、零磁盘与网络访问。适用于投资估算汇总、多期现金流量表推演与按目标 IRR/NPV 反推参数（如反推收入缩放系数 k 使 IRR=5.3%），一次调用直接返回精确数值与可直接粘贴的 Markdown 表格，避免多轮手工试算。支持 3 种模式：1）expressions：按顺序求值批量参数化算式（支持四则/幂/百分比/比较运算符、数组字面量 [v1, v2, ...] 与 IF/AND/OR/NOT/SUM/AVERAGE/MIN/MAX/COUNT/ROUND/ROUNDUP/ROUNDDOWN/ABS/SQRT/POW/EXP/LN/LOG/NPV/IRR/PAYBACK/PMT/CONCAT/SLICE/AT/FIRST/LAST）；2）series：1–60 期多期财务序列推演（行公式支持 T、PREV(行名, 0)、PREV(行名, k, 0)、LAG(行名, k, 0)，summary 支持对整列序列执行 SUM/IRR/NPV/PAYBACK），自动输出紧凑 Markdown 表格预览；3）goal_seek：在 [min, max] 区间自动采样定位变号区间并二分收敛求解 variable 使 targetExpr = targetValue，同时返回精确解下的完整多期序列与汇总指标。示例：IRR(CONCAT(initial, net))、PAYBACK(CONCAT(-12690, net))、IRR([-1000, 400, 400, 400])、PREV(end_bal, 1, 0)。',
    parameters: {
      mode: {
        type: 'string',
        required: true,
        enum: ['expressions', 'series', 'goal_seek'],
        description: '计算模式：expressions（批量算式）、series（多期序列推演）、goal_seek（目标反推求解）',
      },
      vars: {
        type: 'object',
        additionalProperties: true,
        description: '可选：输入标量或数组变量映射（如 { taxRate: 0.06, initial: -1000, cashflows: [-1000, 300, 400, 500] }）',
      },
      expressions: {
        type: 'array',
        items: calcExprItemSchema,
        description: 'expressions 模式必填（goal_seek 无多期序列时可选）：按顺序求值的表达式列表（最多 80 条）',
      },
      periods: {
        type: 'integer',
        description: 'series 模式必填（goal_seek 多期测算时必填）：总期数（1–60 的整数）',
      },
      inputs: {
        type: 'object',
        additionalProperties: true,
        description: '可选：多期已知输入序列映射（每条数组长度须等于 periods）',
      },
      rows: {
        type: 'array',
        items: calcSeriesRowSchema,
        description: 'series 模式必填（goal_seek 多期测算时必填）：按期逐行推演的财务序列定义',
      },
      summary: {
        type: 'array',
        items: calcExprItemSchema,
        description: '可选：多期序列完成后的汇总指标公式（可引用整列序列执行 SUM/AVERAGE/LAST/FIRST/MIN/MAX/NPV/IRR/PAYBACK 等）',
      },
      goalSeek: {
        type: 'object',
        additionalProperties: false,
        description: 'goal_seek 模式必填：目标反推求解配置',
        properties: {
          variable: { type: 'string', required: true, description: '待反推的标量变量名（如 "k"）' },
          targetExpr: { type: 'string', required: true, description: '目标表达式（如 "IRR(net_cf)" 或已定义 summary 指标名）' },
          targetValue: { type: 'number', required: true, description: '目标数值（如 0.053 表示 5.3%）' },
          min: { type: 'number', required: true, description: '搜索下界（须满足 min < max）' },
          max: { type: 'number', required: true, description: '搜索上界' },
          tolerance: { type: 'number', description: '可选：收敛误差容限（默认 1e-6）' },
          maxIter: { type: 'integer', description: '可选：最大二分迭代次数（默认 80，上限 120）' },
          decimals: { type: 'integer', description: '可选：求解结果小数位数（传入后按该位数回代重算全部序列保证口径自洽）' },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          mode: { type: 'string' },
          error: { oneOf: [{ type: 'string' }, { type: 'number' }] },
          results: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                value: { type: 'number', required: true },
                formatted: { type: 'string', required: true },
              },
            },
          },
          values: { type: 'object', additionalProperties: true },
          periods: { type: 'integer' },
          rows: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                values: { type: 'array', required: true, items: { type: 'number' } },
                total: { type: 'number' },
                totalMode: { type: 'string', required: true },
              },
            },
          },
          summary: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                value: { type: 'number', required: true },
                formatted: { type: 'string', required: true },
              },
            },
          },
          markdownTable: { type: 'string' },
          converged: { type: 'boolean' },
          variable: { type: 'string' },
          targetExpr: { type: 'string' },
          targetValue: { type: 'number' },
          solution: { type: 'number' },
          achievedValue: { type: 'number' },
          iterations: { type: 'integer' },
          bracketNote: { type: 'string' },
          endpoints: {
            type: 'object',
            additionalProperties: false,
            properties: {
              min: { type: 'number', required: true },
              minValue: { type: 'number' },
              max: { type: 'number', required: true },
              maxValue: { type: 'number' },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.ok) {
          return textBlock(`计算失败（${value.mode ?? 'calc'}）：${value.error ?? '未知错误'}`)
        }
        if (value.mode === 'expressions') {
          const lines = ['✓ 批量算式求值完成：']
          for (const r of value.results ?? []) {
            lines.push(`- ${r.name} = ${r.formatted}`)
          }
          return textBlock(lines.join('\n'))
        }
        if (value.mode === 'series') {
          const lines = [`✓ 多期序列推演完成（共 ${value.periods ?? 0} 期）：`]
          if (value.summary != null && value.summary.length > 0) {
            lines.push('', '### 汇总指标')
            for (const s of value.summary) lines.push(`- ${s.name} = ${s.formatted}`)
          }
          if (value.markdownTable) {
            lines.push('', '### 序列预览表', value.markdownTable)
          }
          return textBlock(lines.join('\n'))
        }
        const statusLabel = value.converged === true ? '✓ 目标反推已收敛' : '⚠ 目标反推未收敛'
        const lines = [
          `${statusLabel}：${value.variable ?? ''} 使 ${value.targetExpr ?? ''} → ${value.targetValue ?? ''}`,
        ]
        if (value.solution != null) {
          lines.push(`- 求解值：${value.variable} = ${value.solution}（实际达成：${value.achievedValue ?? ''}，误差：${value.error ?? ''}，迭代 ${value.iterations ?? 0} 轮）`)
        }
        if (value.bracketNote) lines.push(`- 说明：${value.bracketNote}`)
        if (value.endpoints != null) {
          const ep = value.endpoints
          lines.push(`- 搜索区间端点：[${ep.min}${ep.minValue != null ? ` → ${ep.minValue}` : ''}, ${ep.max}${ep.maxValue != null ? ` → ${ep.maxValue}` : ''}]`)
        }
        if (value.summary != null && value.summary.length > 0) {
          lines.push('', '### 求解下汇总指标')
          for (const s of value.summary) lines.push(`- ${s.name} = ${s.formatted}`)
        }
        if (value.markdownTable) {
          lines.push('', '### 求解下序列预览表', value.markdownTable)
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_eval_calc', exec)
      if (args.mode === 'expressions') {
        return evalCalcExpressions(args.vars, (args.expressions ?? []) as CalcExpressionSpec[])
      }
      if (args.mode === 'series') {
        return evalCalcSeries(
          args.periods,
          args.vars,
          args.inputs,
          (args.rows ?? []) as CalcSeriesRowSpec[],
          args.summary as CalcExpressionSpec[] | undefined,
        )
      }
      if (args.mode === 'goal_seek') {
        return evalCalcGoalSeek({
          vars: args.vars,
          periods: args.periods,
          inputs: args.inputs,
          rows: args.rows as CalcSeriesRowSpec[] | undefined,
          summary: args.summary as CalcExpressionSpec[] | undefined,
          expressions: args.expressions as CalcExpressionSpec[] | undefined,
          goalSeek: args.goalSeek as CalcGoalSeekSpec,
        })
      }
      return { ok: false, error: `不支持的计算模式：${String(args.mode ?? '')}` }
    },
  })
}
