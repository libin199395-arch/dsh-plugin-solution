# 方案工作台 / Solution Workbench (`dsh-plugin-solution`)

> Current release: **v0.63.59** · Source-Available DSH plugin with prebuilt runtime bundles and zero external runtime dependencies.

方案工作台是 DeepSeek Harness (DSH) 的本地优先端到端解决方案编制与交付平台，采用**悬浮岛 2.0 视觉与全站统一纸桌舞台**，原生适配桌面端、平板/折叠屏与手机端；提供**结构化方案编排、全工作台 AI 助手、块级直编与选区 AI 润色、类 Excel 表格公式栏与 0 Token 在线 `.xlsx` 编辑、16:9 PPT 汇报编辑器、知识库与文件管理全格式高保真预览、技能管理、AI 账单对账、意见修订与版本对比、纯 TypeScript `.docx`/`.pptx`/`.pdf` 出稿**以及 **OneDrive / 华为云增量同步**。

Solution Workbench is a local-first DSH plugin for end-to-end technical proposals, engineering design documents, and executive decks—built with the Floating Island 2.0 interface and unified paper stage across desktop, tablet, and mobile. It integrates structured outline orchestration, a full-workbench AI Assistant, WYSIWYG cached A4 preview & selection polish, formula-enabled tables & zero-token in-place Excel editing, a 16:9 PPT editor, bidirectional Knowledge Base & high-fidelity File Manager previews (Word / Excel / PPTX / PDF / SVG), Skill Management, AI billing analytics, comment revision loops, native `.docx`/`.pptx`/`.pdf` export, and incremental cloud sync.

📖 **完整图文操作手册**：请查阅 [《方案工作台用户操作手册》（docs/USER-GUIDE.md）](./docs/USER-GUIDE.md)。

![三端响应式主视觉](assets/screenshot-hero-3devices.png)

## 一、核心功能 / Core Features

1. **悬浮岛 2.0 视觉、四套外观与真三端响应式（Floating Island 2.0 & Responsive Multi-Device）**：提供三套高可读浅色调色板（柔和印刷 / 暖白纸墨 / 清爽钢灰）、DSH 原生中性炭灰暗黑模式与跟随 DSH 自动切换，搭配全站统一纸桌舞台（合稿、封面、格式与 PPT 画布自动保持护眼白纸效果）；完整适配桌面端、平板/折叠屏与手机端（含单栏抽屉、底部操作条与边缘触控返回手势）；首页支持项目分类拖拽分组、星标收藏置顶、侧栏项目待办与备忘便签。
2. **结构化章节编排、批处理与版本中心（Structured Outline, Batch & Version Diff）**：支持多级章/节大纲树、前置依赖（DAG）拓扑排序、左右双栏一键「切换布局」镜像对齐、多项目页签拖拽排序、批处理（批量确认 / 重生成受上游影响节 / 勾选重做）、全项目内容检索，以及整页式节点/合稿红线对比与「对比版本」直达模式。
3. **工作台助手 · 全工作台 AI 协同中枢（Workbench AI Assistant）**：首页域与项目域严格隔离，支持居中浮窗 / 全场景右侧并排停靠 / 最大化 / 收起四键窗控及双层检索（跨会话全文检索 + 当前会话内高亮查找）；纯本地离线解析 `.docx/.doc/.xlsx/.pptx/.pdf/.svg` 与多模态看图；所有写入均经**两阶段硬授权 + 卡片「确认执行 / 取消」零耗时直调落盘**。
4. **富文本直编、选区 AI 润色、表格公式栏与 Excel / SVG 编辑（Rich Editing Suite）**：支持全站块级直编、AI 段落占位生成与可拖动「选区 AI 润色」浮窗（自定义预设 + 红字对比采纳 + 划词快捷批注）；内置类 Excel 表格公式栏（`fx`、函数补全、6 色引用高亮、填充柄拖拽、`Alt+=` 防重复求和、选区实时统计）、**0 Token 在线 `.xlsx` 原位保真编辑器**与原生矢量 SVG 架构图编辑器。
5. **合稿全文仿真预览与原生出稿（Cached WYSIWYG Preview & Native Export）**：支持 LRU 快照缓存 0ms 秒开、悬停预热、A4 骨架屏与表格批量测高提速，内置宽表精简提醒、表格合集（`.xlsx`）拖拽排序及右侧全局批注双向定位；纯 TypeScript OOXML 内核本地直接生成规范 `.docx`（零外部依赖），并支持同步导出 `.pdf` 与修订留痕对照稿。
6. **知识库与文件管理全格式高保真预览（Knowledge Base & High-Fidelity File Manager）**：全局/项目知识库与文件管理支持双向溯源（导入文档入库自动同步归档至文件管理并按 SHA-1 指纹去重，双方一键直达定位）；文件管理统一覆盖「上传文件 + 项目成稿」全格式在线预览——自由排版 Word 1:1 高保真版式还原、超大方案合稿前段真实封面还原 + 原文档真实版式提取与优雅截断、`.pptx` 在线逐页翻页与演讲备注浏览、`.xlsx` 单元格底纹/字色/加粗亮暗自适应还原 + 只读 `fx` 公式栏 + 框选实时求和统计、PDF 与高清矢量/位图预览。
7. **封面实值调版、配套材料与 16:9 PPT 汇报编辑器（Cover, Deliverables & 16:9 PPT Editor）**：支持封面与配套 Word「实值调版 / 编辑占位符」一键切换与全局模板库互存；内置 **16:9 PPT 汇报编辑器**（AI 一步成稿、智能拆页、5 套内置与自定义品牌主题及 Logo、14 种商务图示版式、演讲备注与原生 `.pptx` 导入导出）。
8. **全局资产治理、技能管理、AI 账单、并发调优与多云增量同步（Governance, Skills, Billing & Cloud Sync）**：提供场景管理（5 类精细化结构同步）、节点管理（宽屏双列提示词与自定义标签筛选）、格式管理（Word 样章提取与罗马/阿拉伯分节目录）、悬浮岛 2.0 双栏**技能管理**（目录文件清单浏览与私有库云同步）、意见修订中心、4 类独立 `.zip` 资产包迁移、**AI 账单**（费用/Token/缓存命中率 + 7 日趋势 + 脱敏 CSV 导出）、**写手/审稿/全局并发槽位调优**，以及 **OneDrive / 华为云 OBS / 华为云空间增量云同步**（AI 生成期间自动暂缓、防改名/删除复活与冲突可视化确认）。

### 界面预览 / Screenshots

| 项目主工作台（亮色柔和印刷 · 悬浮岛 2.0） | 合稿全文仿真 A4 预览与全局批注 |
| :---: | :---: |
| ![项目主工作台](assets/screenshot-1.png) | ![合稿全文仿真 A4 预览](assets/screenshot-2.png) |
| 首页全景与深色模式（分类分组与侧栏待办） | 工作台助手双栏浮窗与确认执行卡片 |
| ![首页全景与深色模式](assets/screenshot-7.png) | ![工作台助手双栏浮窗](assets/screenshot-8.png) |
| 文件管理全格式高保真预览（样式还原与公式统计） | 全局知识库与文件双向溯源 |
| ![文件管理全格式高保真预览](assets/screenshot-13.png) | ![全局知识库与文件双向溯源](assets/screenshot-14.png) |
| 16:9 PPT 汇报编辑器 | 表格公式栏 / 在线 Excel 编辑 |
| ![16:9 PPT 汇报编辑器](assets/screenshot-10.png) | ![表格公式栏与在线 Excel 编辑](assets/screenshot-9.png) |
| 封面与配套材料实值调版工作台 | 意见修订中心（跨节映射与口径拍板） |
| ![封面实值调版工作台](assets/screenshot-3.png) | ![意见修订中心](assets/screenshot-6.png) |
| 排版格式管理多页分节预览（三岛布局） | 节点管理与自定义标签筛选 |
| ![排版格式管理多页分节预览](assets/screenshot-4.png) | ![节点管理与自定义标签筛选](assets/screenshot-5.png) |
| AI 账单全局对账面板 | OneDrive 增量云同步面板 |
| ![AI 账单全局对账面板](assets/screenshot-11.png) | ![OneDrive 增量云同步面板](assets/screenshot-12.png) |

## 二、安装方式 / Installation

- **方式 1：DSH 插件市场一键安装（推荐）**
  1. 在 DSH 中打开「设置 → 插件市场」，搜索 **方案工作台** 或 `dsh-plugin-solution`。
  2. 点击安装，完成后重启 DSH，侧边栏出现「方案工作台」即可使用。
- **方式 2：GitHub Release 预构建 `.tgz` 离线安装**
  1. 下载最新预构建归档：https://github.com/libin199395-arch/dsh-plugin-solution/releases/latest/download/dsh-plugin-solution.tgz
  2. 在 DSH「设置 → 插件 → 添加插件」中指向该 `.tgz` 链接或本地文件完成安装，重启 DSH 生效。
- **方式 3：Git 仓库安装 / 本地目录挂载**
  1. 在 DSH「设置 → 插件 → 添加插件 → Git 仓库」填入：`https://github.com/libin199395-arch/dsh-plugin-solution.git`，重启 DSH 生效。
  2. 或克隆本仓库至本地目录后，在 DSH 插件管理选择本地安装，或在 PowerShell 为 desktop profile 建立目录联接（Junction）：
     ```powershell
     git clone https://github.com/libin199395-arch/dsh-plugin-solution.git dsh-plugin-solution
     New-Item -ItemType Junction `
       -Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\@local\dsh-plugin-solution" `
       -Target "<插件目录绝对路径>"
     ```

## 三、3 分钟快速上手 / Quick Start

1. **创建或导入项目（三选一）**：
   - **按场景新建**：选择行业场景模板，填写前置表单后一键开工，AI 按依赖波次并行生成；
   - **导入已有方案**：直接拖入 `.docx / .md / .txt`（上限 30MB），自动拆解章节树、表格、图片与批注；
   - **工作台助手建项**：在右下角工作台助手中上传招标文件或参考资料，由 AI 解析并一步建项与填表。
2. **精修编排与资料溯源**：
   - 在「知识库」与「文件管理」中统一沉淀现状调研、合规依据与电子表格，并支持双向溯源与全格式高保真在线预览；
   - 在工作台内进行块级直编、AI 段落生成、选区 AI 润色、表格公式自动计算、0 Token 在线 `.xlsx` 编辑与原生 SVG 架构图编辑，配合「意见修订」「批处理」「版本管理（含对比版本直达）」把控整册质量。
3. **合稿预览与全套交付**：
   - 点击「合稿预览」以缓存秒开进入统一纸桌仿真 A4 预览与全局批注核验，一键输出标准 `.docx` / `.pdf` / 修订留痕对照稿及表格合集 `.xlsx`，并在「配套材料」中同步生成 16:9 汇报 `.pptx`。

## 四、常用快捷键速查表 / Keyboard Shortcuts

> 编辑器快捷键基于物理键位归一化处理，在中文输入法状态下可直接触发（Mac 请将 `Ctrl` 替换为 `Cmd`）。

| 快捷键 | 功能说明 |
| :--- | :--- |
| `Ctrl+F` / `Ctrl+H` | 全项目内容查找 / 批量查找与替换（在工作台助手内自动切换为当前会话内查找） |
| `Ctrl+S` | 立即保存当前正文、封面、模板或表格编辑内容 |
| `Ctrl+Z` / `Ctrl+Y` | 撤销 / 重做（兼容 `Ctrl+Shift+Z`） |
| `Ctrl+B` / `Ctrl+I` / `Ctrl+U` | 选中文本加粗 / 斜体 / 下划线（另支持 `Ctrl+Shift+X` 删除线、`Ctrl+\` 清除格式） |
| `Ctrl+L` / `Ctrl+E` / `Ctrl+R` / `Ctrl+J` | 段落左对齐 / 居中对齐 / 右对齐 / 两端对齐 |
| `Alt+=` | 表格公式栏一键自动求和（智能防小计重复累加） |
| `Ctrl+Enter` | 划词快捷批注提交 |
| `Enter` / `Shift+Enter` | AI 润色浮窗提交指令 / 段内软换行 |
| `Esc` | 全屏态优先退出全屏；否则关闭当前弹层、菜单、账单或润色浮窗 |

## 五、本地优先与数据安全说明 / Local-First & Data Security

- **数据目录隔离与安全删除**：全部项目文件、场景包、节点库、知识库、文件管理归档、私有技能库、样式库、封面库与配置均存放在独立本地数据目录，与插件安装目录彻底分离，升级或重装不会覆盖用户数据；删除项目默认仅移除工作台登记而不删磁盘文件，需彻底清理时可手动勾选可选确认项。
- **本地离线解析**：`.docx` / `.doc` / `.xlsx` / `.pptx` / `.pdf` 导入解析与高保真预览、原生 OOXML 合稿、`.zip` 资产包迁移与 SVG 编辑均在本地离线执行，不向第三方文档转换服务上传业务文档。
- **零内置私有场景包**：本公开仓库仅包含插件工具代码与预编译运行时文件，不含任何私有业务场景包或行业提示词库；若启用 AI 写作或多云增量同步，仅在用户主动操作并完成授权时按相应配置通道传输。

## 六、源码复现构建 / Building from Source

本仓库已附带完整 TypeScript 源码（`src/`）与预编译运行时产物（`lib/`），普通用户无需编译。如需从源码核验或复现构建，可在安装 TypeScript 与 `tsdown` 后执行：

```bash
npm run build
```

## 七、许可声明 / License

本项目采用 **源码可见专有许可（Source-Available / All Rights Reserved）**，允许通过 DSH 客户端免费安装运行及公开审计源码，未经版权人书面许可禁止商业转售或二次分发。完整条款见 [LICENSE](./LICENSE)。
