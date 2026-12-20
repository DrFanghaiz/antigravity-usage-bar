<div align="center">

<img src="assets/logo.svg" width="80" height="80" alt="Antigravity Usage Bar Logo" />

# Antigravity Usage Bar

**面向 Windows 版 Google Antigravity 2.0 的原生级额度监控、消耗归因与本机估算插件**

<p align="center">
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar/releases"><img height="20" src="https://img.shields.io/github/v/release/DrFanghaiz/antigravity-usage-bar?style=flat-square&color=2f75c3&label=Release" alt="Release" /></a>&nbsp;
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar/releases"><img height="20" src="https://img.shields.io/badge/Platform-Windows-0078D6?style=flat-square" alt="Platform Windows" /></a>&nbsp;
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar"><img height="20" src="https://img.shields.io/badge/Antigravity-2.0-181a1f?style=flat-square" alt="Antigravity 2.0" /></a>&nbsp;
  <a href="https://nodejs.org/"><img height="20" src="https://img.shields.io/badge/Node-%3E%3D22.13-339933?style=flat-square" alt="Node >= 22.13" /></a>&nbsp;
  <a href="package.json"><img height="20" src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square" alt="TypeScript Strict" /></a>&nbsp;
  <a href="#隐私与安全"><img height="20" src="https://img.shields.io/badge/Privacy-Local%20Read--Only-16a34a?style=flat-square" alt="Local Read-Only" /></a>
</p>

**简体中文** | [English](README.en.md)

[功能一览](#功能一览) | [界面预览](#界面预览) | [快速安装](#快速安装) | [估算与自校准](#额度估算与自校准) | [隐私与安全](#隐私与安全) | [开发与构建](#开发与构建) | [常见问题](#常见问题)

</div>

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/overview-light.png" />
    <img src="docs/assets/overview-light.png" alt="Antigravity Usage Bar 概览看板（自适应浅深色）" width="100%" />
  </picture>
</p>

> 自动适配 **Antigravity 2.0 原生浅/深色视觉体系**：左侧栏顶层直达 **Usage Bar** 全功能看板，对话顶部实时悬浮本会话消耗胶囊，每轮已完成回复底栏内联展示 `5h / 周` 额度占比，并在本地通过公式基准与真实采样双校准实现高可信估算。

---

## 功能一览

| 模块 | 展示位置 | 核心能力 |
| :--- | :--- | :--- |
| **概览看板** | 左侧栏 **Usage Bar → 概览** | 本机额度估算（`5h` / `周`）、累计 Token（含缓存命中率）与 API 等值费用卡片 + 实时趋势折线图；近 32 周每日热力图（支持 `Token / 请求 / 费用` 切换与点击单日下钻）；**环形剩余额度仪表**、倒计时、实时消耗速率与耗尽 ETA；顶栏支持 **Markdown / CSV / JSON** 报表导出 |
| **明细与采样** | 左侧栏 **Usage Bar → 明细与采样** | 分模型输入/缓存/输出明细与总占比微条；自动合并子代理后的**高消耗会话排行**（展示可读会话标题与最近活跃时间，支持点击直达对话）；基于官方 `GetUserStatus` 的**账号采样变化**、跨重置自动分段与**额度历史阶梯折线图** |
| **基准与设置** | 左侧栏 **Usage Bar → 基准与设置** | 支持 `AI Pro` / `AI Ultra 5×` / `AI Ultra 20×`（自动识别或手动指定）、低额度预警阈值（`关闭 / 10% / 20% / 30%`）、中英界面语言（`自动 / 中文 / English`）、主窗口与内联展示模式切换；**ModelDial 套餐基准表**与在线同步；**全池/周窗口自校准明细日志与一键重置**；**内置 GitHub Release 检测更新、SHA-256 校验、失败自动回滚与 CDP 启动引导** |
| **侧栏与顶栏胶囊** | 左侧栏入口与会话面包屑右侧 | 左侧栏 `Usage Bar` 入口右侧实时显示最低池剩余百分比徽章与悬停多池详情，检测到新版本时旁挂“更新”可点击胶囊直达设置页；会话顶部胶囊实时展示 `5h / 周` 估算并在低额度时变色预警，点击弹出双窗口分布详情卡并支持 **`5h` / `周` / `双显`** 即时切换 |
| **单轮底栏与浮层** | 每轮回复底部原生操作栏 | 统一挂载于回复底栏（`复制 / 赞 / 踩 / 时间` 同行右侧），精准覆盖单段工具链、多段进度汇报、纯文本直答与气泡模式，通过 `data-step-index` 免疫虚拟滚动偏移；点击底栏按钮可弹出本轮完整明细浮层（Token、缓存命中率、子代理占比、API 等值与分模型消耗） |
| **故障降级与隔离** | 全插件生命周期 | 采样、偏好与校准参数按**账号哈希**严格隔离；读取失败仅保留同账号上次成功快照并标为“数据已过期”；退出登录立即清空旧账号状态 |

---

## 界面预览

> 下方截图均随系统 / GitHub 浅深色主题自动切换，展示真实运行排版效果：

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><strong>明细与采样（模型 / 会话 / 采样分段）</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/details-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/details-light.png" />
        <img src="docs/assets/details-light.png" alt="明细与采样页" width="100%" />
      </picture>
    </td>
    <td width="50%" valign="top">
      <p align="center"><strong>基准与设置（偏好 / 检测更新 / 自校准）</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/settings-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/settings-light.png" />
        <img src="docs/assets/settings-light.png" alt="基准与设置页" width="100%" />
      </picture>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <p align="center"><strong>聊天页原生内嵌（会话顶栏胶囊 + 悬浮详情卡 + 回复底栏单轮估算）</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/inline-chat-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/inline-chat-light.png" />
        <img src="docs/assets/inline-chat-light.png" alt="聊天页原生内嵌效果" width="100%" />
      </picture>
    </td>
  </tr>
</table>

---

## 快速安装

> [!TIP]
> **推荐：AI 一键安装**
> 将下面整段提示词直接发送给你的 Antigravity（或任意支持本地命令的 Coding Agent），即可全自动完成版本下载、解压部署与环境检查（详细操作规范见 [docs/INSTALL_AGENT.md](docs/INSTALL_AGENT.md)）：

```text
请帮我安装 Antigravity Usage Bar：https://github.com/DrFanghaiz/antigravity-usage-bar 。先阅读 README.md 和 docs/INSTALL_AGENT.md，优先从最新 GitHub Release 下载离线 ZIP 包解压安装到 %USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\（若无法下载 Release 则克隆源码并执行 npm install && npm run build && npm run install:local）。保留其他插件、账户设置和聊天记录，不要强制退出当前客户端。安装后核对 plugin.json 版本及 DevToolsActivePort 状态并告诉我结果。
```

<details>
<summary><strong>方式 B：手动下载离线 ZIP 安装（推荐人工操作，无需 Node 构建）</strong></summary>

1. 前往 [GitHub Releases](https://github.com/DrFanghaiz/antigravity-usage-bar/releases/latest) 下载最新版 **`antigravity-usage-bar-v2.42.0.zip`**。
2. 将压缩包完整解压至以下目录（若目录已存在可直接覆盖）：
   ```text
   %USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\
   ```
3. 确认目录下存在 `plugin.json` 与 `sidecars\usage-bar\sidecar.json` 后重启一次 Antigravity 即可启用。

</details>

<details>
<summary><strong>方式 C：从源码克隆与本地构建</strong></summary>

前置要求：**Windows** + **Node.js `>= 22.13`**（用于内建 `node:sqlite` 与构建脚本）

```powershell
git clone https://github.com/DrFanghaiz/antigravity-usage-bar.git
cd antigravity-usage-bar
npm install
npm test
npm run build
npm run install:local
```

</details>

### 后续更新与内嵌模式说明

- **插件内一键升级**：打开 **Usage Bar → 基准与设置 → 插件版本与更新**，点击 **检查更新**；发现新版本后直接点击 **一键更新到 v...**，Sidecar 会自动校验 `SHA-256` 校验和、备份旧版本（失败时自动回滚至 `backup-prev`）、解压并热重启。
- **侧栏与聊天页原生注入说明**：核心看板可在 **Customizations → Plugins** 直接打开；而左侧栏 **Usage Bar** 入口、侧栏余量徽章、会话顶栏胶囊与单轮底栏估算依赖本机 CDP 调试端口（`%APPDATA%\Antigravity\DevToolsActivePort`）。若显示未检测到调试端口，设置页会直接显示引导卡片与 `--remote-debugging-port=0` 一键复制按钮，添加至 Antigravity 桌面快捷方式目标末尾后重启即可。

---

## 额度估算与自校准

插件通过四层管线确保本地推算尽可能贴近 Antigravity 真实扣额逻辑：

1. **只读本地轨迹聚合**：直接以只读模式（`PRAGMA query_only=ON`）解析 `~/.gemini/antigravity/conversations/*.db` 与关联子代理库中的步进记录与 Token 数值，支持 `requestId` 去重、压缩步数（Compaction）与子代理归属到父轮次。
2. **ModelDial 双维上限估算**：对接 [ModelDial](https://modeldial.com/subscriptions?period=week&view=insights) 公开套餐基准与公开 API 定价，结合 Heavy-tier 权重与 Token / API 等值双维上限计算区间；当某模型缺少基准时自动通过同池或等值估算并显著标出 `≈` 或 `(部分)`。
3. **全池/双窗自校准引擎**：后台持续记录官方 `GetUserStatus` 实时采样，在 `CalibrationEngine` 中按“单段干净消耗 & 跨重置分段”拟合全部配额池的 `5h` 与 `周` 比例系数（`factor5h` / `factorWeekly`）；支持在设置页查看最近校准分段记录与手动重置校准起点。
4. **单轮精确锚定**：通过 `turnStartStepIndices` 与 Antigravity 渲染节点上的 `[data-step-index]` 建立直接映射，避免超长对话虚拟滚动或中间折叠块造成轮次错配。

---

## 隐私与安全

| 防护机制 | 具体实现 |
| :--- | :--- |
| **只读本地数据库** | 对 `conversations/*.db` 全程使用 `readOnly: true` 与 `query_only=ON`，绝不写入或篡改 Antigravity 数据库 |
| **零正文与零凭证落盘** | 仅提取 Token 计数、模型标识与时间戳等数值指标，**绝不读取或存储**聊天正文、系统提示词、源码内容或账号凭据 |
| **多账号哈希隔离** | 所有历史采样、偏好配置与自校准系数均按 `accountHash` 独立存放，切号或登出立即隔离/清空前号视图 |
| **受限更新源与完整性校验** | 内置更新器强制校验 HTTPS 与 GitHub 官方域名（`github.com` / `*.githubusercontent.com` / `objects.githubusercontent.com`），解压前验证 `checksums.txt` / Release `SHA-256`，覆盖前自动备份并在异常时回滚 |

---

## 开发与构建

```powershell
npm install            # 安装依赖
npm test               # TypeScript 类型检查 + 26 项单元测试
npm run build          # 编译打包插件产物至 dist/antigravity-usage-bar/
npm run package        # 生成离线分发 ZIP（含 SHA-256 校验输出）
npm run install:local  # 安装 / 覆盖到本机 Antigravity 插件目录
npm run uninstall:local # 从本机移除插件目录
```

<details>
<summary><strong>目录结构速览</strong></summary>

```text
├── assets/logo.svg                 # 插件 SVG 图标
├── docs/
│   ├── assets/                     # README 浅/深色自适应实机截图
│   └── INSTALL_AGENT.md            # AI Agent 自动安装执行规范
├── scripts/                        # 构建、打包与本机安装/卸载脚本
├── src/
│   ├── native/                     # CDP 注入端（侧栏入口 / 顶栏胶囊 / 回复底栏估算）
│   ├── server/                     # 核心统计、ModelDial、定价、自校准、更新器与 MCP 服务
│   ├── shared/                     # 共享数据结构、类型定义与中英国际化文案
│   ├── sidecar/                    # Sidecar HTTP + Web UI + CDP Host 守护进程
│   └── ui/                         # Usage Bar 三分页可视化面板与样式表
└── tests/                          # Node 内置 test runner 单元测试（26/26）
```

</details>

---

## 常见问题

<details>
<summary><strong>为什么装好之后没有在左侧栏看到 Usage Bar 或聊天页没有显示额度？</strong></summary>

请先打开 **Usage Bar**（可通过 **Customizations → Plugins** 进入），切到 **基准与设置** 查看 **聊天页注入 (CDP)** 状态：
- 若显示 **未检测到调试端口**：说明当前 Antigravity 未开启 `--remote-debugging-port`。请右键 Antigravity 桌面快捷方式 → 属性 → 在“目标”末尾加空格和 `--remote-debugging-port=0`，完全退出并重新打开 Antigravity 即可。
- 若显示 **已连接** 但左侧栏还没出现：可尝试切换一次会话或重启 Antigravity 让页面完成首次 DOM 挂载。

</details>

<details>
<summary><strong>额度估算前面带 <code>≈</code> 或末尾带 <code>(部分)</code> 是什么意思？</strong></summary>

- **`≈`（间接推算）**：当前使用的新模型或特定模型尚未在 ModelDial 中录得直接 Token 基准，插件自动按同配额池的 API 等值消费比例换算得出区间。
- **`(部分)`**：本统计周期或该轮对话中包含尚未录入价格/基准的模型消耗，因此实际真实消耗可能略高于当前已统计范围。

</details>

<details>
<summary><strong>如何彻底卸载本插件？</strong></summary>

- 若保留有仓库源码，在根目录运行 `npm run uninstall:local` 即可清理安装目录；
- 或者直接删除 `%USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\` 并在重启 Antigravity 后清理 `%USERPROFILE%\.gemini\antigravity\plugin_data\antigravity-usage-bar\`。

</details>
