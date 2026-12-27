/** 客户端完整样式表：按原始声明顺序拼接，保证 CSS 优先级与拆分前 100% 一致 */
import { BASE_CSS } from './base.js'
import { WORK_CSS } from './work.js'
import { MANAGERS_CSS } from './managers.js'
import { PREVIEW_CSS } from './preview.js'
import { IM_CSS } from './im.js'
import { PPT_CSS } from './ppt.js'
import { DARK_CSS } from './dark.js'
import { PALETTES_CSS } from './palettes.js'
import { KNOWLEDGE_CSS } from './knowledge.js'
import { ORIGINALS_CSS } from './originals.js'
import { MEMOS_CSS } from './memos.js'
import { PLUGIN_CONFIG_CSS } from './plugin-config.js'
import { MOBILE_KEYBOARD_CSS } from './mobile-keyboard.js'

export const CSS = [BASE_CSS.slice(1, -1), WORK_CSS.slice(1, -1), MANAGERS_CSS.slice(1, -1), PREVIEW_CSS.slice(1, -1), IM_CSS.slice(1, -1), PPT_CSS.slice(1, -1), DARK_CSS.slice(1, -1), PALETTES_CSS.slice(1, -1), KNOWLEDGE_CSS.slice(1, -1), ORIGINALS_CSS.slice(1, -1), MEMOS_CSS.slice(1, -1), PLUGIN_CONFIG_CSS.slice(1, -1), MOBILE_KEYBOARD_CSS.slice(1, -1)].join('\n')
