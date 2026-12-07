/**
 * 调度参数（R4 定义，R6 才接运行）。
 *
 * 边界：
 *  - 纯函数、无 IO；
 *  - 这里只描述「生成池 / 审核池 / 单活超时 / 自动重试」四个参数与合并规则；
 *    batch 语义由 R6 的「按依赖定批次 + 池子限流」取代，不再写进场景或节点；
 *  - `autoRetry` 当前架构口径是「失败只提醒、不自动重试」，默认 false；允许配置，
 *    但真正生效要等 R6 状态机（本模块不读不写板子）。
 */

export interface DispatchParams {
  /** 生成池并发（≥1 整数） */
  generate: number
  /** 审核池并发（≥0 整数） */
  audit: number
  /** 单个活超时（毫秒，≥60000） */
  unitTimeoutMs: number
  /** 失败是否自动重试（当前架构默认 false；R6 才接） */
  autoRetry: boolean
}

/** 交接 §3.4/§7.3 的缺省值（不是硬上限；上限由 R6 的调度策略定） */
export const DEFAULT_DISPATCH_PARAMS: Readonly<DispatchParams> = Object.freeze({
  generate: 4,
  audit: 2,
  unitTimeoutMs: 600000,
  autoRetry: false,
})

const PARAM_KEYS = ['generate', 'audit', 'unitTimeoutMs', 'autoRetry'] as const

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x)

const isIntAtLeast = (x: unknown, min: number): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= min

/**
 * 合并调度参数：base 为全局默认，override 为项目覆盖。
 *
 * 规则：
 *  - 只认四个已知键；未知键给 issue（不静默吞）；
 *  - `generate` ≥1 整数、`audit` ≥0 整数、`unitTimeoutMs` ≥60000、`autoRetry` 布尔；
 *    类型/范围不对给 issue，并保留 base 的该字段（不半吊子写坏值）；
 *  - 不硬编码 `generate+audit` 上限（默认值之和是 6，但不是契约）。
 */
export function mergeDispatchParams(
  base: DispatchParams,
  override: unknown,
): { params: DispatchParams; issues: string[] } {
  const params: DispatchParams = { ...base }
  const issues: string[] = []
  if (override === undefined || override === null) return { params, issues }
  if (!isRecord(override)) {
    issues.push('调度参数 override 必须是对象，实际「' + String(override) + '」')
    return { params, issues }
  }

  for (const key of Object.keys(override)) {
    if (!(PARAM_KEYS as readonly string[]).includes(key)) {
      issues.push('调度参数有未知键「' + key + '」（允许：' + PARAM_KEYS.join('、') + '）')
    }
  }

  if (override.generate !== undefined) {
    if (!isIntAtLeast(override.generate, 1)) issues.push('generate 必须是 ≥1 的整数，实际「' + String(override.generate) + '」')
    else params.generate = override.generate
  }
  if (override.audit !== undefined) {
    if (!isIntAtLeast(override.audit, 0)) issues.push('audit 必须是 ≥0 的整数，实际「' + String(override.audit) + '」')
    else params.audit = override.audit
  }
  if (override.unitTimeoutMs !== undefined) {
    if (!isIntAtLeast(override.unitTimeoutMs, 60000)) {
      issues.push('unitTimeoutMs 必须是 ≥60000 的整数，实际「' + String(override.unitTimeoutMs) + '」')
    } else {
      params.unitTimeoutMs = override.unitTimeoutMs
    }
  }
  if (override.autoRetry !== undefined) {
    if (typeof override.autoRetry !== 'boolean') issues.push('autoRetry 必须是布尔值，实际「' + String(override.autoRetry) + '」')
    else params.autoRetry = override.autoRetry
  }
  return { params, issues }
}
