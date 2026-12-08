/**
 * AI 润色快捷预设存储与极简提示词构造（v0.61.0）：
 *  - 预设统一落盘到 `<dataRoot>/shared/polish.json`，零硬编码、可跨设备迁移；
 *  - 首次读取若文件不存在，自动初始化 4 条通用预设（更正式 / 精简 / 扩写 / 修正语病）；
 *  - 润色提示词仅携带选区原文与用户指令，不读节点提示词、不附带无关上下文（极省 Token）。
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writeFileAtomic } from './fsretry.js'

export interface PolishPreset {
  id: string
  label: string
  instruction: string
}

/** AI 润色结构化回执 schema：复用宿主已验证的 outputSchema → structured.text 通道 */
export const POLISH_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string' },
  },
  required: ['text'],
  additionalProperties: false,
} as const

export const DEFAULT_POLISH_PRESETS: PolishPreset[] = [
  {
    id: 'formal',
    label: '更正式',
    instruction: '改写为严谨规范的工程设计/可研书面语，逻辑清晰、用词专业，不改变原有技术数据与核心口径。',
  },
  {
    id: 'concise',
    label: '精简',
    instruction: '保留全部关键数据、技术指标与核心结论，压缩冗余重复表述，使表达更精炼直接。',
  },
  {
    id: 'expand',
    label: '扩写',
    instruction: '在不虚构新指标或数据的前提下，适当补充专业阐述、实施逻辑与过渡衔接，使内容更充实。',
  },
  {
    id: 'grammar',
    label: '修正语病',
    instruction: '仅修正错别字、标点与语病，理顺不通顺句式，尽量保持原有句式与措辞风格。',
  },
]

/** 预设文件路径：`<dataRoot>/shared/polish.json` */
export function polishPresetsFile(dataRoot: string): string {
  return join(dataRoot, 'shared', 'polish.json')
}

export function normalizePolishPresets(raw: unknown): PolishPreset[] {
  if (!Array.isArray(raw)) return []
  const out: PolishPreset[] = []
  const seen = new Set<string>()
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (item == null || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const label = String(rec.label ?? '').trim()
    const instruction = String(rec.instruction ?? '').trim()
    if (label === '' || instruction === '') continue
    let id = String(rec.id ?? '').trim().replace(/[^\w-]/g, '')
    if (id === '' || seen.has(id)) {
      let seq = i + 1
      id = 'preset_' + String(seq)
      while (seen.has(id)) {
        seq += 1
        id = 'preset_' + String(seq)
      }
    }
    seen.add(id)
    out.push({ id, label, instruction })
  }
  return out
}

/** 读取预设列表；首次不存在时自动写入 4 条默认预设到 `<dataRoot>/shared/polish.json` */
export function readPolishPresets(dataRoot: string): PolishPreset[] {
  const file = polishPresetsFile(dataRoot)
  if (!existsSync(file)) {
    const init = DEFAULT_POLISH_PRESETS.map((p) => ({ ...p }))
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileAtomic(file, JSON.stringify(init, null, 2) + '\n', 'utf8')
    } catch { /* 目录只读时降级返回内存默认值 */ }
    return init
  }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    const list = normalizePolishPresets(parsed)
    return list.length > 0 ? list : DEFAULT_POLISH_PRESETS.map((p) => ({ ...p }))
  } catch {
    return DEFAULT_POLISH_PRESETS.map((p) => ({ ...p }))
  }
}

/** 写入自定义预设列表到 `<dataRoot>/shared/polish.json` */
export function writePolishPresets(dataRoot: string, raw: unknown): PolishPreset[] {
  if (!Array.isArray(raw)) {
    throw new Error('presets 必须是数组')
  }
  const list = normalizePolishPresets(raw)
  const file = polishPresetsFile(dataRoot)
  mkdirSync(dirname(file), { recursive: true })
  writeFileAtomic(file, JSON.stringify(list, null, 2) + '\n', 'utf8')
  return list
}

/** 极速直连 LLM 润色系统提示词（零工具开销，直接返回纯正文） */
export const POLISH_QUICK_SYSTEM =
  '你是资深工程方案文字编辑。请按用户要求润色下方原文，严格保留全部技术指标、数字、专有名词及行内格式标记（**加粗**、*斜体*、<u>下划线</u>、~~删除线~~、〖粗〗〖/粗〗）。仅直接输出润色后的纯正文，不要包含开场白、解释、引号或 Markdown 代码围栏。'

/** 构造极速直连 LLM 润色用户输入（无 structured_output 工具说明） */
export function buildQuickPolishPrompt(selectedText: string, instruction: string): string {
  return [
    '【润色要求】',
    instruction.trim(),
    '',
    '【待润色原文】',
    selectedText.trim(),
  ].join('\n')
}

/** 构造极简润色提示词（只带选区原文 + 指令，不读节点提示词与无关上下文） */
export function buildPolishPrompt(selectedText: string, instruction: string): string {
  return [
    '你是资深工程方案文字编辑。请按用户要求润色下方原文，严格保留全部技术指标、数字、专有名词及行内格式标记（**加粗**、*斜体*、<u>下划线</u>、~~删除线~~、〖粗〗〖/粗〗）。',
    '请调用 structured_output，将润色后的纯正文输出到 `text` 字段（即 `{ "text": "<润色后的纯正文>" }`）；`text` 内只放润色后的正文，不要包含开场白、解释、引号或 Markdown 代码围栏。',
    '',
    '【润色要求】',
    instruction.trim(),
    '',
    '【待润色原文】',
    selectedText.trim(),
  ].join('\n')
}

/** 清理 LLM 偶尔包裹在外的代码围栏与首尾空白 */
export function stripPolishFences(raw: string): string {
  let s = raw.trim()
  const fence = /^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/.exec(s)
  if (fence != null) s = fence[1].trim()
  return s
}
