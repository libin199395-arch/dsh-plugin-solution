/**
 * 首页场景筛选选项构建（纯函数，零 React/DOM 依赖，供 entry.ts 与单元测试共用）。
 */

export interface ScenarioFilterOption {
  value: string
  label: string
  count: number
  historical?: boolean
}

/**
 * 汇总全部可用场景 + 已有项目覆盖的历史场景与独立导入项，按全量项目统计各场景数量，
 * 并将 `count > 0` 的场景排在前面、`count === 0` 的场景排在后面（组内保持原相对顺序）。
 */
export function buildScenarioFilterOptions(
  scenarios: ReadonlyArray<{ name: string }>,
  dialogs: ReadonlyArray<{ scenario: string }>,
): ScenarioFilterOption[] {
  const counts = new Map<string, number>()
  let standaloneCount = 0
  for (const d of dialogs) {
    if (d.scenario === '') standaloneCount += 1
    else counts.set(d.scenario, (counts.get(d.scenario) ?? 0) + 1)
  }

  const seen = new Set<string>()
  const raw: ScenarioFilterOption[] = []
  for (const s of scenarios) {
    if (s.name !== '' && !seen.has(s.name)) {
      seen.add(s.name)
      raw.push({ value: s.name, label: s.name, count: counts.get(s.name) ?? 0 })
    }
  }
  for (const d of dialogs) {
    if (d.scenario !== '' && !seen.has(d.scenario)) {
      seen.add(d.scenario)
      raw.push({ value: d.scenario, label: d.scenario, count: counts.get(d.scenario) ?? 0, historical: true })
    }
  }
  if (standaloneCount > 0) {
    raw.push({ value: '__standalone__', label: '独立导入', count: standaloneCount })
  }

  const nonEmpty: ScenarioFilterOption[] = []
  const empty: ScenarioFilterOption[] = []
  for (const opt of raw) {
    if (opt.count > 0) nonEmpty.push(opt)
    else empty.push(opt)
  }
  return [...nonEmpty, ...empty]
}
