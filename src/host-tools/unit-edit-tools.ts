/**
 * 工作台助手节点产物精细修订工具：Markdown 正文 patch/replace/append（solution_edit_unit）与 Excel 工作簿增量编辑（solution_edit_xlsx）。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { outputAbs } from '../artifact.js'
import { emitImEvent } from '../driver.js'
import { formatCellCoord, recalculateMarkdownTables, type TableFormulaMap } from '../formula.js'
import { writeFileAtomic } from '../fsretry.js'
import { parseKbInputId } from '../knowledge.js'
import { headingNumbersOf } from '../outline.js'
import { invalidateStateSnapshot } from '../routes/state.js'
import { isFormUnit, type Board, type Unit } from '../schema.js'
import type { ChatUiAction } from '../session-diag.js'
import { appendEvent, load, save, withLock } from '../store.js'
import { archiveVersion, ensureFirstVersion, isSafeVersionId, listVersions } from '../versions.js'
import {
  editXlsxBuffer,
  editXlsxFile,
  summarizeXlsxSheetChanges,
  XlsxEditError,
  type XlsxCellDiff,
  type XlsxEditOp,
  type XlsxEditResult,
  type XlsxScalarValue,
  type XlsxSheetChangesSummary,
} from '../xlsxedit.js'
import { buildXlsxBuffer, sanitizeSheetName, type XlsxExportSheet } from '../xlsxgen.js'
import { ensureXlsxSidecar, MAX_XLSX_BYTES, parseCellRef, parseXlsxBuffer, type XlsxWorkbook } from '../xlsxparse.js'
import { agentCwdOf, assertNotScopedSubagent, formatUnitCandidateLine, hasPathTraversalToken, headingNumOf, type HostToolsDeps, isStrictlyWithinDir, projectCandidateSchema, resolveNodeOrModuleInBoard, resolveRegisteredProject, resolveUnitInBoard, resolveWhitelistedAttachment, textBlock, uiActionSchema, unitCandidateSchema } from './shared.js'
import { buildConfirmTargetKey, checkImRequiredConfirmGuard, confirmBlockSuffix, formatConfirmPendingFooter, setPendingConfirmContext } from './confirm-guard.js'
import {
  ABSENT_FILE_SHA1,
  applyEditModeToText,
  collectRemainingImageRefHints,
  collectRemovedLocalImageRels,
  confirmBaseSha1Of,
  confirmPendingSvgRelsOf,
  ensureNewMarkdownImageFigureCaptions,
  executeBatchEditUnits,
  MAX_EDIT_UNIT_BYTES,
  parsePatchEditsInput,
  planEditUnitImages,
  sha1OfFileBuf,
  UNIT_TOCTOU_CONFLICT_ERROR,
  verifyNewSvgTargetsOnDisk,
  type BatchEditUnitItemInput,
  type PatchEditSpec,
} from './unit-edit-batch.js'

const XLSX_TOCTOU_CONFLICT_ERROR = '目标 Excel 表格在待确认期间已被外部修改，原待确认方案已过期，未覆盖最新表格；请重新读取最新内容后再发起修改'

function sha1OfDiskFile(absPath: string): string {
  if (!existsSync(absPath)) return ABSENT_FILE_SHA1
  return createHash('sha1').update(readFileSync(absPath)).digest('hex')
}

export function buildEditUnitTool(deps: HostToolsDeps): ToolDefinition {
  return defineTool({
    name: 'solution_edit_unit',
    description: '精准编辑或批量更新方案节点正文并自动建立版本快照。同一轮需修订 2 个及以上章节节点时，**优先使用 batch=[...] 一次性原子提交**（整批干跑预检、仅生成 1 张聚合审批卡，单次确认原子落盘全部节点，且勿对已纳入 batch 改名的同一节点同时混发重叠的 batch_replace + patch）。修改前应先调用 solution_read_unit 读取原文（优先使用 mode="patch" 局部精准替换以保留既有表格与未改动段落）。正文排版指令（渲染与导出时自动解析不残留）：1）局部纸张方向与分页（独占一行）：`<!-- orientation: landscape -->` / `<!-- orientation: portrait -->` 将紧随其后的表格或内容切为 A4 横向页面并在结束后切回纵向（把当前项目特定几张宽表改为 A4 横向时的首选方案，零副作用、不影响其他章节与全局格式）；方向指令为跨节持续生效的状态机（一直有效直至遇到下一个方向指令，不会在节点边界自动重置）；置于某节正文首行时引擎会自动提升到该节自身标题前，若需将整章（含父章标题）连续设为横向，把 `<!-- orientation: landscape -->` 放到前一节正文末尾、把 `<!-- orientation: portrait -->` 放到本章末节末尾并移除章内各表独立方向标记即可；Word 切换纸张方向必然产生分节换页（nextPage），整章连续横向仅在章首/章尾切换一次，章内各表之间不再分页；`<!-- pagebreak -->` 在下一块前强制分页（导出为 w:pageBreakBefore，无多余空白页）；2）表级排版与公式指令（紧邻 Markdown 表格上方独占一行）：`<!-- 表格|框线=外双内单|字号=9|列宽=2.5,3,3|行高=20,- -->`（框线可选 外双内单|全网格|三线表|无边框，字号 6–72pt，列宽单位 cm，行高单位 pt 或 - 自动）；表注须独占一行置于表格上方 `〖表〗纯表名〖/表〗`，插图题注须独占一行置于图片下方 `〖图〗纯图名〖/图〗`（`![alt](路径)` 中的 `alt` 仅作隐藏图片说明，不会渲染为图注，且 `〖图〗`/`〖表〗` 内只写纯图名/纯表名、勿写“图4-1/表4-1”等静态编号）；新建或整体更新投资估算表、财务分析表等计算表时，建议在表头上一行写入 `<!-- 表格|公式={"C5":"=SUM(C2:C4)"} -->` 元数据，后续仅调整原始参数即可由引擎自动重算合计、税费、IRR 与 NPV；3）段落/标题/图片行内样式：`<!-- fmt: font=黑体; size=14; align=center; indent=0; line=1.5; color=#1E3A8A -->`（置于段首或标题文字前），图片旋转与裁剪 `<!-- fmt: rotate=90; crop=l,t,r,b -->`（置于图片上方独立行或行内 `![...]` 前）；4）选型区分：单个或少量指定表格改横向优先直接用本工具插入 `<!-- orientation: landscape -->` / `<!-- orientation: portrait -->`；需按表名/图名关键词自动匹配整本或多项目复用的 A3/A4 横向规则时，改走格式库的 `image.pageRules`。全部支持的正文排版语法均已完整列于本工具说明中，严禁联网搜索或拉取源码确认语法。Markdown 表格支持的单元格属性标记（渲染与导出时自动剥离不残留）：【合并左】（横向跨列）、【合并上】（纵向跨行，含分类列同类项需要合并时显式填写）、【底纹=#RRGGBB】（6位十六进制，支持语义色别名：浅灰/#D9D9D9、中灰/#BFBFBF、深灰/#7F7F7F、浅蓝/#D9E1F2、浅绿/#E2EFDA、浅黄/#FFF2CC、浅红/#FCE4D6、无；甘特图进度格优先用【底纹=#7F7F7F】，如 `| 阶段一 | 【底纹=#7F7F7F】 |  |`）、【框线=上:双,下:双,左:无,右:无】、【对齐=左|中|右】、【垂直=顶|中|底】、【字体=黑体】、【字号=9pt】。在 IM 对话中强制跨轮 confirmToken 二次确认：首次调用省略 confirmed（或传 false，且不要传 dryRun=true）仅校验并返回改动预览、字数变化、confirmToken 与前端确认按钮，绝不落盘；须先结束本轮等待用户下一轮明确同意，再携带 confirmed=true 与 confirmToken 落盘（严禁同轮自批）。落盘前自动备份改前基线版本并归档新版本、把已确认节点转为待确认，同时自动重算 Markdown 表格公式并通知工作台实时刷新与云端同步。',
    parameters: {
      project: { type: 'string', description: '可选：目标项目路径标识或唯一项目名称；省略时自动按当前会话所在项目目录匹配' },
      unit: { type: 'string', description: '单节点编辑时必填：目标节点 unitId、章节编号（如 "4.4.3"）或节点标题（传入 batch 时可省略）' },
      batch: {
        type: 'array',
        description: '可选：多节点原子批量修订（1–30 个互不重复的目标节点）；同一轮修改 ≥2 个章节节点时优先使用，整批预检通过后仅生成 1 张聚合审批卡并一次性原子落盘',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            unit: { type: 'string', required: true, description: '目标节点 unitId、章节编号或节点标题' },
            mode: { type: 'string', enum: ['patch', 'replace', 'append'], description: "可选：编辑模式，默认 'patch'" },
            edits: {
              type: 'array',
              description: "mode='patch' 时必填：1–30 条局部替换规则",
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  target: { type: 'string', required: true, description: '要查找替换的原文本片段（非空，精确匹配）' },
                  replacement: { type: 'string', required: true, description: '替换后的新文本片段' },
                  replaceAll: { type: 'boolean', description: '可选：是否替换全部命中项（默认 false）' },
                },
              },
            },
            content: { type: 'string', description: "mode='replace' 或 'append' 时必填的新正文内容" },
            note: { type: 'string', description: '可选：该节点的版本备注（默认沿用顶层 note）' },
            allowLargeShrink: { type: 'boolean', description: '可选：该节点的大幅缩减防呆开关' },
          },
        },
      },
      mode: {
        type: 'string',
        enum: ['patch', 'replace', 'append'],
        description: "可选：编辑模式，默认 'patch'（按 edits 精准局部替换，推荐）；'replace' 为整篇替换；'append' 为空行拼接追加到正文末尾",
      },
      edits: {
        type: 'array',
        description: "mode='patch' 时必填：1–30 条顺序执行的精准局部替换；replaceAll 不为 true 时要求 target 在当前正文中精确唯一命中 1 次",
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            target: { type: 'string', required: true, description: '要查找替换的原文本片段（非空，精确匹配）' },
            replacement: { type: 'string', required: true, description: '替换后的新文本片段（允许空字符串表示删除）' },
            replaceAll: { type: 'boolean', description: '可选：为 true 时替换全部命中项（仍要求至少命中 1 次）；默认 false' },
          },
        },
      },
      content: { type: 'string', description: "mode='replace' 或 mode='append' 时必填的新正文内容（非空，<= 8MB）" },
      note: { type: 'string', description: "可选：本次修改说明，写入版本历史备注（默认 'AI 对话修订'，自动截断到 120 字）" },
      dryRun: { type: 'boolean', description: '可选：为 true 时仅执行校验、公式重算预览与增删字数统计，不落盘、不改板子（默认 false）' },
      allowLargeShrink: {
        type: 'boolean',
        description: '可选：安全防呆开关；原正文 > 500 字且新正文低于原正文 30% 时默认拦截，确需整篇精简时显式传 true（默认 false）',
      },
      confirmed: {
        type: 'boolean',
        description: '确认标志：IM 对话中须在用户下一轮明确同意后传 true；首次调用省略或传 false 时仅返回改动预览与 confirmToken',
      },
      confirmToken: {
        type: 'string',
        description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          dryRun: { type: 'boolean' },
          unchanged: { type: 'boolean' },
          project: { type: 'string' },
          name: { type: 'string' },
          unitId: { type: 'string' },
          headingNum: { type: 'string' },
          title: { type: 'string' },
          fromVersion: { type: 'integer' },
          toVersion: { type: 'integer' },
          beforeChars: { type: 'integer' },
          afterChars: { type: 'integer' },
          deltaChars: { type: 'integer' },
          appliedEdits: { type: 'integer' },
          wasConfirmed: { type: 'boolean' },
          confirmed: { type: 'boolean' },
          formulaFixed: { type: 'integer' },
          crossRefHint: { type: 'string' },
          batchCount: { type: 'integer' },
          batchResults: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                unitId: { type: 'string', required: true },
                headingNum: { type: 'string' },
                title: { type: 'string', required: true },
                mode: { type: 'string', required: true },
                fromVersion: { type: 'integer', required: true },
                toVersion: { type: 'integer', required: true },
                beforeChars: { type: 'integer', required: true },
                afterChars: { type: 'integer', required: true },
                deltaChars: { type: 'integer', required: true },
                appliedEdits: { type: 'integer', required: true },
                formulaFixed: { type: 'integer', required: true },
                unchanged: { type: 'boolean', required: true },
                wasConfirmed: { type: 'boolean', required: true },
                confirmed: { type: 'boolean', required: true },
              },
            },
          },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`修订节点正文失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(formatUnitCandidateLine(u))
          }
          return textBlock(lines.join('\n'))
        }
        const delta = value.deltaChars ?? 0
        const deltaTxt = delta >= 0 ? `+${delta}` : String(delta)
        const formulaTxt = (value.formulaFixed ?? 0) > 0 ? `，自动重算表格公式 ${value.formulaFixed} 处` : ''
        const crossRefLines = typeof value.crossRefHint === 'string' && value.crossRefHint.trim() !== ''
          ? ['', value.crossRefHint.trim()]
          : []
        if (Array.isArray(value.batchResults) && value.batchResults.length > 0) {
          const itemLines = value.batchResults.map((it, idx) => {
            const itLabel = `${it.headingNum != null && it.headingNum !== '' ? it.headingNum + ' ' : ''}${it.title}（${it.unitId}）`
            const dTxt = it.deltaChars >= 0 ? `+${it.deltaChars}` : String(it.deltaChars)
            const fTxt = it.formulaFixed > 0 ? `，公式重算 ${it.formulaFixed} 处` : ''
            return `${idx + 1}. ${itLabel}：v${it.fromVersion} → v${it.toVersion}，${it.beforeChars} → ${it.afterChars} 字（${dTxt} 字，${it.appliedEdits} 处修改${fTxt}）`
          })
          if (value.dryRun === true) {
            return textBlock([
              `[批量预演未落盘] 共 ${value.batchResults.length} 个节点校验通过（总字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}，${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）：`,
              ...itemLines,
              ...crossRefLines,
            ].join('\n'))
          }
          if (value.needsConfirmation === true) {
            return textBlock([
              `【待用户确认】${value.preview ?? ''}`,
              ...itemLines,
              ...crossRefLines,
              '',
              formatConfirmPendingFooter(value.confirmToken),
            ].join('\n'))
          }
          return textBlock([
            `已批量修订 ${value.batchResults.length} 个章节节点正文（总字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}，${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）：`,
            ...itemLines,
            ...crossRefLines,
          ].join('\n'))
        }
        const label = `${value.headingNum != null && value.headingNum !== '' ? value.headingNum + ' ' : ''}${value.title ?? ''}（${value.unitId ?? ''}）`
        if (value.dryRun === true) {
          return textBlock([
            `[预演未落盘] 节点「${label}」校验通过：预计 v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}，`
            + `字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}（${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）`
            + `${value.unchanged === true ? '（内容无变化）' : ''}。`,
            ...crossRefLines,
          ].join('\n'))
        }
        if (value.needsConfirmation === true) {
          const lines = [
            `【待用户确认】${value.preview ?? ''}`,
            `- 目标节点：${label}`,
            `- 预计变更：v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}，字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}（${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）`,
            ...crossRefLines,
            '',
            formatConfirmPendingFooter(value.confirmToken),
          ]
          return textBlock(lines.join('\n'))
        }
        if (value.unchanged === true) {
          return textBlock(
            `节点「${label}」正文内容未发生变化（保持 v${value.toVersion ?? 0}，${value.afterChars ?? 0} 字）。`,
          )
        }
        const confirmTxt = value.wasConfirmed === true ? '，已由「已确认」转为「待确认」供红线对比审阅' : '（当前状态：待确认）'
        return textBlock([
          `已修订节点「${label}」正文：v${value.fromVersion ?? 0} → v${value.toVersion ?? 0}，`
          + `字数 ${value.beforeChars ?? 0} → ${value.afterChars ?? 0}（${deltaTxt} 字，应用 ${value.appliedEdits ?? 0} 处修改${formulaTxt}）${confirmTxt}。`,
          ...crossRefLines,
        ].join('\n'))
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_edit_unit', exec)

      const dryRun = args.dryRun === true
      const allowLargeShrink = args.allowLargeShrink === true
      const noteRaw = typeof args.note === 'string' ? args.note.trim() : ''
      const versionNote = (noteRaw !== '' ? noteRaw : 'AI 对话修订').slice(0, 120)

      if (args.batch !== undefined) {
        if (!Array.isArray(args.batch)) {
          return { ok: false, error: 'batch 必须是包含 1–30 个节点修订对象的数组' }
        }
        const unitArgStr = typeof args.unit === 'string' ? args.unit.trim() : ''
        if (unitArgStr !== '') {
          return { ok: false, error: '传入 batch 批量修订时请勿同时传顶层 unit 参数，请将所有待修订节点统一放入 batch 数组' }
        }
        const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
        if (!resolvedProj.ok) {
          return {
            ok: false,
            error: resolvedProj.error,
            projectCandidates: resolvedProj.candidates,
          }
        }
        return executeBatchEditUnits({
          deps,
          projectDir: resolvedProj.entry.dir,
          projectName: resolvedProj.entry.name,
          rawBatch: args.batch as BatchEditUnitItemInput[],
          defaultNote: versionNote,
          defaultAllowLargeShrink: allowLargeShrink,
          dryRun,
          confirmed: args.confirmed,
          confirmToken: args.confirmToken,
          exec,
          planImages: planEditUnitImages,
        })
      }

      const unitQueryTop = typeof args.unit === 'string' ? args.unit.trim() : ''
      if (unitQueryTop === '') {
        return { ok: false, error: '请提供目标节点 unit 参数，或传 batch=[...] 批量修订多个节点' }
      }

      const modeRaw = args.mode == null ? 'patch' : String(args.mode).trim()
      if (modeRaw !== 'patch' && modeRaw !== 'replace' && modeRaw !== 'append') {
        return { ok: false, error: `不支持的 mode 参数：${modeRaw}（仅支持 patch / replace / append）` }
      }
      const mode: 'patch' | 'replace' | 'append' = modeRaw

      let patchEdits: PatchEditSpec[] = []
      let inputContent = ''
      if (mode === 'patch') {
        const parsed = parsePatchEditsInput(args.edits)
        if (!parsed.ok) return { ok: false, error: parsed.error }
        patchEdits = parsed.edits
      } else {
        if (typeof args.content !== 'string' || args.content.trim() === '') {
          return { ok: false, error: `mode='${mode}' 时必须提供非空的 content 正文` }
        }
        const contentBytes = Buffer.byteLength(args.content, 'utf8')
        if (contentBytes > MAX_EDIT_UNIT_BYTES) {
          return { ok: false, error: `正文超长：${contentBytes} 字节，上限 8MB` }
        }
        inputContent = args.content
      }

      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return {
          ok: false,
          error: resolvedProj.error,
          projectCandidates: resolvedProj.candidates,
        }
      }
      const projectDir = resolvedProj.entry.dir
      const projectName = resolvedProj.entry.name

      const lockedRes = await withLock(projectDir, () => {
        let loaded
        try {
          loaded = load(projectDir)
        } catch (e) {
          return { ok: false as const, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
        }
        if (loaded.errors.length > 0) {
          return { ok: false as const, error: '项目板校验未通过，无法写入：' + loaded.errors.slice(0, 3).join('；') }
        }

        const unitQuery = String(args.unit ?? '').trim()
        const resolvedUnit = resolveUnitInBoard(loaded.board, unitQuery)
        if (!resolvedUnit.ok) {
          const matchedModule = loaded.board.nodes.find((n) =>
            n.type !== 'task' && (n.id.toLowerCase() === unitQuery.toLowerCase() || n.title.trim().toLowerCase() === unitQuery.toLowerCase()),
          )
          if (matchedModule != null) {
            return {
              ok: false as const,
              error: `「${matchedModule.title}（${matchedModule.id}）」是章节目录（module），没有独立正文文件，请指定具体子节点`,
              unitCandidates: resolvedUnit.candidates,
            }
          }
          return {
            ok: false as const,
            error: resolvedUnit.error,
            unitCandidates: resolvedUnit.candidates,
          }
        }

        const node = resolvedUnit.unit
        if (node.type !== 'task') {
          return { ok: false as const, error: `模块没有正文版本，无法编辑：${node.id}` }
        }
        if (isFormUnit(node)) {
          return {
            ok: false as const,
            error: `节点「${node.title}（${node.id}）」是表单节点，不能用 solution_edit_unit 修改正文，请改用 solution_project_action(action='fill_form')`,
          }
        }
        if (node.status === 'doing') {
          return {
            ok: false as const,
            error: `节点「${node.title}（${node.id}）」正在生成中，拒绝并发写入，请等生成结算后再修改`,
          }
        }
        if (!isSafeVersionId(node.id)) {
          return { ok: false as const, error: '节点 id 含路径分隔符或非法字符，不能建立版本：' + node.id }
        }
        const outAbs = outputAbs(projectDir, node.output)
        if (outAbs === '') {
          return { ok: false as const, error: '节点未声明合法产物路径（output）或路径越界，无处保存' }
        }

        const hadPrev = existsSync(outAbs)
        let prevBuf: Buffer | null = null
        if (hadPrev) {
          try {
            prevBuf = readFileSync(outAbs)
          } catch (e) {
            return { ok: false as const, error: '读取原节点正文失败：' + (e instanceof Error ? e.message : String(e)) }
          }
        }
        const beforeText = prevBuf != null ? prevBuf.toString('utf8') : ''
        const beforeChars = beforeText.length
        const currentBaseSha1 = sha1OfFileBuf(prevBuf, hadPrev)
        const incomingConfirmBaseSha1 = confirmBaseSha1Of(exec)
        if (incomingConfirmBaseSha1 !== '' && incomingConfirmBaseSha1 !== currentBaseSha1) {
          return { ok: false as const, error: UNIT_TOCTOU_CONFLICT_ERROR }
        }

        const applied = applyEditModeToText(mode, beforeText, patchEdits, inputContent)
        if (!applied.ok) {
          return { ok: false as const, error: applied.error }
        }
        const nextRaw = applied.nextRaw
        const appliedEdits = applied.appliedEdits

        const unitKbIds = (node.inputs ?? [])
          .map((inp) => parseKbInputId(String(inp)))
          .filter((id): id is string => id != null)
        const isDirectUserConfirm = (exec as { __directUserConfirm?: boolean } | null | undefined)?.__directUserConfirm === true
        const allowPendingSvg = dryRun || (args.confirmed !== true && !isDirectUserConfirm)
        if (!allowPendingSvg) {
          const preRecordedPendingSvgs = confirmPendingSvgRelsOf(exec)
          if (preRecordedPendingSvgs.length > 0) {
            const missingErr = verifyNewSvgTargetsOnDisk(projectDir, '', '', [], preRecordedPendingSvgs)
            if (missingErr != null) {
              return { ok: false as const, error: missingErr }
            }
          }
        }
        const imgPlan = planEditUnitImages(deps, projectDir, beforeText, nextRaw, agentCwdOf(exec), unitKbIds, {
          allowPendingSvg,
          exec,
        })
        if (!imgPlan.ok) {
          return { ok: false as const, error: imgPlan.error }
        }
        const recalc = recalculateMarkdownTables(imgPlan.text)
        const figEnsured = ensureNewMarkdownImageFigureCaptions(beforeText, recalc.text)
        const nextText = figEnsured.text
        const formulaFixed = recalc.cellsFixed
        if (nextText.trim() === '') {
          return { ok: false as const, error: '修改后的正文为空，拒绝保存' }
        }
        const nextBytes = Buffer.byteLength(nextText, 'utf8')
        if (nextBytes > MAX_EDIT_UNIT_BYTES) {
          return { ok: false as const, error: `修改后的正文超长：${nextBytes} 字节，上限 8MB` }
        }

        const afterChars = nextText.length
        const deltaChars = afterChars - beforeChars
        if (!allowLargeShrink && beforeChars > 500 && afterChars < beforeChars * 0.3) {
          return {
            ok: false as const,
            error: '本次改动将使正文大幅缩减超过 70%，疑似漏写或误删；若确需整篇精简，请先核对后传 allowLargeShrink=true 或改用 mode=patch 局部修改',
          }
        }

        const nums = headingNumbersOf(loaded.board)
        const hNum = headingNumOf(nums, node.id)
        const wasConfirmed = node.confirmed === true
        const existingVer = listVersions(projectDir, node.id).current
        const removedImageRels = collectRemovedLocalImageRels(beforeText, nextText)
        const crossRefHint = removedImageRels.size > 0
          ? collectRemainingImageRefHints(projectDir, loaded.board, new Set([node.id]), removedImageRels).join('\n')
          : ''

        if (dryRun) {
          const unchanged = hadPrev && nextText === beforeText
          const fromVersion = existingVer > 0 ? existingVer : (hadPrev ? 1 : 0)
          const toVersion = unchanged ? fromVersion : fromVersion + 1
          return {
            ok: true as const,
            dryRun: true,
            unchanged,
            project: projectDir,
            name: projectName,
            unitId: node.id,
            ...(hNum !== '' ? { headingNum: hNum } : {}),
            title: node.title,
            fromVersion,
            toVersion,
            beforeChars,
            afterChars,
            deltaChars,
            appliedEdits,
            wasConfirmed,
            confirmed: wasConfirmed,
            formulaFixed,
            ...(crossRefHint !== '' ? { crossRefHint } : {}),
          }
        }

        const editGuard = checkImRequiredConfirmGuard(
          exec,
          'solution_edit_unit',
          {
            projectDir,
            unitId: node.id,
            mode,
            edits: mode === 'patch' ? patchEdits : undefined,
            content: mode !== 'patch' ? inputContent : undefined,
            allowLargeShrink,
          },
          args.confirmed,
          args.confirmToken,
          buildConfirmTargetKey('solution_edit_unit', projectDir, node.id),
        )
        if (!editGuard.ok) {
          setPendingConfirmContext(editGuard.confirmToken, {
            baseSha1: currentBaseSha1,
            ...(imgPlan.pendingSvgRels.length > 0 ? { pendingSvgRels: imgPlan.pendingSvgRels } : {}),
          })
          const unchanged = hadPrev && nextText === beforeText
          const fromVersion = existingVer > 0 ? existingVer : (hadPrev ? 1 : 0)
          const toVersion = unchanged ? fromVersion : fromVersion + 1
          const deltaTxt = deltaChars >= 0 ? `+${deltaChars}` : String(deltaChars)
          const cleanNodeLabel = `${hNum !== '' ? hNum + ' ' : ''}${node.title}`
          const statParts: string[] = []
          if (deltaChars !== 0) statParts.push(`${deltaTxt} 字`)
          if (appliedEdits > 0) statParts.push(`改 ${appliedEdits} 处`)
          const statSuffix = statParts.length > 0 ? `（${statParts.join('，')}）` : ''
          const sumPrefix = '修改节点「'
          const sumSuffix = `」正文${statSuffix}`
          const maxTitleChars = Math.max(6, 48 - sumPrefix.length - sumSuffix.length)
          const clippedTitle = cleanNodeLabel.length > maxTitleChars
            ? cleanNodeLabel.slice(0, maxTitleChars - 1) + '…'
            : cleanNodeLabel
          const confirmSummary = `${sumPrefix}${clippedTitle}${sumSuffix}`.slice(0, 48)
          const preview = `将修改节点「${cleanNodeLabel}（${node.id}）」正文（mode=${mode}，字数 ${beforeChars} → ${afterChars}，${deltaTxt} 字，应用 ${appliedEdits} 处修改${imgPlan.copyOps.length > 0 ? `，自动入库图片 ${imgPlan.copyOps.length} 张` : ''}${figEnsured.autoAddedCaptions.length > 0 ? `，自动补齐图注 ${figEnsured.autoAddedCaptions.length} 处` : ''}${formulaFixed > 0 ? `，自动重算表格公式 ${formulaFixed} 处` : ''}${wasConfirmed ? '；该节点当前已确认，落盘后将转为待确认供红线对比' : ''}）${confirmBlockSuffix(editGuard)}`
          return {
            ok: true as const,
            dryRun: false,
            needsConfirmation: true,
            confirmToken: editGuard.confirmToken,
            unchanged,
            project: projectDir,
            name: projectName,
            unitId: node.id,
            ...(hNum !== '' ? { headingNum: hNum } : {}),
            title: node.title,
            fromVersion,
            toVersion,
            beforeChars,
            afterChars,
            deltaChars,
            appliedEdits,
            wasConfirmed,
            confirmed: wasConfirmed,
            formulaFixed,
            ...(crossRefHint !== '' ? { crossRefHint } : {}),
            preview,
            uiAction: {
              kind: 'confirm_action' as const,
              label: '确认执行',
              confirmToken: editGuard.confirmToken,
              confirmSummary,
              confirmPreview: preview.slice(0, 160),
              confirmStatus: 'pending' as const,
            },
          }
        }

        const expectedConfirmBaseSha1 = confirmBaseSha1Of(exec, editGuard.guardContext)
        if (expectedConfirmBaseSha1 !== '' && expectedConfirmBaseSha1 !== currentBaseSha1) {
          return { ok: false as const, error: UNIT_TOCTOU_CONFLICT_ERROR }
        }

        const expectedPendingSvgs = confirmPendingSvgRelsOf(exec, editGuard.guardContext)
        const svgDiskErr = verifyNewSvgTargetsOnDisk(projectDir, beforeText, nextText, imgPlan.copyOps, expectedPendingSvgs)
        if (svgDiskErr != null) {
          return { ok: false as const, error: svgDiskErr }
        }

        const rollbackArtifact = (): void => {
          try {
            if (hadPrev && prevBuf != null) writeFileAtomic(outAbs, prevBuf)
            else if (!hadPrev && existsSync(outAbs)) rmSync(outAbs, { force: true })
          } catch { /* 尽力回滚 */ }
        }

        let first = null
        if (hadPrev) {
          first = ensureFirstVersion(projectDir, node)
          if (first != null && !first.ok) {
            return { ok: false as const, error: '备份改前基线版本失败：' + String(first.error) }
          }
        }
        const fromVersion = first?.ok ? first.n : (existingVer > 0 ? existingVer : (node.outputVersion?.n ?? 0))

        try {
          for (const cp of imgPlan.copyOps) {
            mkdirSync(dirname(cp.destAbs), { recursive: true })
            writeFileAtomic(cp.destAbs, readFileSync(cp.srcAbs))
          }
          mkdirSync(dirname(outAbs), { recursive: true })
          writeFileAtomic(outAbs, nextText, 'utf8')
        } catch (e) {
          rollbackArtifact()
          return { ok: false as const, error: '写入节点正文失败：' + (e instanceof Error ? e.message : String(e)) }
        }

        const arch = archiveVersion(projectDir, node, 'ai', node.attempts ?? 0, { note: versionNote })
        if (!arch.ok) {
          rollbackArtifact()
          return { ok: false as const, error: '归档新版本失败，已回滚原文件：' + String(arch.error) }
        }

        const at = new Date().toISOString()
        const statusTransitioned = node.status === 'planned' || node.status === 'blocked'
        if (statusTransitioned) {
          node.status = 'done'
          node.phase = undefined
          node.owner = null
          node.lease = null
          node.lastReject = null
          node.evidence = Array.isArray(node.evidence) ? node.evidence : []
          node.evidence.push({ check: 'file', path: node.output ?? '', ok: true, at, note: 'ai · ' + String(nextBytes) + 'B' })
        }

        if (!arch.unchanged || statusTransitioned || first?.ok === true) {
          node.updatedAt = at
          try {
            save(projectDir, loaded.board, { actor: 'chat:tool-edit' })
          } catch (e) {
            rollbackArtifact()
            return { ok: false as const, error: '保存项目板失败，已回滚原文件：' + (e instanceof Error ? e.message : String(e)) }
          }
        }

        appendEvent(projectDir, {
          kind: 'unit_version',
          id: node.id,
          n: arch.n,
          outcome: 'ai',
          unchanged: arch.unchanged,
          via: 'host-tool',
        })

        const doneLabel = `${hNum !== '' ? hNum + ' ' : ''}${node.title}（${node.id}）`
        const outRel = String(node.output ?? '').trim().replace(/\\/g, '/')
        const isXlsxOut = /\.xlsx$/i.test(outRel)
        const uiAction: ChatUiAction = isXlsxOut && outRel !== ''
          ? {
            kind: 'open_xlsx',
            label: `在线查看/编辑「${basename(outRel)}」`,
            project: projectDir,
            name: projectName,
            fileRel: outRel,
          }
          : (!arch.unchanged && fromVersion >= 1 && arch.n > fromVersion)
            ? {
              kind: 'open_unit',
              openDiff: true,
              project: projectDir,
              name: projectName,
              unitId: node.id,
              fromVersion,
              toVersion: arch.n,
              label: `查看「${doneLabel}」版本对比（v${fromVersion} → v${arch.n}）→`,
            }
            : {
              kind: 'open_unit',
              label: '定位到 ' + (hNum !== '' ? hNum + ' ' : '') + node.title + ' 查看 →',
              project: projectDir,
              name: projectName,
              unitId: node.id,
            }

        const donePreview = arch.unchanged
          ? `节点「${doneLabel}」正文无变化（保持 v${arch.n}，${afterChars} 字）`
          : `已修订「${doneLabel}」（v${fromVersion} → v${arch.n}，字数 ${beforeChars} → ${afterChars}）`

        return {
          ok: true as const,
          dryRun: false,
          unchanged: arch.unchanged,
          project: projectDir,
          name: projectName,
          unitId: node.id,
          ...(hNum !== '' ? { headingNum: hNum } : {}),
          title: node.title,
          fromVersion,
          toVersion: arch.n,
          beforeChars,
          afterChars,
          deltaChars,
          appliedEdits,
          wasConfirmed,
          confirmed: node.confirmed === true,
          formulaFixed,
          ...(crossRefHint !== '' ? { crossRefHint } : {}),
          preview: donePreview,
          uiAction,
        }
      })

      if (!lockedRes.ok || lockedRes.dryRun || ('needsConfirmation' in lockedRes && lockedRes.needsConfirmation === true)) {
        return lockedRes
      }

      invalidateStateSnapshot(projectDir)
      emitImEvent(projectDir, {
        type: 'thread_updated',
        threadId: 'unit:' + lockedRes.unitId,
        unitId: lockedRes.unitId,
        boardChanged: true,
      })
      try {
        deps.cloudDaemon?.notifyLocalProjectWrite(projectDir)
      } catch { /* 云同步通知失败不影响本地写入结果 */ }

      return lockedRes
    },
  })
}

const MAX_CREATE_XLSX_SHEETS = 30
const MAX_CREATE_XLSX_ROWS_PER_SHEET = 5000
const INVALID_XLSX_SHEET_NAME_RE = /[[\]:*?/\\]/

export interface CreateXlsxSheetInput {
  name: string
  headers: string[]
  rows?: ReadonlyArray<ReadonlyArray<XlsxScalarValue>>
  aligns?: ReadonlyArray<'left' | 'center' | 'right'>
  colWidths?: ReadonlyArray<number>
  formulas?: Record<string, string>
}

function scalarToCellString(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  return String(v)
}

function summarizeCreatedWorkbookResult(
  buffer: Buffer,
  workbook: XlsxWorkbook,
  extraRecalcCount: number,
  extraWarnings: readonly string[],
): XlsxEditResult {
  const modifiedSheets = workbook.sheets.map((sh) => sh.name)
  const diffs: XlsxCellDiff[] = []
  const allDiffsForSummary: XlsxCellDiff[] = []
  const recalcBySheet = new Map<string, number>()
  let changedCells = 0
  let formulaCells = 0

  for (const sh of workbook.sheets) {
    let sheetFormulas = 0
    for (const row of sh.rows) {
      for (const cell of row.cells.values()) {
        const hasFormula = cell.formula != null && cell.formula.trim() !== ''
        const text = cell.text ?? ''
        if (!hasFormula && text === '') continue
        changedCells += 1
        if (hasFormula) {
          formulaCells += 1
          sheetFormulas += 1
        }
        const entry: XlsxCellDiff = {
          sheet: sh.name,
          cell: cell.ref,
          before: '',
          after: text,
          ...(hasFormula ? { afterFormula: cell.formula } : {}),
        }
        allDiffsForSummary.push(entry)
        if (diffs.length < 200) {
          diffs.push(entry)
        }
      }
    }
    if (sheetFormulas > 0) recalcBySheet.set(sh.name.toLowerCase(), sheetFormulas)
  }

  const sheetChanges = summarizeXlsxSheetChanges(null, workbook, modifiedSheets, allDiffsForSummary, {
    recalcBySheet,
  })

  return {
    ok: true,
    buffer,
    workbook,
    modifiedSheets,
    changedCells,
    recalculatedFormulas: Math.max(extraRecalcCount, formulaCells),
    diffs,
    warnings: [...extraWarnings].slice(0, 20),
    sheetChanges,
  }
}

/**
 * 纯 TS 从零构建 `.xlsx` 工作簿（复用 `buildXlsxBuffer` 样式/合并格基线与 `editXlsxBuffer` 跨表公式重算）：
 *  - 模式 A：结构化 `sheets`（可选叠加 `operations` 补充跨表公式或精细微调）；
 *  - 模式 B：纯 `operations`（首条 `add_sheet` 直接生成规范基线工作表，不产生多余空白 `Sheet1`）。
 */
export function buildCreatedXlsxBuffer(input: {
  sheets?: readonly CreateXlsxSheetInput[]
  operations?: readonly XlsxEditOp[]
}): XlsxEditResult {
  const rawSheets = Array.isArray(input.sheets) && input.sheets.length > 0 ? input.sheets : null
  const rawOps = Array.isArray(input.operations) && input.operations.length > 0 ? input.operations : []

  if (rawSheets == null) {
    if (rawOps.length === 0) {
      throw new XlsxEditError('新建 .xlsx 工作簿时请传入 sheets 定义，或在 operations 中至少包含 1 条 add_sheet 操作', 'EMPTY_CREATE_INPUT')
    }
    const firstAddIdx = rawOps.findIndex((o) => o != null && typeof o === 'object' && o.op === 'add_sheet')
    if (firstAddIdx < 0) {
      throw new XlsxEditError('新建 .xlsx 工作簿时请传入 sheets 定义，或在 operations 中至少包含 1 条 add_sheet 操作', 'MISSING_ADD_SHEET')
    }
    const firstAdd = rawOps[firstAddIdx] as Extract<XlsxEditOp, { op: 'add_sheet' }>
    const initName = String(firstAdd.name ?? '').trim()
    if (initName === '') throw new XlsxEditError('add_sheet 的工作表名称不能为空', 'INVALID_SHEET_NAME')
    if (initName.length > 31) throw new XlsxEditError(`工作表名称超过 31 字符上限：${initName}`, 'INVALID_SHEET_NAME')
    if (INVALID_XLSX_SHEET_NAME_RE.test(initName)) {
      throw new XlsxEditError(`工作表名称包含非法字符（[]:*?/\\）：${initName}`, 'INVALID_SHEET_NAME')
    }
    const addRows = Array.isArray(firstAdd.rows) ? firstAdd.rows : []
    if (addRows.length > MAX_CREATE_XLSX_ROWS_PER_SHEET + 1) {
      throw new XlsxEditError(`工作表「${initName}」行数超过上限 ${MAX_CREATE_XLSX_ROWS_PER_SHEET} 行`, 'TOO_MANY_ROWS')
    }
    const hasExplicitHeaders = Array.isArray(firstAdd.headers) && firstAdd.headers.length > 0
    const initHeaders = hasExplicitHeaders
      ? firstAdd.headers!.map(scalarToCellString)
      : (addRows.length > 0 && Array.isArray(addRows[0]) && addRows[0].length > 0
        ? addRows[0].map(scalarToCellString)
        : [''])
    const initDataRows = hasExplicitHeaders ? addRows : (addRows.length > 1 ? addRows.slice(1) : [])
    const remainingOps = rawOps.filter((_, idx) => idx !== firstAddIdx)
    return buildCreatedXlsxBuffer({
      sheets: [{
        name: initName,
        headers: initHeaders,
        rows: initDataRows,
        ...(Array.isArray(firstAdd.colWidths) && firstAdd.colWidths.length > 0 ? { colWidths: firstAdd.colWidths } : {}),
      }],
      operations: remainingOps,
    })
  }

  if (rawSheets.length > MAX_CREATE_XLSX_SHEETS) {
    throw new XlsxEditError(`新建工作簿工作表数量超限：当前 ${rawSheets.length} 张，最多支持 ${MAX_CREATE_XLSX_SHEETS} 张`, 'TOO_MANY_SHEETS')
  }

  const usedNamesLower = new Set<string>()
  const exportSheets: XlsxExportSheet[] = []
  const postFormulaOps: XlsxEditOp[] = []

  for (let si = 0; si < rawSheets.length; si += 1) {
    const s = rawSheets[si]
    if (s == null || typeof s !== 'object') {
      throw new XlsxEditError(`sheets[${si}]（第 ${si + 1} 张表）不是合法对象`, 'INVALID_SHEET')
    }
    const rawName = String(s.name ?? '').trim()
    if (rawName === '') {
      throw new XlsxEditError(`sheets[${si}]（第 ${si + 1} 张表）的工作表名称不能为空`, 'INVALID_SHEET_NAME')
    }
    const cleanName = sanitizeSheetName(rawName, usedNamesLower)
    if (!Array.isArray(s.headers) || s.headers.length === 0) {
      throw new XlsxEditError(`工作表「${cleanName}」必须提供非空的 headers 表头数组`, 'INVALID_HEADERS')
    }
    const strHeaders = s.headers.map(scalarToCellString)
    const rawRows = Array.isArray(s.rows) ? s.rows : []
    if (rawRows.length > MAX_CREATE_XLSX_ROWS_PER_SHEET) {
      throw new XlsxEditError(`工作表「${cleanName}」数据行数超过上限 ${MAX_CREATE_XLSX_ROWS_PER_SHEET} 行（当前 ${rawRows.length} 行）`, 'TOO_MANY_ROWS')
    }
    const strRows: string[][] = rawRows.map((row: unknown) => (Array.isArray(row) ? row.map(scalarToCellString) : []))

    const singleSheetFormulas: TableFormulaMap = {}
    const deferredCoords = new Set<string>()

    if (s.formulas != null && typeof s.formulas === 'object' && !Array.isArray(s.formulas)) {
      for (const [rawCoord, rawFormula] of Object.entries(s.formulas)) {
        const coord = rawCoord.trim().toUpperCase()
        const fTrim = String(rawFormula ?? '').trim()
        if (coord === '' || fTrim === '') continue
        if (parseCellRef(coord) == null) {
          throw new XlsxEditError(`工作表「${cleanName}」的公式坐标非法：${rawCoord}`, 'INVALID_CELL')
        }
        const normFormula = fTrim.startsWith('=') ? fTrim : '=' + fTrim
        if (normFormula.includes('!')) {
          deferredCoords.add(coord)
          postFormulaOps.push({
            op: 'set_cell',
            sheet: cleanName,
            cell: coord,
            formula: normFormula,
            preserveStyle: true,
          })
        } else {
          singleSheetFormulas[coord] = { f: normFormula }
        }
      }
    }

    for (let r = 0; r < strRows.length; r += 1) {
      const row = strRows[r]
      for (let c = 0; c < row.length; c += 1) {
        const cellTrim = row[c].trim()
        if (cellTrim.length <= 1 || !cellTrim.startsWith('=')) continue
        const coord = formatCellCoord(r + 1, c)
        if (singleSheetFormulas[coord] != null || deferredCoords.has(coord)) {
          row[c] = ''
          continue
        }
        row[c] = ''
        if (cellTrim.includes('!')) {
          deferredCoords.add(coord)
          postFormulaOps.push({
            op: 'set_cell',
            sheet: cleanName,
            cell: coord,
            formula: cellTrim,
            preserveStyle: true,
          })
        } else {
          singleSheetFormulas[coord] = { f: cellTrim }
        }
      }
    }

    const aligns = Array.isArray(s.aligns) && s.aligns.length > 0
      ? s.aligns.map((a: unknown): 'left' | 'center' | 'right' => (a === 'center' || a === 'right' ? a : 'left'))
      : undefined
    const colWidths = Array.isArray(s.colWidths) && s.colWidths.length > 0
      ? s.colWidths.map((w: unknown) => (typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : 0))
      : undefined

    exportSheets.push({
      name: cleanName,
      headers: strHeaders,
      rows: strRows,
      ...(aligns != null ? { aligns } : {}),
      ...(colWidths != null ? { colWidths } : {}),
      ...(Object.keys(singleSheetFormulas).length > 0 ? { formulas: singleSheetFormulas } : {}),
    })
  }

  const baseBuf = buildXlsxBuffer(exportSheets)
  const allOps: XlsxEditOp[] = [...postFormulaOps, ...rawOps]

  if (allOps.length > 0) {
    const edited = editXlsxBuffer(baseBuf, allOps)
    if (edited.buffer.length > MAX_XLSX_BYTES) {
      throw new XlsxEditError(`生成的 .xlsx 文件超过体积上限（${Math.round(MAX_XLSX_BYTES / (1024 * 1024))}MB）`, 'FILE_TOO_LARGE')
    }
    if (edited.workbook.sheets.length > MAX_CREATE_XLSX_SHEETS) {
      throw new XlsxEditError(`工作簿工作表总数超过上限 ${MAX_CREATE_XLSX_SHEETS} 张`, 'TOO_MANY_SHEETS')
    }
    return summarizeCreatedWorkbookResult(edited.buffer, edited.workbook, edited.recalculatedFormulas, edited.warnings)
  }

  if (baseBuf.length > MAX_XLSX_BYTES) {
    throw new XlsxEditError(`生成的 .xlsx 文件超过体积上限（${Math.round(MAX_XLSX_BYTES / (1024 * 1024))}MB）`, 'FILE_TOO_LARGE')
  }
  const parsedWb = parseXlsxBuffer(baseBuf)
  const uncachedFormulaOps: XlsxEditOp[] = []
  for (const sh of parsedWb.sheets) {
    for (const row of sh.rows) {
      for (const cell of row.cells.values()) {
        if (cell.formula != null && cell.formula.trim() !== '' && (cell.text === '' || cell.text.startsWith('#'))) {
          uncachedFormulaOps.push({
            op: 'set_cell',
            sheet: sh.name,
            cell: cell.ref,
            formula: cell.formula.startsWith('=') ? cell.formula : '=' + cell.formula,
            preserveStyle: true,
          })
        }
      }
    }
  }
  if (uncachedFormulaOps.length > 0) {
    const recalced = editXlsxBuffer(baseBuf, uncachedFormulaOps)
    if (recalced.buffer.length > MAX_XLSX_BYTES) {
      throw new XlsxEditError(`生成的 .xlsx 文件超过体积上限（${Math.round(MAX_XLSX_BYTES / (1024 * 1024))}MB）`, 'FILE_TOO_LARGE')
    }
    return summarizeCreatedWorkbookResult(recalced.buffer, recalced.workbook, recalced.recalculatedFormulas, recalced.warnings)
  }

  return summarizeCreatedWorkbookResult(baseBuf, parsedWb, 0, [])
}

function validateProjectXlsxRelPath(
  projectDir: string,
  rawFile: string,
): { ok: true; rel: string; abs: string; allowedRoot: string } | { ok: false; error: string } {
  const fileQuery = rawFile.trim()
  if (fileQuery === '') {
    return { ok: false, error: 'file 路径不能为空' }
  }
  if (fileQuery.startsWith('\\\\') || fileQuery.startsWith('//') || hasPathTraversalToken(fileQuery)) {
    return { ok: false, error: '文件路径包含非法穿越或 UNC 前缀，已拒绝访问' }
  }
  if (isAbsolute(fileQuery) || /^[A-Za-z]:[\\/]/.test(fileQuery)) {
    return { ok: false, error: 'file 参数仅支持项目内 _源/... 或 成果/... 相对路径' }
  }
  const normRel = fileQuery.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/{2,}/g, '/')
  if (!normRel.toLowerCase().endsWith('.xlsx')) {
    return { ok: false, error: `solution_edit_xlsx 仅支持 .xlsx 文件：${normRel}` }
  }
  const segs = normRel.split('/')
  const topSeg = segs[0] ?? ''
  if (topSeg !== '_源' && topSeg !== '成果') {
    return { ok: false, error: 'file 参数仅允许操作项目内 _源/ 或 成果/ 目录下的 .xlsx 文件' }
  }
  const fileBase = segs[segs.length - 1] ?? ''
  if (segs.length < 2 || fileBase === '' || fileBase.toLowerCase() === '.xlsx' || /[\\/:*?"<>|\x00-\x1f]/.test(fileBase)) {
    return { ok: false, error: `目标 .xlsx 文件名非法：${normRel}` }
  }
  const allowedRoot = resolvePath(join(projectDir, topSeg))
  const abs = resolvePath(join(projectDir, normRel))
  if (!isStrictlyWithinDir(allowedRoot, abs) || !isStrictlyWithinDir(projectDir, abs)) {
    return { ok: false, error: `目标 .xlsx 路径越界，已拒绝访问：${normRel}` }
  }
  return { ok: true, rel: normRel, abs, allowedRoot }
}

function deriveDefaultXlsxRelPath(
  projectDir: string,
  board: Board,
  node: Unit,
): { rel: string; abs: string; allowedRoot: string } {
  const rawSlug = String(node.title ?? '')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    .replace(/\s+/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 40)
  const safeId = String(node.id ?? 'sheet').replace(/[^A-Za-z0-9_-]/g, '_') || 'sheet'
  const baseStem = rawSlug !== '' ? rawSlug : safeId
  const usedRelLower = new Set(
    board.nodes
      .filter((n) => n.id !== node.id && n.status !== 'canceled')
      .map((n) => String(n.output ?? '').trim().replace(/\\/g, '/').toLowerCase())
      .filter((x) => x !== ''),
  )
  const allowedRoot = resolvePath(join(projectDir, '_源'))
  const candidates = [
    `_源/表格/${baseStem}.xlsx`,
    `_源/表格/${baseStem}_${safeId}.xlsx`,
  ]
  for (let seq = 2; seq <= 99; seq += 1) {
    candidates.push(`_源/表格/${baseStem}_${safeId}_${seq}.xlsx`)
  }
  for (const rel of candidates) {
    const abs = resolvePath(join(projectDir, rel))
    if (!isStrictlyWithinDir(allowedRoot, abs)) continue
    if (usedRelLower.has(rel.toLowerCase()) || existsSync(abs)) continue
    return { rel, abs, allowedRoot }
  }
  const fallbackRel = `_源/表格/${safeId}_${Date.now().toString(36)}.xlsx`
  return { rel: fallbackRel, abs: resolvePath(join(projectDir, fallbackRel)), allowedRoot }
}

function formatSheetChangesOverview(sc: XlsxSheetChangesSummary | undefined): {
  changedLine: string
  unchangedLine: string
  inlineSummary: string
} {
  if (sc == null) {
    return {
      changedLine: '改动工作表明细：无',
      unchangedLine: '未改动工作表：无',
      inlineSummary: '',
    }
  }
  const changedParts = sc.changed.map((item) => {
    const renameTag = item.previousName ? `←${item.previousName}` : ''
    const formulaPart = item.recalculatedFormulas > 0 ? `，公式重算 ${item.recalculatedFormulas} 个` : ''
    return `「${item.name}」(${item.changeLabel}${renameTag}，${item.rows}行×${item.cols}列，变更 ${item.changedCells} 格${formulaPart})`
  })
  const changedLine = `改动工作表明细（${sc.changed.length}/${sc.totalSheets} 张）：${changedParts.length > 0 ? changedParts.slice(0, 10).join('；') + (changedParts.length > 10 ? ' 等' : '') : '无'}`
  const unchangedLine = sc.unchangedSheets.length > 0
    ? `未改动工作表清单（${sc.unchangedSheets.length} 张）：${sc.unchangedSheets.slice(0, 12).join('、')}${sc.unchangedSheets.length > 12 ? ' 等' : ''}`
    : '未改动工作表清单（0 张）：全部工作表均有变动'
  const inlineSummary = `${changedLine}｜${unchangedLine}`
  return { changedLine, unchangedLine, inlineSummary }
}

/** Prompt 266 / Prompt 429 / Prompt 433 工具 13：纯 TS 新建（严格绑定任务节点）或外科式原位保真编辑 .xlsx 表格 */
export function buildEditXlsxTool(deps: HostToolsDeps): ToolDefinition {
  const xlsxOpSchema = {
    type: 'object',
    additionalProperties: true,
    properties: {
      op: {
        type: 'string',
        required: true,
        enum: ['set_cell', 'set_range', 'style_range', 'insert_rows', 'delete_rows', 'merge_cells', 'unmerge_cells', 'rename_sheet', 'add_sheet'],
      },
      sheet: { type: 'string' },
      cell: { type: 'string' },
      range: { type: 'string', description: '用于 merge_cells / unmerge_cells / style_range（如 "A1" 或 "A57:D60"，单次 style_range 最多 2000 格）' },
      value: { type: 'json' },
      formula: { type: 'string' },
      preserveStyle: { type: 'boolean' },
      fill: { type: 'string', description: '可选（适用于 set_cell / set_range / insert_rows / style_range）：单元格背景色，支持 #FFFF00 / FFFF00 / yellow / 黄色 / 浅黄 / 浅红 / 浅绿 / 浅蓝 / 浅橙 / 浅灰，传 none 清除底色' },
      fontColor: { type: 'string', description: '可选（适用于 set_cell / set_range / insert_rows / style_range）：字体颜色，支持 #RRGGBB / RRGGBB / 语义色名，传 none 清除显式字色' },
      bold: { type: 'boolean', description: '可选（适用于 set_cell / set_range / insert_rows / style_range）：是否加粗（true/false）' },
      startCell: { type: 'string' },
      values: { type: 'array', items: { type: 'array', items: { type: 'json' } } },
      atRow: { type: 'integer' },
      startRow: { type: 'integer' },
      count: { type: 'integer' },
      headers: { type: 'array', items: { type: 'string' } },
      rows: { type: 'array', items: { type: 'array', items: { type: 'json' } } },
      colWidths: { type: 'array', items: { type: 'number' } },
      copyStyleFromRow: { type: 'integer' },
      newName: { type: 'string' },
      name: { type: 'string' },
    },
  } as const

  const createSheetSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string', required: true, description: '工作表名称（1–31 字，不含 []:*?/\\）' },
      headers: { type: 'array', required: true, items: { type: 'string' }, description: '第 1 行表头数组' },
      rows: {
        type: 'array',
        items: { type: 'array', items: { type: 'json' } },
        description: '可选：数据行二维数组（支持数字/文本/【合并上】/【合并左】/以 = 开头的公式）',
      },
      aligns: {
        type: 'array',
        items: { type: 'string', enum: ['left', 'center', 'right'] },
        description: '可选：各列水平对齐方式',
      },
      colWidths: {
        type: 'array',
        items: { type: 'number' },
        description: '可选：各列建议宽度（cm）',
      },
      formulas: {
        type: 'object',
        additionalProperties: true,
        description: '可选：单元格坐标到公式串映射（如 {"D4": "=SUM(D2:D3)", "C2": "=SUM(\'分项表\'!D2:D10)"}）',
      },
    },
  } as const

  const sheetChangesSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      totalSheets: { type: 'integer', required: true },
      changed: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', required: true },
            changeKind: { type: 'string', required: true },
            changeLabel: { type: 'string', required: true },
            previousName: { type: 'string' },
            rows: { type: 'integer', required: true },
            cols: { type: 'integer', required: true },
            changedCells: { type: 'integer', required: true },
            recalculatedFormulas: { type: 'integer', required: true },
          },
        },
      },
      unchangedSheets: { type: 'array', required: true, items: { type: 'string' } },
    },
  } as const

  return defineTool({
    name: 'solution_edit_xlsx',
    description: '100% 纯 TS 外科式原位保真编辑（或为尚无 .xlsx 产物的任务节点新建）方案项目中的 .xlsx 表格（零外部依赖，无损保留原样式/主题/图表/列宽/合并区，自动重算同表与跨表公式缓存并写入 fullCalcOnLoad="1"）。严禁新建未绑定节点的散落 .xlsx 文件或“评审稿/修订稿/增补稿”副本：修改已有节点表格必须直接传该节点 unit 或既有 .xlsx 路径并用 operations 原位调整；仅当目标任务节点尚无现存 .xlsx 产物时，才可传 unit + createIfMissing=true 新建并绑定。原位编辑支持 set_cell / set_range / style_range / insert_rows / delete_rows / merge_cells / unmerge_cells / rename_sheet / add_sheet（其中 set_cell / set_range / insert_rows / style_range 均原生支持 fill 底色、fontColor 字体色与 bold 加粗，色值支持 #FFFF00 / FFFF00 / yellow / 黄色 / 浅黄 / 浅红 / 浅绿 / 浅蓝 / 浅橙 / 浅灰，传 fill: "none" 可清除底色；批量标色优先用 style_range，1 条操作覆盖整片区域且无损保留原值/公式/边框/对齐；insert_rows / delete_rows 自动顺移下方行与合并区、复制模板行样式并联动更新本表及跨表公式行引用；add_sheet 支持 headers、colWidths 与【合并左】/【合并上】合并标记）。大胆原位修订原则：每次落盘前均经审批卡确认且自动归档完整版本历史可随时回滚，不存在改坏原表风险；用户本轮显式修订指令优先级高于历史初版素材或节点默认“不改不并”口径，当用户要求在原表调整或按总投资不变融入新内容时，应直接在原分项表与总表做出完整、配平且公式自洽的原位修订方案，严禁仅加孤立备忘表或改表注敷衍。',
    parameters: {
      project: { type: 'string', description: '可选：目标方案项目名称或路径标识（省略时按当前会话目录自动匹配）' },
      unit: { type: 'string', description: '目标任务节点的 unitId、章节编号或标题；新建 .xlsx 时必传且该节点须尚无现存 .xlsx 产物（严禁绑定章节目录或表单节点）' },
      file: { type: 'string', description: '可选（与 unit 至少提供其一，可同传）：项目内 _源/... 或 成果/... 相对路径（仅限 .xlsx，严禁越界）；省略且传 unit+createIfMissing=true 时自动推导至 _源/表格/...' },
      createIfMissing: { type: 'boolean', description: '可选：默认 false；仅在同时传合法 unit 且该节点尚无现存 .xlsx 产物时允许从零新建并绑定（禁止无 unit 散建独立 .xlsx）' },
      overwrite: { type: 'boolean', description: '可选：默认 false；当目标 .xlsx 已存在且传入 sheets 时须显式传 true 才允许重建覆盖，防止误毁原样式与图表' },
      sheets: {
        type: 'array',
        items: createSheetSchema,
        description: '可选（与 operations 至少提供其一）：新建或重建工作簿时的结构化多表定义（1–30 张表，支持【合并上】/【合并左】与 formulas 活公式）',
      },
      operations: {
        type: 'array',
        items: xlsxOpSchema,
        description: '可选（与 sheets 至少提供其一）：原子编辑操作数组（1–500 条），支持 set_cell / set_range / style_range / insert_rows / delete_rows / merge_cells / unmerge_cells / rename_sheet / add_sheet（set_cell/set_range/insert_rows/style_range 支持 fill/fontColor/bold，如 #FFFF00 / FFFF00 / yellow / 黄色 / none 清除底色；批量标色优先用 style_range，1 条操作覆盖整片区域）；修改已有表格优先原位操作',
      },
      dryRun: { type: 'boolean', description: '可选：默认 false；为 true 时仅在内存中校验建表/编辑与重算公式并返回按表变更总览与 diff，绝不落盘或改板' },
      note: { type: 'string', description: '可选：版本历史备注，默认 "AI 新建 Excel" / "AI 修订 Excel"' },
      confirmed: { type: 'boolean', description: '确认标志：须获用户明确同意后传 true；首次调用省略或传 false 时仅返回变更预览与 confirmToken' },
      confirmToken: { type: 'string', description: '跨轮确认令牌：由上一次待确认预览返回，确认落盘时原样回传（严禁同轮自批）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          needsConfirmation: { type: 'boolean' },
          confirmToken: { type: 'string' },
          preview: { type: 'string' },
          error: { type: 'string' },
          projectCandidates: { type: 'array', items: projectCandidateSchema },
          unitCandidates: { type: 'array', items: unitCandidateSchema },
          project: { type: 'string' },
          unitId: { type: 'string' },
          title: { type: 'string' },
          fileRel: { type: 'string' },
          dryRun: { type: 'boolean' },
          created: { type: 'boolean' },
          modifiedSheets: { type: 'array', items: { type: 'string' } },
          changedCells: { type: 'integer' },
          recalculatedFormulas: { type: 'integer' },
          sheetChanges: sheetChangesSchema,
          version: { type: 'integer' },
          previousVersion: { type: 'integer' },
          diffs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                sheet: { type: 'string', required: true },
                cell: { type: 'string', required: true },
                before: { type: 'string', required: true },
                after: { type: 'string', required: true },
                beforeFormula: { type: 'string' },
                afterFormula: { type: 'string' },
              },
            },
          },
          warnings: { type: 'array', items: { type: 'string' } },
          uiAction: uiActionSchema,
        },
      },
      presentationMeta: (_args, value) => (value.uiAction != null ? { uiAction: value.uiAction } : null),
      render: (_args, value) => {
        if (!value.ok) {
          const lines = [`操作 Excel 失败：${value.error ?? '未知错误'}`]
          if (value.projectCandidates != null && value.projectCandidates.length > 0) {
            lines.push('', '可选项目：')
            for (const c of value.projectCandidates) lines.push(`- ${c.name} | ${c.project}`)
          }
          if (value.unitCandidates != null && value.unitCandidates.length > 0) {
            lines.push('', '可选节点：')
            for (const u of value.unitCandidates) lines.push(formatUnitCandidateLine(u))
          }
          return textBlock(lines.join('\n'))
        }
        const opWord = value.created === true ? '新建' : '编辑'
        const tag = value.needsConfirmation === true
          ? '（待用户确认，未落盘）'
          : (value.dryRun === true ? '（预演 dryRun，未落盘）' : (value.created === true ? '（已落盘并完成初始化）' : '（已原位落盘）'))
        const overview = formatSheetChangesOverview(value.sheetChanges as XlsxSheetChangesSummary | undefined)
        const lines: string[] = [
          value.needsConfirmation === true ? `【待用户确认】${value.preview ?? ''}` : `# Excel ${opWord}完成${tag}`,
          `- 文件：${value.fileRel ?? ''}${value.unitId ? `（节点 ${value.unitId}${value.title ? ` · ${value.title}` : ''}）` : ''}`,
          ...(value.sheetChanges != null ? [`- ${overview.changedLine}`, `- ${overview.unchangedLine}`] : []),
          `- 涉及工作表：${(value.modifiedSheets ?? []).join('、') || '无'} ｜ 变更单元格：${value.changedCells ?? 0} 处 ｜ 重算公式：${value.recalculatedFormulas ?? 0} 个`,
        ]
        if (value.version != null && value.version > 0) {
          lines.push(`- 版本归档：v${value.previousVersion ?? 0} → v${value.version}`)
        }
        const diffs = value.diffs ?? []
        if (diffs.length > 0) {
          lines.push('', `## 逐格变更对比（前 ${Math.min(diffs.length, 40)} 条）`)
          for (const d of diffs.slice(0, 40)) {
            const bPart = d.beforeFormula ? `${d.before} [=${d.beforeFormula}]` : (d.before || '（空）')
            const aPart = d.afterFormula ? `${d.after} [=${d.afterFormula}]` : (d.after || '（空）')
            lines.push(`- ${d.sheet}!${d.cell}：${bPart} → ${aPart}`)
          }
          if (diffs.length > 40) lines.push(`- … 其余 ${diffs.length - 40} 条已省略`)
        }
        const warns = value.warnings ?? []
        if (warns.length > 0) {
          lines.push('', '## 提示')
          for (const w of warns.slice(0, 8)) lines.push(`- ${w}`)
        }
        if (value.needsConfirmation === true) {
          lines.push('', formatConfirmPendingFooter(value.confirmToken))
        } else if (value.dryRun !== true && value.uiAction?.kind === 'open_xlsx') {
          lines.push('', '- 系统已附带「在线查看/编辑」快捷按钮，无需在回复正文中拼接本地绝对路径链接。')
        }
        return textBlock(lines.join('\n'))
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      assertNotScopedSubagent('solution_edit_xlsx', exec)
      const resolvedProj = resolveRegisteredProject(deps, args.project, agentCwdOf(exec))
      if (!resolvedProj.ok) {
        return {
          ok: false,
          error: resolvedProj.error,
          projectCandidates: resolvedProj.candidates,
        }
      }
      const projectDir = resolvedProj.entry.dir
      const projectName = resolvedProj.entry.name
      const unitQuery = String(args.unit ?? '').trim()
      const fileQuery = String(args.file ?? '').trim()
      if (unitQuery === '' && fileQuery === '') {
        return { ok: false, error: '请提供 unit（目标任务节点）或 file（项目内 _源/... 或 成果/... 相对路径）' }
      }
      const hasSheets = Array.isArray(args.sheets) && args.sheets.length > 0
      const hasOps = Array.isArray(args.operations) && args.operations.length > 0
      if (!hasSheets && !hasOps) {
        return { ok: false, error: '请至少提供 operations（原子编辑操作）或 sheets（新建/重建工作表定义）之一' }
      }
      const createIfMissing = args.createIfMissing === true
      const overwrite = args.overwrite === true
      const sheetsArg = hasSheets ? (args.sheets as unknown as CreateXlsxSheetInput[]) : undefined
      const ops = hasOps ? (args.operations as unknown as XlsxEditOp[]) : []
      const dryRun = args.dryRun === true

      let loaded
      try {
        loaded = load(projectDir)
      } catch (e) {
        return { ok: false, error: '读取项目板失败：' + (e instanceof Error ? e.message : String(e)) }
      }
      const board = loaded.board
      const nums = headingNumbersOf(board)

      let targetNode: Unit | null = null
      let targetAbs = ''
      let targetRel = ''
      let allowedRoot = ''

      if (unitQuery !== '') {
        const hit = resolveNodeOrModuleInBoard(board, unitQuery, nums)
        if (!hit.ok) {
          return { ok: false, error: hit.error, unitCandidates: hit.candidates }
        }
        if (hit.node.type === 'module') {
          return { ok: false, error: `「${hit.node.title}」是章节目录（module）而非任务节点，不能绑定或编辑 .xlsx 产物` }
        }
        if (isFormUnit(hit.node)) {
          return {
            ok: false,
            error: `节点「${hit.node.title}（${hit.node.id}）」是表单节点，不能用 solution_edit_xlsx 绑定或覆盖 .xlsx 产物，请改用 solution_project_action(action="fill_form")`,
          }
        }
        targetNode = hit.node
        if (fileQuery !== '') {
          const valid = validateProjectXlsxRelPath(projectDir, fileQuery)
          if (!valid.ok) return { ok: false, error: valid.error }
          const existingNodeRel = String(targetNode.output ?? '').trim().replace(/\\/g, '/')
          const existingNodeAbs = existingNodeRel !== '' ? outputAbs(projectDir, existingNodeRel) : ''
          const nodeHasExistingXlsx = existingNodeRel.toLowerCase().endsWith('.xlsx')
            && existingNodeAbs !== ''
            && existsSync(existingNodeAbs)
          if (nodeHasExistingXlsx && resolvePath(existingNodeAbs).toLowerCase() !== resolvePath(valid.abs).toLowerCase()) {
            return {
              ok: false,
              error: `节点「${targetNode.title}（${targetNode.id}）」已绑定现存表格 ${existingNodeRel}，禁止另建副本文件；请直接在该绑定文件上用 operations 原位修订。`,
            }
          }
          const conflict = board.nodes.find(
            (n) => n.id !== targetNode!.id && n.status !== 'canceled'
              && String(n.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === valid.rel.toLowerCase(),
          )
          if (conflict != null) {
            return { ok: false, error: `路径「${valid.rel}」已绑定至其他节点「${conflict.title}（${conflict.id}）」，请换用独立文件名` }
          }
          targetRel = valid.rel
          targetAbs = valid.abs
          allowedRoot = valid.allowedRoot
        } else {
          const nodeRel = String(hit.node.output ?? '').trim().replace(/\\/g, '/')
          if (nodeRel !== '' && nodeRel.toLowerCase().endsWith('.xlsx')) {
            const abs = outputAbs(projectDir, nodeRel)
            if (abs === '' || !isStrictlyWithinDir(projectDir, abs)) {
              return { ok: false, error: '节点产物路径越界，已拒绝操作' }
            }
            if (!existsSync(abs)) {
              const valid = validateProjectXlsxRelPath(projectDir, nodeRel)
              if (!valid.ok) return { ok: false, error: valid.error }
              targetRel = valid.rel
              targetAbs = valid.abs
              allowedRoot = valid.allowedRoot
            } else {
              targetRel = nodeRel
              targetAbs = abs
              allowedRoot = resolvePath(projectDir)
            }
          } else if (createIfMissing) {
            const derived = deriveDefaultXlsxRelPath(projectDir, board, targetNode)
            targetRel = derived.rel
            targetAbs = derived.abs
            allowedRoot = derived.allowedRoot
          } else {
            return {
              ok: false,
              error: `节点「${hit.node.title}（${hit.node.id}）」的产物（${nodeRel || '空'}）不是 .xlsx 文件；如需为该节点新建 .xlsx 产物，请传 createIfMissing=true 并提供 sheets（或含 add_sheet 的 operations）`,
            }
          }
        }
      } else {
        const valid = validateProjectXlsxRelPath(projectDir, fileQuery)
        if (!valid.ok) return { ok: false, error: valid.error }
        targetRel = valid.rel
        targetAbs = valid.abs
        allowedRoot = valid.allowedRoot
        const normKey = valid.rel.toLowerCase()
        const matchedNode = board.nodes.find(
          (n) => n.type === 'task' && !isFormUnit(n) && n.status !== 'canceled'
            && String(n.output ?? '').trim().replace(/\\/g, '/').toLowerCase() === normKey,
        ) ?? null
        targetNode = matchedNode
      }

      const fileExists = existsSync(targetAbs)
      const incomingXlsxBaseSha1 = confirmBaseSha1Of(exec)
      if (incomingXlsxBaseSha1 !== '') {
        let livePreSha1 = ABSENT_FILE_SHA1
        try {
          livePreSha1 = sha1OfDiskFile(targetAbs)
        } catch {
          return { ok: false, error: XLSX_TOCTOU_CONFLICT_ERROR }
        }
        if (livePreSha1 !== incomingXlsxBaseSha1) {
          return { ok: false, error: XLSX_TOCTOU_CONFLICT_ERROR }
        }
      }
      if (!dryRun && targetNode?.status === 'doing') {
        return {
          ok: false,
          error: `节点「${targetNode.title}（${targetNode.id}）」正在生成中，拒绝并发写入表格，请待生成结束后再操作`,
        }
      }
      let createMode: 'create' | 'overwrite' | 'edit'
      if (!fileExists) {
        if (targetNode == null) {
          return {
            ok: false,
            error: '不允许新建未绑定节点的散落 .xlsx 文件；新建表格必须传 unit 绑定到尚无 .xlsx 产物的项目任务节点。如需修订已有表格，请直接传对应 unit 或既有 .xlsx 路径并用 operations 原位编辑。',
          }
        }
        if (!createIfMissing) {
          return {
            ok: false,
            error: `目标 .xlsx 文件不存在：${targetRel}（如需为节点「${targetNode.title}（${targetNode.id}）」从零新建该工作簿，请传 createIfMissing=true 并提供 sheets 或含 add_sheet 的 operations）`,
          }
        }
        createMode = 'create'
      } else if (hasSheets) {
        if (!overwrite) {
          return {
            ok: false,
            error: `目标 .xlsx 已存在（${targetRel}），为保护既有样式与图表请改用 operations 原位编辑，或显式传 overwrite=true 重建`,
          }
        }
        createMode = 'overwrite'
      } else {
        createMode = 'edit'
      }

      const isCreateOrOverwrite = createMode === 'create' || createMode === 'overwrite'
      const note = String(args.note ?? '').trim() || (createMode === 'create' ? 'AI 新建 Excel' : 'AI 修订 Excel')

      const computeInMemory = (): XlsxEditResult => {
        if (isCreateOrOverwrite) {
          return buildCreatedXlsxBuffer({ sheets: sheetsArg, operations: hasOps ? ops : undefined })
        }
        return editXlsxFile(targetAbs, ops, { dryRun: true })
      }

      if (dryRun) {
        try {
          const res = computeInMemory()
          return {
            ok: true,
            project: projectDir,
            ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
            fileRel: targetRel,
            dryRun: true,
            created: createMode === 'create',
            modifiedSheets: res.modifiedSheets,
            changedCells: res.changedCells,
            recalculatedFormulas: res.recalculatedFormulas,
            sheetChanges: res.sheetChanges,
            diffs: res.diffs,
            warnings: res.warnings,
          }
        } catch (e) {
          const msg = e instanceof XlsxEditError || e instanceof Error ? e.message : String(e)
          return { ok: false, error: msg }
        }
      }

      // 新建/重建分支始终要求二次确认（即使在无 IM 守卫环境下未显式传 confirmed=true），原位编辑保持 IM 守卫口径兼容既有调用
      const effectiveConfirmed = isCreateOrOverwrite ? args.confirmed === true : args.confirmed
      const xlsxGuard = checkImRequiredConfirmGuard(
        exec,
        'solution_edit_xlsx',
        {
          projectDir,
          createMode,
          overwrite,
          targetNodeId: targetNode?.id ?? '',
          fileRel: targetRel,
          ...(sheetsArg != null ? { sheets: sheetsArg } : {}),
          ...(hasOps ? { operations: ops } : {}),
        },
        effectiveConfirmed,
        args.confirmToken,
        buildConfirmTargetKey('solution_edit_xlsx', projectDir, targetRel),
      )
      if (!xlsxGuard.ok) {
        try {
          setPendingConfirmContext(xlsxGuard.confirmToken, {
            baseSha1: fileExists ? sha1OfDiskFile(targetAbs) : ABSENT_FILE_SHA1,
          })
          const pre = computeInMemory()
          const fileName = basename(targetRel)
          const sheetCount = pre.workbook.sheets.length
          const overview = formatSheetChangesOverview(pre.sheetChanges)
          const previewText = createMode === 'create'
            ? `将新建表格「${targetRel}」${targetNode != null ? `并绑定为节点「${targetNode.title}（${targetNode.id}）」产物` : ''}（${overview.inlineSummary}；写入 ${pre.changedCells} 处单元格，重算 ${pre.recalculatedFormulas} 个公式）${confirmBlockSuffix(xlsxGuard)}`
            : createMode === 'overwrite'
              ? `将重建覆盖表格「${targetRel}」${targetNode != null ? `（节点「${targetNode.title}（${targetNode.id}）」）` : ''}（${overview.inlineSummary}；写入 ${pre.changedCells} 处单元格，重算 ${pre.recalculatedFormulas} 个公式）${confirmBlockSuffix(xlsxGuard)}`
              : `将原位修改表格「${targetRel}」（${overview.inlineSummary}；变更 ${pre.changedCells} 处单元格，重算 ${pre.recalculatedFormulas} 个公式）${confirmBlockSuffix(xlsxGuard)}`

          const confirmSummary = createMode === 'create'
            ? (targetNode != null
              ? `新建 Excel「${fileName}」并绑定至「${targetNode.title}」（${sheetCount} 张表）`
              : `新建 Excel「${fileName}」（${sheetCount} 张表）`).slice(0, 80)
            : createMode === 'overwrite'
              ? (targetNode != null
                ? `重建覆盖 Excel「${fileName}」（${targetNode.title}，${sheetCount} 张表）`
                : `重建覆盖 Excel「${fileName}」（${sheetCount} 张表）`).slice(0, 80)
              : `原位修改 Excel「${fileName}」（改 ${pre.sheetChanges.changed.length}/${sheetCount} 表，${pre.changedCells} 处）`.slice(0, 80)

          const confirmDetails: string[] = [
            `项目：${projectName}`,
            `目标路径：${targetRel}`,
            ...(targetNode != null
              ? [`关联节点：${targetNode.title}（${targetNode.id}）${isCreateOrOverwrite ? '（落盘后将自动绑定为节点产物并更新状态）' : ''}`]
              : []),
            overview.changedLine,
            overview.unchangedLine,
            `变更与公式：${isCreateOrOverwrite ? '写入' : '变更'} ${pre.changedCells} 处单元格，重算 ${pre.recalculatedFormulas} 个公式`,
          ]

          const confirmUiAction: ChatUiAction = {
            kind: 'confirm_action',
            label: createMode === 'create' ? '确认新建 Excel' : (createMode === 'overwrite' ? '确认重建 Excel' : '确认修改 Excel'),
            confirmToken: xlsxGuard.confirmToken,
            confirmSummary,
            confirmDetails,
            confirmPreview: previewText.slice(0, 160),
            confirmStatus: 'pending',
          }

          return {
            ok: true,
            needsConfirmation: true,
            confirmToken: xlsxGuard.confirmToken,
            project: projectDir,
            ...(targetNode != null ? { unitId: targetNode.id, title: targetNode.title } : {}),
            fileRel: targetRel,
            dryRun: false,
            created: createMode === 'create',
            modifiedSheets: pre.modifiedSheets,
            changedCells: pre.changedCells,
            recalculatedFormulas: pre.recalculatedFormulas,
            sheetChanges: pre.sheetChanges,
            diffs: pre.diffs,
            warnings: pre.warnings,
            preview: previewText,
            uiAction: confirmUiAction,
          }
        } catch (e) {
          const msg = e instanceof XlsxEditError || e instanceof Error ? e.message : String(e)
          return { ok: false, error: msg }
        }
      }

      try {
        const execResult = await withLock(projectDir, () => {
          if (!isStrictlyWithinDir(allowedRoot, targetAbs) || !isStrictlyWithinDir(projectDir, targetAbs)) {
            throw new XlsxEditError(`目标 .xlsx 路径越界，已拒绝落盘：${targetRel}`, 'PATH_OUT_OF_BOUNDS')
          }
          const expectedXlsxBaseSha1 = confirmBaseSha1Of(exec, xlsxGuard.guardContext)
          if (expectedXlsxBaseSha1 !== '') {
            const liveSha1 = sha1OfDiskFile(targetAbs)
            if (liveSha1 !== expectedXlsxBaseSha1) {
              throw new XlsxEditError(XLSX_TOCTOU_CONFLICT_ERROR, 'XLSX_CONFLICT')
            }
          }
          const curBoard = load(projectDir).board
          const liveNode = targetNode != null
            ? (curBoard.nodes.find((n) => n.id === targetNode!.id) ?? null)
            : null
          if (liveNode?.status === 'doing') {
            throw new XlsxEditError(
              `节点「${liveNode.title}（${liveNode.id}）」正在生成中，拒绝并发写入表格，请待生成结束后再操作`,
              'UNIT_BUSY',
            )
          }
          let prevVer = 0
          if (liveNode != null) {
            const prevOutRel = String(liveNode.output ?? '').trim().replace(/\\/g, '/')
            const prevOutAbs = prevOutRel !== '' ? outputAbs(projectDir, prevOutRel) : ''
            const hadPrevFile = prevOutAbs !== '' && existsSync(prevOutAbs)
            if (hadPrevFile) {
              const first = ensureFirstVersion(projectDir, liveNode)
              const curList = listVersions(projectDir, liveNode.id)
              prevVer = curList.versions.length > 0 ? curList.versions[curList.versions.length - 1].n : (first?.n ?? 0)
            } else {
              const curList = listVersions(projectDir, liveNode.id)
              prevVer = curList.versions.length > 0 ? curList.versions[curList.versions.length - 1].n : 0
            }
          }

          let edited: XlsxEditResult
          if (isCreateOrOverwrite) {
            edited = buildCreatedXlsxBuffer({ sheets: sheetsArg, operations: hasOps ? ops : undefined })
            mkdirSync(dirname(targetAbs), { recursive: true })
            writeFileAtomic(targetAbs, edited.buffer)
          } else {
            edited = editXlsxFile(targetAbs, ops, { dryRun: false })
          }

          let nextVer = prevVer
          if (liveNode != null) {
            const at = new Date().toISOString()
            let boardDirty = false
            const prevRel = String(liveNode.output ?? '').trim().replace(/\\/g, '/')
            if (prevRel !== targetRel) {
              liveNode.output = targetRel
              boardDirty = true
            }
            if (
              createMode === 'create'
              || liveNode.status === 'planned'
              || liveNode.status === 'blocked'
            ) {
              liveNode.status = 'done'
              liveNode.confirmed = false
              liveNode.waitsHuman = false
              delete liveNode.phase
              const ev = Array.isArray(liveNode.evidence) ? liveNode.evidence : []
              liveNode.evidence = [
                ...ev.filter((x) => !(typeof x === 'object' && x !== null && (x as { check?: unknown }).check === 'xlsx-create')),
                { check: 'xlsx-create', path: targetRel, ok: true, at },
              ]
              boardDirty = true
            } else if (liveNode.confirmed === true) {
              liveNode.confirmed = false
              boardDirty = true
            }

            const arch = archiveVersion(projectDir, liveNode, 'ai', liveNode.attempts ?? 0, { force: true, note })
            if (arch != null && arch.ok) {
              nextVer = arch.n
              boardDirty = true
              if (!arch.unchanged) {
                appendEvent(projectDir, {
                  kind: 'unit_version',
                  id: liveNode.id,
                  n: arch.n,
                  outcome: 'ai',
                  via: 'host-tool',
                })
              }
            }
            if (boardDirty) {
              liveNode.updatedAt = at
              save(projectDir, curBoard, { actor: 'solution:edit-xlsx' })
            }
          }

          try {
            ensureXlsxSidecar(projectDir, targetAbs)
          } catch { /* 侧车刷新失败不阻断主流程 */ }
          return { edited, prevVer, nextVer, liveNode }
        })

        const { edited, prevVer, nextVer, liveNode } = execResult
        invalidateStateSnapshot(projectDir)
        if (liveNode != null) {
          emitImEvent(projectDir, {
            type: 'thread_updated',
            threadId: 'unit:' + liveNode.id,
            unitId: liveNode.id,
            boardChanged: true,
          })
        } else {
          emitImEvent(projectDir, { type: 'thread_updated', boardChanged: true })
        }
        try { deps.cloudDaemon?.notifyLocalProjectWrite(projectDir) } catch { /* ignore */ }

        const doneOverview = formatSheetChangesOverview(edited.sheetChanges)
        const donePreview = createMode === 'create'
          ? `已新建表格「${targetRel}」${liveNode != null ? `并绑定为节点「${liveNode.title}（${liveNode.id}）」产物` : ''}（${doneOverview.inlineSummary}；写入 ${edited.changedCells} 处单元格，重算 ${edited.recalculatedFormulas} 个公式）`
          : createMode === 'overwrite'
            ? `已重建覆盖表格「${targetRel}」（${doneOverview.inlineSummary}；重算 ${edited.recalculatedFormulas} 个公式）`
            : `已原位修改表格「${targetRel}」（${doneOverview.inlineSummary}；变更 ${edited.changedCells} 处单元格，重算 ${edited.recalculatedFormulas} 个公式）`

        return {
          ok: true,
          project: projectDir,
          ...(liveNode != null ? { unitId: liveNode.id, title: liveNode.title } : {}),
          fileRel: targetRel,
          dryRun: false,
          created: createMode === 'create',
          preview: donePreview,
          modifiedSheets: edited.modifiedSheets,
          changedCells: edited.changedCells,
          recalculatedFormulas: edited.recalculatedFormulas,
          sheetChanges: edited.sheetChanges,
          ...(nextVer > 0 ? { version: nextVer, previousVersion: prevVer } : {}),
          diffs: edited.diffs,
          warnings: edited.warnings,
          uiAction: {
            kind: 'open_xlsx' as const,
            project: projectDir,
            fileRel: targetRel,
            label: `在线查看/编辑「${basename(targetRel)}」`,
          },
        }
      } catch (e) {
        const msg = e instanceof XlsxEditError || e instanceof Error ? e.message : String(e)
        return { ok: false, error: msg }
      }
    },
  })
}
