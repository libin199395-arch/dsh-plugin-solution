/**
 * 工作台助手统一模型侧错误归因分类器与敏感信息脱敏工具（core 层，零 Node 依赖，服务端与浏览器前端同源复用）。
 */

export type ImModelErrorSource = 'agent_error' | 'turn_end' | 'empty_reply' | 'request_failed'

export type ImModelErrorCode =
  | 'auth_401'
  | 'quota_403'
  | 'rate_limit_429'
  | 'context_limit'
  | 'upstream_5xx'
  | 'empty_reply'
  | 'model_error'
  | 'route_contract'
  | 'non_model'

export interface ImModelErrorContext {
  model?: string
  contextTokens?: number
  source?: ImModelErrorSource
}

export interface ImModelErrorClassification {
  isModelSide: boolean
  code: ImModelErrorCode
  badge: string
  title: string
  advice: string
  detail: string
  suggestNewSession: boolean
}

const MODEL_SIDE_BADGE = '模型侧问题'
const INTERNAL_ROUTE_BADGE = '运行异常'
const HIGH_CONTEXT_TOKEN_THRESHOLD = 120_000

const FORMATTED_PREFIX_RE = /^模型侧问题\s*·\s*([^：\n]+)：([^\n]+)(?:\r?\n原始信息：([\s\S]*))?$/
const FORMATTED_INTERNAL_PREFIX_RE = /^运行异常\s*·\s*([^：\n]+)：([^\n]+)(?:\r?\n原始信息：([\s\S]*))?$/

const INTERNAL_MODEL_ROUTE_RE = /agent\/request\s+proposed|after\s+step\s+preparation\s+fixed|use\s+agent\.model\.select|\bINVALID_PREPARED_CALL\b/i
const AUTH_401_RE = /\b401\b|unauthorized|invalid[_ -]?api[_ -]?key|authentication|token\s*expired|鉴权失败|未授权/i
const QUOTA_403_RE = /\b402\b|\b403\b|forbidden|insufficient[_ -]?(?:quota|balance|credit)|quota\s*exceeded|余额不足|无权限/i
const RATE_LIMIT_429_RE = /\b429\b|\b529\b|rate[_ -]?limit|too many requests|overloaded|限流|请求过于频繁/i
const CONTEXT_LIMIT_RE = /context[_ -]?length|maximum context|too many tokens|token limit|prompt is too long|input.*too long|超出上下文|超过最大长度|跨模型.*不兼容/i
const UPSTREAM_5XX_RE = /\b50[0234]\b|bad gateway|service unavailable|gateway timeout|timeout|timed out|econnreset|econnrefused|etimedout|enotfound|socket hang up|fetch failed|network/i
const LOCAL_NON_MODEL_RE = /^(?:会话不存在|节点不存在|跨站请求被拒绝|需要\s*project\s*参数|输入不能为空|消息与附件不能同时为空)/i

/**
 * 脱敏错误文本中的密钥片段（Bearer / sk-... / api_key=...）与本机绝对路径，
 * 并清理面向用户的「宿主」字样。
 */
export function sanitizeImErrorText(raw: string): string {
  let out = String(raw ?? '').trim()
  if (out === '') return ''

  // 1) 剥离 Bearer 令牌与常见密钥格式
  out = out.replace(/\bBearer\s+[A-Za-z0-9._\-+/=]{4,}/gi, 'Bearer [REDACTED]')
  out = out.replace(/\b(?:sk|pk|rk|ak|ghp|gho|xoxb|xoxp|AIza)-[A-Za-z0-9._-]{6,}\b/g, '[REDACTED_KEY]')
  out = out.replace(/\b(api[_-]?key|access[_-]?token|secret[_-]?key|x-api-key)\s*([:=])\s*["']?([A-Za-z0-9._\-+/=]{6,})["']?/gi, '$1$2[REDACTED]')

  // 2) 剥离本机绝对路径（Windows / macOS / Linux，零 node:path 依赖）
  out = out.replace(/(?<![A-Za-z0-9_])[A-Za-z]:(?!\/\/)(?:\\\\|\\|\/)Users(?:\\\\|\\|\/)[^\\/\s"'`<>|)\],;]+/gi, '<home>')
  out = out.replace(/(?:\/Users|\/home)\/[^/\s"'`<>|)\],;]+/g, '<home>')
  out = out.replace(/(?<![A-Za-z0-9_])[A-Za-z]:(?!\/\/)(?:\\\\|\\|\/)[^\s"'`<>|)\],;]+/g, (m) => {
    const segs = m.split(/[\\/]+/).filter(Boolean)
    const last = segs.length > 1 ? segs[segs.length - 1] : ''
    return last !== '' && !/^[A-Za-z]:$/.test(last) ? `<path>/${last}` : '<path>'
  })
  out = out.replace(/(^|[\s"'`(=:])(\/(?:var|tmp|opt|etc|mnt|private|Volumes|root|usr)\/[^\s"'`<>|)\],;]+)/g, (_m, pfx: string, full: string) => {
    const segs = full.split('/').filter(Boolean)
    const last = segs.length > 1 ? segs[segs.length - 1] : ''
    return pfx + (last !== '' ? `<path>/${last}` : '<path>')
  })

  // 3) 面向用户文案统一去「宿主」化
  out = out.replace(/本轮请求被宿主前置策略拦截/g, '本轮请求被安全策略拦截')
  out = out.replace(/宿主前置策略拦截/g, '安全策略拦截')
  out = out.replace(/宿主/g, '系统')

  return out.trim()
}

function codeFromFormattedTitle(title: string): { code: ImModelErrorCode; suggestNewSession: boolean } {
  const t = title.trim()
  if (t.includes('鉴权失败') || t.includes('401')) return { code: 'auth_401', suggestNewSession: false }
  if (t.includes('权限或额度')) return { code: 'quota_403', suggestNewSession: false }
  if (t.includes('限流或繁忙')) return { code: 'rate_limit_429', suggestNewSession: false }
  if (t.includes('上下文超限') || t.includes('跨模型不兼容')) return { code: 'context_limit', suggestNewSession: true }
  if (t.includes('上游服务或网络')) return { code: 'upstream_5xx', suggestNewSession: false }
  if (t.includes('未返回有效回复')) return { code: 'empty_reply', suggestNewSession: true }
  return { code: 'model_error', suggestNewSession: false }
}

function formatContextHintDetail(ctx?: ImModelErrorContext): string {
  const parts: string[] = []
  const model = String(ctx?.model ?? '').trim()
  if (model !== '') parts.push(`当前模型：${model}`)
  const tokens = typeof ctx?.contextTokens === 'number' && Number.isFinite(ctx.contextTokens) && ctx.contextTokens > 0
    ? Math.floor(ctx.contextTokens)
    : 0
  if (tokens >= 1000) {
    parts.push(`当前上下文约 ${Math.round(tokens / 1000)}K tokens`)
  }
  return parts.join(' · ')
}

/**
 * 统一模型侧错误归因分类器：
 *  - 支持原始报错串与 `formatImModelErrorMessage` 已格式化串的幂等解析；
 *  - 自动剥离密钥与本机绝对路径；
 *  - 覆盖 401 / 402-403 / 429-529 / 上下文超限或跨模型不兼容 / 5xx-网络波动 / 静默空回复 / 兜底模型异常。
 */
export function classifyImModelError(
  rawError: string,
  ctx?: ImModelErrorContext,
): ImModelErrorClassification {
  const rawTrimmed = String(rawError ?? '').trim()
  const formattedMatch = rawTrimmed.match(FORMATTED_PREFIX_RE)
  if (formattedMatch != null) {
    const title = sanitizeImErrorText(formattedMatch[1] ?? '')
    const advice = sanitizeImErrorText(formattedMatch[2] ?? '')
    const detail = sanitizeImErrorText(formattedMatch[3] ?? '')
    const mapped = codeFromFormattedTitle(title)
    return {
      isModelSide: true,
      code: mapped.code,
      badge: MODEL_SIDE_BADGE,
      title: title || '请求未完成',
      advice: advice || '上游模型接口返回异常，请查看下方原始报错信息，尝试重试或切换其他模型。',
      detail,
      suggestNewSession: mapped.suggestNewSession || advice.includes('新建会话'),
    }
  }

  const formattedInternalMatch = rawTrimmed.match(FORMATTED_INTERNAL_PREFIX_RE)
  if (formattedInternalMatch != null) {
    const title = sanitizeImErrorText(formattedInternalMatch[1] ?? '')
    const advice = sanitizeImErrorText(formattedInternalMatch[2] ?? '')
    const detail = sanitizeImErrorText(formattedInternalMatch[3] ?? '')
    return {
      isModelSide: false,
      code: 'route_contract',
      badge: INTERNAL_ROUTE_BADGE,
      title: title || '模型路由切换异常',
      advice: advice || '切换模型时触发了运行契约冲突，请重试、切换其他模型或点击「新建会话」。',
      detail,
      suggestNewSession: true,
    }
  }

  const strippedPrefix = rawTrimmed.replace(/^回复失败[：:]\s*/, '')
  const cleanDetail = sanitizeImErrorText(strippedPrefix)
  const source = ctx?.source
  const contextTokens = typeof ctx?.contextTokens === 'number' && Number.isFinite(ctx.contextTokens)
    ? Math.floor(ctx.contextTokens)
    : 0
  const isHighContext = contextTokens >= HIGH_CONTEXT_TOKEN_THRESHOLD

  // 0) 内部运行契约 / 模型路由异常：最高优先级拦截，严禁在高上下文下误判为「模型侧问题 · 上下文超限」
  if (cleanDetail !== '' && INTERNAL_MODEL_ROUTE_RE.test(cleanDetail)) {
    return {
      isModelSide: false,
      code: 'route_contract',
      badge: INTERNAL_ROUTE_BADGE,
      title: '模型路由切换异常',
      advice: '切换模型时触发了运行契约冲突，请重试、切换其他模型或点击「新建会话」。',
      detail: cleanDetail,
      suggestNewSession: true,
    }
  }

  // 1) 鉴权失败（401）
  if (cleanDetail !== '' && AUTH_401_RE.test(cleanDetail)) {
    return {
      isModelSide: true,
      code: 'auth_401',
      badge: MODEL_SIDE_BADGE,
      title: '鉴权失败（401）',
      advice: '当前所选模型的登录态或 API 密钥无效/已过期，请在模型配置中重新登录或核对密钥，或切换其他可用模型。',
      detail: cleanDetail,
      suggestNewSession: false,
    }
  }

  // 2) 权限或额度不足（402 / 403）
  if (cleanDetail !== '' && QUOTA_403_RE.test(cleanDetail)) {
    return {
      isModelSide: true,
      code: 'quota_403',
      badge: MODEL_SIDE_BADGE,
      title: '权限或额度受限',
      advice: '当前模型账号额度不足、未开通该模型权限或渠道受限，请检查模型额度/权限或切换其他模型。',
      detail: cleanDetail,
      suggestNewSession: false,
    }
  }

  // 3) 限流与服务繁忙（429 / 529）
  if (cleanDetail !== '' && RATE_LIMIT_429_RE.test(cleanDetail)) {
    return {
      isModelSide: true,
      code: 'rate_limit_429',
      badge: MODEL_SIDE_BADGE,
      title: '接口限流或繁忙',
      advice: '上游模型接口当前并发受限或负载较高，请稍候重试或切换其他模型。',
      detail: cleanDetail,
      suggestNewSession: false,
    }
  }

  // 4) 上下文超限或跨模型不兼容（显式关键词，或 >=120K 上下文且发生非 401/403/429 的模型请求失败）
  if (
    (cleanDetail !== '' && CONTEXT_LIMIT_RE.test(cleanDetail))
    || (isHighContext && source !== 'empty_reply' && (cleanDetail !== '' || source != null))
  ) {
    const hint = formatContextHintDetail(ctx)
    const detail = cleanDetail !== ''
      ? (hint !== '' && !cleanDetail.includes(hint) ? `${cleanDetail}（${hint}）` : cleanDetail)
      : hint
    return {
      isModelSide: true,
      code: 'context_limit',
      badge: MODEL_SIDE_BADGE,
      title: '上下文超限或跨模型不兼容',
      advice: '当前会话上下文较长，可能超出所选模型窗口或跨模型协议不兼容，建议点击「新建会话」或切回支持长上下文的模型后重试。',
      detail,
      suggestNewSession: true,
    }
  }

  // 5) 上游服务或网络异常（500 / 502 / 503 / 504 / 超时 / 断连）
  if (cleanDetail !== '' && UPSTREAM_5XX_RE.test(cleanDetail)) {
    return {
      isModelSide: true,
      code: 'upstream_5xx',
      badge: MODEL_SIDE_BADGE,
      title: '上游服务或网络波动',
      advice: '上游模型服务暂时不可用或网络连接中断，请稍后重试或切换其他模型。',
      detail: cleanDetail,
      suggestNewSession: false,
    }
  }

  // 6) 静默空回复
  if (source === 'empty_reply' || (cleanDetail !== '' && /未收到模型有效输出|未返回有效回复/.test(cleanDetail))) {
    const hint = formatContextHintDetail(ctx)
    const detail = cleanDetail !== ''
      ? (hint !== '' && !cleanDetail.includes(hint) ? `${cleanDetail}（${hint}）` : cleanDetail)
      : hint
    return {
      isModelSide: true,
      code: 'empty_reply',
      badge: MODEL_SIDE_BADGE,
      title: '未返回有效回复',
      advice: '本轮未收到模型有效输出（可能受当前模型窗口、内容策略或接口中断影响），请重试、切换模型或点击「新建会话」。',
      detail,
      suggestNewSession: true,
    }
  }

  // 非模型侧的本地参数/会话校验提示（仅在未显式指定模型错误源时识别）
  if (source == null && cleanDetail !== '' && LOCAL_NON_MODEL_RE.test(cleanDetail)) {
    return {
      isModelSide: false,
      code: 'non_model',
      badge: '请求未发送',
      title: '请求未完成',
      advice: cleanDetail,
      detail: '',
      suggestNewSession: false,
    }
  }

  // 7) 其他模型调用异常兜底
  return {
    isModelSide: true,
    code: 'model_error',
    badge: MODEL_SIDE_BADGE,
    title: '请求未完成',
    advice: '上游模型接口返回异常，请查看下方原始报错信息，尝试重试或切换其他模型。',
    detail: cleanDetail,
    suggestNewSession: false,
  }
}

/**
 * 将错误格式化为带明确归因与脱敏明细的标准可读文本（供 `imSessionErrors` 与 SSE `error` 事件持久化/推送）。
 */
export function formatImModelErrorMessage(
  rawError: string,
  ctx?: ImModelErrorContext,
): string {
  const info = classifyImModelError(rawError, ctx)
  if (!info.isModelSide && info.code !== 'route_contract') {
    return info.detail || info.advice || info.title
  }
  const head = `${info.badge} · ${info.title}：${info.advice}`
  return info.detail !== '' ? `${head}\n原始信息：${info.detail}` : head
}
