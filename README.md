# 方案工作台插件（dsh-plugin-solution）

> 当前发行版：**v0.62.10**（开箱即用运行时包，无需安装依赖或编译）。

## 一、首次安装

- **方式 A（推荐，DSH 插件管理直接安装）**：
  1. 打开 DSH「设置 → 插件 → 添加插件 → Git 仓库」，粘贴本仓库 GitHub 地址即可一键安装，无需 `git clone` 或 `npm install`。
  2. 安装完成后重启 DSH，左侧栏出现「方案工作台」即安装成功。
- **方式 B（本地目录挂载，可选）**：
  1. 克隆本仓库到本地固定目录（例如 `C:\DSH-Plugins\dsh-plugin-solution`）：
     ```powershell
     git clone <本仓库地址> dsh-plugin-solution
     ```
  2. 通过以下任一方式接入 DSH（无需执行 `npm install`）：
     - 在 DSH「设置 → 插件」中选择本地安装，指向本目录；
     - 或在 PowerShell 中为 desktop profile 建立目录联接（Junction）：
       ```powershell
       New-Item -ItemType Junction `
         -Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\@local\dsh-plugin-solution" `
         -Target "<本插件目录绝对路径>"
       ```
  3. 重启 DSH，左侧栏出现「方案工作台」即安装成功。

## 二、数据目录与资产包导入

- 业务数据默认存放在 `~/DSH/方案工作台`（与插件安装目录分离，更新插件不会覆盖用户个人项目与数据）。
- 首次使用无内置场景时，打开「方案工作台 → 管理后台 / 迁移交接」，导入分发的 `.zip` 场景资产包或项目交接包即可开始使用。
- 若需更改数据目录或并发参数，可在 DSH 插件配置中调整 `dataRoot`、`projectRoot`、`slots` 等选项。

## 三、日常更新

- **方式 A（DSH 插件管理安装）**：直接在 DSH 插件管理点击更新即可。
- **方式 B（本地目录挂载）**：在插件目录运行：
  ```powershell
  git pull --ff-only
  ```
  更新完成后重启 DSH 即可生效。
