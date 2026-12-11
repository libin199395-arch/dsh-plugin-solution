# 方案工作台 / Solution Workbench (`dsh-plugin-solution`)

> Current release: **v0.63.13** · Source-Available DSH plugin with prebuilt runtime bundles and zero external runtime dependencies.

方案工作台是 DeepSeek Harness (DSH) 的本地优先长文档编写插件，提供结构化方案编排、所见即所得 A4 Word 排版预览、批注与修订闭环，以及纯 TypeScript `.docx` / `.pdf` 出稿能力。

Solution Workbench is a local-first DSH plugin for structured technical proposals and engineering design documents, featuring section orchestration, WYSIWYG A4 Word preview, review comment tracking, and native `.docx`/`.pdf` output.

📖 **完整图文操作手册**：请查阅 [《方案工作台用户操作手册》（docs/USER-GUIDE.md）](./docs/USER-GUIDE.md)。

![项目主工作台预览](assets/screenshot-1.png)

## 一、核心功能 / Core Features

1. **结构化章节编排（Structured Outline Orchestration）**：支持多级章/节树编辑、前置依赖顺序管理、节点自定义标签分类、按 lock 逐项升级，以及基于 DSH 子智能体的并行写作与独立初审。
2. **所见即所得 A4 全局预览（WYSIWYG A4 Document Preview）**：提供单页/双页/多页仿真 A4 预览与原位块级直编，右侧全局批注侧栏双向定位，全局样式库（纸张/页边距/字体/1–9 级标题编号/表格样式/页眉页脚）实时接管，并内置原生 SVG 架构图编辑器。
3. **纯 TS `.docx`/`.pdf` 及修订留痕出稿（Native `.docx`/`.pdf` & Redline Export）**：内置纯 TypeScript OOXML 内核直接生成规范 `.docx`（无需 Python 或 `officecli`），支持节点版本对比与修订留痕，并可调用本机 Word/WPS/LibreOffice 导出 PDF。
4. **封面与配套评审材料实值调版（Cover & Deliverable Layout）**：支持封面模板与独立评审配套材料的表单变量、动态表格（`{{table:key}}`）及「实值调版 / 编辑占位符」一键切换直编。
5. **Word 方案/批注导入与意见修订闭环（Word Import & Comment Revision Loop）**：支持直接导入已有 `.docx` 方案自动拆解为章节树，提取 Word 批注并完成逐条对照、采纳与修订闭环。
6. **场景/节点/格式资产迁移与 OneDrive 云同步（Asset Transfer & OneDrive Sync）**：内置零依赖 `.zip` 迁移引擎，支持场景包、节点库、样式/封面包与项目交接包的 dry-run 语义对比与冲突三选一（保留本地/覆盖/另存新节点），并支持可选的 Microsoft OneDrive 云同步。

### 界面预览 / Screenshots

| 合稿全文 A4 预览与全局批注 | 封面与配套材料实值调版 |
| :---: | :---: |
| ![合稿全文 A4 预览与全局批注](assets/screenshot-2.png) | ![封面实值调版工作台](assets/screenshot-3.png) |
| 格式管理多页分节预览 | 节点管理与自定义标签筛选 |
| ![格式管理多页分节预览](assets/screenshot-4.png) | ![节点管理与自定义标签筛选](assets/screenshot-5.png) |

![意见修订中心](assets/screenshot-6.png)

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
   - **导入已有 Word 方案**：新建项目时选择导入 `.docx`，自动识别标题层级、正文与表格并拆解为章节树；
   - **空白新建**：选择已有场景模板或自由构建章节结构，填写项目信息后即可人工编辑或派工生成；
   - **导入场景/项目资产包**：点击顶栏「迁移与交接」，导入团队分发的 `.scenario.zip` 或 `.project.zip` 快速就绪。
2. **编辑修订与 A4 预览**：
   - 在左侧目录点击任意节点进行所见即所得直编，或切换至「全文预览」在 A4 页面中就地调版、审阅 Word 批注、编辑表格/封面/SVG 架构图，并随时在版本中心查看差异或回滚。
3. **合稿与出稿**：
   - 点击顶栏「合稿」，在本地进程内直接生成 `.docx` 文档，并按需导出 PDF 或配套评审材料。

## 四、常用快捷键速查表 / Keyboard Shortcuts

> 编辑器快捷键基于物理键位归一化处理，在中文输入法状态下可直接触发。

| 快捷键 | 功能说明 |
| :--- | :--- |
| `Ctrl+F` / `Ctrl+H` | 全文搜索 / 批量查找与替换 |
| `Ctrl+S` | 立即保存当前正文、封面或模板编辑内容 |
| `Ctrl+Z` / `Ctrl+Y` | 撤销 / 重做（兼容 `Ctrl+Shift+Z`） |
| `Ctrl+B` / `Ctrl+I` / `Ctrl+U` | 选中文本加粗 / 斜体 / 下划线（另支持 `Ctrl+Shift+X` 删除线、`Ctrl+\` 清除格式） |
| `Ctrl+L` / `Ctrl+E` / `Ctrl+R` / `Ctrl+J` | 段落左对齐 / 居中对齐 / 右对齐 / 两端对齐 |
| `Ctrl+[` / `Ctrl+]` | 减小字号 / 增大字号 |
| `Shift+Enter` | 段内软换行（不新起段落） |

## 五、本地优先与数据安全说明 / Local-First & Data Security

- **数据目录隔离**：全部项目文件、场景包、节点库、样式库与封面库默认存放在本机 `~/DSH/方案工作台`（可在插件配置中通过 `dataRoot`、`projectRoot` 修改），与插件安装目录彻底分离；日常更新或重装插件不会覆盖用户数据。
- **本地离线解析**：`.docx` / `.xlsx` 导入解析、原生 OOXML 合稿、`.zip` 资产包迁移与 SVG 编辑均在本地离线执行，不向第三方文档转换服务上传业务文档。
- **零内置私有场景包**：本公开仓库仅包含插件工具代码与预编译运行时文件，不含任何私有业务场景包或行业提示词库；若启用 AI 写作或 OneDrive 云同步，仅在用户主动操作并完成授权时按相应配置通道传输。

## 六、源码复现构建 / Building from Source

本仓库已附带完整 TypeScript 源码（`src/`）与预编译运行时产物（`lib/`），普通用户无需编译。如需从源码核验或复现构建，可在安装 TypeScript 与 `tsdown` 后执行：

```bash
npm run build
```

## 七、许可声明 / License

本项目采用 **源码可见专有许可（Source-Available / All Rights Reserved）**，允许通过 DSH 客户端免费安装运行及公开审计源码，未经版权人书面许可禁止商业转售或二次分发。完整条款见 [LICENSE](./LICENSE)。
