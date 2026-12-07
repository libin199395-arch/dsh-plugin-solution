/**
 * 派工第一段（原「动作说明」）的默认句（2026-11-24）。
 *
 * 为什么单独一个文件：派工包（`packet.headerOf`）与面板「动作」输入框必须用**同一句**——
 * 面板现在直接把默认句填进输入框让人"在这句基础上改"，两处各写一份必然漂移。
 * 零依赖、零 `node:`：客户端 `src/client/index.ts` 运行时可直接 import。
 *
 * 2026-11-24 统一格式：第一段固定为「你是<身份>，请按下面的要求提交产物，必须遵循提交产物的
 * 名称及路径要求，提交完即停。」；copy / transform 仍在这句后面补各自的动作语义。
 */
export type ActionRole = 'writer' | 'script' | 'figure'

/** 身份称呼：正文 = 咨询工程师，脚本段 = 脚本段作者，图 = 图作者（句式统一，身份不统一） */
export const ACTION_ROLE_LABEL = { writer: '咨询工程师', script: '脚本段作者', figure: '图作者' } as const

/** 第一段的固定交付纪律（提交路径/文件名以【产物】清单为准；过程文件路径见单独一段） */
export const ACTION_OPENER = '请按下面的要求提交产物，必须遵循提交产物的名称及路径要求，提交完即停。'

/** 节点角色 → 第一段身份；与 `packet.headerOf` 同一口径（`figure` 优先于 `role`） */
export function actionRoleOf(role: string | null | undefined, figure: boolean | null | undefined): ActionRole {
  if (role === 'script') return 'script'
  if (role === 'figure' || figure === true) return 'figure'
  return 'writer'
}

/**
 * 默认第一段：身份 + 交付纪律 +（copy/transform）动作语义。
 * `action` 不认识 / 为空 → build（与 schema / packet 默认动作一致）。
 */
export function defaultActionSentence(role: ActionRole, action: string | null | undefined): string {
  const lead = '你是' + ACTION_ROLE_LABEL[role] + '，' + ACTION_OPENER
  if (action === 'copy') return lead + '把定稿材料原样复制到产物路径，不重建、不改一处。'
  if (action === 'transform') return lead + '在现有产物上加工，产物路径不变；脚本与中间文件放本节 .work/。'
  return lead
}
