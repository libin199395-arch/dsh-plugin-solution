/**
 * 纯 TypeScript 16kHz 单声道 16-bit PCM WAV 编码器与浏览器/WebView 麦克风录音控制器（零第三方依赖、零相对运行期导入）。
 *  - `encodeMono16kWav`：任意输入采样率（如 44.1kHz / 48kHz）线性重采样至 16000 Hz 并输出标准 44 字节 RIFF/WAVE PCM16；
 *  - `createVoiceRecorder`：支持 Web Audio PCM 采集与 MediaRecorder + decodeAudioData 双路径回退、实时音量电平、118 秒安全自动停止与零残留麦克风释放；
 *  - `detectDshmVoiceBridge`：每次实时探测 `globalThis.__DSHM_BRIDGES__` 预留鸿蒙原生语音桥，绝不缓存引用。
 */

export const VOICE_SAMPLE_RATE = 16000
export const VOICE_MAX_DURATION_SEC = 118
export const VOICE_MIN_DURATION_SEC = 0.8

export interface DshmVoiceBridge {
  startVoiceRecord?: () => string | Promise<string>
  stopVoiceRecord?: () => string | Promise<string>
  cancelVoiceRecord?: () => void
}

export interface DshmNativeCaptureBridge {
  startNativeCapture: () => number | string
  nativeCaptureState?: () => unknown
  takeNativeCapture: () => string
  cancelNativeCapture: (generation?: number | string) => void
}

/** 每次调用实时读取 `globalThis.__DSHM_BRIDGES__` 鸿蒙原生采集桥（不缓存引用） */
export function detectDshmNativeCaptureBridge(): DshmNativeCaptureBridge | undefined {
  const g = globalThis as { __DSHM_BRIDGES__?: unknown }
  const b = g.__DSHM_BRIDGES__
  if (b == null || typeof b !== 'object') return undefined
  const rec = b as Record<string, unknown>
  if (
    typeof rec.startNativeCapture === 'function'
    && typeof rec.takeNativeCapture === 'function'
    && typeof rec.cancelNativeCapture === 'function'
  ) {
    return rec as unknown as DshmNativeCaptureBridge
  }
  return undefined
}

/** 每次调用实时读取 `globalThis.__DSHM_BRIDGES__` 预留原生语音桥（不缓存引用，保留向后兼容） */
export function detectDshmVoiceBridge(): DshmVoiceBridge | undefined {
  const g = globalThis as { __DSHM_BRIDGES__?: unknown }
  const b = g.__DSHM_BRIDGES__
  if (b == null || typeof b !== 'object') return undefined
  const rec = b as Record<string, unknown>
  if (typeof rec.startVoiceRecord === 'function' && typeof rec.stopVoiceRecord === 'function') {
    return rec as unknown as DshmVoiceBridge
  }
  return undefined
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i))
  }
}

/** 线性重采样至 16000 Hz 单声道并编码为标准 44 字节头 16-bit PCM WAV */
export function encodeMono16kWav(samples: Float32Array, inputSampleRate: number): Uint8Array {
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    throw new Error('采样率非法')
  }
  const targetRate = VOICE_SAMPLE_RATE
  let resampled: Float32Array
  if (samples.length === 0) {
    resampled = new Float32Array(0)
  } else if (Math.round(inputSampleRate) === targetRate) {
    resampled = samples
  } else {
    const ratio = inputSampleRate / targetRate
    const outLen = Math.max(1, Math.round(samples.length / ratio))
    resampled = new Float32Array(outLen)
    const lastIdx = samples.length - 1
    for (let i = 0; i < outLen; i += 1) {
      const pos = i * ratio
      const idx = Math.floor(pos)
      if (idx >= lastIdx) {
        resampled[i] = samples[lastIdx]
      } else {
        const frac = pos - idx
        resampled[i] = samples[idx] * (1 - frac) + samples[idx + 1] * frac
      }
    }
  }

  const dataBytes = resampled.length * 2
  const out = new Uint8Array(44 + dataBytes)
  const view = new DataView(out.buffer)

  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true) // PCM fmt chunk size
  view.setUint16(20, 1, true) // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true) // NumChannels = 1 (Mono)
  view.setUint32(24, targetRate, true) // SampleRate = 16000
  view.setUint32(28, targetRate * 2, true) // ByteRate = 16000 * 1 * 2
  view.setUint16(32, 2, true) // BlockAlign = 1 * 2
  view.setUint16(34, 16, true) // BitsPerSample = 16
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataBytes, true)

  let offset = 44
  for (let i = 0; i < resampled.length; i += 1) {
    const s = Math.max(-1, Math.min(1, resampled[i]))
    const int16 = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff)
    view.setInt16(offset, int16, true)
    offset += 2
  }
  return out
}

/** 将 Uint8Array 安全分块编码为 base64（避免超长展开触发栈溢出） */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let bin = ''
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      const sub = bytes.subarray(i, Math.min(bytes.length, i + chunk))
      bin += String.fromCharCode(...sub)
    }
    return btoa(bin)
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  }
  throw new Error('当前环境不支持 Base64 编码')
}

/** 将 Base64（支持纯串或可选 `data:...;base64,` 前缀）解码为 Uint8Array，兼容浏览器 atob 与 Node Buffer */
export function base64ToUint8Array(b64: string): Uint8Array {
  if (typeof b64 !== 'string') return new Uint8Array(0)
  let s = b64.trim()
  if (s === '') return new Uint8Array(0)
  if (s.startsWith('data:')) {
    const comma = s.indexOf(',')
    if (comma >= 0) s = s.slice(comma + 1).trim()
  }
  s = s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  if (s === '') return new Uint8Array(0)
  const pad = s.length % 4
  if (pad === 2) s += '=='
  else if (pad === 3) s += '='
  if (typeof atob === 'function') {
    const bin = atob(s)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i)
    }
    return out
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(s, 'base64')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  throw new Error('当前环境不支持 Base64 解码')
}

function isRiffWave(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 // RIFF
    && bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45 // WAVE
}

function isCanonicalMono16kWav44(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44 || !isRiffWave(bytes)) return false
  if (
    bytes[12] !== 0x66 || bytes[13] !== 0x6d || bytes[14] !== 0x74 || bytes[15] !== 0x20 // fmt 
    || bytes[36] !== 0x64 || bytes[37] !== 0x61 || bytes[38] !== 0x74 || bytes[39] !== 0x61 // data
  ) {
    return false
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const dataBytes = view.getUint32(40, true)
  return bytes.byteLength === 44 + dataBytes
    && dataBytes % 2 === 0
    && view.getUint32(4, true) === 36 + dataBytes
    && view.getUint32(16, true) === 16
    && view.getUint16(20, true) === 1
    && view.getUint16(22, true) === 1
    && view.getUint32(24, true) === VOICE_SAMPLE_RATE
    && view.getUint32(28, true) === VOICE_SAMPLE_RATE * 2
    && view.getUint16(32, true) === 2
    && view.getUint16(34, true) === 16
}

/** 纯 TS 解析任意 PCM（8/16/24/32-bit 整型与 32-bit IEEE Float）单/多声道 WAV 并混音为单声道 Float32Array */
export function decodeWavToMonoFloat32(bytes: Uint8Array): { samples: Float32Array; sampleRate: number } | null {
  if (bytes.byteLength < 44 || !isRiffWave(bytes)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 12
  let audioFormat = 0
  let numChannels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let dataOffset = -1
  let dataSize = 0

  while (offset + 8 <= bytes.byteLength) {
    const id0 = bytes[offset]
    const id1 = bytes[offset + 1]
    const id2 = bytes[offset + 2]
    const id3 = bytes[offset + 3]
    const chunkSize = view.getUint32(offset + 4, true)
    const payload = offset + 8
    if (id0 === 0x66 && id1 === 0x6d && id2 === 0x74 && id3 === 0x20) { // "fmt "
      if (chunkSize < 16 || payload + 16 > bytes.byteLength) return null
      audioFormat = view.getUint16(payload, true)
      numChannels = view.getUint16(payload + 2, true)
      sampleRate = view.getUint32(payload + 4, true)
      bitsPerSample = view.getUint16(payload + 14, true)
      if (audioFormat === 0xfffe && chunkSize >= 40 && payload + 40 <= bytes.byteLength) {
        audioFormat = view.getUint16(payload + 24, true)
      }
    } else if (id0 === 0x64 && id1 === 0x61 && id2 === 0x74 && id3 === 0x61) { // "data"
      dataOffset = payload
      dataSize = Math.min(chunkSize, Math.max(0, bytes.byteLength - payload))
    }
    const step = 8 + chunkSize + (chunkSize % 2)
    if (step < 8 || offset + step > bytes.byteLength) break
    offset += step
  }

  if (numChannels < 1 || sampleRate <= 0 || dataOffset < 0) return null
  const isIntPcm = audioFormat === 1 && (bitsPerSample === 8 || bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32)
  const isFloat32 = audioFormat === 3 && bitsPerSample === 32
  if (!isIntPcm && !isFloat32) return null

  const bytesPerSample = bitsPerSample / 8
  const frameBytes = bytesPerSample * numChannels
  if (frameBytes <= 0) return null
  const frameCount = Math.floor(dataSize / frameBytes)
  const out = new Float32Array(frameCount)

  for (let i = 0; i < frameCount; i += 1) {
    let sum = 0
    const frameBase = dataOffset + i * frameBytes
    for (let c = 0; c < numChannels; c += 1) {
      const pos = frameBase + c * bytesPerSample
      let v = 0
      if (isFloat32) {
        v = Math.max(-1, Math.min(1, view.getFloat32(pos, true)))
      } else if (bitsPerSample === 8) {
        v = (bytes[pos] - 128) / 128
      } else if (bitsPerSample === 16) {
        v = view.getInt16(pos, true) / 32768
      } else if (bitsPerSample === 24) {
        let s24 = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16)
        if ((s24 & 0x800000) !== 0) s24 |= ~0xffffff
        v = s24 / 8388608
      } else {
        v = view.getInt32(pos, true) / 2147483648
      }
      sum += v
    }
    out[i] = sum / numChannels
  }

  return { samples: out, sampleRate }
}

/**
 * 将原生采集桥返回的原始字节规范化为标准 44 字节头 16kHz 单声道 16-bit PCM WAV：
 *  1. 空字节返回空 WAV 与 durationSec: 0；
 *  2. RIFF/WAVE：已是标准 canonical 16kHz 单声道 PCM16 时零损耗透传，否则纯 TS 解码重采样；
 *  3. 其他容器格式：尝试 decodeEncoded 或 AudioContext.decodeAudioData 解码重采样；
 *  4. 裸 16kHz 单声道 Int16 PCM 字节流：按偶数字节截齐并补写标准 44 字节 WAV 头。
 */
export async function normalizeCapturedBytesToMono16kWav(
  bytes: Uint8Array,
  decodeEncoded?: (ab: ArrayBuffer) => Promise<AudioBuffer>,
): Promise<{ wav: Uint8Array; durationSec: number }> {
  if (bytes.byteLength === 0) {
    return { wav: encodeMono16kWav(new Float32Array(0), VOICE_SAMPLE_RATE), durationSec: 0 }
  }

  if (isRiffWave(bytes)) {
    if (isCanonicalMono16kWav44(bytes)) {
      const dataBytes = bytes.byteLength - 44
      const durationSec = dataBytes > 0 ? Math.round((dataBytes / (VOICE_SAMPLE_RATE * 2)) * 10) / 10 : 0
      return { wav: bytes, durationSec }
    }
    const decodedWav = decodeWavToMonoFloat32(bytes)
    if (decodedWav != null) {
      const wav = encodeMono16kWav(decodedWav.samples, decodedWav.sampleRate)
      const durationSec = decodedWav.samples.length > 0
        ? Math.round((decodedWav.samples.length / decodedWav.sampleRate) * 10) / 10
        : 0
      return { wav, durationSec }
    }
  }

  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
  if (typeof decodeEncoded === 'function') {
    try {
      const decoded = await decodeEncoded(ab)
      const mono = mixAudioBufferToMono(decoded)
      const rate = decoded.sampleRate || VOICE_SAMPLE_RATE
      const wav = encodeMono16kWav(mono, rate)
      const durationSec = mono.length > 0 ? Math.round((mono.length / rate) * 10) / 10 : 0
      return { wav, durationSec }
    } catch { /* 回退至裸 PCM 解析 */ }
  } else {
    const AudioCtxCtor = (globalThis as unknown as {
      AudioContext?: typeof AudioContext
      webkitAudioContext?: typeof AudioContext
    }).AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (AudioCtxCtor != null) {
      let decCtx: AudioContext | null = null
      try {
        decCtx = new AudioCtxCtor()
        const decoded = await decCtx.decodeAudioData(ab)
        const mono = mixAudioBufferToMono(decoded)
        const rate = decoded.sampleRate || VOICE_SAMPLE_RATE
        const wav = encodeMono16kWav(mono, rate)
        const durationSec = mono.length > 0 ? Math.round((mono.length / rate) * 10) / 10 : 0
        return { wav, durationSec }
      } catch {
        /* 回退至裸 PCM 解析 */
      } finally {
        if (decCtx != null && decCtx.state !== 'closed') {
          try { void decCtx.close() } catch { /* ignore */ }
        }
      }
    }
  }

  const evenBytes = bytes.byteLength - (bytes.byteLength % 2)
  const sampleCount = evenBytes / 2
  const samples = new Float32Array(sampleCount)
  if (sampleCount > 0) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, evenBytes)
    for (let i = 0; i < sampleCount; i += 1) {
      samples[i] = view.getInt16(i * 2, true) / 32768
    }
  }
  const wav = encodeMono16kWav(samples, VOICE_SAMPLE_RATE)
  const durationSec = sampleCount > 0 ? Math.round((sampleCount / VOICE_SAMPLE_RATE) * 10) / 10 : 0
  return { wav, durationSec }
}

export interface VoiceRecordingResult {
  wav: Uint8Array
  base64: string
  durationSec: number
}

export interface VoiceRecorderStartOpts {
  onLevel?: (level: number) => void
  onTick?: (elapsedSec: number) => void
  onAutoStop?: (res: VoiceRecordingResult) => void
}

export interface VoiceRecorderController {
  start: (opts?: VoiceRecorderStartOpts) => Promise<void>
  stop: () => Promise<VoiceRecordingResult>
  cancel: () => void
  isRecording: () => boolean
}

function mergeFloat32Chunks(chunks: readonly Float32Array[]): Float32Array {
  let total = 0
  for (const c of chunks) total += c.length
  const out = new Float32Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.length
  }
  return out
}

function mixAudioBufferToMono(ab: AudioBuffer): Float32Array {
  const len = ab.length
  const chs = ab.numberOfChannels
  if (chs <= 1) return new Float32Array(ab.getChannelData(0))
  const out = new Float32Array(len)
  for (let c = 0; c < chs; c += 1) {
    const data = ab.getChannelData(c)
    for (let i = 0; i < len; i += 1) {
      out[i] += data[i] / chs
    }
  }
  return out
}

/** 创建浏览器/WebView 麦克风录音器（自动降级 + 118s 上限保护 + 彻底释放麦克风句柄） */
export function createVoiceRecorder(): VoiceRecorderController {
  let active = false
  let startedAt = 0
  let stream: MediaStream | null = null
  let audioCtx: AudioContext | null = null
  let sourceNode: MediaStreamAudioSourceNode | null = null
  let analyserNode: AnalyserNode | null = null
  let procNode: ScriptProcessorNode | null = null
  let silentGain: GainNode | null = null
  let mediaRecorder: MediaRecorder | null = null
  let mediaChunks: Blob[] = []
  let pcmChunks: Float32Array[] = []
  let inputRate = 48000
  let tickTimer: ReturnType<typeof setInterval> | null = null
  let nativePulseTimer: ReturnType<typeof setInterval> | null = null
  let levelRaf: number | null = null
  let stoppingPromise: Promise<VoiceRecordingResult> | null = null
  let nativeBridge: DshmNativeCaptureBridge | null = null
  let nativeGeneration: number | string | null = null

  const cleanupHardware = (): void => {
    if (tickTimer != null) { clearInterval(tickTimer); tickTimer = null }
    if (nativePulseTimer != null) { clearInterval(nativePulseTimer); nativePulseTimer = null }
    if (levelRaf != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(levelRaf)
      levelRaf = null
    }
    try { procNode?.disconnect() } catch { /* ignore */ }
    try { silentGain?.disconnect() } catch { /* ignore */ }
    try { analyserNode?.disconnect() } catch { /* ignore */ }
    try { sourceNode?.disconnect() } catch { /* ignore */ }
    procNode = null
    silentGain = null
    analyserNode = null
    sourceNode = null

    if (stream != null) {
      for (const tr of stream.getTracks()) {
        try { tr.stop() } catch { /* ignore */ }
      }
      stream = null
    }
    const ctxToClose = audioCtx
    audioCtx = null
    if (ctxToClose != null && ctxToClose.state !== 'closed') {
      try { void ctxToClose.close() } catch { /* ignore */ }
    }
  }

  const stopImpl = async (): Promise<VoiceRecordingResult> => {
    if (!active) {
      return { wav: encodeMono16kWav(new Float32Array(0), VOICE_SAMPLE_RATE), base64: '', durationSec: 0 }
    }
    active = false
    const elapsedSec = Math.max(0, (Date.now() - startedAt) / 1000)

    if (nativeBridge != null) {
      const bridge = nativeBridge
      const generation = nativeGeneration
      nativeBridge = null
      nativeGeneration = null
      cleanupHardware()
      let b64 = ''
      try {
        const raw = bridge.takeNativeCapture()
        b64 = typeof raw === 'string' ? raw.trim() : ''
      } finally {
        try { bridge.cancelNativeCapture(generation ?? undefined) } catch { /* ignore */ }
      }
      if (b64 === '') {
        return {
          wav: encodeMono16kWav(new Float32Array(0), VOICE_SAMPLE_RATE),
          base64: '',
          durationSec: 0,
        }
      }
      const bytes = base64ToUint8Array(b64)
      if (bytes.byteLength === 0) {
        return {
          wav: encodeMono16kWav(new Float32Array(0), VOICE_SAMPLE_RATE),
          base64: '',
          durationSec: 0,
        }
      }
      const normalized = await normalizeCapturedBytesToMono16kWav(bytes)
      return {
        wav: normalized.wav,
        base64: uint8ArrayToBase64(normalized.wav),
        durationSec: normalized.durationSec,
      }
    }

    const mr = mediaRecorder
    mediaRecorder = null
    const mrDone = mr != null && mr.state !== 'inactive'
      ? new Promise<void>((resolve) => {
        mr.addEventListener('stop', () => resolve(), { once: true })
        try { mr.stop() } catch { resolve() }
      })
      : Promise.resolve()

    await mrDone
    const capturedPcm = mergeFloat32Chunks(pcmChunks)
    const capturedRate = inputRate
    const capturedBlobs = [...mediaChunks]
    pcmChunks = []
    mediaChunks = []

    let finalSamples = capturedPcm
    let finalRate = capturedRate

    if (finalSamples.length === 0 && capturedBlobs.length > 0 && typeof AudioContext !== 'undefined') {
      try {
        const blob = new Blob(capturedBlobs)
        const arrBuf = await blob.arrayBuffer()
        const decCtx = audioCtx ?? new AudioContext()
        const isTempCtx = decCtx !== audioCtx
        try {
          const decoded = await decCtx.decodeAudioData(arrBuf.slice(0))
          finalSamples = mixAudioBufferToMono(decoded)
          finalRate = decoded.sampleRate || VOICE_SAMPLE_RATE
        } finally {
          if (isTempCtx) {
            try { void decCtx.close() } catch { /* ignore */ }
          }
        }
      } catch { /* 回退为空采样 */ }
    }

    cleanupHardware()

    const wav = encodeMono16kWav(finalSamples, finalRate)
    const computedDur = finalSamples.length > 0
      ? Math.round((finalSamples.length / finalRate) * 10) / 10
      : Math.round(elapsedSec * 10) / 10
    return {
      wav,
      base64: uint8ArrayToBase64(wav),
      durationSec: computedDur,
    }
  }

  const stop = (): Promise<VoiceRecordingResult> => {
    if (stoppingPromise != null) return stoppingPromise
    stoppingPromise = stopImpl().finally(() => { stoppingPromise = null })
    return stoppingPromise
  }

  const cancel = (): void => {
    active = false
    if (nativeBridge != null) {
      const bridge = nativeBridge
      const generation = nativeGeneration
      nativeBridge = null
      nativeGeneration = null
      cleanupHardware()
      try { bridge.cancelNativeCapture(generation ?? undefined) } catch { /* ignore */ }
    }
    if (mediaRecorder != null && mediaRecorder.state !== 'inactive') {
      try { mediaRecorder.stop() } catch { /* ignore */ }
    }
    mediaRecorder = null
    pcmChunks = []
    mediaChunks = []
    cleanupHardware()
  }

  const start = async (opts: VoiceRecorderStartOpts = {}): Promise<void> => {
    cancel()
    const bridge = detectDshmNativeCaptureBridge()
    if (bridge != null) {
      let gen: number | string | undefined
      let nativeStarted = false
      try {
        gen = bridge.startNativeCapture()
        nativeStarted = (typeof gen === 'number' && Number.isFinite(gen) && gen >= 0)
          || (typeof gen === 'string' && gen.trim() !== '')
      } catch {
        nativeStarted = false
      }
      if (nativeStarted && gen !== undefined) {
        nativeBridge = bridge
        nativeGeneration = gen
        startedAt = Date.now()
        active = true
        if (typeof opts.onLevel === 'function') {
          let phase = 0
          opts.onLevel(0.28)
          nativePulseTimer = setInterval(() => {
            if (!active) return
            phase += 0.55
            opts.onLevel?.(0.24 + 0.18 * (0.5 + 0.5 * Math.sin(phase)))
          }, 180)
        }
        tickTimer = setInterval(() => {
          if (!active) return
          const sec = Math.floor((Date.now() - startedAt) / 1000)
          opts.onTick?.(sec)
          if (sec >= VOICE_MAX_DURATION_SEC) {
            void stop().then((res) => opts.onAutoStop?.(res))
          }
        }, 200)
        return
      }
    }
    if (typeof navigator === 'undefined' || navigator.mediaDevices == null || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      throw new Error('当前浏览器或终端不支持麦克风录音')
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
    } catch (e) {
      const name = (e as { name?: string }).name ?? ''
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        throw new Error('麦克风权限被拒绝，请在系统或浏览器设置中允许麦克风访问')
      }
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        throw new Error('未检测到可用麦克风设备')
      }
      throw new Error('无法启动麦克风：' + (e instanceof Error ? e.message : String(e)))
    }

    const AudioCtxCtor = (globalThis as unknown as {
      AudioContext?: typeof AudioContext
      webkitAudioContext?: typeof AudioContext
    }).AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext

    pcmChunks = []
    mediaChunks = []
    startedAt = Date.now()
    active = true

    try {
      if (AudioCtxCtor != null) {
        audioCtx = new AudioCtxCtor()
        inputRate = audioCtx.sampleRate || 48000
        if (audioCtx.state === 'suspended') {
          try { await audioCtx.resume() } catch { /* ignore */ }
        }
        sourceNode = audioCtx.createMediaStreamSource(stream)
        analyserNode = audioCtx.createAnalyser()
        analyserNode.fftSize = 256
        sourceNode.connect(analyserNode)

        if (typeof audioCtx.createScriptProcessor === 'function') {
          procNode = audioCtx.createScriptProcessor(4096, 1, 1)
          silentGain = audioCtx.createGain()
          silentGain.gain.value = 0
          procNode.onaudioprocess = (ev) => {
            if (!active) return
            const ch0 = ev.inputBuffer.getChannelData(0)
            if (ch0 != null && ch0.length > 0) {
              pcmChunks.push(new Float32Array(ch0))
            }
          }
          sourceNode.connect(procNode)
          procNode.connect(silentGain)
          silentGain.connect(audioCtx.destination)
        }
      }

      // MediaRecorder 双路径保底（若 ScriptProcessorNode 不可用或被降级）
      if (procNode == null && typeof MediaRecorder !== 'undefined') {
        try {
          mediaRecorder = new MediaRecorder(stream)
          mediaRecorder.ondataavailable = (ev) => {
            if (ev.data != null && ev.data.size > 0) mediaChunks.push(ev.data)
          }
          mediaRecorder.start(250)
        } catch {
          mediaRecorder = null
        }
      }

      // 实时音量电平采样
      if (analyserNode != null && typeof requestAnimationFrame === 'function') {
        const timeData = new Uint8Array(analyserNode.frequencyBinCount)
        const pumpLevel = (): void => {
          if (!active || analyserNode == null) return
          analyserNode.getByteTimeDomainData(timeData)
          let sumSq = 0
          for (let i = 0; i < timeData.length; i += 1) {
            const v = (timeData[i] - 128) / 128
            sumSq += v * v
          }
          const rms = Math.sqrt(sumSq / timeData.length)
          opts.onLevel?.(Math.min(1, rms * 3.4))
          levelRaf = requestAnimationFrame(pumpLevel)
        }
        levelRaf = requestAnimationFrame(pumpLevel)
      }

      // 计时与 118 秒安全自动停止
      tickTimer = setInterval(() => {
        if (!active) return
        const sec = Math.floor((Date.now() - startedAt) / 1000)
        opts.onTick?.(sec)
        if (sec >= VOICE_MAX_DURATION_SEC) {
          void stop().then((res) => opts.onAutoStop?.(res))
        }
      }, 200)
    } catch (err) {
      active = false
      if (mediaRecorder != null && mediaRecorder.state !== 'inactive') {
        try { mediaRecorder.stop() } catch { /* ignore */ }
      }
      mediaRecorder = null
      pcmChunks = []
      mediaChunks = []
      cleanupHardware()
      throw err
    }
  }

  return {
    start,
    stop,
    cancel,
    isRecording: () => active,
  }
}
