<div align="center">

<img src="assets/logo.svg" width="80" height="80" alt="Antigravity Usage Bar Logo" />

# Antigravity Usage Bar

**Native Quota Tracking, Usage Analytics & Local Estimator for Google Antigravity 2.0 on Windows**

<p align="center">
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar/releases"><img height="20" src="https://img.shields.io/github/v/release/DrFanghaiz/antigravity-usage-bar?style=flat-square&color=2f75c3&label=Release" alt="Release" /></a>&nbsp;
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar/releases"><img height="20" src="https://img.shields.io/badge/Platform-Windows-0078D6?style=flat-square" alt="Platform Windows" /></a>&nbsp;
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar"><img height="20" src="https://img.shields.io/badge/Antigravity-2.0-181a1f?style=flat-square" alt="Antigravity 2.0" /></a>&nbsp;
  <a href="https://nodejs.org/"><img height="20" src="https://img.shields.io/badge/Node-%3E%3D22.13-339933?style=flat-square" alt="Node >= 22.13" /></a>&nbsp;
  <a href="package.json"><img height="20" src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square" alt="TypeScript Strict" /></a>&nbsp;
  <a href="#privacy--security"><img height="20" src="https://img.shields.io/badge/Privacy-Local%20Read--Only-16a34a?style=flat-square" alt="Local Read-Only" /></a>
</p>

[简体中文](README.md) | **English**

[Features](#features) | [Screenshots](#screenshots) | [Installation](#installation) | [How Estimation Works](#how-estimation-works) | [Privacy & Security](#privacy--security) | [Development](#development) | [FAQ](#faq)

</div>

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/overview-light.png" />
    <img src="docs/assets/overview-light.png" alt="Antigravity Usage Bar Overview Dashboard" width="100%" />
  </picture>
</p>

> Seamlessly blends into **Google Antigravity 2.0** (light & dark themes): adds a top-level **Usage Bar** sidebar workspace, a live per-conversation header pill with model breakdown popover, and clean per-turn quota estimates aligned directly inside each completed reply's bottom action toolbar.

---

## Features

| Surface | Entry Point | What It Provides |
| :--- | :--- | :--- |
| **Overview Dashboard** | Sidebar **Usage Bar → Overview** | Local quota burn estimate (`5h` & `weekly`), cumulative tokens with cache-hit ratio, API equivalent USD, and sparklines; 32-week activity heatmap (`Tokens / Requests / Cost` + single-day drill-down); **SVG ring-gauge quota pools**, reset countdowns, burn rate (`pp/h`) & depletion ETA; top-bar **Markdown / CSV / JSON** report export |
| **Details & Sampling** | Sidebar **Usage Bar → Details** | Full per-model breakdown (uncached input, cache read, output, inline share bar); **high-usage conversation ranking** resolving human-readable titles from `conversation_summaries.db` with click-to-jump navigation; **`GetUserStatus` sampling deltas**, cross-reset segments & **SVG quota history step-line chart** |
| **Benchmarks & Settings** | Sidebar **Usage Bar → Settings** | Plan selector (`AI Pro`, `AI Ultra 5×`, `AI Ultra 20×`, or auto-detect), low-quota alert threshold (`Off / 10% / 20% / 30%`), UI language (`Auto / 中文 / English`), primary window & inline display preferences; **ModelDial benchmark table** & sync; **multi-pool & weekly self-calibration log + reset**; **SHA-256 verified GitHub updater with auto-rollback & inline CDP flag guide** |
| **Sidebar Badge & Pill** | Sidebar entry & breadcrumb bar | Live minimum remaining % pill inside the sidebar **Usage Bar** entry with multi-pool hover ETA tooltip, plus a clickable **Update / New** pill when a newer Release is available (jumps straight to Settings); active-chat header pill showing live `5h / Weekly` burn with low-quota color highlights and click-to-open **`5h` / `Weekly` / `Both`** breakdown popover |
| **Per-Turn Button & Card** | Reply bottom toolbar | Anchored cleanly inside Antigravity's native `[data-testid="cascade-system-message-toolbar"]` across single-step, multi-progress, direct text, and bubble-mode replies via `[data-step-index]`; clicking any turn estimate opens `#antibar-turn-popover` with tokens, cache hit rate, subagent share, API cost & model split |
| **Isolation & Failover** | Plugin lifecycle | Samples, preferences, and calibration factors are strictly keyed by **account hash**; read errors fall back only to same-account cached snapshots ("Stale"), and signing out clears previous account views immediately |

---

## Screenshots

> Every screenshot automatically adapts to your GitHub light or dark theme preference:

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><strong>Details &amp; Sampling</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/details-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/details-light.png" />
        <img src="docs/assets/details-light.png" alt="Details and Sampling View" width="100%" />
      </picture>
    </td>
    <td width="50%" valign="top">
      <p align="center"><strong>Benchmarks, Calibration &amp; Updater</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/settings-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/settings-light.png" />
        <img src="docs/assets/settings-light.png" alt="Benchmarks and Settings View" width="100%" />
      </picture>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <p align="center"><strong>Native Chat Integration (Header Pill + Popover + Bottom Toolbar Estimate)</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/inline-chat-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/inline-chat-light.png" />
        <img src="docs/assets/inline-chat-light.png" alt="Native Chat Integration" width="100%" />
      </picture>
    </td>
  </tr>
</table>

---

## Installation

> [!TIP]
> **Recommended: AI 1-Click Install**
> Paste this prompt into Antigravity (or any Coding Agent with shell tools) to download, deploy, and verify automatically (agent spec in [docs/INSTALL_AGENT.md](docs/INSTALL_AGENT.md)):

```text
Please install Antigravity Usage Bar from https://github.com/DrFanghaiz/antigravity-usage-bar . Read README.md and docs/INSTALL_AGENT.md first. Prefer downloading and extracting the latest GitHub Release ZIP package to %USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\ (or clone and run npm install && npm run build && npm run install:local if Release download is unavailable). Keep existing plugins, account settings, and chat history untouched, and do not force-kill the running client. Report the installed plugin.json version and DevToolsActivePort status when done.
```

<details>
<summary><strong>Option B: Manual Offline ZIP Install (No Build Tools Required)</strong></summary>

1. Download **`antigravity-usage-bar-v2.42.0.zip`** from the [latest GitHub Release](https://github.com/DrFanghaiz/antigravity-usage-bar/releases/latest).
2. Extract the archive contents directly into:
   ```text
   %USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\
   ```
3. Confirm `plugin.json` and `sidecars\usage-bar\sidecar.json` exist in that folder, then restart Antigravity once.

</details>

<details>
<summary><strong>Option C: Clone &amp; Build from Source</strong></summary>

Requires **Windows** and **Node.js `>= 22.13`** (for built-in `node:sqlite`).

```powershell
git clone https://github.com/DrFanghaiz/antigravity-usage-bar.git
cd antigravity-usage-bar
npm install
npm test
npm run build
npm run install:local
```

</details>

### In-App Updates & Native Chat Injection

- **Built-in 1-Click Updater**: Open **Usage Bar → Settings → Check Update**; when a newer GitHub Release exists, click **Update to v...** to verify the ZIP's `SHA-256` checksum, back up the prior install (with automatic rollback on error), extract, and hot-restart the sidecar.
- **Native Sidebar & Chat Overlays**: The dashboard works out of the box via **Customizations → Plugins**, while the top-level sidebar button, live quota pill, breadcrumb pill, and bottom toolbar estimates attach through `%APPDATA%\Antigravity\DevToolsActivePort`. When no debug port is detected, Settings renders an inline card with a one-click copy button for `--remote-debugging-port=0`.

---

## How Estimation Works

1. **Read-Only Trajectory Aggregation**: Reads `~/.gemini/antigravity/conversations/*.db` (`PRAGMA query_only=ON`), deduplicates `requestId`, folds compaction steps and child subagent trajectories into their parent turn, and computes exact token & public API equivalent costs.
2. **ModelDial Dual-Dimension Bounds**: Combines [ModelDial](https://modeldial.com/subscriptions?period=week&view=insights) plan benchmarks (token & API USD ceilings) with heavy-tier scaling, clearly annotating indirect pool conversions (`≈`) or unbenchmarked models (`partial`).
3. **Multi-Pool & Weekly Self-Calibration Engine**: Continuously samples official `GetUserStatus` quota percentages across clean reset segments, calibrating both `5h` and `weekly` multipliers (`factor5h`, `factorWeekly`) across quota pools, with an inspectable segment log and one-click calibration reset in Settings.
4. **Exact Virtualized Turn Mapping**: Maps `[data-step-index]` attributes from Antigravity's rendered response blocks against `turnStartStepIndices` so long scrolled chats never misalign turn numbers.

---

## Privacy & Security

| Safeguard | Implementation |
| :--- | :--- |
| **Strict Read-Only SQLite** | Opens Antigravity databases with `readOnly: true` and `PRAGMA query_only=ON`; never modifies chat history |
| **Zero Prompts or Credentials** | Only numeric token counts, model names, and timestamps are read; chat text, prompts, code, and auth tokens are never stored |
| **Per-Account Hash Isolation** | Samples, preferences, and calibration state are partitioned by `accountHash` and cleared immediately on logout |
| **Trusted HTTPS & SHA-256 Integrity** | In-app updater strictly restricts downloads to `https:` on `github.com` / `*.githubusercontent.com`, verifies `checksums.txt` / Release `SHA-256` before unpacking, and auto-restores `backup-prev` on failure |

---

## Development

```powershell
npm install            # Install dependencies
npm test               # TypeScript check + 26 unit tests (node:test)
npm run build          # Bundle MCP server, sidecar, native injector & UI to dist/
npm run package        # Build release ZIP + SHA-256 digest
npm run install:local  # Deploy locally to %USERPROFILE%\.gemini\config\plugins\
npm run uninstall:local # Remove local plugin installation
```

<details>
<summary><strong>Repository Structure</strong></summary>

```text
├── assets/logo.svg                 # Plugin icon SVG
├── docs/
│   ├── assets/                     # Light/dark adaptive README screenshots
│   └── INSTALL_AGENT.md            # Automated AI Agent install spec
├── scripts/                        # Build, package, install & uninstall scripts
├── src/
│   ├── native/                     # CDP page injection (sidebar, breadcrumb pill, reply toolbar)
│   ├── server/                     # Usage reader, ModelDial, pricing, calibration, updater & MCP server
│   ├── shared/                     # Shared TypeScript contracts & zh/en localization
│   ├── sidecar/                    # Local HTTP sidecar, dashboard host & CDP bridge
│   └── ui/                         # 3-tab dashboard controller, styling & web bundles
└── tests/                          # Unit tests (26/26 passing)
```

</details>

---

## FAQ

<details>
<summary><strong>Why do I not see the sidebar button or inline estimates after installing?</strong></summary>

Open **Usage Bar** via **Customizations → Plugins**, go to **Settings**, and check **CDP Chat Injection**:
- If it reports **No debugging port detected**, append `--remote-debugging-port=0` to the end of your Antigravity shortcut target, quit Antigravity completely, and launch again.
- If it reports **Connected** right after first install, switch conversations once or reload Antigravity so the page mounts cleanly.

</details>

<details>
<summary><strong>What do <code>≈</code> and <code>(partial)</code> mean in quota estimates?</strong></summary>

- **`≈`**: Estimated indirectly via shared quota pool API-equivalent ratios when a model lacks a direct token benchmark in ModelDial.
- **`partial`**: The selected range or turn includes requests from models without public pricing or benchmark data, so actual quota consumption may be slightly higher.

</details>

<details>
<summary><strong>How do I uninstall cleanly?</strong></summary>

Run `npm run uninstall:local` from the cloned repository, or delete `%USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\` (and optionally `%USERPROFILE%\.gemini\antigravity\plugin_data\antigravity-usage-bar\`).

</details>
