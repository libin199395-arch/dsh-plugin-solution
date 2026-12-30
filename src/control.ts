/**
 * 中止登记层：只记「谁在飞、要不要停」，纯进程内、不落盘。
 *
 * 一层只做一件事，另两件事留给调用方：
 *  1. 置「已请求中止」标记 —— 本文件的 requestAbort / isAbortRequested / clearAbort；
 *  2. driver 在下一个检查点看标记，看到就不再派新单元；
 *  3. 对在飞清单逐个 subagents.interrupt —— 调用方的活，本文件只给 inflight 清单。
 *
 * 为什么不做成异步 / 事件：中止是「人点了按钮，driver 在下一个检查点看到标记」，
 * 登记层越薄越不容易出并发问题 —— 所以这里没有定时器、没有 Promise、没有依赖
 * （连 import 都不需要，只用标准库的 Map / Array）。
 *
 * 键是 dialog 而非 project：一个对话可能对应多个项目目录，清理由对话维度发起。
 */

import { projectKey } from './artifact.js'

export interface InflightUnit {
  id: string
  childId: string
}

interface DialogState {
  aborted: boolean
  /**
   * v0.45.17：请求「暂停派工」——**不打断**在飞的子代理，只让 driver 在这一波跑完后
   * 不再派下一波。和中止的区别：中止会 interrupt 在飞单元、本轮立刻结束；暂停是"跑完这一波就停"，
   * 之后点「开工」继续。
   */
  paused: boolean
  /** Map 的插入顺序 = 登记顺序；同一 unitId 重复 track 覆盖而不挪位 */
  units: Map<string, InflightUnit>
  /** V1.0：单个节点被请求中止（不影响同一轮其它节点） */
  aborting: Set<string>
}

const dialogs = new Map<string, DialogState>()

/**
 * F-14：对话键规范化统一走 `projectKey()`（`win32` 下 `resolve(p).toLowerCase()`）。
 * 避免 `C:\a\b`、`C:/a/b/`、`c:\A\b` 在 Windows 上落到不同键下。
 */
function normalize(dialog: string): string {
  return projectKey(dialog)
}

/** 取内部状态，没有就建一个空壳。 */
function stateOf(dialog: string): DialogState {
  const key = normalize(dialog)
  let st = dialogs.get(key)
  if (st == null) {
    st = { aborted: false, paused: false, units: new Map<string, InflightUnit>(), aborting: new Set<string>() }
    dialogs.set(key, st)
  }
  return st
}

/** 复制一个单元：进出都不把内部对象交到调用方手上。 */
function copyUnit(u: InflightUnit): InflightUnit {
  return { id: u.id, childId: u.childId }
}

/** 占位后登记（driver 在 startActivation 之后调用，此时才有 childId）。 */
export function trackUnit(dialog: string, unit: InflightUnit): void {
  // 存副本：调用方之后改自己手上那个对象，不该改动登记表
  stateOf(dialog).units.set(unit.id, copyUnit(unit))
}

/** 结算 / 失败后撤销（driver 在 settle 或异常分支调用；重复调、id 不存在都静默）。 */
export function untrackUnit(dialog: string, unitId: string): void {
  dialogs.get(normalize(dialog))?.units.delete(unitId)
}

/** 当前在飞清单（按登记顺序返回，返回的是副本）。 */
export function inflight(dialog: string): InflightUnit[] {
  const st = dialogs.get(normalize(dialog))
  if (st == null) return []
  // 连元素一起复制：调用方排序、删改、push 都不会污染内部状态
  return [...st.units.values()].map(copyUnit)
}

/** 返回当前在飞节点数 > 0 的全部规范化 dialog 键（纯内存，零副作用）。 */
export function inflightProjectKeys(): string[] {
  const out: string[] = []
  for (const [key, st] of dialogs) {
    if (st.units.size > 0) out.push(key)
  }
  return out
}

/** 请求中止：true = 本次从「未中止」变成「已中止」，重复请求返回 false。 */
export function requestAbort(dialog: string): boolean {
  const st = stateOf(dialog)
  if (st.aborted) return false
  st.aborted = true
  return true
}

/** 本轮是否已被请求中止（driver 的检查点读这个）。 */
export function isAbortRequested(dialog: string): boolean {
  return dialogs.get(normalize(dialog))?.aborted === true
}

/** 本轮结束 / 开工时清标记；只清标记，不动在飞清单（在飞的子代理由调用方收尾）。 */
export function clearAbort(dialog: string): void {
  const st = dialogs.get(normalize(dialog))
  if (st != null) st.aborted = false
}

/**
 * 请求暂停（v0.45.17）：true = 本次从「未暂停」变成「已暂停」。
 *
 * 语义是"这一波跑完就停"：driver 在波与波之间看标记，看到就不再派下一波；
 * **不 interrupt 在飞子代理**（那是 requestAbort 的活），已经派出去的照常跑完、正常结算。
 */
export function requestPause(dialog: string): boolean {
  const st = stateOf(dialog)
  if (st.paused) return false
  st.paused = true
  return true
}

/** 本轮是否已被请求暂停（driver 在波与波之间读这个）。 */
export function isPauseRequested(dialog: string): boolean {
  return dialogs.get(normalize(dialog))?.paused === true
}

/** 清暂停标记（开工时清一次，免得上一轮点了暂停、下一轮第一波就停）。 */
export function clearPause(dialog: string): void {
  const st = dialogs.get(normalize(dialog))
  if (st != null) st.paused = false
}

/** V1.0：请求中止**单个节点**（同一轮其它节点照常跑）。 */
export function requestUnitAbort(dialog: string, unitId: string): boolean {
  const st = stateOf(dialog)
  if (st.aborting.has(unitId)) return false
  st.aborting.add(unitId)
  return true
}

/** 这个节点是否被请求中止。 */
export function isUnitAbortRequested(dialog: string, unitId: string): boolean {
  return dialogs.get(normalize(dialog))?.aborting.has(unitId) === true
}

/** 结算后清掉单节点中止标记。 */
export function clearUnitAbort(dialog: string, unitId: string): void {
  dialogs.get(normalize(dialog))?.aborting.delete(unitId)
}

/** 清空该对话的全部登记（对话被删除 / 插件卸载时）。 */
export function clearDialog(dialog: string): void {
  dialogs.delete(normalize(dialog))
}

/** 便于测试与排障：整体快照（全新的对象与数组，改它不影响内部）。 */
export function snapshot(): Record<string, { aborted: boolean; paused: boolean; units: InflightUnit[]; aborting: string[] }> {
  // 用 fromEntries 而不是 out[key] = ...：键里万一出现 `__proto__` 之类路径也改不了原型
  const entries: Array<[string, { aborted: boolean; paused: boolean; units: InflightUnit[]; aborting: string[] }]> = []
  for (const [key, st] of dialogs) {
    entries.push([key, { aborted: st.aborted, paused: st.paused, units: [...st.units.values()].map(copyUnit), aborting: [...st.aborting] }])
  }
  return Object.fromEntries(entries)
}
