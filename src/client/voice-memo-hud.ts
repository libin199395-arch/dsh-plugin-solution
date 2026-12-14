/**
 * 长按「工作台助手」语音记录独立浮层组件与控制 Hook：
 *  - 录音 HUD（计时 00:05 / 02:00、实时声波条、上滑取消红态、桌面端「锁定录音」）；
 *  - 落盘后 8 秒自动消失（悬停暂停）轻提示条，含「查看便签」「转为待办」「发给助手」「配置语音转文字」一键动作；
 *  - DeepSeek ASR 密钥配置紧凑弹窗（仅显示掩码，绝不回显明文 Key）。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { HomeMemoItem } from '../api.js'
import { notifyMemoMutated } from './home-memo-logic.js'
import { API, apiGet, apiPost } from './http.js'
import {
  VOICE_MIN_DURATION_SEC,
  createVoiceRecorder,
  type VoiceRecorderController,
  type VoiceRecordingResult,
} from './voice-recorder.js'

export const VOICE_LONG_PRESS_MS = 380
export const VOICE_MOVE_CANCEL_PX = 6
export const VOICE_SLIDE_UP_CANCEL_PX = 48

export const SW_OPEN_ASR_CONFIG_EVENT = 'sw-open-asr-config'
export const SW_FOCUS_MEMO_EVENT = 'sw-focus-memo'
export const SW_TODO_MUTATED_EVENT = 'sw-todo-mutated'

export function requestOpenAsrConfig(): void {
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SW_OPEN_ASR_CONFIG_EVENT))
    }
  } catch { /* ignore */ }
}

export function requestFocusMemo(memoId: string): void {
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SW_FOCUS_MEMO_EVENT, { detail: { memoId } }))
    }
  } catch { /* ignore */ }
}

export function notifyTodoMutated(): void {
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(SW_TODO_MUTATED_EVENT))
    }
  } catch { /* ignore */ }
}

export interface AsrConfigStatusView {
  configured: boolean
  source: 'config' | 'env' | 'none'
  endpoint: string
  keyHint: string
  syncToCloud: boolean
}

interface VoiceResultBannerState {
  memo: HomeMemoItem
  transcribed: boolean
  needConfig: boolean
  transcribeError: string
}

export interface VoiceMemoController {
  recording: boolean
  uploading: boolean
  locked: boolean
  slideCancel: boolean
  elapsedSec: number
  level: number
  resultBanner: VoiceResultBannerState | null
  asrModalOpen: boolean
  openAsrModal: () => void
  closeAsrModal: () => void
  startVoicePress: () => void
  setSlideCancel: (v: boolean) => void
  endVoicePress: (cancelledBySlide: boolean) => void
  lockRecording: () => void
  finishLockedRecording: () => void
  cancelRecording: () => void
  dismissResultBanner: () => void
  pauseResultBannerTimer: (paused: boolean) => void
}

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
}

export function useVoiceMemoController(opts: {
  projectDir?: string | null
  projectName?: string
  toast: (s: string) => void
}): VoiceMemoController {
  const recorderRef = useRef<VoiceRecorderController | null>(null)
  const lockedRef = useRef(false)
  const activeSessionRef = useRef(0)
  const projDirRef = useRef(opts.projectDir ?? '')
  const projNameRef = useRef(opts.projectName ?? '')
  projDirRef.current = opts.projectDir ?? ''
  projNameRef.current = opts.projectName ?? ''

  const [recording, setRecording] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [locked, setLocked] = useState(false)
  const [slideCancel, setSlideCancelState] = useState(false)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [level, setLevel] = useState(0)
  const [resultBanner, setResultBanner] = useState<VoiceResultBannerState | null>(null)
  const [bannerPaused, setBannerPaused] = useState(false)
  const [asrModalOpen, setAsrModalOpen] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onOpenCfg = (): void => setAsrModalOpen(true)
    window.addEventListener(SW_OPEN_ASR_CONFIG_EVENT, onOpenCfg)
    return () => window.removeEventListener(SW_OPEN_ASR_CONFIG_EVENT, onOpenCfg)
  }, [])

  // 卸载时确保彻底释放麦克风
  useEffect(() => {
    return () => {
      recorderRef.current?.cancel()
      recorderRef.current = null
    }
  }, [])

  // 8 秒自动消失（悬停暂停）
  useEffect(() => {
    if (resultBanner == null || bannerPaused) return
    const t = setTimeout(() => setResultBanner(null), 8000)
    return () => clearTimeout(t)
  }, [resultBanner, bannerPaused])

  const uploadRecordingResult = async (res: VoiceRecordingResult): Promise<void> => {
    if (res.durationSec < VOICE_MIN_DURATION_SEC || res.base64 === '') {
      opts.toast('说话时间太短，已取消保存')
      return
    }
    setUploading(true)
    try {
      const pDir = projDirRef.current.trim()
      const pName = projNameRef.current.trim()
      const j = await apiPost<{
        ok?: boolean
        item?: HomeMemoItem
        transcribed?: boolean
        needConfig?: boolean
        transcribeError?: string
        error?: string
      }>(API + '/memos/voice', {
        audioBase64: res.base64,
        durationSec: res.durationSec,
        color: 'paper',
        ...(pDir !== '' ? { projectDir: pDir, projectName: pName } : {}),
      })
      if (j.ok !== true || j.item == null) {
        opts.toast(String(j.error ?? '保存语音便签失败'))
        return
      }
      notifyMemoMutated()
      setBannerPaused(false)
      setResultBanner({
        memo: j.item,
        transcribed: j.transcribed === true,
        needConfig: j.needConfig === true,
        transcribeError: typeof j.transcribeError === 'string' ? j.transcribeError : '',
      })
    } catch (e) {
      opts.toast('保存语音便签失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setUploading(false)
    }
  }

  const resetRecUi = (): void => {
    lockedRef.current = false
    setLocked(false)
    setRecording(false)
    setSlideCancelState(false)
    setElapsedSec(0)
    setLevel(0)
  }

  const startVoicePress = (): void => {
    if (recording || uploading) return
    const sessionId = activeSessionRef.current + 1
    activeSessionRef.current = sessionId
    lockedRef.current = false
    setLocked(false)
    setSlideCancelState(false)
    setElapsedSec(0)
    setLevel(0)
    setRecording(true)

    const rec = createVoiceRecorder()
    recorderRef.current = rec
    void rec.start({
      onLevel: (lv) => {
        if (activeSessionRef.current === sessionId) setLevel(lv)
      },
      onTick: (sec) => {
        if (activeSessionRef.current === sessionId) setElapsedSec(sec)
      },
      onAutoStop: (res) => {
        if (activeSessionRef.current !== sessionId) return
        resetRecUi()
        opts.toast('已达到 2 分钟录音上限，正在自动保存…')
        void uploadRecordingResult(res)
      },
    }).catch((err) => {
      if (activeSessionRef.current !== sessionId) return
      recorderRef.current?.cancel()
      recorderRef.current = null
      resetRecUi()
      opts.toast(err instanceof Error ? err.message : String(err))
    })
  }

  const cancelRecording = (): void => {
    activeSessionRef.current += 1
    recorderRef.current?.cancel()
    recorderRef.current = null
    resetRecUi()
    opts.toast('已取消录音')
  }

  const finishAndUpload = (): void => {
    const rec = recorderRef.current
    recorderRef.current = null
    activeSessionRef.current += 1
    resetRecUi()
    if (rec == null) return
    void rec.stop().then((res) => uploadRecordingResult(res))
  }

  const endVoicePress = (cancelledBySlide: boolean): void => {
    if (!recording) return
    if (lockedRef.current) return
    if (cancelledBySlide) {
      cancelRecording()
      return
    }
    finishAndUpload()
  }

  const lockRecording = (): void => {
    if (!recording) return
    lockedRef.current = true
    setLocked(true)
    setSlideCancelState(false)
  }

  return {
    recording,
    uploading,
    locked,
    slideCancel,
    elapsedSec,
    level,
    resultBanner,
    asrModalOpen,
    openAsrModal: () => setAsrModalOpen(true),
    closeAsrModal: () => setAsrModalOpen(false),
    startVoicePress,
    setSlideCancel: (v) => {
      if (!lockedRef.current) setSlideCancelState(v)
    },
    endVoicePress,
    lockRecording,
    finishLockedRecording: finishAndUpload,
    cancelRecording,
    dismissResultBanner: () => setResultBanner(null),
    pauseResultBannerTimer: (p) => setBannerPaused(p),
  }
}

function AsrConfigModal(props: {
  onClose: () => void
  toast: (s: string) => void
}): unknown {
  const [status, setStatus] = useState<AsrConfigStatusView | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [endpoint, setEndpoint] = useState('')
  const [syncToCloud, setSyncToCloud] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    let alive = true
    void apiGet<Partial<AsrConfigStatusView> & { ok?: boolean }>(API + '/memos/asr-config')
      .then((j) => {
        if (!alive || j.ok !== true) return
        const st: AsrConfigStatusView = {
          configured: j.configured === true,
          source: j.source === 'config' || j.source === 'env' ? j.source : 'none',
          endpoint: typeof j.endpoint === 'string' ? j.endpoint : 'https://api.deepseek.com/v1/tools/asr',
          keyHint: typeof j.keyHint === 'string' ? j.keyHint : '',
          syncToCloud: j.syncToCloud !== false,
        }
        setStatus(st)
        setEndpoint(st.endpoint)
        setSyncToCloud(st.syncToCloud)
      })
      .catch(() => { /* ignore */ })
    return () => { alive = false }
  }, [])

  const save = async (): Promise<void> => {
    setErr('')
    setBusy(true)
    try {
      const payload: Record<string, unknown> = { endpoint: endpoint.trim(), syncToCloud }
      if (apiKey.trim() !== '') payload.apiKey = apiKey.trim()
      const j = await apiPost<Partial<AsrConfigStatusView> & { ok?: boolean; error?: string }>(API + '/memos/asr-config', payload)
      if (j.ok !== true) {
        setErr(String(j.error ?? '保存失败'))
        return
      }
      const nextSync = j.syncToCloud !== false
      setStatus({
        configured: j.configured === true,
        source: j.source === 'config' || j.source === 'env' ? j.source : 'none',
        endpoint: typeof j.endpoint === 'string' ? j.endpoint : endpoint,
        keyHint: typeof j.keyHint === 'string' ? j.keyHint : '',
        syncToCloud: nextSync,
      })
      setSyncToCloud(nextSync)
      setApiKey('')
      props.toast(nextSync ? '语音转文字配置已保存（将随 OneDrive 多端同步）' : '语音转文字配置已保存（仅本机保存）')
      props.onClose()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const clearKey = async (): Promise<void> => {
    setErr('')
    setBusy(true)
    try {
      const j = await apiPost<Partial<AsrConfigStatusView> & { ok?: boolean; error?: string }>(API + '/memos/asr-config', { clearKey: true, syncToCloud })
      if (j.ok !== true) {
        setErr(String(j.error ?? '清除失败'))
        return
      }
      const nextSync = j.syncToCloud !== false
      setStatus({
        configured: j.configured === true,
        source: j.source === 'config' || j.source === 'env' ? j.source : 'none',
        endpoint: typeof j.endpoint === 'string' ? j.endpoint : 'https://api.deepseek.com/v1/tools/asr',
        keyHint: typeof j.keyHint === 'string' ? j.keyHint : '',
        syncToCloud: nextSync,
      })
      setSyncToCloud(nextSync)
      setApiKey('')
      props.toast(nextSync ? '已清除 DeepSeek API Key（变更将同步至其他设备）' : '已清除本机保存的 DeepSeek API Key')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const sourceLabel = status == null
    ? '读取中…'
    : status.source === 'config'
      ? (status.syncToCloud
        ? `已配置 · 随 OneDrive 多端同步（${status.keyHint}）`
        : `已配置 · 仅本机保存（${status.keyHint}）`)
      : status.source === 'env'
        ? `已配置（环境变量 ${status.keyHint}）`
        : '尚未配置（录音仍会完整本地保存，可配置后一键转写）'

  const normalizedKeyInput = apiKey.trim().replace(/^(?:bearer\s+)+/i, '').replace(/^['"`]+|['"`]+$/g, '').trim()
  const isOfficialDeepSeekEndpoint = endpoint.trim() === '' || /api\.deepseek\.com/i.test(endpoint)
  const keyPrefixWarn = normalizedKeyInput !== '' && isOfficialDeepSeekEndpoint && !normalizedKeyInput.startsWith('sk-')
    ? '提示：DeepSeek 官方 API Key 通常以 sk- 开头，请确认未漏复制前缀（若确认无误仍可直接保存）。'
    : ''

  return h('div', {
    className: 'sw-asr-mask',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': '配置语音转文字（DeepSeek ASR）',
    onClick: props.onClose,
  },
    h('div', {
      className: 'sw-asr-modal',
      onClick: (e: { stopPropagation(): void }) => e.stopPropagation(),
    },
      h('div', { className: 'sw-asr-hd' },
        h('div', { className: 'sw-asr-title' }, '语音转文字设置（DeepSeek ASR）'),
        h('button', {
          type: 'button',
          className: 'sw-asr-x',
          'aria-label': '关闭',
          onClick: props.onClose,
        }, '×'),
      ),
      h('div', { className: 'sw-asr-body' },
        h('div', { className: 'sw-asr-status' + (status?.configured ? ' is-ok' : '') }, sourceLabel),
        h('label', { className: 'sw-asr-field' },
          h('span', { className: 'sw-asr-lbl' }, 'DeepSeek API Key'),
          h('input', {
            type: 'password',
            className: 'sw-asr-in',
            value: apiKey,
            placeholder: status?.configured ? '留空保持当前密钥，输入新密钥即可覆盖…' : 'sk-...',
            autoComplete: 'off',
            onInput: (e: { target: { value: string } }) => setApiKey(e.target.value),
          }),
          keyPrefixWarn !== ''
            ? h('div', { className: 'sw-asr-warn', role: 'status' }, keyPrefixWarn)
            : null,
        ),
        h('label', { className: 'sw-asr-field' },
          h('span', { className: 'sw-asr-lbl' }, 'ASR 接口地址（默认官方地址）'),
          h('input', {
            type: 'url',
            className: 'sw-asr-in',
            value: endpoint,
            placeholder: 'https://api.deepseek.com/v1/tools/asr',
            onInput: (e: { target: { value: string } }) => setEndpoint(e.target.value),
          }),
        ),
        h('label', { className: 'sw-asr-sync-opt' },
          h('input', {
            type: 'checkbox',
            className: 'sw-asr-sync-chk',
            checked: syncToCloud,
            disabled: busy,
            onChange: (e: { target: { checked: boolean } }) => setSyncToCloud(e.target.checked),
          }),
          h('span', { className: 'sw-asr-sync-txt' }, '随 OneDrive 自动同步到我的手机 / 平板'),
        ),
        h('div', { className: 'sw-asr-note' },
          '同步与安全说明：默认随个人 OneDrive 私有资产目录在多设备间同步，绝不进入对外导出的项目/场景交接包，界面永不回显明文；取消勾选则仅保存在本机。',
        ),
        err !== '' ? h('div', { className: 'sw-asr-err' }, err) : null,
      ),
      h('div', { className: 'sw-asr-ft' },
        status?.source === 'config'
          ? h('button', {
            type: 'button',
            className: 'sw-btn sw-asr-clr',
            disabled: busy,
            onClick: () => { void clearKey() },
          }, '清除密钥')
          : h('span', null),
        h('div', { className: 'sw-asr-ft-r' },
          h('button', { type: 'button', className: 'sw-btn', disabled: busy, onClick: props.onClose }, '取消'),
          h('button', {
            type: 'button',
            className: 'sw-btn pri',
            disabled: busy,
            onClick: () => { void save() },
          }, busy ? '保存中…' : '保存设置'),
        ),
      ),
    ),
  )
}

export interface VoiceMemoOverlayProps {
  ctrl: VoiceMemoController
  toast: (s: string) => void
  onViewMemo: (memoId: string) => void
  onSendToAssistant: (text: string) => void
}

const WAVE_WEIGHTS = [0.38, 0.62, 0.88, 1.0, 0.92, 0.72, 0.55, 0.82, 0.96, 0.68, 0.48]

export function VoiceMemoOverlay(props: VoiceMemoOverlayProps): unknown {
  const { ctrl } = props
  const [convertingTodo, setConvertingTodo] = useState(false)

  const handleToTodo = async (memo: HomeMemoItem): Promise<void> => {
    if (convertingTodo) return
    setConvertingTodo(true)
    try {
      const j = await apiPost<{ ok?: boolean; error?: string }>(API + '/memos', {
        action: 'to-todo',
        id: memo.id,
      })
      if (j.ok !== true) {
        props.toast(String(j.error ?? '转为待办失败'))
        return
      }
      notifyTodoMutated()
      props.toast('已记入待办事项')
      ctrl.dismissResultBanner()
    } catch (e) {
      props.toast('转为待办失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setConvertingTodo(false)
    }
  }

  const content = h('div', { className: 'sw-voice-portal' },
    (ctrl.recording || ctrl.uploading)
      ? h('div', {
        className: 'sw-voice-hud'
          + (ctrl.slideCancel ? ' is-cancel' : '')
          + (ctrl.locked ? ' is-locked' : '')
          + (ctrl.uploading ? ' is-uploading' : ''),
        role: 'status',
        'aria-live': 'polite',
      },
        ctrl.uploading
          ? h('div', { className: 'sw-voice-hud-row' },
            h('span', { className: 'sw-voice-spin', 'aria-hidden': true }),
            h('span', { className: 'sw-voice-hud-msg' }, '正在保存语音并转写文字…'),
          )
          : [
            h('div', { key: 'vtop', className: 'sw-voice-hud-top' },
              h('span', { className: 'sw-voice-dot', 'aria-hidden': true }),
              h('span', { className: 'sw-voice-timer' }, `${fmtClock(ctrl.elapsedSec)} / 02:00`),
              !ctrl.locked
                ? h('button', {
                  type: 'button',
                  className: 'sw-voice-lock-btn',
                  title: '锁定录音后可松开手指继续口述',
                  onPointerDown: (e: { stopPropagation(): void }) => e.stopPropagation(),
                  onClick: () => ctrl.lockRecording(),
                }, '锁定录音')
                : h('span', { className: 'sw-voice-lock-tag' }, '已锁定'),
            ),
            h('div', { key: 'vwave', className: 'sw-voice-waves', 'aria-hidden': true },
              ...WAVE_WEIGHTS.map((w, idx) => {
                const hPx = Math.round(6 + Math.min(1, Math.max(0.12, ctrl.level * w + 0.14)) * 22)
                return h('span', {
                  key: 'wb-' + String(idx),
                  className: 'sw-voice-bar',
                  style: { height: `${hPx}px` },
                })
              }),
            ),
            h('div', { key: 'vhint', className: 'sw-voice-hud-hint' },
              ctrl.slideCancel
                ? '松开手指，取消录音'
                : (ctrl.locked ? '可从容口述，完成后点击下方保存' : '松开保存 · 上滑取消'),
            ),
            ctrl.locked
              ? h('div', { key: 'vacts', className: 'sw-voice-hud-acts' },
                h('button', {
                  type: 'button',
                  className: 'sw-voice-act-btn is-cancel',
                  onClick: () => ctrl.cancelRecording(),
                }, '取消'),
                h('button', {
                  type: 'button',
                  className: 'sw-voice-act-btn is-done',
                  onClick: () => ctrl.finishLockedRecording(),
                }, '完成并保存'),
              )
              : null,
          ],
      )
      : null,

    ctrl.resultBanner != null
      ? h('div', {
        className: 'sw-voice-toast',
        role: 'status',
        onMouseEnter: () => ctrl.pauseResultBannerTimer(true),
        onMouseLeave: () => ctrl.pauseResultBannerTimer(false),
      },
        h('div', { className: 'sw-voice-toast-hd' },
          h('span', { className: 'sw-voice-toast-badge' },
            ctrl.resultBanner.transcribed ? '语音已转写并存为便签' : '语音便签已保存',
          ),
          h('button', {
            type: 'button',
            className: 'sw-voice-toast-x',
            'aria-label': '关闭提示',
            onClick: () => ctrl.dismissResultBanner(),
          }, '×'),
        ),
        h('div', { className: 'sw-voice-toast-txt' },
          ctrl.resultBanner.memo.content || '语音便签（待转写）',
        ),
        ctrl.resultBanner.transcribeError !== ''
          ? h('div', { className: 'sw-voice-toast-warn' }, ctrl.resultBanner.transcribeError)
          : null,
        ctrl.resultBanner.needConfig
          ? h('div', { className: 'sw-voice-toast-warn' }, '未配置 DeepSeek API Key，录音已本地保留，配置后可一键转写')
          : null,
        h('div', { className: 'sw-voice-toast-acts' },
          h('button', {
            type: 'button',
            className: 'sw-voice-tbtn is-pri',
            onClick: () => {
              const id = ctrl.resultBanner?.memo.id ?? ''
              ctrl.dismissResultBanner()
              if (id !== '') props.onViewMemo(id)
            },
          }, '查看便签'),
          h('button', {
            type: 'button',
            className: 'sw-voice-tbtn',
            disabled: convertingTodo,
            onClick: () => {
              if (ctrl.resultBanner != null) void handleToTodo(ctrl.resultBanner.memo)
            },
          }, '转为待办'),
          h('button', {
            type: 'button',
            className: 'sw-voice-tbtn',
            onClick: () => {
              const txt = ctrl.resultBanner?.memo.content ?? ''
              ctrl.dismissResultBanner()
              props.onSendToAssistant(txt)
            },
          }, '发给助手'),
          ctrl.resultBanner.needConfig
            ? h('button', {
              type: 'button',
              className: 'sw-voice-tbtn is-cfg',
              onClick: () => {
                ctrl.dismissResultBanner()
                ctrl.openAsrModal()
              },
            }, '配置语音转文字')
            : null,
        ),
      )
      : null,

    ctrl.asrModalOpen
      ? h(AsrConfigModal, { onClose: ctrl.closeAsrModal, toast: props.toast })
      : null,
  )

  if (!ctrl.recording && !ctrl.uploading && ctrl.resultBanner == null && !ctrl.asrModalOpen) {
    return null
  }
  return typeof document !== 'undefined' && document.body != null
    ? createPortal(content, document.body)
    : content
}
