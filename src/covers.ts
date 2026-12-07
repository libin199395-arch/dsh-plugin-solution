/**
 * 封面基础定义：极简通用空白占位封面 MD 种子与项目封面登记路径。
 *
 * 业务封面模板属于数据资产，统一存放在 `<dataRoot>/covers/`，代码仓库不预置任何真实单位/地址。
 */

/** 一行封面：文字 + 显式排版属性（缺省回落当前生效格式库） */
export interface CoverLine {
  text: string
  font?: string
  size?: number
  bold?: boolean
  align?: 'left' | 'center' | 'right'
  lineSpacing?: number
  spaceBefore?: number
  spaceAfter?: number
}

/** 首次建库时的极简通用空白占位封面 MD 种子（显式排版属性，零真实单位/地址信息） */
export const DEFAULT_COVER_SEED = {
  id: 'seed-default',
  name: '通用方案封面',
  md: [
    '【段落|字体=黑体|字号=26pt|加粗|居中|行距=1】{{project.name|示例项目名称}}',
    '【段落|字体=黑体|字号=20pt|加粗|居中|行距=1.5】项目方案设计报告',
    '【段落|字体=黑体|字号=20pt|加粗|居中|行距=1.5】{{doc.version|V1.0}}',
    '【封面空行】×6',
    '【段落|字号=16pt|居中|行距=1.5】建设单位：{{project.owner|（建设单位）}}',
    '【段落|字号=16pt|居中|行距=1.5】编制单位：{{org.author|（编制单位）}}',
    '【段落|字号=16pt|居中|行距=1.5】编制日期：{{doc.date}}',
    '',
  ].join('\n'),
} as const

/** 项目封面登记文件：`_源/封面.json`，内容 { type, name } */
export const COVER_REL = '_源/封面.json'
