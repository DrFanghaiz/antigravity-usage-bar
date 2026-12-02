# Antigravity Usage Bar

面向 **Windows 版 Google Antigravity 2.0 桌面端** 的账号额度变化统计与本机额度估算插件（TypeScript 实现，贴合 Antigravity 2.0 原生浅深色视觉体系）。

## AI 一键安装

把下面这段提示词直接发送给 Antigravity、Claude Code、Codex 或 Cursor，即可自动完成下载、安装与环境核对（详细步骤见 [docs/INSTALL_AGENT.md](docs/INSTALL_AGENT.md)）：

```text
请帮我安装 Antigravity Usage Bar：https://github.com/DrFanghaiz/antigravity-usage-bar 。先阅读 README.md 和 docs/INSTALL_AGENT.md，优先从最新 GitHub Release 下载离线 ZIP 包解压安装到 %USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\（若无法下载 Release 则克隆源码并执行 npm install && npm run build && npm run install:local）。保留其他插件、账户设置和聊天记录，不要强制退出当前客户端。安装后核对 plugin.json 版本及 DevToolsActivePort 状态并告诉我结果。
```

## 核心功能

1. **Usage Bar 顶层侧栏入口与详情面板（点击侧栏 `Usage Bar` 打开）**
   - 直接挂载于侧栏顶层，沿用 Antigravity 2.0 原生字体、配色与浅深主题变量。
   - **概览 / 模型与会话 / 额度与采样 / 设置** 四分页布局：
     - **核心指标卡**：本机额度估算（支持 `5h` 与 `周` 窗口）、累计 Token（含缓存命中率）、API 等值费用，每张卡片附带当前区间真实趋势折线图。
     - **近 32 周用量热力图**：按周对齐展示每日活跃度，支持切换 `Token / 请求 / 费用` 维度。
     - **实时剩余额度与模型分布**：展示官方共享额度池剩余百分比、重置倒计时、Token 构成与按模型占比；并在「模型与会话」页提供完整模型明细与合并子代理后的高消耗会话排行。
     - **账号采样变化**：记录官方 `GetUserStatus` 实时数值采样，跨重置自动分段并标记缺口。
   - **区间与基准**：支持 `10 分钟` / `今日` / `本周` / `近 30 天` / `自选` 区间；对接 [ModelDial](https://modeldial.com/subscriptions?period=week&view=insights) 公开套餐基准（支持切换 `AI Pro` / `AI Ultra 5×` / `AI Ultra 20×`）。
2. **会话级额度估算徽章（会话顶部标题栏）**
   - 在当前会话面包屑栏旁同时展示 `5h` 与 `周额度` 估算，点击弹出双栏卡片、按模型消耗明细，并支持 **`5h` / `周` / `双显`** 一键切换。
3. **单轮回复额度估算（`用时` 旁）**
   - 在每轮回复的原生 `用时` 行右侧内联显示该轮 `5h / 周` 估算，并与会话浮层的显示模式实时联动。
4. **账号隔离、隐私与故障降级**
   - 只读解析 `~/.gemini/antigravity/conversations/*.db` 数值计数与时间，不保存聊天正文或凭证；采样与偏好按账号哈希隔离；读取失败仅保留同一账号上次成功结果并标为“数据已过期”，登出时立即清空旧账号数据。

## 构建、测试与安装

```powershell
npm install
npm test
npm run build
npm run package
npm run install:local
```

离线发布包位于 `dist/antigravity-usage-bar-v2.0.0.zip`，解压至 `%USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\` 即可在 **Customizations → Plugins** 管理，点击 **Usage Bar** 展开详情页；卸载可执行 `npm run uninstall:local`。
