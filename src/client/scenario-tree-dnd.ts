/**
 * 场景管理左侧大纲树拖拽排序与跨章移动纯函数模块（零运行时依赖，供 `scenario-editor.ts` 与单测共用）：
 *  - 支持同章/跨章拖拽「节」精确定位（`before` / `after` / `inside`）；
 *  - 支持同级重排「章」及将「章」拖入另一章成为子章（`before` / `after` / `inside`）；
 *  - 严格防环（禁止把章拖入自身或自身任意子孙章）与防孤节（节禁止落入 `parent: null` 顶层根）；
 *  - 原地无实质变化时返回 `changed: false`，避免误标脏态。
 */

export type ScenarioDropPlacement = 'before' | 'after' | 'inside'

export interface ScenarioDndSlot {
  type: 'module' | 'task'
  id: string
  parent: string | null
}

/** 槽位稳定拖拽键（与 `scenario-editor.ts` 中 `edKeyOf` 口径一致） */
export function scenarioSlotDndKey(slot: Pick<ScenarioDndSlot, 'type' | 'id'>): string {
  return slot.type + ':' + slot.id
}

/**
 * 判断 `targetId` 是否等于 `ancestorId` 或为其子孙章（含防御循环引用）。
 */
export function isModuleDescendant(
  slots: readonly ScenarioDndSlot[],
  ancestorId: string,
  targetId: string | null | undefined,
): boolean {
  if (ancestorId === '' || targetId == null || targetId === '') return false
  if (targetId === ancestorId) return true
  const parentById = new Map<string, string | null>()
  for (const s of slots) {
    if (s.type === 'module') parentById.set(s.id, s.parent)
  }
  const visited = new Set<string>()
  let cur: string | null | undefined = targetId
  while (cur != null && cur !== '') {
    if (cur === ancestorId) return true
    if (visited.has(cur)) return false
    visited.add(cur)
    cur = parentById.get(cur)
  }
  return false
}

/**
 * 校验将 `dragKey` 按 `placement` 落放到 `dropKey` 是否合法。
 */
export function canDropScenarioSlot(
  slots: readonly ScenarioDndSlot[],
  dragKey: string,
  dropKey: string,
  placement: ScenarioDropPlacement,
): boolean {
  if (dragKey === '' || dropKey === '' || dragKey === dropKey) return false
  const drag = slots.find((s) => scenarioSlotDndKey(s) === dragKey)
  const drop = slots.find((s) => scenarioSlotDndKey(s) === dropKey)
  if (drag == null || drop == null) return false

  // `inside` 仅允许落点为章
  if (placement === 'inside' && drop.type !== 'module') return false

  // 节拖到章上时只允许 `inside`（防产生无归属孤节，也避免与章下子章顺序混淆）
  if (drag.type === 'task' && drop.type === 'module' && placement !== 'inside') return false

  // 章仅允许与章重排或拖入章内，不允许直接插在节之间
  if (drag.type === 'module' && drop.type === 'task') return false

  const newParent: string | null = placement === 'inside' ? drop.id : drop.parent

  // 节必须始终归属某个章，严禁变成 parent: null 的孤节
  if (drag.type === 'task' && (newParent == null || newParent === '')) return false

  // 章禁止拖入自身或自身任意子孙章（防环）
  if (drag.type === 'module' && newParent != null && isModuleDescendant(slots, drag.id, newParent)) {
    return false
  }

  return true
}

function siblingSignature(
  slots: readonly ScenarioDndSlot[],
  type: 'module' | 'task',
  parent: string | null,
): string {
  const keys: string[] = []
  for (const s of slots) {
    if (s.type === type && s.parent === parent) keys.push(scenarioSlotDndKey(s))
  }
  return keys.join('\u0000')
}

/**
 * 执行场景槽位拖拽重排/跨章移动，返回新数组及是否发生实质变化。
 */
export function reorderScenarioSlots<T extends ScenarioDndSlot>(
  slots: readonly T[],
  dragKey: string,
  dropKey: string,
  placement: ScenarioDropPlacement,
): { changed: boolean; slots: T[] } {
  if (!canDropScenarioSlot(slots, dragKey, dropKey, placement)) {
    return { changed: false, slots: [...slots] }
  }

  const fromIdx = slots.findIndex((s) => scenarioSlotDndKey(s) === dragKey)
  const dropSlot = slots.find((s) => scenarioSlotDndKey(s) === dropKey)
  if (fromIdx < 0 || dropSlot == null) {
    return { changed: false, slots: [...slots] }
  }

  const origDrag = slots[fromIdx]
  const newParent: string | null = placement === 'inside' ? dropSlot.id : dropSlot.parent
  const updatedDrag: T = origDrag.parent === newParent ? origDrag : { ...origDrag, parent: newParent }

  const rest = slots.filter((_, idx) => idx !== fromIdx)
  let insertIdx = rest.length

  if (placement === 'before' || placement === 'after') {
    const targetIdx = rest.findIndex((s) => scenarioSlotDndKey(s) === dropKey)
    if (targetIdx < 0) return { changed: false, slots: [...slots] }
    insertIdx = placement === 'before' ? targetIdx : targetIdx + 1
  } else {
    // placement === 'inside'（dropSlot.type === 'module'）
    const modIdx = rest.findIndex((s) => s.type === 'module' && s.id === dropSlot.id)
    if (updatedDrag.type === 'task') {
      // 放到目标章直属节末尾
      let lastTaskIdx = -1
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i].type === 'task' && rest[i].parent === dropSlot.id) lastTaskIdx = i
      }
      insertIdx = lastTaskIdx >= 0 ? lastTaskIdx + 1 : (modIdx >= 0 ? modIdx + 1 : rest.length)
    } else {
      // 放到目标章直属子章末尾（若无子章则放在其直属项末尾或章本身之后）
      let lastChildModIdx = -1
      let lastDirectIdx = -1
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i].parent === dropSlot.id) {
          lastDirectIdx = i
          if (rest[i].type === 'module') lastChildModIdx = i
        }
      }
      if (lastChildModIdx >= 0) insertIdx = lastChildModIdx + 1
      else if (lastDirectIdx >= 0) insertIdx = lastDirectIdx + 1
      else insertIdx = modIdx >= 0 ? modIdx + 1 : rest.length
    }
  }

  const next = [...rest.slice(0, insertIdx), updatedDrag, ...rest.slice(insertIdx)]

  const sameParent = origDrag.parent === newParent
  if (
    sameParent &&
    siblingSignature(slots, origDrag.type, origDrag.parent) === siblingSignature(next, updatedDrag.type, newParent)
  ) {
    return { changed: false, slots: [...slots] }
  }

  return { changed: true, slots: next }
}
