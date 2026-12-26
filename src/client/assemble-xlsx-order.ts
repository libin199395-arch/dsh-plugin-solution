/**
 * 「合稿 → 表格合集（Excel）」拖拽与键盘排序纯逻辑模块（零副作用、可独立单测）。
 */

export type XlsxDropPlacement = 'before' | 'after'

/**
 * 不可变地将 `dragId` 移动到 `targetId` 之前或之后：
 *  - 非法 ID、目标与自身相同或位置未发生实质变化时，安全返回原顺序的浅拷贝；
 *  - 绝不修改传入的 `orderIds`。
 */
export function reorderXlsxTableOrder(
  orderIds: readonly string[],
  dragId: string,
  targetId: string,
  placement: XlsxDropPlacement,
): string[] {
  if (dragId === '' || targetId === '' || dragId === targetId) return orderIds.slice()
  const fromIdx = orderIds.indexOf(dragId)
  const targetIdx = orderIds.indexOf(targetId)
  if (fromIdx < 0 || targetIdx < 0) return orderIds.slice()

  const next = orderIds.slice()
  const [moved] = next.splice(fromIdx, 1)
  const nextTargetIdx = next.indexOf(targetId)
  if (nextTargetIdx < 0) return orderIds.slice()
  const insertIdx = placement === 'before' ? nextTargetIdx : nextTargetIdx + 1
  next.splice(insertIdx, 0, moved)
  return next
}

/**
 * 键盘无障碍微调（`Alt+ArrowUp` / `Alt+ArrowDown`）：将指定项向上或向下移动 1 位。
 */
export function stepReorderXlsxTableOrder(
  orderIds: readonly string[],
  tableId: string,
  delta: -1 | 1,
): string[] {
  const idx = orderIds.indexOf(tableId)
  if (idx < 0) return orderIds.slice()
  const targetIdx = idx + delta
  if (targetIdx < 0 || targetIdx >= orderIds.length) return orderIds.slice()
  return reorderXlsxTableOrder(
    orderIds,
    tableId,
    orderIds[targetIdx],
    delta < 0 ? 'before' : 'after',
  )
}
