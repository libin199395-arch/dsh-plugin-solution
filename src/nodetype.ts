/**
 * 节点类型唯一判定（R2）：生成正文 / 画图 / 脚本 / 表单 / 人工 + 未定义。
 *
 * 为什么单独一个文件：
 *  - 全仓原先有 5–9 处各自推断「这个节点怎么干」（派工池、脚本池、表单池、形态补全、阶段文案、
 *    人审、处理方式 badge、编辑、驱动计数），一处改口径就要改一圈，且经常改漏。
 *    这里只留**一个** `resolveNodeType`，其它地方一律调它，不再各自看 mode/cmd/form。
 *  - 零 import（`src/client/**` 与 `gatelogic.ts` 也要用）：不能出现任何 node: 内置模块。
 *
 * 边界：
 *  - 纯函数、无状态、无 I/O；
 *  - 只描述「节点怎么干」，不描述调度参数、不描述运行态；
 *  - **顺序不可调换**（见 resolveNodeType 内逐条注释）。
 */

/** 五种已定义类型（未声明/空 mode 不在这里，见 NodeTypeState） */
export const NODE_TYPE_IDS = ['text', 'figure', 'script', 'form', 'manual'] as const
export type NodeTypeId = (typeof NODE_TYPE_IDS)[number]

/** 节点类型判定结果：五种已定义 + `undefined`（未定义 = 不派工） */
export type NodeTypeState = NodeTypeId | 'undefined'

/** 类型 → 面板/报告用的中文文案（同一口径只写一次） */
export const NODE_TYPE_TEXT: Record<NodeTypeState, string> = {
  text: '生成正文',
  figure: '画图',
  script: '脚本',
  form: '表单',
  manual: '人工',
  undefined: '未定义',
}

/** 判定只看这些字段；`type` 缺省按 module 处理（显式 `type` 优先） */
export interface NodeTypeInput {
  type?: string
  mode?: string
  cmd?: string
  form?: unknown
  figure?: boolean
}

/** 生成类（进写手池）：生成正文 / 画图 */
export function isGenerateType(t: NodeTypeState): boolean {
  return t === 'text' || t === 'figure'
}

/**
 * 节点类型判定（**唯一口径，判定顺序不可调换**）：
 *
 *  1. `n == null` 或 `n.type !== 'task'` → `'undefined'`
 *     —— 模块/空值不参与「怎么干」，绝不能因为模块上残留 mode 就被派工。
 *  2. `n.form != null` → `'form'`
 *     —— 弹表单就是表单节点；即使同时写了 mode/cmd，也不让脚本或写手抢走人的输入。
 *  3. `mode === 'fixed'` 且 `cmd.trim() !== ''` → `'script'`
 *     —— fixed + 非空 cmd 是服务端直出的脚本段（`snippet:<id>` 或任意命令）。
 *     cmd 只有空白 = 没有命令，落到第 4 条当模板正文（人处理）。
 *  4. `mode === 'question'` 或 `mode === 'fixed'` → `'manual'`
 *     —— question 等人给值；fixed 无 cmd 是模板正文，都归人工。
 *  5. `mode === 'generated'` → `n.figure === true ? 'figure' : 'text'`
 *     —— 派写手；图节点只是产物形态不同，仍按写手派。
 *     注意：`figure` 单独不足以成类型，必须有 mode（见第 6 条）。
 *  6. 其余（mode 缺失/空串/未知值）→ `'undefined'`
 *     —— **未定义 = 不派工**；旧实现把空 mode 当写手是 R2 要消灭的口径。
 */
export function resolveNodeType(n: NodeTypeInput | null | undefined): NodeTypeState {
  // 1. 模块/空值：不参与
  if (n == null || n.type !== 'task') return 'undefined'

  // 2. 表单优先：人的输入压过脚本/写手
  if (n.form != null) return 'form'

  const mode = typeof n.mode === 'string' ? n.mode.trim() : ''
  const cmd = typeof n.cmd === 'string' ? n.cmd.trim() : ''

  // 3. 脚本段：fixed + 非空 cmd
  if (mode === 'fixed' && cmd !== '') return 'script'

  // 4. 人工：question / fixed 无 cmd
  if (mode === 'question' || mode === 'fixed') return 'manual'

  // 5. 生成：generated（图节点也是写手，只是产物是图）
  if (mode === 'generated') return n.figure === true ? 'figure' : 'text'

  // 6. 其余（空/未知 mode）：未定义，不派工
  return 'undefined'
}
