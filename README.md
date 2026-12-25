<div align="center">

<img src="assets/logo.svg" width="80" height="80" alt="Antigravity Usage Bar Logo" />

# Antigravity Usage Bar

**面向 Windows 版 Google Antigravity（2.0+ / 2.43.1）的原生级额度监控、消耗归因与本机估算插件**

<p align="center">
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar/releases"><img height="20" src="https://img.shields.io/github/v/release/DrFanghaiz/antigravity-usage-bar?style=flat-square&color=2f75c3&label=Release" alt="Release" /></a>&nbsp;
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar/releases"><img height="20" src="https://img.shields.io/badge/Platform-Windows-0078D6?style=flat-square" alt="Platform Windows" /></a>&nbsp;
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar"><img height="20" src="https://img.shields.io/badge/Antigravity-2.43.1-181a1f?style=flat-square" alt="Antigravity 2.43.1" /></a>&nbsp;
  <a href="https://nodejs.org/"><img height="20" src="https://img.shields.io/badge/Node-%3E%3D22.13-339933?style=flat-square" alt="Node >= 22.13" /></a>&nbsp;
  <a href="package.json"><img height="20" src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square" alt="TypeScript Strict" /></a>&nbsp;
  <a href="#隐私与安全"><img height="20" src="https://img.shields.io/badge/Privacy-Local%20Read--Only-16a34a?style=flat-square" alt="Local Read-Only" /></a>
</p>

**简体中文** | [English](README.en.md)

[核心功能展示](#核心功能展示) | [功能一览](#功能一览) | [看板预览](#看板预览) | [快速安装](#快速安装) | [估算与自校准](#额度估算与自校准) | [隐私与安全](#隐私与安全) | [开发与构建](#开发与构建) | [常见问题](#常见问题)

</div>

<br />

## 核心功能展示

> **聊天页原生内嵌（① 会话顶栏胶囊 · ② 毛玻璃悬浮详情卡 · ③ 回复底栏单轮估算）** — 图中蓝色虚线标注处均为插件无侵入注入的原生组件，自动同步 Antigravity 浅/深色主题：顶栏实时显示 `5h · 周` 双窗消耗，点击展开毛玻璃详情卡（`5h / 周 / 双显` 切换、思考 Token 占比与分模型成本），每轮回复底栏内嵌单轮消耗估算且支持点击展开本轮完整明细。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/inline-chat-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/inline-chat-light.png" />
    <img src="docs/assets/inline-chat-light.png" alt="Antigravity Usage Bar 核心功能展示：会话顶栏胶囊、悬浮详情卡与回复底栏单轮估算（自适应浅深色）" width="100%" />
  </picture>
</p>

---

## 功能一览

| 模块 | 展示位置 | 核心能力 |
| :--- | :--- | :--- |
| **会话顶栏胶囊与悬浮详情卡** | 对话面包屑右侧 | 实时显示当前会话 `5h · 周` 消耗估算，并在低额度或高消耗/低缓存上下文时变色与预警（`!`）；点击弹出毛玻璃悬浮详情卡，支持 **`5h` / `周` / `双显`** 即时切换，呈现 Token、**思考 Token（Thinking Tokens）及占比**、API 等值、请求数与分模型明细 |
| **回复底栏单轮估算与浮层** | 每轮回复底部原生操作栏 | 锚定于回复底栏（`复制 / 赞 / 踩 / 时间` 同行右侧），覆盖单段工具链、多段汇报、气泡模式与无用户输入特殊会话，通过 `[data-step-index]` 免疫虚拟滚动偏移，生成中带脉冲指示；点击弹出本轮详情卡（含思考 Token、缓存命中率、子代理占比、上下文预警与分模型拆分） |
| **侧栏入口与主题同步** | 左侧栏顶层入口 | 稳态挂载于 Powertools 之前，右侧实时显示最低池剩余百分比徽章与悬停多池 ETA；检测到新版本时旁挂可点击“更新”胶囊直达设置页；打开内嵌看板时自动同步 Antigravity 宿主浅/深色主题 |
| **概览看板** | 左侧栏 **Usage Bar → 概览** | Apple 风格三指标卡（本机 `5h / 周` 双窗估算、累计 Token 含缓存命中率/思考 Token/近 7 天环比 WoW、API 等值费用 + Sparkline 趋势图）；**水平进度条实时剩余额度卡**（含 `5h 窗口` / `周额度受限` 标识、重置倒计时与耗尽 ETA）及独立**近 7 天滚动周额度估算卡**；模型分布、每日堆叠柱状图与近 32 周热力图（支持 `Token / 请求 / 费用` 切换、单日模型过滤与单日下钻）；顶栏支持 **Markdown / CSV / JSON** 报表导出 |
| **明细与采样** | 左侧栏 **Usage Bar → 明细与采样** | 分模型非缓存输入/缓存读取/输出（含思考 Token 占比）/总计与占比微条；自动合并子代理后的**高消耗会话排行**（可读会话标题、关键词搜索、按 Token/费用/最近活跃/请求数排序、展开全部与点击直达对话）；基于官方 `GetUserStatus` 的**账号采样变化**、跨重置自动分段与**交互式阶梯折线图（悬停十字准线与时间线 Tooltip）** |
| **基准与设置** | 左侧栏 **Usage Bar → 基准与设置** | 支持 `AI Pro` / `AI Ultra 5×` / `AI Ultra 20×`（自动识别或手动指定）、主估算窗口与内联显示模式、低额度预警阈值（`关闭 / 10% / 20% / 30%`）、中英语言、**未计价模型自定义 API 单价**；**ModelDial 套餐基准表（2026-12-18 快照）**与在线同步；**分模型 Ridge 回归自校准视图（中位误差、分模型 `5h / 周` 系数与分段明细 + 一键重置）**；**Fail-closed SHA-256 GitHub 更新器（失败自动回滚）**与精细化 CDP 诊断引导（兼容 HTTP/HTTPS 本地页目标） |
| **故障降级与多账号隔离** | 全插件生命周期 | 采样、偏好与校准参数按**账号哈希**严格隔离；检测到多账号共存时在周额度卡透明提示；读取失败仅保留同账号上次成功快照并标为“数据已过期”；退出登录立即清空旧账号状态 |

---

## 看板预览

> 下方截图均随系统 / GitHub 浅深色主题自动切换，展示 `v2.43.1` 全功能看板真实界面：

<p align="center">
  <strong>概览看板（双 5h / 周额度 · Thinking Tokens · 周环比 · 32 周热力图）</strong>
</p>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/overview-light.png" />
    <img src="docs/assets/overview-light.png" alt="Antigravity Usage Bar 概览看板（自适应浅深色）" width="100%" />
  </picture>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><strong>明细与采样（思考 Token / 会话检索 / 时间线 Tooltip）</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/details-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/details-light.png" />
        <img src="docs/assets/details-light.png" alt="明细与采样页" width="100%" />
      </picture>
    </td>
    <td width="50%" valign="top">
      <p align="center"><strong>基准与设置（自定义费率 / Ridge 分模型校准 / 更新器）</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/settings-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/settings-light.png" />
        <img src="docs/assets/settings-light.png" alt="基准与设置页" width="100%" />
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

1. 前往 [GitHub Releases](https://github.com/DrFanghaiz/antigravity-usage-bar/releases/latest) 下载最新版 **`antigravity-usage-bar-v2.43.1.zip`**（可对照同 Release 附带的 `checksums.txt` 核验 SHA-256）。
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

- **插件内一键升级**：打开 **Usage Bar → 基准与设置 → 插件版本与更新**，点击 **检查更新**；发现新版本后直接点击 **一键更新到 v...**，Sidecar 会强制拉取并验证 `checksums.txt` / Release `SHA-256` 校验和（fail-closed：校验信息不可用或不匹配时中止更新）、备份旧版本（失败时自动回滚至 `backup-prev`）、解压并热重启。
- **侧栏与聊天页原生注入说明**：核心看板可在 **Customizations → Plugins** 直接打开；而左侧栏 **Usage Bar** 入口、侧栏余量徽章、会话顶栏胶囊、悬浮详情卡与回复底栏单轮估算依赖本机 CDP 调试端口（`%APPDATA%\Antigravity\DevToolsActivePort`，兼容 HTTP/HTTPS 本地页目标）。若显示未检测到调试端口或端口不可达，设置页会直接展示诊断状态与 `--remote-debugging-port=0` 一键复制引导，添加至 Antigravity 桌面快捷方式目标末尾后重启即可。

---

## 额度估算与自校准

插件通过四层管线确保本地推算尽可能贴近 Antigravity 真实扣额逻辑：

1. **只读本地轨迹聚合**：以只读模式（`PRAGMA query_only=ON`）解析 `~/.gemini/antigravity/conversations/*.db` 与关联子代理库中的步进记录、Token、**Thinking Tokens** 与内部 `modelSlug`，支持 `requestId` 去重、WAL 增量读取、压缩步数（Compaction）、无 `USER_INPUT` 特殊会话自动合成 turn 0，以及子代理归属到父轮次。
2. **ModelDial 双维上限与定价覆盖**：内置 [ModelDial](https://modeldial.com/subscriptions?period=week&view=insights) 2026-12-18 套餐基准并支持在线同步，兼容 Gemini 4 代号规范化（Neon / Helium / Hydrogen / Carbon / Argon）、Claude 5.5 / 4.6 定价与用户自定义模型单价；缺少直接基准时自动按同池 API 等值推算并标出 `≈` 或 `(部分)`。
3. **分模型 Ridge 回归自校准引擎**：后台持续记录官方 `GetUserStatus` 实时采样，自动裁剪尾部量化平台期与跨重置边界，在 `CalibrationEngine` 中同时拟合全池与**分模型 `5h / 周` 比例系数（Ridge 回归）**；设置页透明展示拟合中位误差、分模型系数表与最近分段明细，并支持一键重置校准起点。
4. **单轮精确锚定**：通过 `turnStartStepIndices` 与 Antigravity 渲染节点上的 `[data-step-index]` 建立直接映射，避免超长对话虚拟滚动或中间折叠块造成轮次错配。

---

## 隐私与安全

| 防护机制 | 具体实现 |
| :--- | :--- |
| **只读本地数据库** | 对 `conversations/*.db` 全程使用 `readOnly: true` 与 `query_only=ON`，绝不写入或篡改 Antigravity 数据库 |
| **零正文与零凭证落盘** | 仅提取 Token 计数（含思考 Token）、模型标识与时间戳等数值指标，**绝不读取或存储**聊天正文、系统提示词、源码内容或账号凭据 |
| **多账号哈希隔离** | 所有历史采样、偏好配置与自校准系数均按 `accountHash` 独立存放，切号或登出立即隔离/清空前号视图 |
| **受限更新源与 Fail-Closed 校验** | 内置更新器强制校验 HTTPS 与 GitHub 官方域名（`github.com` / `*.githubusercontent.com` / `objects.githubusercontent.com`），解压前强制验证 `checksums.txt` / Release `SHA-256`（缺失或拉取失败即拒绝安装），覆盖前自动备份并在异常时回滚 |

---

## 开发与构建

```powershell
npm install            # 安装依赖
npm test               # TypeScript 类型检查 + 32 项单元测试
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
│   ├── native/                     # CDP 注入端（侧栏入口 / 顶栏胶囊 / 悬浮详情卡 / 回复底栏估算）
│   ├── server/                     # 核心统计、ModelDial、定价、Ridge 自校准、更新器与 MCP 服务
│   ├── shared/                     # 共享数据结构、类型定义与中英国际化文案
│   ├── sidecar/                    # Sidecar HTTP + Web UI + CDP Host 守护进程
│   └── ui/                         # Usage Bar 三分页 Apple 风格可视化面板与样式表
└── tests/                          # Node 内置 test runner 单元测试（32/32）
```

</details>

---

## 常见问题

<details>
<summary><strong>为什么装好之后没有在左侧栏看到 Usage Bar 或聊天页没有显示额度？</strong></summary>

请先打开 **Usage Bar**（可通过 **Customizations → Plugins** 进入），切到 **基准与设置** 查看 **聊天页注入 (CDP)** 诊断状态：
- 若显示 **未检测到调试端口** 或 **调试端口不可达**：说明当前 Antigravity 未开启 `--remote-debugging-port`。请右键 Antigravity 桌面快捷方式 → 属性 → 在“目标”末尾加空格和 `--remote-debugging-port=0`，完全退出并重新打开 Antigravity 即可。
- 若显示 **已连接** 但左侧栏还没出现：可尝试切换一次会话或重启 Antigravity 让页面完成首次 DOM 挂载。

</details>

<details>
<summary><strong>额度估算前面带 <code>≈</code> 或末尾带 <code>(部分)</code> 是什么意思？</strong></summary>

- **`≈`（间接推算）**：当前使用的新模型或特定模型尚未在 ModelDial 中录得直接 Token 基准，插件自动按同配额池的 API 等值消费比例换算得出区间。
- **`(部分)`**：本统计周期或该轮对话中包含尚未录入价格/基准的模型消耗，因此实际真实消耗可能略高于当前已统计范围；未计价模型可在 **基准与设置 → 自定义模型 API 单价** 中手动补充费率。

</details>

<details>
<summary><strong>如何彻底卸载本插件？</strong></summary>

- 若保留有仓库源码，在根目录运行 `npm run uninstall:local` 即可清理安装目录；
- 或者直接删除 `%USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\` 并在重启 Antigravity 后清理 `%USERPROFILE%\.gemini\antigravity\plugin_data\antigravity-usage-bar\`。

</details>
