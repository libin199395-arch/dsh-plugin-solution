/**
 * 材料 → 消息附件块（`ContentBlock`）：让「节点材料」真的进到子代理的 prompt 里。
 *
 * 为什么要有这一层（调研 §③ / §⑥）：
 *  1. 只把绝对路径写进指令，模型只看到一行字；图片根本不会被"看"，docx 也只是路径。
 *  2. `image` 块能让模型直接看图（本机路由 deepseek-flash 收图已实测）；
 *     `file` 块给的是"不可变只读副本 + 摘要 + 宿主路径"，模型仍需自己 read / 解析——
 *     这正是 dsh 官方的文件传递语义，别指望它给抽取后的文本。
 *  3. 限额是硬的：单条消息 ≤20 张图 / ≤200MiB、单图 ≤50MiB、≤64MP。
 *     **超限必须降级成路径文本，绝不能让整条派工失败**（fail-open，但要留痕）。
 *
 * 本模块不 import 宿主包：附件服务由调用方（driver）用 `ctx.get('attachments')` 传进来，
 * 读字节也可注入，方便单测（不用真的碰附件仓库）。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname } from 'node:path'

/** 图片 MIME 白名单（与 dsh-attachment 的 mediaTypes 一致）。 */
export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

/** 限额（默认值与 dsh-attachment-local 的 imageLimits 对齐，见调研 §②）。 */
export interface AttachLimits {
  /** 单条消息最多几张图 */
  maxImages: number
  /** 单张图编码后字节上限（50 MiB） */
  maxImageBytes: number
  /** 单条消息图片总字节上限（200 MiB） */
  maxMessageImageBytes: number
  /** 单个文件字节上限：超过就只给路径（读进内存不划算） */
  maxFileBytes: number
}

export const DEFAULT_ATTACH_LIMITS: AttachLimits = {
  maxImages: 20,
  maxImageBytes: 50 * 1024 * 1024,
  maxMessageImageBytes: 200 * 1024 * 1024,
  maxFileBytes: 64 * 1024 * 1024,
}

const IMAGE_TYPES: Readonly<Record<string, ImageMediaType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

/** 按扩展名判定图片 MIME；不是图片返回 null。 */
export function imageMediaTypeOf(name: string): ImageMediaType | null {
  const ext = extname(name).toLowerCase()
  return IMAGE_TYPES[ext] ?? null
}

/** 材料（只要绝对路径与展示名） */
export interface AttachCandidate {
  abs: string
  name: string
}

/** 一条材料的处置决定（纯判定结果，不碰字节）。 */
export type AttachDecision =
  | { kind: 'image'; abs: string; name: string; mediaType: ImageMediaType }
  | { kind: 'file'; abs: string; name: string }
  | { kind: 'skip'; abs: string; name: string; reason: string }

/** 宿主附件服务的**用到的部分**（可选依赖，可能整个不存在）。 */
export interface AttachmentService {
  saveImage?(input: { data: Uint8Array; mediaType: ImageMediaType; name?: string }): Promise<unknown>
  saveFile?(input: { data: Uint8Array; name?: string }): Promise<unknown>
  imageLimits?: Partial<{ maxImagesPerMessage: number; maxImageBytes: number; maxMessageImageBytes: number }>
}

/** prompt 里的一个附件块（与 dsh 的 ContentBlock 同形）。 */
export interface AttachBlock {
  type: 'image' | 'file'
  attachment: unknown
}

export interface AttachOutcome {
  /** 直接拼进 prompt 的块（顺序与材料顺序一致） */
  blocks: AttachBlock[]
  /** 已附上的材料（展示/日志用） */
  attached: Array<{ name: string; kind: 'image' | 'file' }>
  /** 降级为路径文本的材料（必须留痕） */
  degraded: Array<{ name: string; abs: string; reason: string }>
}

/** 把宿主 imageLimits 的字段名折成我们的限额名（缺的用默认值）。 */
export function limitsFrom(service: AttachmentService | undefined, override?: Partial<AttachLimits>): AttachLimits {
  const l = service?.imageLimits ?? {}
  const pick = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined)
  return {
    maxImages: pick(override?.maxImages) ?? pick(l.maxImagesPerMessage) ?? DEFAULT_ATTACH_LIMITS.maxImages,
    maxImageBytes: pick(override?.maxImageBytes) ?? pick(l.maxImageBytes) ?? DEFAULT_ATTACH_LIMITS.maxImageBytes,
    maxMessageImageBytes: pick(override?.maxMessageImageBytes) ?? pick(l.maxMessageImageBytes) ?? DEFAULT_ATTACH_LIMITS.maxMessageImageBytes,
    maxFileBytes: pick(override?.maxFileBytes) ?? DEFAULT_ATTACH_LIMITS.maxFileBytes,
  }
}

const mb = (n: number): string => String(Math.round(n / (1024 * 1024)))

/**
 * 纯判定：哪些材料走 image 块、哪些走 file 块、哪些降级成路径文本。
 *
 * 降级顺序与原因文案都写死在这里，前端/指令里直接引用，避免两处口径不一致。
 * 逐条独立判定：一张图超限只降级那一张，其余照常附。
 */
export function decideAttachments(list: readonly AttachCandidate[], limits: AttachLimits = DEFAULT_ATTACH_LIMITS): AttachDecision[] {
  const out: AttachDecision[] = []
  let imageCount = 0
  let imageBytes = 0
  for (const m of list) {
    const abs = m.abs
    const name = m.name
    if (abs === '') continue
    let size = 0
    try {
      const st = statSync(abs)
      if (!st.isFile()) { out.push({ kind: 'skip', abs, name, reason: '不是文件（目录请放进素材库后逐个导入）' }); continue }
      size = st.size
    } catch {
      out.push({ kind: 'skip', abs, name, reason: '文件不存在或读不到' })
      continue
    }
    const mediaType = imageMediaTypeOf(name)
    if (mediaType == null) {
      if (size > limits.maxFileBytes) {
        out.push({ kind: 'skip', abs, name, reason: '文件超过单文件上限 ' + mb(limits.maxFileBytes) + 'MiB（只给路径）' })
        continue
      }
      out.push({ kind: 'file', abs, name })
      continue
    }
    // 图片：张数 → 单张 → 总量，逐项卡
    if (imageCount >= limits.maxImages) {
      out.push({ kind: 'skip', abs, name, reason: '超过单条消息图片张数上限 ' + String(limits.maxImages) + ' 张（未附图）' })
      continue
    }
    if (size > limits.maxImageBytes) {
      out.push({ kind: 'skip', abs, name, reason: '超过单图上限 ' + mb(limits.maxImageBytes) + 'MiB（未附图）' })
      continue
    }
    if (imageBytes + size > limits.maxMessageImageBytes) {
      out.push({ kind: 'skip', abs, name, reason: '超过单条消息图片总字节上限 ' + mb(limits.maxMessageImageBytes) + 'MiB（未附图）' })
      continue
    }
    imageCount += 1
    imageBytes += size
    out.push({ kind: 'image', abs, name, mediaType })
  }
  return out
}

/**
 * 给指令追加的说明段：只列「没能附上」的材料与原因，外加一行"这次附了几张图"。
 * 没有附件也没有降级时返回空串（不污染指令）。
 */
export function attachNoteText(outcome: Pick<AttachOutcome, 'attached' | 'degraded'>): string {
  const images = outcome.attached.filter((x) => x.kind === 'image').length
  const files = outcome.attached.filter((x) => x.kind === 'file').length
  const head: string[] = []
  if (images > 0) head.push('本次随指令附上 ' + String(images) + ' 张图片（可直接看图，不必再找原文件）。')
  if (files > 0) head.push('本次随指令附上 ' + String(files) + ' 个文件只读副本（file 块只给路径句柄，内容请按需自行读取）。')
  const bad = outcome.degraded
  if (head.length === 0 && bad.length === 0) return ''
  const lines = [...head]
  if (bad.length > 0) {
    lines.push('', '**未附图/未附文件的材料（按路径自行读取即可，不影响本次派工）**：')
    for (const b of bad) lines.push('- ' + (imageMediaTypeOf(b.name) != null ? '未附图：' : '未附文件：') + b.name + '（' + b.reason + '）')
  }
  return '\n## 附件投递情况（自动生成）\n\n' + lines.join('\n') + '\n'
}

export interface AttachInput {
  materials: readonly AttachCandidate[]
  /** 取宿主服务（driver 传 deps.resolve）；拿不到 attachments 就是 undefined */
  resolve: (name: string) => unknown
  limits?: Partial<AttachLimits>
  /** 读字节（默认 readFileSync）：单测可注入假数据 */
  read?: (abs: string) => Uint8Array
  /** 每个降级/异常的留痕回调（driver 里写 appendEvent） */
  onIssue?: (info: { name: string; abs: string; reason: string; error?: boolean }) => void
}

/**
 * 铸造附件块。**永不抛**：
 *  - 附件服务不可用 → 全部降级为路径文本；
 *  - 单条 saveImage/saveFile 抛错 → 只降级那一条；
 *  - 读字节失败 → 同上。
 */
export async function attachMaterials(input: AttachInput): Promise<AttachOutcome> {
  const service = (() => {
    try {
      const v = input.resolve('attachments') as AttachmentService | undefined
      return v != null && typeof v === 'object' ? v : undefined
    } catch { return undefined }
  })()
  const limits = limitsFrom(service, input.limits)
  const decisions = decideAttachments(input.materials, limits)
  const read = input.read ?? ((abs: string) => readFileSync(abs))
  const outcome: AttachOutcome = { blocks: [], attached: [], degraded: [] }
  const degrade = (abs: string, name: string, reason: string, isError = false): void => {
    outcome.degraded.push({ name, abs, reason })
    try { input.onIssue?.({ name, abs, reason, error: isError }) } catch { /* 留痕失败不影响派工 */ }
  }
  if (service == null) {
    for (const d of decisions) degrade(d.abs, d.name, '宿主附件服务不可用（attachments）')
    return outcome
  }
  for (const d of decisions) {
    if (d.kind === 'skip') { degrade(d.abs, d.name, d.reason); continue }
    const canSave = d.kind === 'image' ? typeof service.saveImage === 'function' : typeof service.saveFile === 'function'
    if (!canSave) { degrade(d.abs, d.name, '附件服务缺少 ' + (d.kind === 'image' ? 'saveImage' : 'saveFile') + ' 能力'); continue }
    let data: Uint8Array
    try {
      data = read(d.abs)
    } catch (e) {
      degrade(d.abs, d.name, '读文件失败：' + (e instanceof Error ? e.message : String(e)), true)
      continue
    }
    try {
      const attachment = d.kind === 'image'
        ? await service.saveImage!({ data, mediaType: d.mediaType, name: d.name })
        : await service.saveFile!({ data, name: d.name })
      outcome.blocks.push({ type: d.kind, attachment })
      outcome.attached.push({ name: d.name, kind: d.kind })
    } catch (e) {
      // 常见：格式被拒 / 尺寸超限 / 像素超 64MP —— 都是单条降级，不影响整批
      degrade(d.abs, d.name, '附件铸造失败：' + (e instanceof Error ? e.message : String(e)), true)
    }
  }
  return outcome
}

/** 材料文件是否存在（派工前的便宜过滤，避免把读不到的路径塞进指令） */
export const attachable = (abs: string): boolean => {
  try { return existsSync(abs) && statSync(abs).isFile() } catch { return false }
}
