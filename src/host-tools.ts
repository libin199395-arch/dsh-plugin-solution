/**
 * 方案工作台 DSH 原生聊天工具集统一装配入口（adapter 层薄门面，具体领域实现已按职责拆入 `src/host-tools/*.ts`）。
 */
import { join } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { HostToolsDeps, HostToolsRegistryLike } from './host-tools/shared.js'
import { configureConfirmStoreFile, registerConfirmToolResolver, wrapConfirmableTool } from './host-tools/confirm-guard.js'
import { buildAddUnitNoteTool, buildCheckTableFormulasTool, buildListProjectsTool, buildProjectSnapshotTool, buildReadUnitTool } from './host-tools/project-read-tools.js'
import { buildLibraryActionTool, buildLibraryQueryTool } from './host-tools/library-tools.js'
import { buildCreateProjectTool, buildProjectActionTool } from './host-tools/project-action-tools.js'
import { buildImportProjectTool, buildReadAttachmentTool } from './host-tools/attachment-import-tools.js'
import { buildEditUnitTool, buildEditXlsxTool } from './host-tools/unit-edit-tools.js'
import { buildEditSvgTool, buildReadSkillTool } from './host-tools/skill-svg-tools.js'
import { buildPersonalNotesTool } from './host-tools/personal-notes-tools.js'
import { buildSearchUnitsTool } from './host-tools/project-search-tools.js'
import { buildEvalCalcTool } from './host-tools/calc-tools.js'
import { buildVersionsTool } from './host-tools/version-tools.js'
import { buildRevisionsTool } from './host-tools/revision-tools.js'
import { buildKnowledgeTool } from './host-tools/knowledge-tools.js'
import { buildOriginalsTool } from './host-tools/originals-tools.js'
export {
  agentCwdOf,
  allocateCharBudgets,
  allocDeliverableId,
  assertNotScopedSubagent,
  castImageAttachmentRef,
  type CheckedFormulaCell,
  collectActiveNotesByUnit,
  collectModuleTasks,
  computeBoardStats,
  ensureHostDeliverableModule,
  type FixedTemplateSummary,
  formatUnitCandidateLine,
  hasPathTraversalToken,
  headingNumOf,
  hostAssetRootOf,
  hostProjectBaseOf,
  type HostToolsDeps,
  type HostToolsRegistryLike,
  imageAttachmentRefSchema,
  type ImageMeta,
  imageMetaSchema,
  inspectFixedTemplateSummary,
  inspectMarkdownFormulaDetails,
  inspectRasterImageMeta,
  isStrictlyWithinDir,
  listRegisteredProjects,
  listScenarioCandidates,
  MAX_SVG_READ_BYTES,
  type NormalizedImageRef,
  type ParsedNoteEntry,
  parseQueryNumAndTitle,
  parseSvgReadableInfo,
  type ProjectCandidate,
  projectCandidateSchema,
  type ProjectProgressStats,
  RASTER_IMAGE_EXTS,
  readFileHeadBytes,
  readUnitOutputText,
  type ResolvedAttachment,
  resolveNodeOrModuleInBoard,
  resolveRegisteredProject,
  resolveScenarioByQuery,
  resolveUnitInBoard,
  resolveWhitelistedAttachment,
  safeDeliverableFilePart,
  scenarioCandidateSchema,
  scenarioDefaultInfo,
  scenarioLibraryPaths,
  SOLUTION_HOST_TOOL_NAMES,
  type SolutionHostToolName,
  textBlock,
  toUnitCandidate,
  uiActionSchema,
  type UnitCandidate,
  unitCandidateSchema,
  type UnitOutputReadResult,
} from './host-tools/shared.js'
export {
  BATCH_CREATE_NODES_MAX,
  buildConfirmTargetKey,
  cancelPendingConfirmAction,
  checkImRequiredConfirmGuard,
  checkLibraryConfirmGuard,
  clearPendingConfirmsForProject,
  clearPendingConfirmsForThread,
  configureConfirmStoreFile,
  confirmBlockSuffix,
  executePendingConfirmAction,
  getPendingConfirmStatus,
  hasPendingSvgConfirmForPath,
  listPendingApprovals,
  type PendingApprovalThreadItem,
  type PendingConfirmCommitResult,
  type PendingLibraryConfirm,
  registerConfirmToolResolver,
  resetConfirmStoreForTest,
  type ResolvedConfirmRecord,
  setPendingConfirmContext,
  summarizeConfirmPreview,
  wrapConfirmableTool,
} from './host-tools/confirm-guard.js'
export {
  buildAddUnitNoteTool,
  buildCheckTableFormulasTool,
  buildListProjectsTool,
  buildProjectSnapshotTool,
  buildReadUnitTool,
} from './host-tools/project-read-tools.js'
export { buildLibraryActionTool, buildLibraryQueryTool } from './host-tools/library-tools.js'
export { buildCreateProjectTool, buildProjectActionTool } from './host-tools/project-action-tools.js'
export {
  buildImportProjectConfirmPresentation,
  buildImportProjectTool,
  buildReadAttachmentTool,
  type ImportProjectConfirmPresentation,
  type ImportProjectConfirmPresentationInput,
} from './host-tools/attachment-import-tools.js'
export {
  buildCreatedXlsxBuffer,
  buildEditUnitTool,
  buildEditXlsxTool,
  type CreateXlsxSheetInput,
} from './host-tools/unit-edit-tools.js'
export { buildEditSvgTool, buildReadSkillTool, collectSvgLayoutWarnings } from './host-tools/skill-svg-tools.js'
export { buildPersonalNotesTool } from './host-tools/personal-notes-tools.js'
export {
  buildSearchUnitsTool,
  listProjectWorkspaceFiles,
  type ProjectUnitSearchHit,
  type ProjectUnitSearchOptions,
  type ProjectUnitSearchResult,
  type ProjectWorkspaceFileItem,
  type ProjectWorkspaceFilesResult,
  searchProjectUnitsContent,
} from './host-tools/project-search-tools.js'
export {
  handleProjectCoverAction,
  isProjectCoverAction,
  isProjectCoverReadOnlyAction,
  type ProjectCoverActionArgs,
  type ProjectCoverActionContext,
  type ProjectCoverActionName,
  type ProjectCoverEditItem,
  type ProjectCoverReadView,
  validateProjectCoverMarkdownSafe,
} from './host-tools/project-cover-actions.js'
export {
  handleLibraryFormatAction,
  handleProjectFormatAction,
  isLibraryFormatAction,
  isProjectFormatAction,
  isProjectFormatReadOnlyAction,
  type LibraryFormatActionArgs,
  type LibraryFormatActionName,
  type ProjectFormatActionArgs,
  type ProjectFormatActionContext,
  type ProjectFormatActionName,
  type ProjectFormatAvailableItem,
  type ProjectFormatReadView,
  queryLibraryFormats,
  renderFormatDetailMarkdown,
  renderProjectFormatMarkdown,
  resolveFormatRecord,
  type SerializedFormatDetail,
  serializeFormatDetail,
} from './host-tools/format-tools.js'


export {
  buildEvalCalcTool,
  CALC_MAX_EXPR_CHARS,
  CALC_MAX_EXPRESSIONS,
  CALC_MAX_ITERATIONS,
  CALC_MAX_PERIODS,
  evalCalcExpressions,
  evalCalcGoalSeek,
  evalCalcSeries,
  type CalcEvalResult,
  type CalcExpressionOutputItem,
  type CalcExpressionSpec,
  type CalcExpressionsResult,
  type CalcGoalSeekResult,
  type CalcGoalSeekSpec,
  type CalcSeriesResult,
  type CalcSeriesRowOutput,
  type CalcSeriesRowSpec,
  type CalcSummaryOutputItem,
} from './host-tools/calc-tools.js'
export {
  handleProjectOpsAction,
  isProjectOpsAction,
  isProjectOpsReadOnlyAction,
  renderProjectOpsExtraLines,
  type BatchReplaceDetailItem,
  type OutputFileSummaryItem,
  type ProjectOpsActionArgs,
  type ProjectOpsActionContext,
  type ProjectOpsActionName,
} from './host-tools/project-ops-actions.js'


export { buildVersionsTool } from './host-tools/version-tools.js'
export { buildRevisionsTool } from './host-tools/revision-tools.js'
export { buildKnowledgeTool } from './host-tools/knowledge-tools.js'
export { buildOriginalsTool } from './host-tools/originals-tools.js'

/** 构造方案工作台全部 22 个 DSH 原生工具定义 */
export function createSolutionHostTools(deps: HostToolsDeps): ToolDefinition[] {
  return [
    buildListProjectsTool(deps),
    buildProjectSnapshotTool(deps),
    buildReadUnitTool(deps),
    wrapConfirmableTool(buildAddUnitNoteTool(deps)),
    buildCheckTableFormulasTool(deps),
    buildLibraryQueryTool(deps),
    wrapConfirmableTool(buildCreateProjectTool(deps)),
    wrapConfirmableTool(buildProjectActionTool(deps)),
    wrapConfirmableTool(buildLibraryActionTool(deps)),
    buildReadAttachmentTool(deps),
    wrapConfirmableTool(buildImportProjectTool(deps)),
    wrapConfirmableTool(buildEditUnitTool(deps)),
    wrapConfirmableTool(buildEditXlsxTool(deps)),
    wrapConfirmableTool(buildEditSvgTool(deps)),
    buildReadSkillTool(deps),
    wrapConfirmableTool(buildPersonalNotesTool(deps)),
    buildSearchUnitsTool(deps),
    buildEvalCalcTool(),
    wrapConfirmableTool(buildVersionsTool(deps)),
    wrapConfirmableTool(buildRevisionsTool(deps)),
    wrapConfirmableTool(buildKnowledgeTool(deps)),
    wrapConfirmableTool(buildOriginalsTool(deps)),
  ]
}

function registerLazySolutionConfirmResolver(
  deps: HostToolsDeps,
  prebuiltDefs?: readonly ToolDefinition[],
): void {
  let cachedMap: Map<string, ToolDefinition> | null = prebuiltDefs != null
    ? new Map(prebuiltDefs.map((d) => [d.name, d]))
    : null
  registerConfirmToolResolver((toolName: string) => {
    const clean = String(toolName ?? '').trim()
    if (clean === '') return undefined
    if (cachedMap == null) {
      cachedMap = new Map(createSolutionHostTools(deps).map((d) => [d.name, d]))
    }
    return cachedMap.get(clean)
  })
}

/**
 * 初始化待确认审批持久化路径与工具重放解析器：
 * 即便全局层未注册全部 `solution_*` 工具（默认仅在 IM 助手局部注册），插件启动/热重载后也保持审批落盘与动态重水化就绪。
 */
export function initConfirmStore(deps: HostToolsDeps): void {
  registerLazySolutionConfirmResolver(deps)
  const dataRoot = String(deps.dataRoot ?? '').trim()
  const stateDir = String(deps.stateDir ?? '').trim()
  const confirmStorePath = dataRoot !== ''
    ? join(dataRoot, 'shared', 'im-resolved-confirms.json')
    : (stateDir !== '' ? join(stateDir, 'im-resolved-confirms.json') : '')
  if (confirmStorePath !== '') {
    const isSharedAsset = dataRoot !== ''
    configureConfirmStoreFile(confirmStorePath, {
      onWritten: isSharedAsset
        ? () => { try { deps.cloudDaemon?.notifyLocalAssetsWrite?.() } catch { /* ignore */ } }
        : undefined,
    })
  }
}

/**
 * 向宿主 `tools` 服务注册全部 22 个原生工具，并返回幂等卸载函数。
 *  - 若目标 `tools` 中已存在同名工具（`tools.get?.(def.name) != null`）自动跳过，防全局开关热切换期间重复注册抛错；
 *  - 旧宿主未提供 `tools.register` 时静默降级，不阻塞插件加载。
 */
export function registerSolutionHostTools(
  tools: HostToolsRegistryLike | null | undefined,
  deps: HostToolsDeps,
): () => void {
  initConfirmStore(deps)

  if (tools == null || typeof tools.register !== 'function') {
    deps.log?.('tools 服务未暴露 register()：跳过方案工作台原生聊天工具注册（静默降级）')
    return () => {}
  }

  const defs = createSolutionHostTools(deps)
  registerLazySolutionConfirmResolver(deps, defs)
  const disposers: Array<() => void> = []
  let skippedExisting = 0
  for (const def of defs) {
    try {
      if (typeof tools.get === 'function' && tools.get(def.name) != null) {
        skippedExisting += 1
        continue
      }
    } catch { /* 查询异常时继续尝试注册 */ }
    try {
      const off = tools.register(def)
      if (typeof off === 'function') disposers.push(off)
    } catch (e) {
      deps.log?.('方案工作台原生聊天工具注册失败', {
        tool: def.name,
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }
  deps.log?.('solution host chat tools registered', {
    count: disposers.length,
    ...(skippedExisting > 0 ? { skippedExisting } : {}),
    tools: defs.map((d) => d.name),
  })

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      try { disposers[i]() } catch { /* 卸载幂等 */ }
    }
  }
}
