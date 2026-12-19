/**
 * 项目工作台（Work）节点冻结、批量重生成、搜索定位与派生统计状态计算模块（零 Hook，从 index.ts 拆出）。
 */
import { createElement as h } from 'react'
import { API, apiGet, apiPost, bodyOf } from './http.js'
import { parseCloudAutoState, type CloudAutoStateSnapshot } from './cloudsync-auto.js'
import { cloudProviderLabel } from './cloudsync-config-logic.js'
import { dialogName, writeCurrent, type FilterKey } from './work-tree.js'
import type { ActiveSearch } from './search-modal.js'
import { SEL_KEY, readSel, writeSel } from './log-sheet.js'
import { DetailEmpty, UnitPanel } from './unit-panel.js'
import { ProjectCoverPanel, resolveCoverTreePlacement, WORK_COVER_SEL_ID, type ProjectCoverSummary } from './project-cover-panel.js'
import type { DocFormatRecord } from '../formatlib.js'
import { Sheet, fmtCny, fmtNum, fmtTok, type AuditData, type MaterialCard, type Mod, type Node, type RState, type TokUsage } from './ui-shared.js'
import type { SearchResult, SearchResultItem } from '../search.js'
import type { UnitPatch } from '../api.js'
import { depsActionOf, freezeHint, freezeKind, idList, parseFreeze, REGEN_REASON_MANUAL, splitAffected, type FreezeSummary } from '../gatelogic.js'
import { type PresetPlan, type PresetSel, type SlotsCtx, type SwThemeMode, type SwThemePref, TAB_KIND, type WorkImBridge } from './index-theme-host.js'

export function buildWorkActionsBlock1(ctx: { lastStateTextRef: { current: string }; path: any; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startLib?: boolean
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}; run: any; runningRef: { current: boolean }; setErr: (value: (string) | ((prev: string) => string)) => void; setState: (value: (RState | null) | ((prev: RState | null) => RState | null)) => void; stateRef: { current: RState | null } }) {
  const { lastStateTextRef, path, props, run, runningRef, setErr, setState, stateRef } = ctx
const removeEmptyMod = async (id: string, title: string): Promise<void> => {
    await run('rmEmptyMod', async () => {
      try {
        const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/unit/remove', {
          dialog: path, project: path, id, force: true,
        })
        if (j.ok !== true) { props.toast('删除失败：' + String(j.error ?? '请求失败')); return }
        await refresh()
        props.toast('已删除空章 ' + title)
      } catch (e) {
        props.toast('删除失败：' + (e instanceof Error ? e.message : String(e)))
      }
    })
  }

  /** 拉一次 /state：返回解析后的数据（留底后要立刻按新状态分档，所以必须能拿到返回值） */
  const loadState = async (): Promise<RState | null> => {
    try {
      const r = await fetch(API + '/state?project=' + encodeURIComponent(path))
      // F-32：先判 404/409 再解析响应，避免非 JSON 响应跳过项目失效回退
      if (r.status === 404 || r.status === 409) { writeCurrent(null); props.onBack(); return null }
      const rawText = await r.text()
      // F-25：状态原文未变时跳过 JSON 解析与 setState，避免轮询无意义重渲染
      if (r.ok && rawText === lastStateTextRef.current && stateRef.current != null) {
        return stateRef.current
      }
      let j: RState & { error?: string }
      try {
        j = JSON.parse(rawText) as RState & { error?: string }
      } catch {
        setErr('HTTP ' + r.status + '：' + (rawText.trim() === '' ? '（空响应）' : rawText.slice(0, 120)))
        return null
      }
      if (!r.ok || j.ok !== true) { setErr(j.error ?? ('HTTP ' + r.status)); return null }
      lastStateTextRef.current = rawText
      stateRef.current = j
      runningRef.current = j.running === true
      setState(j); setErr('')
      return j
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); return null }
  }

  const refresh = async (): Promise<void> => { await loadState() }
  return { loadState, refresh, removeEmptyMod }
}

export function buildWorkActionsBlock2(ctx: { auditTimer: any; auditTries: { current: number }; path: any; setAudit: (value: (AuditData | null) | ((prev: AuditData | null) => AuditData | null)) => void; setAuditErr: (value: (string) | ((prev: string) => string)) => void }) {
  const { auditTimer, auditTries, path, setAudit, setAuditErr } = ctx
const scheduleAuditRetry = (): void => {
    if (auditTries.current >= 3) return
    auditTries.current += 1
    if (auditTimer.current != null) clearTimeout(auditTimer.current)
    auditTimer.current = setTimeout(() => {
      auditTimer.current = null
      void reloadAudit()
    }, 1200 * auditTries.current)
  }
  const reloadAudit = async (): Promise<void> => {
    if (auditTimer.current != null) { clearTimeout(auditTimer.current); auditTimer.current = null }
    try {
      const j = await apiGet<AuditData & { ok?: boolean; error?: string }>(API + '/audit?project=' + encodeURIComponent(path))
      if (j.ok === true) { setAudit(j); setAuditErr(''); auditTries.current = 0; return }
      setAuditErr(String(j.error ?? '读取审计数据失败'))
      scheduleAuditRetry()
    } catch (e) {
      setAuditErr(e instanceof Error ? e.message : String(e))
      scheduleAuditRetry()
    }
  }
  return { reloadAudit }
}

export function buildWorkActionsBlock3(ctx: { cloudPullSeqInitRef: { current: number | null }; cloudPushAtInitRef: { current: string | null | undefined }; cloudUnmountedRef: { current: boolean }; path: any; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startLib?: boolean
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}; refresh: () => Promise<void>; setCloudAuto: (value: (CloudAutoStateSnapshot) | ((prev: CloudAutoStateSnapshot) => CloudAutoStateSnapshot)) => void; setUsage: (value: (Record<string, TokUsage>) | ((prev: Record<string, TokUsage>) => Record<string, TokUsage>)) => void; state: RState | null; usagePendingRef: { current: number } }) {
  const { cloudPullSeqInitRef, cloudPushAtInitRef, cloudUnmountedRef, path, props, refresh, setCloudAuto, setUsage, state, usagePendingRef } = ctx
const loadUsage = async (): Promise<number> => {
    try {
      const r = await fetch(API + '/unit/usage?dialog=' + encodeURIComponent(path))
      const j = await bodyOf<{ ok?: boolean; units?: Record<string, TokUsage>; pending?: number }>(r)
      if (r.ok && j.ok === true && j.units != null) setUsage(j.units)
      const p = typeof j.pending === 'number' ? j.pending : 0
      usagePendingRef.current = p
      return p
    } catch { return 0 }
  }

  const stateRunning = state?.running === true

  // 后端常驻自动同步状态轻量轮询（页面可见每 5 秒一次，隐藏暂停，切回立即拉一次）
  const pollCloudAutoState = async (): Promise<void> => {
    try {
      const raw = await apiGet<Record<string, unknown>>(API + '/cloud/auto-state')
      if (cloudUnmountedRef.current || raw.ok !== true) return
      const next = parseCloudAutoState(raw)
      setCloudAuto(next)

      const normPath = (p: string): string => p.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
      const curDirName = dialogName(path).toLowerCase()
      const curDisplayName = props.name.trim().toLowerCase()
      const curNormPath = normPath(path)

      const providerLabel = cloudProviderLabel(next.provider)
      if (cloudPullSeqInitRef.current === null) {
        cloudPullSeqInitRef.current = next.lastPullSeq
      } else if (next.lastPullSeq > cloudPullSeqInitRef.current) {
        cloudPullSeqInitRef.current = next.lastPullSeq
        const hitCur = next.lastPulledProjects.some((p) => {
          const low = p.trim().toLowerCase()
          return low === curDirName || (curDisplayName !== '' && low === curDisplayName) || normPath(p) === curNormPath
        })
        if (hitCur) {
          void refresh()
          props.toast(`☁ 已自动从 ${providerLabel} 同步当前项目最新内容`)
        }
      }

      if (cloudPushAtInitRef.current === undefined) {
        cloudPushAtInitRef.current = next.lastPushAt
      } else if (next.lastPushAt != null && next.lastPushAt !== cloudPushAtInitRef.current) {
        cloudPushAtInitRef.current = next.lastPushAt
        props.toast(next.lastPushedSummary
          ? `☁ 已自动同步到 ${providerLabel}（${next.lastPushedSummary}）`
          : `☁ 已自动同步到 ${providerLabel}`)
      }
    } catch { /* 离线或网络波动时静默跳过 */ }
  }
  return { loadUsage, pollCloudAutoState, stateRunning }
}

export function buildWorkActionsBlock4(ctx: { audit: AuditData | null; freezeInfo: FreezeSummary | null; loadState: () => Promise<RState | null>; path: any; pending: Record<string, boolean>; post: (sub: string, body?: Record<string, unknown>) => Promise<boolean>; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startLib?: boolean
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}; refresh: () => Promise<void>; reloadAudit: () => Promise<void>; run: any; setBatchSel: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setBatching: (value: (boolean) | ((prev: boolean) => boolean)) => void; setFilter: (value: (FilterKey) | ((prev: FilterKey) => FilterKey)) => void; setFreezeInfo: (value: (FreezeSummary | null) | ((prev: FreezeSummary | null) => FreezeSummary | null)) => void; setRegen: (value: (boolean) | ((prev: boolean) => boolean)) => void; state: RState | null }) {
  const { audit, freezeInfo, loadState, path, pending, post, props, refresh, reloadAudit, run, setBatchSel, setBatching, setFilter, setFreezeInfo, setRegen, state } = ctx
const sign = (id: string): void => { void post('/unit/sign', { ids: [id] }) }
  /**
   * 「依赖发生变化」重生成的理由：详情栏、待确认批量入口、批处理三处共用一句。
   * v0.33.5 之前这句话在三个地方各写一遍，改口径时容易漏。
   */
  const DEPS_REGEN_REASON = '依赖发生变化：按新上游重生成'
  /** 人工节点的「确认完成」：走既有 /unit/complete 带 ids（服务端只完成待办的人工节点） */
  const complete = (id: string): void => { void post('/unit/complete', { ids: [id] }) }
  const gen = (id: string): void => { void post('/unit/run', { id }) }
  /** 依赖变化重生成的理由（同一句话只写一次，面板/批处理共用） */
  const reject = (id: string, reason: string): void => {
    const r = reason.trim()
    if (r === '') { props.toast('打回必须填理由'); return }
    // autoRun：打回即进生成队列，服务端直接开跑（不用再点「开工」）
    void post('/unit/reject', { ids: [id], reasons: [r], autoRun: true })
  }
  /**
   * v0.33.2/3：重生成 = 打回 + autoRun（唯一能对 done 节点生效的路径，/unit/run 会 409）。
   * 理由分行写进 lastReject，AI 下一轮看得到"为什么重跑"。
   * v0.48.0：`by='manual'` = 已确认后的「反悔」——理由走 `REGEN_REASON_MANUAL`（服务端按前缀判"重新生成"，
   * 不写「打回重做」段、重新开对话），并带 `regen:true` 让服务端顺带撤回确认锁定的版本。
   */
  const regenBy = (id: string, by: 'config' | 'deps' | 'manual'): void => {
    const reason = by === 'config'
      ? '按节点配置重生成：本节内容要求/依赖改过了'
      : by === 'deps' ? DEPS_REGEN_REASON : REGEN_REASON_MANUAL
    void post('/unit/reject', { ids: [id], reasons: [reason], autoRun: true, regen: true })
  }

  /**
   * §⑦ 确认（自动留底）（q10）：POST /unit/freeze。
   * 后端没就绪（404/405）时如实说明，不假装成功；成功后按 changed.kind 给一句下一步提示。
   */
  const freezeUnit = async (id: string): Promise<void> => {
    if (pending['freeze']) return
    await run('freeze', async () => {
      try {
        const r = await fetch(API + '/unit/freeze', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dialog: path, project: path, id }),
        })
        const txt = await r.text()
        let j: Record<string, unknown> = {}
        try { j = JSON.parse(txt) as Record<string, unknown> } catch { j = {} }
        if (r.status === 404 || r.status === 405) {
          console.warn('[solution] POST /unit/freeze 不可用（HTTP ' + r.status + '）：后端还没实现留底路由，清单暂时留底不了')
          props.toast('后端还没有留底接口（HTTP ' + r.status + '），清单暂时留底不了')
          return
        }
        // 留底失败必须说清原因（门禁不过 / 清单校验不过 / 清单文件不在），不能只弹个 HTTP 码
        if (!r.ok || j.ok !== true) { props.toast('不能留底：' + String(j.error ?? ('HTTP ' + r.status))); return }
        // 幂等：内容没变时后端回 {noop:true, version}
        if (j.noop === true) {
          props.toast('内容未变，不升版（仍是基线 v' + String(typeof j.version === 'number' ? j.version : '?') + '）')
          return
        }
        const res = parseFreeze(j)
        if (res == null) { props.toast('留底返回里没有 baseline，版本没记上'); return }
        // 留底在服务端已经把"自动退"的那一档置了 planned（stale.planned），"待确认"那一档只标 reconfirm；
        // ⚠️ changed.structure 里是清单行键，不是节点 id —— 受影响节点只认 stale.planned / stale.reconfirm。
        const after = (await loadState()) ?? state
        const ids = [...new Set([...res.retreated, ...res.reconfirm])]
        const candidate = res.reconfirm.length > 0 ? res.reconfirm : ids
        const split = splitAffected(candidate, after?.units ?? [])
        const counts = (res.retreated.length + res.reconfirm.length > 0)
          ? { retreated: res.retreated.length, reconfirm: res.reconfirm.length }
          : (split.retreated.length > 0
            ? { retreated: split.retreated.length, reconfirm: split.todo.length + split.skip.length }
            : undefined)
        const hint = freezeKind(res.changed) === 'none' && res.version <= 1
          ? '已建立首版基线（v' + String(res.version) + '，' + String(res.items) + ' 行）'
          : freezeHint(res, counts)
        const head = res.version > 0
          ? '基线 v' + String(res.version) + ' 已留底（' + (res.sha8 === '' ? 'sha 未知' : res.sha8) + '）'
          : '清单已留底'
        props.toast(head + ' · ' + hint)
        setFreezeInfo({
          version: res.version,
          sha8: res.sha8,
          hint,
          ids,
          todo: split.todo,
          retreated: counts?.retreated ?? split.retreated.length,
          skip: split.skip.length,
          skipIds: split.skip,
          items: res.items,
        })
        // T-23：留底会改一批节点的基线/待重确认 → 审计数据立刻重拉（顶部数字与详情一起更新）
        await reloadAudit()
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /**
   * §⑥/§⑦「重生成受影响项」：把还没重新生成的**普通节点实例**批量重新生成待生成。
   * 现有接口里唯一能"批量退 planned + phase=rework + reconfirm=content"的是 POST /unit/reject（打回）——
   * 就调它，不另造 /unit/retreat；人工/表单节点不走这条（打回会把它们置 blocked），列为"需逐项点"。
   */
  const regenAffected = async (): Promise<void> => {
    const info = freezeInfo
    if (info == null || info.todo.length === 0 || pending['regen']) return
    await run('regen', async () => {
      try {
        const reason = '建设内容清单口径变更：按留底后的新基线重跑（structure）'
        const j = await apiPost<Record<string, unknown>>(API + '/unit/reject', { dialog: path, project: path, ids: info.todo, reasons: [reason] })
        if (j.ok !== true) { props.toast(String(j.error ?? '请求失败')); return }
        const done = idList(j.rejected)
        props.toast('已重新生成 ' + String(done.length) + ' 个节点待重生成；用顶部「开工」按批派工'
          + (info.skip > 0 ? '；另有 ' + String(info.skip) + ' 个（人工/表单）需逐项点' : ''))
        setRegen(false)
        setFreezeInfo(null)
        await refresh()
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /**
   * v0.24.6：依赖发生变化（上游版本过期）的节批量退回待生成 —— 与「待确认」同一档处理。
   * 复用 /unit/reject（现有唯一能批量 planned+rework+reconfirm 的接口），不新造接口。
   */
  const regenDeps = async (): Promise<void> => {
    const ids = Object.entries(audit?.units ?? {})
      .filter(([, u]) => depsActionOf(u.affected).blocking)
      .map(([id]) => id)
    if (ids.length === 0 || pending['deps']) return
    await run('deps', async () => {
      try {
        const j = await apiPost<Record<string, unknown>>(API + '/unit/reject', { dialog: path, project: path, ids, reasons: [DEPS_REGEN_REASON], autoRun: true, regen: true })
        if (j.ok !== true) { props.toast(String(j.error ?? '请求失败')); return }
        const done = idList(j.rejected)
        const auto = Array.isArray(j.autoRun) ? j.autoRun.map(String) : []
        props.toast(j.queued === true
          ? '当前并发槽位已满，已加入队列，空闲后自动开跑'
          : '已把 ' + String(done.length) + ' 个（依赖发生变化）退回待生成'
            + (auto.length > 0 ? '，已自动开跑 ' + String(auto.length) + ' 个' : '；当前不可派工（依赖未满足或缺产物）'))
        await refresh()
        await reloadAudit() // T-23：退回后受影响记录变了，顶部数字要跟着走
        setFilter((cur) => (cur === 'upstream' ? '' : cur))
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /**
   * v0.24.8 批处理：
   *  ① 批量确认「待确认」（所有未确认且非 doing/canceled 的任务节点，含未生成/阻塞及待重确认）—— 走 /unit/sign，一次签一批；
   *  ② 批量重生成「依赖发生变化」—— 走 /unit/reject（唯一能批量退 planned 的接口），退回后再开工。
   * 只做这两件"批量"，其余仍逐节点处理。
   */
  const doBatchSign = async (ids: string[]): Promise<void> => {
    if (ids.length === 0 || pending['sign']) return
    if (await post('/unit/sign', { ids })) setBatching(false)
  }
  const doBatchRegen = async (ids: string[]): Promise<void> => {
    // 批量重生成走服务端唯一的批量退 planned 接口 /unit/reject，在飞 key 与单节打回同一个（'reject'）
    if (ids.length === 0 || pending['reject']) return
    if (await post('/unit/reject', { ids, reasons: [DEPS_REGEN_REASON], autoRun: true, regen: true })) {
      setBatching(false)
      await reloadAudit() // T-23：批量退回同样会改变受影响记录
    }
  }
  /**
   * v0.48.0 批处理 ③：勾选「已生成的节」（含已确认的）批量撤回确认并重新生成。
   * 老板原话：「节点确定之后，没办法反悔重新生成以及批量重新生成」。
   * 走 /unit/reject + autoRun（服务端唯一能批量退 planned 的口子），理由用 REGEN_REASON_MANUAL。
   */
  const doBatchRegenPicked = async (ids: string[]): Promise<void> => {
    if (ids.length === 0 || pending['regenAny']) return
    await run('regenAny', async () => {
      try {
        const j = await apiPost<Record<string, unknown>>(API + '/unit/reject', {
          dialog: path, project: path, ids, reasons: [REGEN_REASON_MANUAL], autoRun: true, regen: true,
        })
        if (j.ok !== true) { props.toast(String(j.error ?? '请求失败')); return }
        const done = idList(j.rejected)
        const auto = Array.isArray(j.autoRun) ? j.autoRun.map(String) : []
        const skipped = Array.isArray(j.skipped) ? j.skipped.length : 0
        props.toast(j.queued === true
          ? '当前并发槽位已满，已加入队列，空闲后自动开跑'
          : '已撤回确认并退回重生成 ' + String(done.length) + ' 个'
            + (auto.length > 0 ? '，已自动开跑 ' + String(auto.length) + ' 个' : '；当前不能自动开跑，等下一轮「开工」')
            + (skipped > 0 ? '；跳过 ' + String(skipped) + ' 个（看节点状态）' : ''))
        setBatchSel({})
        setBatching(false)
        await refresh()
        await reloadAudit() // T-23：退回后受影响记录变了，顶部数字要跟着走
        setFilter((cur) => (cur === 'upstream' ? '' : cur))
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  // ⚠️ 所有 hooks 必须在任何 return 之前 —— 否则 React #310（hooks 数量不一致）
  const units = state?.units ?? []
  const nodes = state?.nodes ?? []
  return { complete, doBatchRegen, doBatchRegenPicked, doBatchSign, freezeUnit, gen, nodes, regenAffected, regenBy, regenDeps, reject, sign, units }
}

export function buildWorkActionsBlock5(ctx: { all: any; closedRef: { current: boolean }; filter: FilterKey; inlineDirtyRef: { current: boolean }; layoutMode: 'desktop' | 'tablet' | 'mobile'; path: any; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startLib?: boolean
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}; sel: string | null; setCollapsed: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setFilter: (value: (FilterKey) | ((prev: FilterKey) => FilterKey)) => void; setMobilePane: (value: ('tree' | 'detail') | ((prev: 'tree' | 'detail') => 'tree' | 'detail')) => void; setPendingSwitchSel: (value: ({ kind: 'sel'; id: string | null } | { kind: 'back' } | null) | ((prev: { kind: 'sel'; id: string | null } | { kind: 'back' } | null) => { kind: 'sel'; id: string | null } | { kind: 'back' } | null)) => void; setSel: (value: (string | null) | ((prev: string | null) => string | null)) => void; state: RState | null }) {
  const { all, closedRef, filter, inlineDirtyRef, layoutMode, path, props, sel, setCollapsed, setFilter, setMobilePane, setPendingSwitchSel, setSel, state } = ctx
const canLeaveInline = (nextId: string | null): boolean => {
    if (nextId === sel || !inlineDirtyRef.current) return true
    setPendingSwitchSel({ kind: 'sel', id: nextId })
    return false
  }
  const handleBack = (): void => {
    if (inlineDirtyRef.current) {
      setPendingSwitchSel({ kind: 'back' })
      return
    }
    props.onBack()
  }

  /** 选中节点：顺手记进 localStorage（下次进项目 / 重载直接回到这个节点） */
  const pickSel = (id: string | null): void => {
    if (!canLeaveInline(id)) return
    closedRef.current = false
    setSel(id)
    if (id != null) {
      writeSel(SEL_KEY + path, id)
      if (layoutMode === 'mobile') setMobilePane('detail')
    }
  }
  /** 若目标 ID 指向章节/模块容器节点，则沿树向下解析到其第一个可选中的叶子节点 */
  const resolveSelectableUnitId = (targetId: string): string | null => {
    if (targetId === '') return null
    if (all.some((n) => n.id === targetId)) return targetId
    const rawNodes = state?.nodes ?? []
    if (rawNodes.length === 0) return null
    const allSet = new Set(all.map((n) => n.id))
    const childrenByParent = new Map<string, string[]>()
    for (const n of rawNodes) {
      const p = n.parent ?? ''
      if (p === '') continue
      let list = childrenByParent.get(p)
      if (list == null) { list = []; childrenByParent.set(p, list) }
      list.push(n.id)
    }
    const queue: string[] = [targetId]
    const visited = new Set<string>([targetId])
    while (queue.length > 0) {
      const cur = queue.shift()!
      const kids = childrenByParent.get(cur)
      if (kids == null) continue
      for (const kid of kids) {
        if (visited.has(kid)) continue
        visited.add(kid)
        if (allSet.has(kid)) return kid
        queue.push(kid)
      }
    }
    return null
  }
  /** 定位到指定节点：若为模块容器则落到其首个叶子节点，自动展开祖先章节、清空筛选、选中并滚入视野 */
  const focusUnitInTree = (uid: string): void => {
    const resolvedId = resolveSelectableUnitId(uid)
    if (resolvedId == null) return
    const rawById = new Map((state?.nodes ?? []).map((n) => [n.id, n]))
    const ancestors: string[] = []
    let cur = rawById.get(resolvedId)?.parent ?? null
    const seen = new Set<string>()
    while (cur != null && cur !== '' && !seen.has(cur)) {
      seen.add(cur)
      ancestors.push(cur)
      cur = rawById.get(cur)?.parent ?? null
    }
    if (ancestors.length > 0) {
      setCollapsed((prev) => {
        const next = { ...prev }
        let changed = false
        for (const mid of ancestors) {
          if (next[mid] === true) { delete next[mid]; changed = true }
        }
        return changed ? next : prev
      })
    }
    if (filter !== '') setFilter('')
    pickSel(resolvedId)
    if (layoutMode === 'mobile') setMobilePane('detail')
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          const el = document.querySelector('.sw-tree .sw-node.on')
          if (el != null && typeof (el as HTMLElement).scrollIntoView === 'function') {
            ;(el as HTMLElement).scrollIntoView({ block: 'center', behavior: 'smooth' })
          }
        })
      })
    }
  }
  return { focusUnitInTree, handleBack, pickSel }
}

export function buildWorkActionsBlock6(ctx: { all: any; closedRef: { current: boolean }; filter: FilterKey; path: any; pickSel: (id: string | null) => void; searchCase: boolean; searchQuery: string; searchRes: SearchResult | null; searchSeqRef: { current: number }; setActiveSearch: (value: (ActiveSearch | null) | ((prev: ActiveSearch | null) => ActiveSearch | null)) => void; setCollapsed: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setFilter: (value: (FilterKey) | ((prev: FilterKey) => FilterKey)) => void; setPicking: (value: ({ id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null) | ((prev: { id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null) => { id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null)) => void; setSearchOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSel: (value: (string | null) | ((prev: string | null) => string | null)) => void; state: RState | null }) {
  const { all, closedRef, filter, path, pickSel, searchCase, searchQuery, searchRes, searchSeqRef, setActiveSearch, setCollapsed, setFilter, setPicking, setSearchOpen, setSel, state } = ctx
const pickSearchHit = (item: SearchResultItem, occurrence: number): void => {
    const rawById = new Map((state?.nodes ?? []).map((n) => [n.id, n]))
    const ancestors: string[] = []
    let cur = rawById.get(item.id)?.parent ?? (item.moduleId !== '' ? item.moduleId : null)
    const seen = new Set<string>()
    while (cur != null && cur !== '' && !seen.has(cur)) {
      seen.add(cur)
      ancestors.push(cur)
      cur = rawById.get(cur)?.parent ?? null
    }
    if (ancestors.length > 0) {
      setCollapsed((prev) => {
        const next = { ...prev }
        let changed = false
        for (const mid of ancestors) {
          if (next[mid] === true) { delete next[mid]; changed = true }
        }
        return changed ? next : prev
      })
    }
    if (filter !== '') setFilter('')
    pickSel(item.id)
    setSearchOpen(false)
    searchSeqRef.current += 1
    const q = (searchRes?.query ?? searchQuery).trim()
    if (q !== '') {
      setActiveSearch({
        query: q,
        caseSensitive: searchCase,
        targetOccurrence: Math.max(0, occurrence),
        seq: searchSeqRef.current,
      })
    }
  }
  /** 关掉详情（窄屏抽屉的 ×）：记一笔"用户主动关的"，别被自动选中立刻弹回来 */
  const closeSel = (): void => {
    closedRef.current = true
    setSel(null)
  }
  /** 上次看的节点（空态里的「上次看的」入口用） */
  const lastSelId: string = readSel(SEL_KEY + path)

  /** 可选父模块（带层级深度，弹层里用全角空格缩进） */
  const moduleOptions = (() => {
    const byId = new Map((state?.nodes ?? []).map((n) => [n.id, n]))
    const depthOf = (id: string): number => {
      let d = 0
      let cur = byId.get(id)?.parent ?? null
      while (cur != null && byId.has(cur)) { d += 1; cur = byId.get(cur)?.parent ?? null }
      return d
    }
    return (state?.nodes ?? []).filter((n) => n.type === 'module').map((n) => ({ id: n.id, title: n.title, depth: depthOf(n.id) }))
  })()

  /** 打开「素材库」弹层：带上这个节点的补充内容（文件）明细（版本/来源）与全部 inputs */
  const openPick = (id: string, pasteHint?: boolean): void => {
    const node = all.find((x) => x.id === id)
    if (node == null) return
    setPicking({ id: node.id, title: node.title, materials: node.materials ?? [], inputs: node.inputs ?? [], pasteHint })
  }
  return { closeSel, lastSelId, moduleOptions, openPick, pickSearchHit }
}

export function buildWorkDerivedViewState(ctx: { activeSearch: ActiveSearch | null; all: any; audit: AuditData | null; auditErr: string; busyAny: any; complete: (id: string) => void; detailExpanded: boolean; detailRef: { current: HTMLDivElement | null }; detailW: number | null; docFormat: DocFormatRecord | null; filter: FilterKey; freezeUnit: (id: string) => Promise<void>; gen: (id: string) => void; imDockWidth: number; inlineDirtyRef: { current: boolean }; isMobileViewport: any; lastSelId: string; layoutMode: 'desktop' | 'tablet' | 'mobile'; mediaRevSeq: number; mods: Mod[]; narrow: boolean; nodes: any; openIm: any; openPick: (id: string, pasteHint?: boolean) => void; openSessionApi: any; openVersionsModal: any; outlineOpen: boolean; path: any; pending: Record<string, boolean>; pickSel: (id: string | null) => void; picking: { id: string; title: string; materials?: MaterialCard[]; inputs?: string[]; pasteHint?: boolean } | null; post: (sub: string, body?: Record<string, unknown>) => Promise<boolean>; presetErr: string; presetPlan: PresetPlan | null; presetSel: PresetSel; props: {
  dir: string
  name: string
  toast: (s: string) => void
  onBack: () => void
  startLib?: boolean
  startDeliverableId?: string
  startUnitId?: string
  startView?: 'project' | 'deliverables' | 'versions' | 'assemble' | 'assemble_history' | ''
  startViewSeq?: number
  onOpenIm?: (threadId?: string) => void
  onImBridge?: (bridge: WorkImBridge | null) => void
  tabsbar?: unknown
  themeMode?: SwThemeMode
  themePref?: SwThemePref
  hostDark?: boolean
  onChangeThemePref?: (next: SwThemePref) => void
}; refresh: () => Promise<void>; refreshAfterLocalMutation: () => Promise<void>; refreshRevisionCount: () => void; regenBy: (id: string, by: 'config' | 'deps' | 'manual') => void; reject: (id: string, reason: string) => void; reloadAudit: () => Promise<void>; run: any; sel: string | null; setActiveSearch: (value: (ActiveSearch | null) | ((prev: ActiveSearch | null) => ActiveSearch | null)) => void; setCollapsed: (value: (Record<string, boolean>) | ((prev: Record<string, boolean>) => Record<string, boolean>)) => void; setDelivInitId: any; setDelivOpen: any; setDetailExpanded: (value: (boolean) | ((prev: boolean) => boolean)) => void; setMobilePane: (value: ('tree' | 'detail') | ((prev: 'tree' | 'detail') => 'tree' | 'detail')) => void; setOutlineOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setPresetErr: (value: (string) | ((prev: string) => string)) => void; setPresetPlan: (value: (PresetPlan | null) | ((prev: PresetPlan | null) => PresetPlan | null)) => void; setPresetSel: (value: (PresetSel) | ((prev: PresetSel) => PresetSel)) => void; setRegen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSearchOpen: (value: (boolean) | ((prev: boolean) => boolean)) => void; setSel: (value: (string | null) | ((prev: string | null) => string | null)) => void; sign: (id: string) => void; state: RState | null; units: any; usage: Record<string, TokUsage>; onManageChapterKnowledge?: (chapterId: string, chapterTitle: string) => void; onOpenDepsConfig?: (unitId: string) => void; onCoverChanged?: (summary: ProjectCoverSummary, opts?: { refreshWork?: boolean }) => void; onOpenAssemblePreview?: () => void }) {
  const { activeSearch, all, audit, auditErr, busyAny, complete, detailExpanded, detailRef, detailW, docFormat, filter, freezeUnit, gen, imDockWidth, inlineDirtyRef, isMobileViewport, lastSelId, layoutMode, mediaRevSeq, mods, narrow, nodes, openIm, openPick, openSessionApi, openVersionsModal, outlineOpen, path, pending, pickSel, picking, post, presetErr, presetPlan, presetSel, props, refresh, refreshAfterLocalMutation, refreshRevisionCount, regenBy, reject, reloadAudit, run, sel, setActiveSearch, setCollapsed, setDelivInitId, setDelivOpen, setDetailExpanded, setMobilePane, setOutlineOpen, setPresetErr, setPresetPlan, setPresetSel, setRegen, setSearchOpen, setSel, sign, state, units, usage, onManageChapterKnowledge, onOpenDepsConfig, onCoverChanged, onOpenAssemblePreview } = ctx
const selNode = all.find((n) => n.id === sel) ?? null
  /**
   * 会挡合稿的受影响节（只算 content/missing，按节去重）。
   * unregistered（生成时上游还没有版本）不算——它不挡合稿，只在运行日志的「受上游影响」里当记录看。
   * ⚠️ 必须定义在 matchFilter / pruneMod 之前：筛选时会同步调用它们，
   *    放在后面会踩 TDZ（实测 `Cannot access 'blockingIds' before initialization`，点「待确认」整块面板崩）。
   */
  const blockingIds = new Set(
    Object.entries(audit?.units ?? {})
      .filter(([, u]) => depsActionOf(u.affected).blocking)
      .map(([id]) => id),
  )
  /**
   * v0.33.3：批处理 ② 的名单与详情栏口径对齐 —— 只算"真的变了"的（`gatelogic.depsActionOf.changed`）。
   * 以前把"上游至今仍没版本"的 unregistered 也算进来，会出现"列表里 32 个、点开每个都没有红标签"。
   */
  const affectedIds = Object.entries(audit?.units ?? {})
    .filter(([, u]) => depsActionOf(u.affected).changed)
    .map(([id]) => id)
  /** 按状态筛：'' = 全部；其余键 = 统计条上那几格（点格子设，再点一次清）＋ 上游内容已更新提示条 */
  const matchFilter = (n: Node): boolean => {
    switch (filter) {
      case 'pending': return n.stage === 'pending' || n.stage === 'rework'
      case 'writing': return n.stage === 'writing'
      // 统计格叫「待审核」、数字 = 待 AI 审核 + 人工节点，点进去必须跟数字对得上，所以带上 human
      case 'review': return n.stage === 'review' || n.human === true
      // 待确认 / 已确认只按 confirmed 区分；上游版本更新改为可选提醒，不强行归入「待确认」
      case 'toSign': return n.stage === 'done' && n.human !== true && n.confirmed === false
      case 'signed': return n.stage === 'done' && n.confirmed === true
      case 'blocked': return n.stage === 'blocked'
      case 'upstream': return blockingIds.has(n.id)
      default: return true
    }
  }
  const pruneMod = (m: Mod): Mod | null => {
    const children = m.children.map(pruneMod).filter((x): x is Mod => x != null)
    const nodes = m.nodes.filter(matchFilter)
    if (nodes.length === 0 && children.length === 0) return null
    return { ...m, nodes, children }
  }
  const shownMods = filter === '' ? mods : mods.map(pruneMod).filter((x): x is Mod => x != null)
  const shownNodes = filter === '' ? all : all.filter(matchFilter)
  // 筛选时在 onChange 里清空一次 collapsed（自动展开），之后用户仍可单独折叠
  /** R14：已统计的生成消耗合计（只算已读到数据的节；正在生成的那几节会继续涨） */
  const tokenTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.total) ? u.total : 0), 0)
  /** R22：折算金额合计（元）—— 单价只在服务端 usage.ts 一处，这里只求和 */
  const costTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.cost) ? u.cost : 0), 0)
  /** v0.24.4：按次计费（联网搜索 / 网页抓取）的次数与折算工具费 —— 同样只在这里求和 */
  const searchesTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.searches) ? (u.searches ?? 0) : 0), 0)
  const fetchesTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.fetches) ? (u.fetches ?? 0) : 0), 0)
  const toolTotal = Object.values(usage).reduce((s, u) => s + (Number.isFinite(u.toolCost) ? (u.toolCost ?? 0) : 0), 0)
  /**
   * 开工前必须先补的节点（v0.45.2）：缺产物路径，或**正文节**缺卡。
   * 卡只对 `s###` 正文节是必需的；q12 这类生成的工序节点没有节卡，
   * 服务端四池只要求 output —— 以前按「所有节点缺卡都算」会把开工按钮锁死。
   */
  const needFill = units.filter((u) => u.status !== 'done' && u.status !== 'canceled' && !u.waitsHuman
    && (u.output === '' || (u.card === '' && /^s\d+$/.test(u.id)))).length
  const ready = state?.ready ?? []
  /** R12：开工一次跑到底，按钮上的数字是"还有多少节能派"，不是"这一波派几个" */
  const dispatchable = Math.max(ready.length, state?.dispatchable ?? 0)
  /**
   * 开工一次跑到底；`limits.slots.write` 是当前并发（三个槽决定，不再有项目级 perWave）。
   */
  const running = state?.running === true
  /**
   * R10：阻塞（失败暂停）的节点。开工的 ready 口径来自四池计划，blocked 恒被排除；
   * 回收也只收 doing。所以这一档必须有独立入口，否则节点会卡死在「阻塞」上（用户实测就是这么卡住的）。
   */
  const pausedUnits = all.filter((n) => n.status === 'blocked')
  /** 头部对话名：优先项目里的 plan.name，读不到再用目录名推出来的 */

  const openOne = (id: string): void => {
    if (openSessionApi == null) { props.toast('当前 shell 未暴露打开会话的能力'); return }
    try {
      openSessionApi(id)
    } catch (e) {
      props.toast(e instanceof Error ? e.message : String(e))
      return
    }
    // 2026-12-01：打开子代理会话后自动将方案工作台停靠到宿主右侧栏（与主列会话三列并排不关闭）；
    // 宿主切换会话会异步挂载 session 级右侧 Tab，在 80ms 与 280ms 触发以确保稳定停靠并激活。
    const c = (window as unknown as { __swCtx?: SlotsCtx }).__swCtx
    const dockWorkbench = (): void => {
      try { c?.layout?.openRightbar?.(true, false) } catch { /* 忽略 */ }
      try { c?.sidebarRight?.openTab?.(TAB_KIND) } catch { /* 忽略 */ }
    }
    setTimeout(dockWorkbench, 80)
    setTimeout(dockWorkbench, 280)
  }

  /** R8：场景属于全局配置（首页的场景区：列表 / ＋新建 / 刷新），项目里不再放场景管理入口 */

  /** 保存编辑：fields 已经是「只含改过字段」的差集；返回值决定编辑区收不收 */
  const editUnit = (id: string, fields: UnitPatch): Promise<boolean> => post('/unit/edit', { id, fields })

  /** 移除补充内容（文件）：V1.0 材料在「素材库」，由调用处从 m.rel 提取真实相对键直接传，兼容根目录 / <unitId>/<file> / 跨节点共享 */
  const removeInput = (libKey: string): Promise<boolean> => post('/unit/material/delete', { name: libKey })

  /** 新增节点：弹层表单（Electron 里 window.prompt 不可用，之前点了没反应就是这个原因） */
  const allModules = (state?.nodes ?? []).filter((n) => n.type === 'module').map((n) => ({ id: n.id, title: n.title, parent: n.parent ?? null, doc: n.doc }))

  /** 合稿是否在跑（服务端 finishedAt 为空即视为进行中） */
  const assembling = state?.lastAssemble != null && state.lastAssemble.finishedAt == null

  /** 「重生成受影响项」清单里的一行：点一下选中该节点并收起弹层（清单不是只读的摆设） */
  const regenRow = (id: string): unknown => {
    const n = all.find((x) => x.id === id) ?? null
    return h('button', {
      className: 'sw-regen-row',
      key: id,
      title: n == null ? '项目里已经没有这个节点' : n.title + '（点一下跳到它）',
      onClick: () => { setSel(id); setRegen(false) },
    },
      h('span', { className: 'i' }, id),
      h('span', { className: 't' }, n?.title ?? '（项目里没有这个节点）'),
      h('span', { className: 's' }, n == null ? '—' : (n.stageText ?? n.stage)),
    )
  }

  /**
   * 「采纳库变更（已冻结）」第一步：POST /preset/refresh { dryRun:true } 只拿**四组计划**（不写盘）。
   * 没变化就直接说清（不弹一个没内容可确认的弹层）；旧项目/无场景模式把原因一并说掉。
   */
  const planPresetRefresh = async (): Promise<void> => {
    if (pending['preset']) return
    await run('preset', async () => {
      try {
        const r = await fetch(API + '/preset/refresh', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dialog: path, project: path, dryRun: true }),
        })
        const txt = await r.text()
        let j: PresetPlan & { error?: string; errors?: string[]; version?: number } = {} as PresetPlan & { error?: string; errors?: string[] }
        try { j = JSON.parse(txt) as typeof j } catch { props.toast('HTTP ' + r.status + '：' + txt.slice(0, 140)); return }
        if (!r.ok || j.ok !== true) {
          props.toast('不能采纳库变更（已冻结）：' + String(j.error ?? ('HTTP ' + r.status)))
          return
        }
        if (j.changed === 0) {
          const extra = j.mode === 'no-lock' ? '（旧项目没有 lock，版本/内容差异判断不了；先 /lock/migrate）' : ''
          props.toast('没有可升级的项：结构 0 / 版本 0 / 内容 0 / 开关 0' + extra)
          return
        }
        setPresetErr('')
        setPresetPlan(j)
        setPresetSel(presetSelOf(j))
      } catch (e) {
        props.toast(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /** 弹层初始勾选：结构有差异就勾、每个版本 key 都勾、开关按**当前生效值**（改了就提交） */
  function presetSelOf(plan: PresetPlan): PresetSel {
    const keys: Record<string, boolean> = {}
    for (const v of plan.versions) keys[v.key] = true
    const slots: Record<string, boolean> = {}
    for (const s of plan.slots) slots[s.id] = s.enabled
    return { structure: plan.structure.count > 0, keys, slots }
  }

  /** 这次要点名采纳哪些项（空 = 什么都没选） */
  const presetApplyOf = (plan: PresetPlan, sel: PresetSel): { structure?: true; keys?: string[]; slots?: Record<string, boolean> } => {
    const apply: { structure?: true; keys?: string[]; slots?: Record<string, boolean> } = {}
    if (sel.structure && plan.structure.count > 0) apply.structure = true
    const keys = plan.versions.filter((v) => sel.keys[v.key] === true).map((v) => v.key)
    if (keys.length > 0) apply.keys = keys
    const slots: Record<string, boolean> = {}
    for (const s of plan.slots) {
      const want = sel.slots[s.id]
      if (want === undefined || want === s.enabled) continue
      slots[s.id] = want
    }
    if (Object.keys(slots).length > 0) apply.slots = slots
    return apply
  }

  /**
   * 「采纳库变更（已冻结）」第二步：把勾选的点名项发回去（`apply`）。
   * 服务端重算一遍再落盘（计划与确认之间项目可能变过）；`remaining` 告诉人还剩多少没处理。
   */
  const applyPresetUpgrade = async (): Promise<void> => {
    if (pending['presetApply'] || presetPlan == null) return
    const apply = presetApplyOf(presetPlan, presetSel)
    if (Object.keys(apply).length === 0) { props.toast('先勾选要采纳的项'); return }
    await run('presetApply', async () => {
      setPresetErr('')
      try {
        const r = await fetch(API + '/preset/refresh', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dialog: path, project: path, apply }),
        })
        const txt = await r.text()
        let j: Partial<PresetPlan> & { ok?: boolean; error?: string; errors?: string[]; changed?: number; remaining?: number; versions?: string[]; skipped?: Array<{ key: string }>; reconfirm?: string[] } = {}
        try { j = JSON.parse(txt) as typeof j } catch { setPresetErr('HTTP ' + r.status + '：' + txt.slice(0, 140)); return }
        if (!r.ok || j.ok !== true) {
          const errs = Array.isArray(j.errors) && j.errors.length > 0 ? '\n- ' + j.errors.join('\n- ') : ''
          setPresetErr(String(j.error ?? ('HTTP ' + r.status)) + errs)
          return
        }
        const n = j.changed ?? 0
        const left = j.remaining ?? 0
        const skipped = Array.isArray(j.skipped) && j.skipped.length > 0 ? '；跳过 ' + String(j.skipped.length) + ' 个 key（已升过）' : ''
        const rec = Array.isArray(j.reconfirm) && j.reconfirm.length > 0 ? '；' + String(j.reconfirm.length) + ' 个已完成节点标为待重新确认' : ''
        props.toast(n === 0
          ? '没有变化：选中的项都已经升过了' + skipped
          : '已采纳 ' + String(n) + ' 项' + (left > 0 ? '，还剩 ' + String(left) + ' 项' : '，已全部处理') + skipped + rec)
        setPresetPlan(null)
        setPresetSel({ structure: false, keys: {}, slots: {} })
        await refresh()
        // T-23：采纳库变更会改依赖指纹 → 顶部「N 个节点依赖发生变化」立刻重算，不用刷新页面
        await reloadAudit()
      } catch (e) {
        setPresetErr(e instanceof Error ? e.message : String(e))
      }
    })
  }

  /**
   * 「采纳库变更（已冻结）」弹层（D 批，v0.25.0）：**四组差异一目了然，勾哪项才改哪项**。
   *
   * - 结构组：一个总勾选（新增/取消/换父/改标题的清单都列出来）；
   * - 节点版本组：一个 key 一行（`a → b` + 等级 + 影响的节点 + 会变的字段），默认全勾；
   * - 内容组：**只读**——有项目覆盖的节点去「节点库变更总览」逐段采纳，升级不覆盖项目覆盖；
   * - 开关组：optional slot 的启用勾选（预置当前生效值，改动才提交）。
   *
   * 没有可勾的组就不渲染那一段（空态在 `planPresetRefresh` 里已经 toast 说清）。
   */
  const presetSheet = presetPlan == null ? null : (() => {
    const plan = presetPlan
    const apply = presetApplyOf(plan, presetSel)
    const pickedStructure = apply.structure === true ? plan.structure.count : 0
    const pickedKeys = apply.keys?.length ?? 0
    const pickedSlots = Object.keys(apply.slots ?? {}).length
    const picked = pickedStructure + pickedKeys + pickedSlots
    const ids = (arr: string[], max = 8): string => arr.length <= max
      ? arr.join('、')
      : arr.slice(0, max).join('、') + ' 等 ' + String(arr.length) + ' 个'
    const badge = (text: string, cls?: string): unknown =>
      h('span', { className: 'sw-cmp-badge' + (cls != null && cls !== '' ? ' ' + cls : '') }, text)
    const hint = (text: string): unknown => h('div', { className: 'sw-cmp-note' }, text)
    const modeLine = plan.mode === 'lock'
      ? h('div', { className: 'sw-form-hint' },
        '按项目内 lock 逐项升级：场景 ' + (plan.framework.boardVersion === '' ? '未记' : 'v' + plan.framework.boardVersion)
        + ' → v' + plan.framework.currentVersion
        + (plan.library.counts.defs > 0 ? '；节点库 ' + String(plan.library.counts.defs) + ' 个节点 / ' + String(plan.library.counts.md) + ' 份正文' : ''))
      : plan.mode === 'no-lock'
        ? h('div', { className: 'sw-warn', role: 'alert' },
          '这份项目没有 lock：版本与内容差异判断不了，只能处理结构组。要按版本/内容升级，先 POST /lock/migrate（先 dryRun）。')
        : h('div', { className: 'sw-form-hint' }, '这个场景没有可用的实例：只按旧场景整表比对结构（版本组/内容组/开关组不适用）。')
    const structureBox = plan.structure.count === 0 ? null : h('div', null,
      h('label', { className: 'sw-cmp-ck' },
        h('input', {
          type: 'checkbox',
          checked: presetSel.structure,
          disabled: pending['presetApply'],
          onChange: () => setPresetSel((s) => ({ ...s, structure: !s.structure })),
        }),
        h('span', { className: 'sw-cmp-op' }, '采纳结构改动（' + String(plan.structure.count) + ' 项）'),
      ),
      plan.structure.added.length === 0 ? null : hint('新增：' + ids(plan.structure.added.map((x) => x.id + ' ' + (x.title === '' ? x.type : x.title)))),
      plan.structure.canceled.length === 0 ? null : hint('取消（保留生成内容与运行记录）：' + ids(plan.structure.canceled.map((x) => x.id + ' ' + x.title))),
      plan.structure.moved.length === 0 ? null : hint('换父：' + ids(plan.structure.moved.map((x) => x.id + ' ' + (x.from ?? '根') + ' → ' + (x.to ?? '根')))),
      plan.structure.retitled.length === 0 ? null : hint('改标题：' + ids(plan.structure.retitled.map((x) => x.id + ' ' + x.from + ' → ' + x.to))),
    )
    const versionBox = plan.versions.length === 0 ? null : h('div', null,
      h('div', { className: 'sw-form-hint' }, '节点版本（勾选的 key 会按库里当前定义刷新作用层字段；运行态与生成内容不动）：'),
      h('div', { className: 'sw-cmp-list' },
        ...plan.versions.map((v) => h('div', { className: 'sw-cmp-row', key: v.key },
          h('input', {
            type: 'checkbox',
            checked: presetSel.keys[v.key] === true,
            disabled: pending['presetApply'],
            'aria-label': '升级 ' + v.key,
            onChange: () => setPresetSel((s) => ({ ...s, keys: { ...s.keys, [v.key]: !(s.keys[v.key] === true) } })),
          }),
          h('div', { className: 'sw-cmp-main' },
            h('span', { className: 'sw-cmp-title' }, v.key + '：' + (v.from === '' ? '未记' : v.from) + ' → ' + v.to),
            h('div', { className: 'sw-cmp-tags' },
              badge(v.level === 'major' ? 'major（大版本）' : v.level === 'minor' ? 'minor（小版本）' : v.level === 'patch' ? 'patch（补丁）' : v.level === 'unknown' ? '版本未知' : '只换了内容指纹', v.level === 'major' ? 'new' : ''),
              badge('影响 ' + String(v.ids.length) + ' 个节点'),
              v.jsonChanged ? badge('库定义改过') : null,
            ),
            v.fields.length === 0
              ? null
              : h('span', { className: 'sw-cmp-sub' }, '字段：' + v.fields.map((f) => f.id + '（' + f.fields.join('/') + '）').join('；')),
          ),
        )),
      ))
    const contentBox = plan.content.length === 0 ? null : h('div', null,
      h('div', { className: 'sw-form-hint' }, '内容（md 指纹变了）——只报告，不在这一步覆盖：'),
      h('div', { className: 'sw-cmp-list' },
        ...plan.content.slice(0, 20).map((c) => h('div', { className: 'sw-cmp-row', key: c.key },
          h('div', { className: 'sw-cmp-main' },
            h('span', { className: 'sw-cmp-title' }, c.key),
            h('div', { className: 'sw-cmp-tags' },
              ...c.ids.map((x) => badge(x.id + (x.override ? ' 有项目覆盖' : ' 跟随库'), x.override ? 'new' : '')),
              c.manifestStale ? badge('清单没重生', 'new') : null,
            ),
            h('span', { className: 'sw-cmp-sub' },
              c.ids.some((x) => x.override)
                ? '有项目覆盖的节点去「本项目节点变更总览」逐个打开对比采纳；升级不会覆盖项目覆盖。'
                : '这些节点没有项目覆盖：派工时自然用库里的新正文，不需要在这里操作。'),
          ),
        )),
        plan.content.length > 20 ? hint('还有 ' + String(plan.content.length - 20) + ' 个 key 未列出（去「本项目节点变更总览」看全量）') : null,
      ))
    const slotBox = plan.slots.length === 0 ? null : h('div', null,
      h('div', { className: 'sw-form-hint' }, '可选节开关（新建项目默认不含可选章/节；打开 = 按框架补建或复活成待生成，关闭 = 该节与子树标已取消）：'),
      ...plan.slots.map((s) => h('label', { className: 'sw-cmp-ck', key: s.id },
        h('input', {
          type: 'checkbox',
          checked: presetSel.slots[s.id] === true,
          disabled: pending['presetApply'],
          onChange: () => setPresetSel((st) => ({ ...st, slots: { ...st.slots, [s.id]: !(st.slots[s.id] === true) } })),
        }),
        h('span', { className: 'sw-cmp-op' }, s.title + '（' + s.id + '）'),
        h('span', { className: 'sw-hint' },
          (s.enabled ? '当前开' : '当前关') + (s.canceled ? ' · 项目内已取消' : '') + (s.attention ? ' · 建议处理' : '')),
      )),
    )
    return h(Sheet, {
      key: 'preset-refresh',
      title: '采纳库变更（已冻结）',
      sub: '按 lock 逐项升级（不再整包覆盖）',
      wide: true,
      onClose: () => { if (!pending['presetApply']) { setPresetPlan(null); setPresetErr(''); setPresetSel({ structure: false, keys: {}, slots: {} }) } },
      footer: h('div', { className: 'sw-sheet-f' },
        h('span', { className: 'sw-footl' },
          '将采纳：结构 ' + String(pickedStructure) + ' · 版本 ' + String(pickedKeys) + ' · 开关 ' + String(pickedSlots)
          + (plan.summary.content > 0 ? '；内容 ' + String(plan.summary.content) + ' 个 key 走「本项目节点变更总览」' : '')
          + '。已产出的内容与确认状态不会丢，被取消的节点只标已取消、不删生成内容。'),
        h('span', { className: 'sw-grow' }),
        h('button', {
          className: 'sw-btn',
          disabled: pending['presetApply'],
          onClick: () => { setPresetPlan(null); setPresetErr(''); setPresetSel({ structure: false, keys: {}, slots: {} }) },
        }, '取消'),
        h('button', {
          className: 'sw-btn pri',
          disabled: pending['presetApply'] || picked === 0,
          title: picked === 0 ? '先勾选要采纳的项' : '只落勾选的项（服务端会重算一遍再写盘）',
          onClick: () => { void applyPresetUpgrade() },
        }, pending['presetApply'] ? '应用中…' : '应用选中 ' + String(picked) + ' 项'),
      ),
    },
      h('div', { className: 'sw-form2' },
        modeLine,
        ...plan.warnings.map((w, i) => h('div', { className: 'sw-warn', role: 'status', key: 'warn' + String(i) }, w)),
        structureBox,
        versionBox,
        contentBox,
        slotBox,
        presetErr === '' ? null : h('div', { className: 'sw-create-err', role: 'alert' }, presetErr),
      ),
    )
  })()

  /**
   * P8：补充内容（文件）弹层的目标节点每次渲染都取当前 /state 的数据（不是打开那一刻的快照）——
   * 关联成功后徽标立刻变「已关联」，不用关掉重开。
   */
  const pickUnit = picking == null
    ? null
    : (() => {
      const live = all.find((n) => n.id === picking.id)
      return { ...picking, materials: live?.materials ?? picking.materials, inputs: live?.inputs ?? picking.inputs }
    })()

  /**
   * 详情栏（v0.16.2 移到最左）：宽屏常驻，没选中给空态；窄屏不渲染它，改用 .sw-main 里的抽屉。
   * 节点会话跳转只走既有通道：onWatch → openOne → 宿主 openSessionApi（不新造跳转方式）。
   */
  const tabletExpandBtn = layoutMode !== 'mobile'
    ? { expanded: detailExpanded, onToggle: () => setDetailExpanded((v) => !v) }
    : undefined
  const onBackToTree = layoutMode === 'mobile' ? () => setMobilePane('tree') : undefined
  const showOutlineDrawerBtn = narrow || layoutMode === 'mobile' || isMobileViewport || imDockWidth > 0
  const openOutlineDrawer = (): void => {
    if (sel === WORK_COVER_SEL_ID) {
      const targetModId = resolveCoverTreePlacement(mods, false).targetModId
      if (targetModId != null) {
        setCollapsed((prev) => {
          if (prev[targetModId] !== true) return prev
          const next = { ...prev }
          delete next[targetModId]
          return next
        })
      }
    } else if (sel != null) {
      const rawById = new Map((state?.nodes ?? []).map((n) => [n.id, n]))
      const ancestors: string[] = []
      let cur = rawById.get(sel)?.parent ?? null
      const seen = new Set<string>()
      while (cur != null && cur !== '' && !seen.has(cur)) {
        seen.add(cur)
        ancestors.push(cur)
        cur = rawById.get(cur)?.parent ?? null
      }
      if (ancestors.length > 0) {
        setCollapsed((prev) => {
          const next = { ...prev }
          let changed = false
          for (const mid of ancestors) {
            if (next[mid] === true) { delete next[mid]; changed = true }
          }
          return changed ? next : prev
        })
      }
    }
    setOutlineOpen(true)
  }

  const detailEl = narrow
    ? null
    : h('div', {
      className: 'sw-detail' + (detailExpanded || detailW == null || detailW >= 620 ? ' wide' : ''),
      ref: detailRef,
      style: detailW != null ? { width: String(detailW) + 'px' } : undefined,
    },
      sel === WORK_COVER_SEL_ID
        ? h(ProjectCoverPanel, {
          key: path + ':' + WORK_COVER_SEL_ID,
          dir: path,
          docFormat,
          toast: props.toast,
          externalRev: mediaRevSeq,
          onCoverChanged,
          onOpenAssemblePreview,
          tabletExpandBtn,
          onBackToTree,
          onOpenOutline: showOutlineDrawerBtn ? openOutlineDrawer : undefined,
          outlineOpen,
        })
        : selNode == null
          ? h(DetailEmpty, { nodes: all, last: lastSelId, onPick: pickSel })
          : h(UnitPanel, { key: path + ':' + selNode.id, n: selNode, headingNum: state?.headingNums?.detail?.[selNode.id], headingNums: state?.headingNums?.detail, nodes, depsPool: all, busy: busyAny, toast: props.toast, onWatch: openOne, onOpenIm: (uid: string) => openIm('unit:' + uid), onOpenImReview: (uid: string) => openIm('review:' + uid), onSign: sign, onFreeze: (id: string) => { void freezeUnit(id) }, onGen: gen, onReject: reject, onRegen: regenBy, onComplete: complete, onEdit: editUnit, onRemoveInput: removeInput, dir: path, docFormat, externalMediaRev: mediaRevSeq, activeSearch, onReopenSearch: () => setSearchOpen(true), onClearSearch: () => setActiveSearch(null), onInlineDirtyChange: (d: boolean) => { inlineDirtyRef.current = d }, onPickFiles: (o?: { pasteHint?: boolean }) => { openPick(selNode.id, o?.pasteHint === true) }, onManageChapterKnowledge, onOpenDepsConfig, onOpenVersions: (id: string) => openVersionsModal(id), onOpenDeliverable: (id: string) => { setDelivInitId(id); setDelivOpen(true) }, onDone: refreshAfterLocalMutation, onRevisionChanged: refreshRevisionCount, audit: audit?.units[selNode.id] ?? null, auditErr, onAuditRetry: () => { void reloadAudit() }, tabletExpandBtn, onBackToTree, onOpenOutline: showOutlineDrawerBtn ? openOutlineDrawer : undefined, outlineOpen }),
    )

  const navIcon = (paths: string[]): unknown => h('svg', {
    className: 'sw-h1-ico',
    width: 16,
    height: 16,
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
  }, ...paths.map((d, i) => h('path', { key: i, d })))

  const reclaimable = !running && all.some((n) => n.status === 'doing')
  const compactCtrl = !running && pausedUnits.length === 0 && !reclaimable && needFill === 0 && filter === ''
  const costTitle = '累计耗费（折算值，不是账单）'
    + '\n模型 token：' + fmtNum(tokenTotal) + ' Tokens（输入 + 缓存命中 + 缓存写 + 输出），按 DeepSeek 官方价逐次折算 = ¥' + fmtCny(costTotal)
    + '\n按次工具：搜索 ' + fmtNum(searchesTotal) + ' 次 · 抓取 ' + fmtNum(fetchesTotal) + ' 次（各 5 元/千次）= ¥' + fmtCny(toolTotal)
    + '\n合计 ¥' + fmtCny(costTotal + toolTotal)
    + '\n口径：按节累加该节用过的**全部**子代理会话（重新生成 / 打回 / 审稿都算），换会话不会把之前的数抹掉'
    + '\n注意：法定节假日按空闲价、未单独扣除；OCR / 语音这条流水线不调用，不计费'
  const costSummaryText = fmtTok(tokenTotal) + ' · ¥' + fmtCny(costTotal + toolTotal)

  const bodyDockStyle: Record<string, string> | undefined = imDockWidth > 0
    ? { '--sw-im-dock-w': String(imDockWidth) + 'px' }
    : undefined
  return { affectedIds, allModules, assembling, blockingIds, bodyDockStyle, compactCtrl, costSummaryText, costTitle, detailEl, dispatchable, editUnit, navIcon, needFill, onBackToTree, openOne, openOutlineDrawer, pausedUnits, pickUnit, planPresetRefresh, presetSheet, ready, regenRow, removeInput, running, selNode, showOutlineDrawerBtn, shownMods, shownNodes }
}
