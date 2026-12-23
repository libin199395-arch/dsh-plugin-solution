/**
 * 「本节内容要求」（v0.20.0）：每个节点一份**项目级**、可编辑的「这一节要写什么」。
 *
 * 最简语义（老板拍板，别加机制）：
 *  - 路径固定：`<对话目录>/_源/内容源/指令/<节点id>.md`（UTF-8、无 BOM）；
 *  - **文件存在 = 用文件（custom）；不存在 = 用模板（template）**；
 *  - 模板 = 节点库 `<key>.md` 渲染出的提示词（`briefkit.templatePromptOf`）；
 *    两边都没有 = 这一节没有提示词（空串 + 原因）；
 *  - **2026-11-23 起不再有节卡兜底**（老板：「跟节卡有关的都去掉，不要再兜底」）：
 *    本文件不再读 `library/cards/*.md`，`readCardTemplate` 已删除。
 *  - 不做版本 / 合并 / diff；「恢复模板」= 删文件。
 *
 * 落盘不碰板子：它不是板子数据，`node.updatedAt` 与 `board.version` 都不动；
 * 只追加一条 `unit_instruction` 事件（save / reset）留痕。
 *
 * 本模块只管文件读写；模板怎么定位由调用方（routes / briefkit）决定。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { writeFileSyncRetry } from './fsretry.js'
import { dirname, join } from 'node:path'

/** Markdown 表格单元格标准标记写作规范（供节点指令、提示词模板与助手参考，与 tablemerge.ts 解析口径完全一致） */
export const TABLE_CELL_MARKUP_SPEC = [
  'Markdown 表格受支持的单元格标记（渲染预览与 DOCX/PDF 导出时自动解析并干净剥离，不残留到正文）：',
  '- 横向/纵向合并：`【合并左】`（并入左格，横向跨列）、`【合并上】`（并入上格，纵向跨行；分类列同类项需要合并时显式填写，系统不做隐式自动合并）。',
  '- 单元格底纹（填充色）：`【底纹=#RRGGBB】`（6 位 hex，不区分大小写）或语义色别名 `浅灰`(#D9D9D9)、`中灰`(#BFBFBF)、`深灰`(#7F7F7F)、`浅蓝`(#D9E1F2)、`浅绿`(#E2EFDA)、`浅黄`(#FFF2CC)、`浅红`(#FCE4D6)、`无`（显式透明）；若与表头默认底纹冲突，以单元格显式底纹优先。',
  '- 单元格框线与排版：`【框线=上:双,下:双,左:无,右:无】`（边支持 上/下/左/右/全，值支持 单/双/无）、`【对齐=左|中|右】`、`【垂直=顶|中|底】`、`【字体=字体名】`、`【字号=9pt】`。',
  '- 标准示例（甘特图进度格优先用 `【底纹=#7F7F7F】`）：`| 阶段 | M1 | M2 | M3 |` → `| 需求调研 | 【底纹=#7F7F7F】 | 【底纹=#D9D9D9】 |  |`；汇总行横向合并：`| 【底纹=浅灰】合计 | 【合并左】 | 100 |`。',
].join('\n')

/** 相对对话目录的指令目录（与正文产物同层：`_源/内容源/`） */
export const INSTRUCTION_DIR_REL = join('_源', '内容源', '指令')

/** 单份内容要求的字节上限（200KB）：超了 POST 400，不静默截断 */
export const INSTRUCTION_MAX_BYTES = 200 * 1024

/** 节点 id → 指令文件绝对路径（id 合法性由调用方先判，见 isSafeInstructionId） */
export function instructionPath(dialog: string, id: string): string {
  return join(dialog, INSTRUCTION_DIR_REL, id + '.md')
}

/**
 * 节点 id 能不能直接当文件名。
 *
 * 为什么还要判一次：`/unit/card` 只要求"板子里有这个节点"，而节点 id 是手改板子可以塞进去的；
 * 带 `\ / ..` 的 id 会把文件写到指令目录之外（越界）。这里只挡真会越界的字符，不限制中文。
 */
export function isSafeInstructionId(id: string): boolean {
  if (id === '' || id === '.' || id === '..') return false
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(id)) return false
  // Windows 不允许文件名以点或空格结尾（`s001.` / `s001 ` 会变成另一个名字）
  return !/[. ]$/.test(id)
}

/** 去掉 UTF-8 BOM（记事本存的 md 常带），不改其余字节 */
const stripBom = (s: string): string => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)

/**
 * 读指令文件正文：不存在返回 null（= 用模板）；存在但读不了则抛（调用方如实显示原因）。
 * 只有 ENOENT / 非普通文件才当"不存在"，权限等问题不吞。
 */
export function readInstructionText(dialog: string, id: string): string | null {
  const file = instructionPath(dialog, id)
  if (!existsSync(file)) return null
  if (!statSync(file).isFile()) return null
  return stripBom(readFileSync(file, 'utf8'))
}

/** 写指令文件（父目录不存在就递归建）；返回写入的 UTF-8 字节数。writeFileSync 不会加 BOM */
export function writeInstructionText(dialog: string, id: string, text: string): number {
  const file = instructionPath(dialog, id)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSyncRetry(file, text, 'utf8')
  return Buffer.byteLength(text, 'utf8')
}

/** 删指令文件（= 恢复模板）：文件本来就不在返回 false，不抛 */
export function removeInstructionText(dialog: string, id: string): boolean {
  const file = instructionPath(dialog, id)
  if (!existsSync(file)) return false
  rmSync(file, { force: true })
  return true
}
