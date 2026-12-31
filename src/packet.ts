/**
 * 派工包组装：把「板子 + 单元 + 场景包」变成子代理读到的一段指令。
 *
 * 这里是唯一把「场景声明」翻译成「指令文本」的地方：
 *  - 模板正文来自场景的 prompt.md（核心不内置任何领域文案）；
 *  - 产物路径按相对对话目录解析（REQ §3.2 基准表）；
 *  - 事实来源文件不存在就不写进指令（别让子代理去读一个不存在的文件）；
 *  - 模板里有未知占位符 → 抛 RenderError（不静默降级，免得子代理拿半截指令干活）。
 *
 * 2026-11-23：**派工包里不再出现节卡**（路径、名字、内容都不给）。写手的指令只有
 * 「节点库 md 渲染出的六类提示词 + 自查清单」这一套，缺了就在派工前拦下（driver 报缺提示词）。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { outputAbs } from './artifact.js'
import { isImagePath } from './editmedia.js'
import { resolveExternalDeps } from './externaldeps.js'
import { ensureXlsxSidecar, isParseableXlsxPath } from './xlsxparse.js'
import type { UnitBriefView } from './api.js'
import { renderRefs, stripCheckbox } from './brief.js'
import { buildPacket, type RenderContext, type RenderNote, type RenderUnit, type RenderUpstream } from './render.js'
import { resolveFrom } from './scenepath.js'
import type { Scenario } from './scenario.js'
import type { Board, Unit } from './schema.js'
import { knowledgeAssetsDirOfMaterialPath } from './knowledge.js'
import { existingMaterials, resolveMaterials } from './materials.js'
import { formOutputRel } from './form.js'
import { isRegenReasons } from './gatelogic.js'
import { resolvePrivateSkillMd, scopeOf, workDirOf } from './scope.js'
import { actionRoleOf, defaultActionSentence } from './actionsentence.js'

export interface PacketInput {
  /** 对话目录（板子所在目录）绝对路径 */
  dialog: string
  board: Board
  unit: Unit
  scenario: Scenario | null
  /** 已读入的 prompt.md 正文 */
  promptTemplate: string
  /**
   * 该节点的全部交代（事件流 `unit_note`，按时间从早到晚）。
   * 事件读取放在调用方（driver）做 —— render.ts / buildPacket 保持纯函数。
   * 不传 = 只有 `unit.note`（最后一条），历史板/旧调用兼容。
   */
  notes?: readonly RenderNote[]
  /**
   * 人填的「本节内容要求」原文（`_源/内容源/指令/<id>.md`，由调用方读好传进来）。
   * 不传 / 空串 = 不注入任何段落（packet 与旧版逐字节一致）。
   * 传了 `brief` 时本字段不再使用：项目覆盖已经并进总 MD 的「二、提示词」，再追加就是同一段话两遍。
   */
  instruction?: string
  /**
   * 「本节总 MD」（`briefkit.briefOf` 的结果，与 `GET /unit/brief` 同一份字节）。
   *
   * 不传 = v0.22.3 行为：不填任何新占位符、`instruction` 照旧、`cardPath` 照旧 → **逐字节相同**
   * （`test/packet-notes.mjs` / `test/brief-packet.mjs` 锁死）。
   */
  brief?: UnitBriefView | null
  /** 私有数据根（可选；优先识别 `<dataRoot>/skills/<name>/SKILL.md`） */
  dataRoot?: string
  /** 已通过 system-prompt/assemble 前置到系统上下文的公共底座上游节点 ID 集合 */
  sharedPrefixNodeIds?: ReadonlySet<string>
}

/**
 * 产物路径解析已挪到 core（`artifact.outputAbs`，v0.29.0）：
 * project 层的版本/合稿也要用它，而 project 不能值依赖 schedule。
 * 这里保留同名 re-export，历史调用点（`import { outputAbs } from './packet.js'`）零改动。
 */
export { outputAbs }

/** 卡目录绝对路径（场景没声明 cardDir 就是空串） */
export function cardDirAbs(scenario: Scenario): string {
  const rel = (scenario.units.cardDir ?? '').trim()
  if (rel === '') return ''
  return resolveFrom(scenario.dir, rel)
}

/** 图节点卡目录绝对路径（场景没声明 figureCardDir 就是空串 → 图节点回落 cardDir） */
export function figureCardDirAbs(scenario: Scenario): string {
  const rel = (scenario.units.figureCardDir ?? '').trim()
  if (rel === '') return ''
  return resolveFrom(scenario.dir, rel)
}

/**
 * 某个单元该用哪个卡目录：`figure === true` 且场景声明了 figureCardDir → 图卡目录，否则正文卡目录。
 *
 * 只按单元的 figure 标记选目录，**不按文件是否存在再猜一次**：
 * 两张目录里的卡名若撞车，按存在性挑会随机命中，宁可指向"不存在"让人一眼看出配置错。
 */
export function cardDirForUnit(scenario: Scenario, unit: { figure?: boolean } | null | undefined): string {
  if (unit?.figure === true) {
    const figureDir = figureCardDirAbs(scenario)
    if (figureDir !== '') return figureDir
  }
  return cardDirAbs(scenario)
}

/** 卡文件绝对路径（没有卡名或没有卡目录就是空串；传 unit 时图节点走图卡目录） */
export function cardPathAbs(scenario: Scenario, card: string | undefined, unit?: { figure?: boolean } | null): string {
  const dir = cardDirForUnit(scenario, unit)
  const name = (card ?? '').trim()
  if (dir === '' || name === '') return ''
  return join(dir, name + '.md')
}

function depTitles(board: Board, deps: string[] | undefined): string[] {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  return (deps ?? [])
    .map((d) => byId.get(d)?.title ?? d)
    .filter((x) => x !== '')
}

/** 事件流里一条 `unit_note` 的最小形状（只要认得出的字段，坏事件跳过）。 */
interface UnitNoteEventLike {
  kind?: unknown
  id?: unknown
  text?: unknown
  ts?: unknown
  /** 只在删除墓碑（`unit_note_deleted`）上用：指向被删那条的 `ts` */
  at?: unknown
}

/**
 * 从事件流挑出某节点的**全部**交代（按时间从早到晚）。纯函数：事件由调用方读好再传进来。
 *
 * 两条口径：
 *  - 只有文字没有附件、文字为空的记录不算交代（纯附件记录没有要注入的正文）；
 *  - 连续两条文字完全相同只留一条：`POST /unit/note` 在「只发附件不写字」时会把旧 note
 *    原样再写进一条事件（routes.ts），不合并的话同一段话会在 prompt 里出现两遍。
 */
export function notesOfEvents(events: readonly UnitNoteEventLike[], unitId: string): RenderNote[] {
  /**
   * 2026-11-24（老板：历史记录里要能删）：删除是"墓碑"事件（`unit_note_deleted { id, at }`），
   * 这里按 `at` 把对应交代剔掉 —— 否则面板里删了，派工包里却还带着它。
   */
  const killed = new Set<string>()
  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    if (raw.kind !== 'unit_note_deleted' || raw.id !== unitId) continue
    killed.add(String(raw.at ?? ''))
  }
  const rows: Array<{ note: RenderNote; i: number }> = []
  for (const raw of events) {
    if (raw == null || typeof raw !== 'object') continue
    if (raw.kind !== 'unit_note' || raw.id !== unitId) continue
    if (killed.has(String(raw.ts ?? ''))) continue
    const text = typeof raw.text === 'string' ? raw.text.trim() : ''
    if (text === '') continue
    const ts = typeof raw.ts === 'string' && raw.ts !== '' ? raw.ts : undefined
    rows.push({ note: { text, ts }, i: rows.length })
  }
  // 事件是按写入顺序追加的，ts 已经单调；这里再按 ts 排一次，坏顺序也不会让交代颠倒。
  rows.sort((a, b) => {
    if (a.note.ts != null && b.note.ts != null && a.note.ts !== b.note.ts) return a.note.ts < b.note.ts ? -1 : 1
    return a.i - b.i
  })
  const out: RenderNote[] = []
  for (const row of rows) {
    const prev = out[out.length - 1]
    if (prev != null && prev.text === row.note.text) continue
    out.push(row.note)
  }
  return out
}

/** 依赖节点的产物类型（决定路径怎么解析；与卡/表单/图节点口径一致） */
export type DepKind = '正文' | '表单' | '图'

/**
 * 上游依赖 → 「标题 + 绝对路径 + 类型」（只给路径，不给摘要；老板拍板）。
 *
 * 路径按**节点类型**解析，不只看 `output`：
 *  - 表单节点（有 form）→ `formOutputRel(dep)`（与 `scope.ts` 唯一同源：优先自身 `output`，空时 `q20` 回退 `_源/项目信息清单.md`，其它独立表单回退 `_源/表单_<id>.md`）；
 *  - 图节点（`figure === true`）→ 自己的 `output`（类型 `'图'`）；
 *  - 其它任务节点 → 自己的 `output`（类型 `'正文'`）。
 * 模块节点跳过（没有产物）；同一产物只列一行（去重）；标题/路径不截断。
 */
export function upstreamsOf(
  dialog: string,
  board: Board,
  unit: Unit,
  sharedPrefixNodeIds?: ReadonlySet<string>,
  dataRoot?: string,
): RenderUpstream[] {
  const byId = new Map(board.nodes.map((n) => [n.id, n]))
  const seen = new Set<string>()
  const out: RenderUpstream[] = []
  for (const id of unit.deps ?? []) {
    const dep = byId.get(id)
    if (dep == null || dep.type !== 'task') continue
    let path = ''
    let kind: DepKind = '正文'
    if (dep.form != null) {
      path = outputAbs(dialog, formOutputRel(dep))
      kind = '表单'
    } else {
      path = outputAbs(dialog, dep.output)
      kind = dep.figure === true ? '图' : '正文'
    }
    // 同一产物只留一行；没有产物路径的按节点 id 去重（别把多个「无路径」合成一条）
    const key = path !== '' ? path : '#' + dep.id
    if (seen.has(key)) continue
    seen.add(key)
    const exists = path !== '' && existsSync(path)
    const preloaded = exists && sharedPrefixNodeIds?.has(dep.id) === true
    out.push({
      title: (dep.title ?? '').trim() !== '' ? dep.title : dep.id,
      path,
      kind,
      exists,
      ...(preloaded ? { preloaded: true } : {}),
    })
  }
  if (Array.isArray(unit.externalDeps) && unit.externalDeps.length > 0) {
    const extResolved = resolveExternalDeps(dialog, unit.externalDeps, {
      currentProject: dialog,
      dataRoot,
    })
    for (const ext of extResolved) {
      const existingFiles = ext.files.filter((f) => f.exists && f.abs !== '')
      for (const f of existingFiles) {
        if (seen.has(f.abs)) continue
        seen.add(f.abs)
        const isMain = ext.main != null && ext.main.abs === f.abs
        const kindLabel = isMain ? f.kind : (f.kind === '图' ? '图件' : '附件')
        out.push({
          title: `跨项目参考（只读｜项目《${ext.resolvedProjectName}》· ${ext.unitTitle}）`,
          path: f.abs,
          kind: kindLabel,
          exists: true,
        })
      }
      if (ext.warning !== '') {
        out.push({
          title: `跨项目参考（项目《${ext.resolvedProjectName}》· ${ext.unitTitle}）：【提示：${ext.warning}；允许继续生成，缺失数据请标注【待确认】，严禁编造】`,
          path: '',
          kind: '',
          exists: false,
        })
      }
    }
  }
  return out
}

/**
 * 该节点该注入的交代：事件历史优先；没有历史（旧板子还没写过事件）时退回 `unit.note`。
 * 两种都是「按时间升序」的同一形状，渲染层不用分情况。
 */
function historyOfNotes(unit: Unit, notes: readonly RenderNote[] | undefined): RenderNote[] {
  const list = (notes ?? [])
    .map((n) => ({ text: String(n?.text ?? '').trim(), ts: n?.ts }))
    .filter((n) => n.text !== '')
  if (list.length > 0) return list
  const note = (unit.note ?? '').trim()
  return note === '' ? [] : [{ text: note }]
}

/** 节点产出物默认文件夹：项目目录/<节点名称>（去掉 Windows 非法字符） */
function defaultOutDir(dialog: string, title: string): string {
  const name = String(title || '未命名节点').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim() || '未命名节点'
  return join(dialog, name)
}

/**
 * 把「五类提示词」改写成编号段（第一项 表达逻辑 … 第五项 其他要求）。
 * 输入是 brief.prompt（库模板或项目覆盖）。
 *
 * 2026-11-25：`产出内容` 已从节点/面板删除，不再映射；编号按**实际出现的段落**重排，
 * 避免没有产出内容时第一段变成「第二项」。只认 `## 【类名】` 段名（不再兼容老段名）。
 */
function compactPromptSections(prompt: string): string {
  const raw = String(prompt ?? '')
  const nums = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
  // 2026-11-26：已含「第X项：」的老项目覆盖文件可能存过跳号（如第三项→第六项），
  // 按实际出现顺序重新顺次编号为第一项、第二项、第三项…，避免派工时跳号。
  if (/^[ \t]*第[一二三四五六七八九十]+项[ \t]*[:：]/m.test(raw)) {
    let idx = 0
    const renumbered = raw
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => {
        if (!/^[ \t]*第[一二三四五六七八九十]+项[ \t]*[:：]/.test(line)) return line
        const label = '第' + nums[Math.min(idx, nums.length - 1)] + '项：'
        idx += 1
        return line.replace(/^[ \t]*第[一二三四五六七八九十]+项[ \t]*[:：][ \t]*/, label)
      })
      .join('\n')
      .trim()
    return renumbered === '' ? '（无）' : renumbered
  }
  const titles: Record<string, string> = {
    '表达逻辑': '表达逻辑（有范例可供参考，只要学习范例的表达逻辑即可，忽略范例的事实内容）',
    '格式要求': '格式要求（严格按照下述格式产出内容）',
    '内容长短': '内容长短（字数/段落数要求）',
    '下游关键信息整理': '下游关键信息整理（严格按照下述要求整理出下游所需的信息）',
    '其他要求': '其他要求（与该节点相关的其他要求）',
  }
  const normTitle = (s: string): string => s.replace(/[【】\[\]「」]/g, '').replace(/[\s\u3000]+/g, '').trim()
  const out: string[] = []
  let idx = 0
  for (const line of raw.split('\n')) {
    const m = /^##\s*(.+?)\s*$/.exec(line)
    const key = m == null ? '' : normTitle(m[1])
    if (key !== '' && titles[key] != null) {
      out.push('第' + nums[Math.min(idx, nums.length - 1)] + '项：' + titles[key])
      idx += 1
      continue
    }
    out.push(line)
  }
  const text = out.join('\n').trim()
  return text === '' ? '（无）' : text
}

/**
 * 段 2【产物】清单（2026-11-24）：一个产物三行 —— 产物N / 提交路径（目录）/ 文件名称。
 * 主产物在前，图产物在后（copy 动作只复制一份定稿，不列图产物）。
 */
function productsBlockOf(unit: Unit, dialog: string): string {
  const action = unit.action ?? 'build'
  const paths: string[] = []
  const seen = new Set<string>()
  const push = (abs: string): void => {
    const key = abs.toLowerCase()
    if (abs === '' || seen.has(key)) return
    seen.add(key)
    paths.push(abs)
  }
  const out = String(unit.output ?? '').trim()
  if (out !== '') push(outputAbs(dialog, out))
  const extras = action === 'copy' ? [] : (unit.products ?? []).map((f) => String(f ?? '').trim()).filter((f) => f !== '')
  for (const rel of extras) push(outputAbs(dialog, rel))
  const figures = action === 'copy'
    ? []
    : (unit.figures ?? []).map((f) => String(f ?? '').trim()).filter((f) => f !== '')
  for (const rel of figures) push(outputAbs(dialog, rel))
  if (paths.length === 0) return '（未配置产物路径）'
  const rows = paths.map((abs, i) => {
    const dir = dirname(abs)
    const dirWithSep = dir.endsWith(sep) ? dir : dir + sep
    return ['产物' + String(i + 1) + '：', '提交路径：' + dirWithSep, '文件名称：' + basename(abs)].join('\n')
  })
  if (figures.length > 0) rows.push('图产物与正文一起交付，不要放 .work/。')
  const hasSvgProduct = (action === 'copy' ? [] : [out, ...extras, ...figures])
    .some((rel) => /\.svg$/i.test(rel))
  if (hasSvgProduct) {
    rows.push('若参考素材或知识库中已有同主题现成配图（png/jpg/emf/wmf 等），可直接复用原图（复制到同目录同名对应扩展名，如 _源/图/<原名>.png 或 .emf，或在正文直接引用素材原图），无需强行重绘 .svg。')
  }
  return rows.join('\n')
}

/**
 * 段 2.5【过程文件】（2026-11-25，老板：从第一段挪到产物后面）：
 * 只给一条实际存储路径 —— 本节产物同目录的 `.work/<unitId>/`（与 `scope.ts` 的放行范围一致）。
 */
function workDirTextOf(unit: Unit, dialog: string): string {
  const dir = workDirOf(dialog, unit.output, unit.id)
  if (dir === '') return '（未配置产物路径）'
  return dir.endsWith(sep) ? dir : dir + sep
}

/**
 * 段 3.5【可用技能】（2026-11-25）：独立成段，放在【具体要求】之前。
 * 内容只写用户在本节点选的技能名；没选 / copy 动作各给一句明确说明。
 * 若私有 `<dataRoot>/skills/<name>/SKILL.md` 存在，附带其绝对路径以支持云端私有 dataRoot 自包含运行。
 */
function skillsBlockOf(unit: Unit, dataRoot?: string): string {
  const action = unit.action ?? 'build'
  if (action === 'copy') return '（copy 动作只复制定稿，不读技能目录）'
  const skills = (unit.skills ?? []).map((x) => String(x ?? '').trim()).filter((x) => x !== '')
  if (skills.length === 0) return '（未选择技能：不读技能目录）'
  const privateItems: Array<{ name: string; md: string }> = []
  const globalNames: string[] = []
  for (const s of skills) {
    const privMd = resolvePrivateSkillMd(s, dataRoot)
    if (privMd !== '') privateItems.push({ name: s, md: privMd })
    else globalNames.push(s)
  }
  const parts: string[] = []
  if (privateItems.length > 0) {
    parts.push(
      '必须先使用 read 工具直接读取以下工作台私有技能的 SKILL.md 规则文件，并严格按该私有技能目录内的脚本/引擎产出（不要调用全局 skill 工具，禁止跳过技能自行手写替代）：\n'
      + privateItems.map((it) => `- ${it.name} → ${it.md}`).join('\n'),
    )
  }
  if (globalNames.length > 0) {
    parts.push(
      '必须先调用 ' + globalNames.join('、') + ' 技能（通过 skill 工具加载其规则，并严格按技能里的脚本/引擎产出，禁止跳过技能自行手写替代）。',
    )
  }
  parts.push('验收产物与图表时，请将多项检查合并在单条脚本或单次命令中完成，避免连续拆分多条零散查询命令浪费步数。')
  return parts.join('\n')
}

/**
 * 只有人工打回（`by === 'human'` 且理由不属于重新生成档）才视为打回重做（读上一版、输出【打回原因】）；
 * 系统失败（`solution:driver` / `solution:precheck` / `solution:scripted`）或 regen 一律按「抛开历史重新做一份」处理。
 */
function isHumanReject(lastReject: Unit['lastReject']): boolean {
  return lastReject != null && lastReject.by === 'human' && !isRegenReasons(lastReject.reasons)
}

/**
 * 段 1：第一段（身份 + 交付纪律 + 动作）；打回/重生成句仍跟在后面。
 * 2026-11-24（老板：去掉任务，统一格式）：第一段不再自动拼「任务：标题」；
 * `actionText` 非空 = 整段替换默认句（面板「动作」框里编辑的就是它）。
 */
function headerOf(unit: Unit): string {
  const role = actionRoleOf(unit.role, unit.figure)
  const action = unit.action ?? 'build'
  // 2026-11-24（老板：动作就是第一段那句话，改成可编辑）：非空覆盖默认第一段
  const actionText = typeof unit.actionText === 'string' ? unit.actionText.trim() : ''
  const parts: string[] = [
    actionText !== '' ? actionText : defaultActionSentence(role, action),
  ]
  // 2026-11-25：技能不再拼在第一段，独立成【可用技能】段（skillsBlockOf）
  if (unit.lastReject != null) {
    parts.push(isHumanReject(unit.lastReject)
      ? '先读上一版，只改被点到的段落。'
      : '产物路径上已有旧文件：不要读、不要比对，直接覆盖。')
  }
  return parts.join('')
}

/** 扫描知识库材料附带的 assets/ 图片文件名（忽略点文件与 .emf-preview 等隐藏项） */
function listKnowledgeAssetImages(assetsDir: string): string[] {
  try {
    return readdirSync(assetsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.') && isImagePath(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
  } catch {
    return []
  }
}

/** 段 3：材料清单（素材 → 上一版 → 上游），只给路径；已前置公共底座的上游标注无需再调 read */
function materialsBlockOf(
  unit: Unit,
  board: Board,
  project: string,
  redo: boolean,
  mats: readonly { abs: string }[],
  sharedPrefixNodeIds?: ReadonlySet<string>,
  dataRoot?: string,
): string {
  const spec = scopeOf({
    project,
    unit,
    nodes: board.nodes,
    materials: mats.map((m) => m.abs),
    redo,
    dataRoot,
  })
  const lines: string[] = []
  let i = 0
  const row = (label: string, e: { abs: string; exists: boolean }, allowXlsxSidecar = false, preloaded = false): void => {
    const suffix = !e.exists
      ? '（不存在）'
      : (preloaded ? '（已在系统前置公共底座中提供，可直接引用、无需再调 read）' : '')
    lines.push(String(++i) + '. ' + label + '：' + e.abs + suffix)
    if (allowXlsxSidecar && e.exists && isParseableXlsxPath(e.abs)) {
      const sidecar = ensureXlsxSidecar(project, e.abs)
      if (sidecar != null) {
        lines.push('   └─ 表格预解析文本：' + sidecar + '（仅当当前环境无法直接解析 .xlsx 或无本地脚本时，可直接读取此文本；若所挂技能自带脚本则仍以原 .xlsx 为准）')
      }
    }
  }
  for (const m of spec.must.materials) {
    const preloaded = m.exists && m.nodeId != null && sharedPrefixNodeIds?.has(m.nodeId) === true
    row(m.label || '素材', m, !preloaded, preloaded)
    if (m.exists) {
      const kbAssetsDir = knowledgeAssetsDirOfMaterialPath(m.abs)
      if (kbAssetsDir != null) {
        const imgs = listKnowledgeAssetImages(kbAssetsDir)
        if (imgs.length > 0) {
          const shown = imgs.slice(0, 12).map((f) => 'assets/' + f).join('、')
            + (imgs.length > 12 ? ` 等共 ${imgs.length} 张` : '')
          lines.push(`   └─ 附带配图（可直接复用原图，支持 png/jpg/emf/wmf/svg）：${shown}（正文插图须在 ![图名](assets/<文件名>) 下一行紧跟独占一行的 〖图〗纯图名〖/图〗——只写 ![图名](路径) 仅设置隐藏的图片说明 alt，正文中不会渲染图注；〖图〗内只写纯图名，勿写“图4-1”等静态编号；结算时系统自动入库到 _源/媒体/ 并保留原格式，无需强行重绘 .svg）`)
        }
      } else if (isImagePath(m.abs)) {
        lines.push(`   └─ 图片素材：可直接复用原图，无需重绘 .svg（正文插图须在 ![图名](${basename(m.abs)}) 下一行紧跟独占一行的 〖图〗纯图名〖/图〗——只写 ![图名](路径) 仅设置隐藏的图片说明 alt，正文中不会渲染图注；〖图〗内只写纯图名，勿写“图4-1”等静态编号；结算时系统自动入库到 _源/媒体/ 并保留原格式）`)
      }
    }
  }
  if (spec.must.prev != null) row('上一版', spec.must.prev, false)
  const localUpstreams = spec.must.upstreams.filter((u) => u.label !== '跨项目上游')
  for (const u of localUpstreams) {
    const preloaded = u.exists && u.nodeId != null && sharedPrefixNodeIds?.has(u.nodeId) === true
    row('上游', u, !preloaded, preloaded)
  }
  const extResolved = Array.isArray(unit.externalDeps) && unit.externalDeps.length > 0
    ? resolveExternalDeps(project, unit.externalDeps, { currentProject: project, dataRoot })
    : []
  let hasExistingExternal = false
  for (const ext of extResolved) {
    const existingFiles = ext.files.filter((f) => f.exists && f.abs !== '')
    for (const f of existingFiles) {
      hasExistingExternal = true
      const isMain = ext.main != null && ext.main.abs === f.abs
      const kindLabel = isMain ? f.kind : (f.kind === '图' ? '图件' : '附件')
      lines.push(`- 跨项目参考（只读｜项目《${ext.resolvedProjectName}》· ${ext.unitTitle} · ${kindLabel}）：${f.abs}`)
      if (isParseableXlsxPath(f.abs)) {
        const sidecar = ensureXlsxSidecar(project, f.abs)
        if (sidecar != null) {
          lines.push('   └─ 表格预解析文本：' + sidecar + '（仅当当前环境无法直接解析 .xlsx 或无本地脚本时，可直接读取此文本；若所挂技能自带脚本则仍以原 .xlsx 为准）')
        }
      }
    }
    if (ext.warning !== '') {
      lines.push(`- 跨项目参考（项目《${ext.resolvedProjectName}》· ${ext.unitTitle}）：【提示：${ext.warning}；允许继续生成，缺失数据请标注【待确认】，严禁编造】`)
    }
  }
  const noMaterials = spec.must.materials.length === 0 && spec.must.prev == null && localUpstreams.length === 0 && !hasExistingExternal
  if (lines.length === 0) lines.push('（无）')
  lines.push('可读范围 = 上面这些 + 本节产物 + 本节 `.work/` + 本节技能目录（选了技能才有）；其余会被工具拒绝。')
  lines.push('联网说明：上述本地可读范围仅约束项目文件读写工具，不限制通过 web_search / web_fetch 检索公开权威外部资料（区域统计、财政债务、现行政策法规、公开行业标准等）；查得公开权威数据时须注明来源与年份；联网检索须克制收敛（最多 2–3 轮，查无权威公开口径或遇无法直读的 PDF/反爬即止损并标【待确认】，严禁用 pwsh/curl 强抓外部 PDF 或网页图片，也禁止访问本机回环地址）。')
  lines.push('当前工作目录为项目根目录；禁止用命令列举或试探素材清单之外的项目目录与文件，引用路径请直接使用上面给出的绝对路径或相对于项目根目录的路径，不要使用「..」猜测相对路径。')
  if (noMaterials) {
    lines.push('当前未关联任何外部素材或上游产物：严禁调用 bash/glob/read 探索项目其他目录，严禁调用跨项目工作台工具；项目内部口径缺失直接按格式要求标【待确认】，公开政策/统计/标准类信息在当前工具支持联网时可简短查证（最多 2–3 轮），查无权威口径即标【待确认】并尽快写出本节正文落盘。')
  }
  lines.push('插图纪律：严禁编造不存在的图片路径；复用素材/知识库原图可直接引用原文件名或 assets/<文件名>（支持 png/jpg/emf/wmf/svg），若无现成图且未配置绘图技能/无法实际生成文件，请写【待确认】说明待补插图，不要留断链。')
  return lines.join('\n')
}

export function buildRenderContext(input: PacketInput): RenderContext {
  const { dialog, board, unit, scenario } = input
  const dialogName = (board.plan?.name ?? '').trim() !== '' ? board.plan.name : basename(dialog)
  const brief = input.brief ?? null
  const unitLike: RenderUnit = {
    id: unit.id,
    title: unit.title,
    output: outputAbs(dialog, unit.output),
    card: unit.card ?? '',
    config: unit.config ?? '',
    answer: unit.answer ?? '',
    deps: depTitles(board, unit.deps),
    acceptance: Array.isArray(unit.acceptance) ? unit.acceptance.map(String) : [],
    note: unit.note ?? '',
  }
  const notes = historyOfNotes(unit, input.notes)
  const mats = existingMaterials(resolveMaterials(dialog, unit, { board, scenario }))
  const ups = upstreamsOf(dialog, board, unit, input.sharedPrefixNodeIds, input.dataRoot)
  const redo = isHumanReject(unit.lastReject)
  const acceptance = (Array.isArray(unit.acceptance) ? unit.acceptance.map(String) : [])
    .map(stripCheckbox)
    .filter((x) => x !== '')
  const reasons = redo
    ? (unit.lastReject?.reasons ?? []).map(String).filter((x) => x.trim() !== '')
    : []
  const prevOutput = redo ? (unit.lastReject?.prevOutput ?? '').trim() : ''
  const exceptions = notes.length === 0 ? '（无）' : notes.map((n) => '- ' + n.text).join('\n')
  return {
    dialog,
    dialogName,
    scenarioName: scenario?.name ?? '',
    unit: unitLike,
    rejectReasons: reasons,
    skills: scenario?.dispatch.skills ?? [],
    materials: mats.map((m) => m.abs),
    notes,
    upstreams: ups,
    prevOutput,
    prevEvidence: [],
    // brief 已含项目覆盖（§二 提示词）；再追加「本节内容要求」会把同一段话打两遍
    instruction: brief != null ? '' : (input.instruction ?? ''),
    brief: brief?.brief ?? '',
    briefRefs: brief == null ? [] : renderRefs(brief.references ?? []).split('\n'),
    briefPrompt: brief?.prompt ?? '',
    // 与总 MD §三 同源同函数（brief.ts 的 stripCheckbox），保证两处口径不漂
    briefAcceptance: brief == null ? [] : acceptance,
    // V1.0：打回原因只给人写的理由；上一版只给路径
    rejectBlock: redo
      ? ('【打回原因】\n' + (reasons.length === 0 ? '（未填写）' : reasons.map((r) => '- ' + r).join('\n')) + '\n')
      : '',
    header: headerOf(unit),
    products: productsBlockOf(unit, dialog),
    workDir: workDirTextOf(unit, dialog),
    skillsBlock: skillsBlockOf(unit, input.dataRoot),
    materialsBlock: materialsBlockOf(unit, board, dialog, redo, mats, input.sharedPrefixNodeIds, input.dataRoot),
    exceptions,
    outDir: defaultOutDir(dialog, unit.title),
    promptSections: compactPromptSections(brief?.prompt ?? ''),
    audit: '',
    key: brief?.key ?? '',
    handler: brief?.handler ?? '',
  }
}

/** 一次材料快照的结果：目录 + 快照后的文件绝对路径 */
export interface MaterialSnapshot {
  dir: string
  files: Array<{ name: string; abs: string }>
}

/** 快照时间戳（目录名）：`20261111T140447123`，同一毫秒内撞了就加序号 */
function stampName(now?: Date): string {
  const iso = (now ?? new Date()).toISOString()
  return iso.replace(/[-:]/g, '').replace('.', '').slice(0, 18)
}

/**
 * 把当次材料复制成不可变快照：`_源/材料快照/<节点 id>/<时间戳>/<文件名>`。
 *
 * 为什么在派工侧做（调研 §5.2「材料内容快照带错」）：材料是以绝对路径进指令的，
 * 材料一被改/删/替换，重做读到的就是新内容，与打回理由所依据的那一版不是同一份字节。
 * 打回重做时先复制一份，指令里写快照路径 → 「重做」与「上一版」面对同一份字节。
 *
 * 不抛异常：复制失败返回 null，调用方退回原路径（宁可不同字节，也不能让派工失败）。
 */
export function snapshotMaterials(
  dialog: string,
  unitId: string,
  list: readonly string[],
  now?: Date,
): MaterialSnapshot | null {
  const files = list.map((x) => String(x ?? '').trim()).filter((x) => x !== '')
  if (files.length === 0) return null
  const base = join(dialog, '_源', '材料快照', unitId)
  let dir = join(base, stampName(now))
  try {
    mkdirSync(dir, { recursive: true })
  } catch {
    return null
  }
  const out: Array<{ name: string; abs: string }> = []
  for (const abs of files) {
    try {
      if (!existsSync(abs) || !statSync(abs).isFile()) continue
      const orig = basename(abs)
      const dot = orig.lastIndexOf('.')
      const stem = dot > 0 ? orig.slice(0, dot) : orig
      const ext = dot > 0 ? orig.slice(dot) : ''
      let name = orig
      let dest = join(dir, name)
      for (let i = 1; i < 100 && existsSync(dest); i += 1) {
        name = stem + '-' + String(i) + ext
        dest = join(dir, name)
      }
      if (!existsSync(dest)) copyFileSync(abs, dest)
      out.push({ name, abs: dest })
    } catch { /* 单份复制失败就跳过那一份，其余照常 */ }
  }
  return out.length === 0 ? null : { dir, files: out }
}

/** 渲染派工指令；未知占位符抛 RenderError，由调用方转成可见错误 */
export function renderPacket(input: PacketInput, opts: { snapshot?: boolean } = {}): string {
  const ctx = buildRenderContext(input)
  // 只有人工打回重做（redo）才做快照：首次派工 / 重新生成 / 系统失败重试没有"上一版字节"要对齐，不做无用复制
  const redo = isHumanReject(input.unit.lastReject)
  if (opts.snapshot !== false && redo) {
    const snap = snapshotMaterials(input.dialog, input.unit.id, ctx.materials ?? [])
    if (snap != null) {
      ctx.materialSnapshot = snap.dir
      ctx.materials = snap.files.map((f) => f.abs)
      ctx.materialsBlock = materialsBlockOf(input.unit, input.board, input.dialog, redo, snap.files, input.sharedPrefixNodeIds, input.dataRoot)
    }
  }
  return buildPacket({ promptTemplate: input.promptTemplate, ctx })
}
