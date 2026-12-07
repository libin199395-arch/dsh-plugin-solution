/**
 * 节点派工用的「总 MD」（brief）拼装 —— **纯逻辑**，零 node: 依赖（C3，2026-11-12）。
 *
 * 口径（`决策-节点配置三层.md` §2）：派工时给一份 MD，三段固定顺序：
 *
 *   # <节点标题>
 *
 *   ## 一、引用（先读这些）   ← 机器生成：上游依赖 / 材料 / 项目信息清单，缺文件标「产物不存在」
 *   1. <标题> — <绝对路径>（上游依赖）
 *
 *   ## 二、提示词             ← 内容层：项目覆盖（custom）> 库模板（renderPrompt）
 *   ### 内容框架 …
 *
 *   ## 三、验收（写完自查）   ← 卡里的验收条目，去复选框；空则不输出该段
 *   - …
 *
 * 为什么单独一个文件：客户端要预览「总 MD」（节点配置页的 `<pre>`），而它必须是纯函数才能在
 * `test/brief.mjs` 里离线测 —— 所以这里不读盘、不碰 node:，路径与存在性都由调用方算好传进来。
 *
 * 两条硬要求：
 *  1. **不抛错**：入参缺字段 / refs 不是数组 / template 是半截对象 —— 一律降级出文，绝不 throw；
 *  2. **不编造**：引用段永远来自 refs（引用段不让人手写）；提示词段没内容就明说「本节点无模板内容」。
 */
import type { NodeTemplate } from './template.js'
import { renderPrompt } from './template.js'
// 处理方式只有一份定义（`gatelogic.ts` 是浏览器安全的纯逻辑，客户端也在用它），这里只复用不重写：
// `import type` / `export type` 都不产生运行时代码，所以 brief.js 仍然不依赖 gatelogic 的运行时。
import type { NodeHandler } from './gatelogic.js'
export type { NodeHandler }

/** 引用段的一行：上游依赖 / 材料 / 项目信息清单 */
export interface BriefRef {
  kind: 'dep' | 'material' | 'info'
  /** 依赖节点 id（材料/信息可缺） */
  id?: string
  title: string
  /** 绝对路径（调用方算好；本模块不解析路径） */
  path: string
  /** 产物/文件是否存在；false 时行尾标「产物不存在」 */
  exists: boolean
}

export interface BuildBriefInput {
  title: string
  /** 处理方式（本轮只用于口径统一；brief 的三段结构不分 handler） */
  handler: NodeHandler
  template: NodeTemplate | null
  refs: BriefRef[]
  /** 内容层正文（项目覆盖）；null / 空白 = 回退模板 */
  contentText: string | null
  /** 内容来源（信息字段；promptSource 以 contentText 是否非空为准） */
  contentSource: 'template' | 'custom'
  /** 卡里的验收条目（`- [ ]` 形式，输出时去复选框） */
  acceptance?: string[]
}

export interface BuiltBrief {
  /** 完整的三段 MD */
  brief: string
  /** 第二段正文（单独给「总 MD 预览」里的提示词区用） */
  prompt: string
  /** 第二段从哪来：项目覆盖 = custom，库模板 = template */
  promptSource: 'template' | 'custom'
  /** 第一段正文（引用清单；空引用时是一句「无上游依赖」） */
  refsText: string
}

/** 三段标题（固定顺序，前端/测试都吃这一份） */
const H_REF = '## 一、引用（先读这些）'
const H_PROMPT = '## 二、提示词'
const H_ACCEPT = '## 三、验收（写完自查）'

/** 引用类型 → 中文（括号里那一句） */
const REF_KIND_TEXT: Record<BriefRef['kind'], string> = {
  dep: '上游依赖',
  material: '材料',
  info: '项目信息',
}

/** 一条引用都没有时的原话（不许留空段 —— 空段会被当成"没有依赖"而跳过材料的自行收集） */
const NO_REFS_TEXT = '（无上游依赖；按模板要求自行收集）'

/**
 * 既无库模板也无项目覆盖时的原话（2026-11-23：不再回落节卡，直接说缺什么）。
 * 这句话会原样进派工包 / 面板，所以必须是"能照着修"的一句话。
 */
const NO_TEMPLATE_TEXT = '（缺提示词：节点库里没有这一节的定义（或定义里 md 为空），也没有项目覆盖。'
  + '先按库补这一节的提示词/自查清单，或者在「节点配置 → 提示词」里写一份再派工）'

/** 缺标题时的兜底（前端空态：宁可显示一句占位，也不要 `# ` 这种半截标题） */
const NO_TITLE_TEXT = '（未命名节点）'

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

/** 验收条目去复选框：`- [ ] xxx` / `- [x] xxx` / `☐ xxx` / `- xxx` → `xxx` */
export function stripCheckbox(s: unknown): string {
  if (typeof s !== 'string') return ''
  return s
    .replace(/^\s*(?:[-*+][ \t]+)?(?:\[[ xX✓√]?\][ \t]*)?/, '')
    .replace(/^\s*[☐☑✅✔][ \t]*/, '')
    .trim()
}

/** 引用段：`1. <标题> — <绝对路径>（上游依赖）[产物不存在]`（序号从 1 起，保序） */
export function renderRefs(refs: BriefRef[]): string {
  const list = Array.isArray(refs) ? refs : []
  const lines: string[] = []
  let n = 0
  for (const r of list) {
    if (r == null || typeof r !== 'object') continue
    const path = str(r.path)
    const title = str(r.title) !== '' ? str(r.title) : str(r.id)
    // 标题和路径都没有 = 脏数据，跳过（不写"（未命名引用） — "这种不能用的行）
    if (path === '' && title === '') continue
    const kindRaw = str(r.kind)
    const kindText = kindRaw !== '' ? (REF_KIND_TEXT[r.kind] ?? kindRaw) : ''
    n++
    // 存在性只认 true：undefined/缺失一律标"产物不存在"（宁可提醒人去补，也不谎报存在）
    const tail = (kindText !== '' ? '（' + kindText + '）' : '') + (r.exists === true ? '' : '[产物不存在]')
    lines.push(String(n) + '. ' + title + ' — ' + path + tail)
  }
  return lines.length > 0 ? lines.join('\n') : NO_REFS_TEXT
}

/**
 * 拼总 MD。调用方给什么就写什么（路径、存在性都不在这里算）；缺什么都降级，不抛错。
 */
export function buildNodeBrief(input: BuildBriefInput): BuiltBrief {
  const src = (input ?? ({} as BuildBriefInput)) as BuildBriefInput
  try {
    const title = str(src.title) !== '' ? str(src.title) : NO_TITLE_TEXT
    const refsText = renderRefs(src.refs)

    // 提示词：项目覆盖（非空）> 库模板；两边都没有 → 明说缺什么（不回落节卡）
    const custom = typeof src.contentText === 'string' ? src.contentText.trim() : ''
    let prompt = ''
    let promptSource: BuiltBrief['promptSource'] = 'template'
    if (custom !== '') {
      prompt = custom
      promptSource = 'custom'
    } else {
      const rendered = src.template != null && typeof src.template === 'object' ? renderPrompt(src.template) : ''
      prompt = rendered.trim() !== '' ? rendered : NO_TEMPLATE_TEXT
    }

    const parts: string[] = ['# ' + title, H_REF + '\n' + refsText, H_PROMPT + '\n' + prompt]

    const acc = (Array.isArray(src.acceptance) ? src.acceptance : [])
      .map(stripCheckbox)
      .filter((s) => s !== '')
    if (acc.length > 0) parts.push(H_ACCEPT + '\n' + acc.map((s) => '- ' + s).join('\n'))

    return { brief: parts.join('\n\n'), prompt, promptSource, refsText }
  } catch {
    // 理论上到不了这里（上面全是防御式读取）；真到了也要给一份能看的 MD
    return {
      brief: '# ' + NO_TITLE_TEXT + '\n\n' + H_REF + '\n' + NO_REFS_TEXT + '\n\n' + H_PROMPT + '\n' + NO_TEMPLATE_TEXT,
      prompt: NO_TEMPLATE_TEXT,
      promptSource: 'template',
      refsText: NO_REFS_TEXT,
    }
  }
}
