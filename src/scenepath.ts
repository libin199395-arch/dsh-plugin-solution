/**
 * 场景路径解析与执行器收紧纯函数（零业务层值依赖，归属 `core` 层）。
 *
 * 供 `scene` / `node` / `schedule` 等各层共用，避免 `node`/`schedule` 为取路径或执行器参数反向值依赖 `scene/scenario`。
 */
import { isAbsolute, normalize, resolve } from 'node:path'

import type { RunnerSpec, Scenario } from './scenario.js'

/** 路径解析：绝对路径原样规范化，相对路径按 baseDir 解析；正反斜杠都交给 node:path。 */
export function resolveFrom(baseDir: string, rel: string): string {
  return isAbsolute(rel) ? normalize(rel) : resolve(baseDir, rel)
}

/** 环境层压场景层：数字取较小者（场景只能收紧，不能放宽）。 */
export function effectiveRunner(env: Partial<RunnerSpec> | undefined, sc: Scenario): RunnerSpec {
  const tighten = (fromEnv: number | undefined, fromSc: number): number => (fromEnv === undefined ? fromSc : Math.min(fromEnv, fromSc))
  return {
    maxUnitMs: tighten(env?.maxUnitMs, sc.runner.maxUnitMs),
  }
}
