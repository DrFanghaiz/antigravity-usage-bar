# Agent 安装指南（AI 一键安装）

适用于 Google Antigravity、Claude Code、Codex、Cursor 等支持执行本地命令的 AI Agent。本安装流程仅部署插件文件，不修改 Antigravity 安装目录、其他插件、账号配置或聊天记录。

---

## 可以直接复制给 AI 的提示词

```text
请帮我安装 Antigravity Usage Bar：https://github.com/DrFanghaiz/antigravity-usage-bar 。
先阅读 README.md 和 docs/INSTALL_AGENT.md，优先从最新 GitHub Release 下载离线 ZIP 包解压安装到 %USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\（若无法下载 Release 则克隆源码并执行 npm install && npm run build && npm run install:local）。
保留其他插件、账户设置和聊天记录，不要强制退出当前正在运行的 Antigravity 客户端。
安装完成后核对 plugin.json 版本及 DevToolsActivePort 状态，并告诉我结果与是否需要重启 Antigravity。
```

---

## Agent 执行步骤

### 1. 环境与安全约束
- 目标运行环境：Windows 版 Google Antigravity 2.0（Node.js `>= 22.13`，可通过 `node -v` 核对）。
- 禁止修改用户的其他插件、`~/.gemini/antigravity/conversations/` 聊天库、账号凭证或强行结束当前正在承载对话的 `Antigravity.exe` 进程。

### 2. 方式 A：从 GitHub Release 安装（推荐，无需编译）
1. 查询最新 Release（当前最新 `v2.2.1`）中的附件 `antigravity-usage-bar-v*.zip`：
   - 仓库：`https://github.com/DrFanghaiz/antigravity-usage-bar/releases`
2. 下载后解压至插件目录（若目标目录已存在，保留其父级权限并覆盖更新）：
   - 目标路径：`%USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\`
   - PowerShell 示例：
     ```powershell
     $dest = Join-Path $env:USERPROFILE ".gemini\config\plugins\antigravity-usage-bar"
     New-Item -ItemType Directory -Force -Path $dest | Out-Null
     Expand-Archive -Path ".\antigravity-usage-bar-v2.2.1.zip" -DestinationPath $dest -Force
     ```
3. 核对 `$dest\plugin.json` 与 `$dest\sidecars\usage-bar\sidecar.json` 均已存在。

### 3. 方式 B：从源码克隆构建安装
若用户本地无现成 Release 压缩包或需要最新 `main` 分支：
```powershell
git clone https://github.com/DrFanghaiz/antigravity-usage-bar.git "$env:TEMP\antigravity-usage-bar"
Set-Location "$env:TEMP\antigravity-usage-bar"
npm install
npm run build
npm run install:local
```

### 4. 检查页面内嵌所需的调试端口（可选但推荐）
- Sidecar 看板可在 **Customizations → Plugins** 直接使用；而侧栏顶层 `Usage Bar` 入口、会话顶栏胶囊与单轮估算需要通过本机 CDP 调试端口注入。
- 检查 `%APPDATA%\Antigravity\DevToolsActivePort` 是否存在：
  - **已存在**：说明 Antigravity 已带 `--remote-debugging-port` 启动，无需额外设置。
  - **不存在**：提醒用户在快捷方式目标末尾添加 `--remote-debugging-port=0` 后重启 Antigravity（不要自行篡改系统快捷方式或强杀 Antigravity）。

### 5. 收尾与反馈
- 核对 `%USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\plugin.json` 中的 `version` 字段。
- 提示用户在完成当前会话后重启一次 Antigravity，即可在左侧栏看到 `Usage Bar` 入口，以及会话顶栏与回复底栏内的实时额度估算；后续可在「基准与设置」页点击「检查更新」一键升级。

---

## 卸载
- 通过源码目录执行：`npm run uninstall:local`（或 `node scripts/uninstall.mjs`）
- 或手动删除 `%USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\`。
