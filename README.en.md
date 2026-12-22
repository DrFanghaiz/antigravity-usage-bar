<div align="center">

<img src="assets/logo.svg" width="80" height="80" alt="Antigravity Usage Bar Logo" />

# Antigravity Usage Bar

**Native Quota Tracking, Usage Analytics & Local Estimator for Google Antigravity (2.0+ / 2.42.0) on Windows**

<p align="center">
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar/releases"><img height="20" src="https://img.shields.io/github/v/release/DrFanghaiz/antigravity-usage-bar?style=flat-square&color=2f75c3&label=Release" alt="Release" /></a>&nbsp;
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar/releases"><img height="20" src="https://img.shields.io/badge/Platform-Windows-0078D6?style=flat-square" alt="Platform Windows" /></a>&nbsp;
  <a href="https://github.com/DrFanghaiz/antigravity-usage-bar"><img height="20" src="https://img.shields.io/badge/Antigravity-2.42.0-181a1f?style=flat-square" alt="Antigravity 2.42.0" /></a>&nbsp;
  <a href="https://nodejs.org/"><img height="20" src="https://img.shields.io/badge/Node-%3E%3D22.13-339933?style=flat-square" alt="Node >= 22.13" /></a>&nbsp;
  <a href="package.json"><img height="20" src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=flat-square" alt="TypeScript Strict" /></a>&nbsp;
  <a href="#privacy--security"><img height="20" src="https://img.shields.io/badge/Privacy-Local%20Read--Only-16a34a?style=flat-square" alt="Local Read-Only" /></a>
</p>

[简体中文](README.md) | **English**

[Core Highlights](#core-highlights) | [Features](#features) | [Dashboard Previews](#dashboard-previews) | [Installation](#installation) | [How Estimation Works](#how-estimation-works) | [Privacy & Security](#privacy--security) | [Development](#development) | [FAQ](#faq)

</div>

<br />

## Core Highlights

> **Native Chat Integration (① Header Pill · ② Frosted-Glass Popover · ③ Bottom Toolbar Per-Turn Estimate)** — The three blue dashed callouts highlight what Antigravity Usage Bar injects natively into your chat view (with automatic light & dark theme sync): a live `5h · Wk` conversation pill, a clickable breakdown popover (`5h / Wk / Both`, Thinking Token share & per-model cost), and a clickable per-turn estimate anchored directly inside each reply's bottom action bar.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/inline-chat-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/inline-chat-light.png" />
    <img src="docs/assets/inline-chat-light.png" alt="Antigravity Usage Bar Core Highlights: Header Pill, Floating Popover, and Bottom Toolbar Per-Turn Estimate" width="100%" />
  </picture>
</p>

---

## Features

| Surface | Entry Point | What It Provides |
| :--- | :--- | :--- |
| **Header Pill & Floating Popover** | Conversation breadcrumb bar | Live `5h · Wk` burn pill with low-quota and context-alert (`!`) indicators; clicking opens a frosted-glass breakdown card with **`5h` / `Wk` / `Both`** switching, total tokens, **Thinking Tokens & share**, API equivalent USD, request count, and per-model cost split |
| **Per-Turn Toolbar & Detail Card** | Reply bottom toolbar | Anchored cleanly inside each reply's native bottom action bar (`Copy / Upvote / Downvote / Timestamp`) across single-step, multi-progress, bubble-mode, and userless special chats via `[data-step-index]`, with a live pulsing dot while streaming; clicking opens a per-turn breakdown card with Thinking Tokens, cache hit rate, subagent share, context alerts, API cost & model split |
| **Sidebar Entry & Theme Sync** | Top-level sidebar entry | Positioned cleanly ahead of Powertools with a live minimum remaining % badge, multi-pool hover ETA tooltip, and a clickable **New** update pill jumping straight to Settings; embedded dashboard automatically syncs with Antigravity's host light/dark theme |
| **Overview Dashboard** | Sidebar **Usage Bar → Overview** | Apple-inspired KPI cards (`5h / weekly` local estimate, cumulative tokens with cache hit, Thinking Tokens & 7-day WoW delta, API equivalent USD + sparklines); **live horizontal progress-bar quota cards** (`5h` / `Weekly capped` badges, reset countdowns & burn ETA) plus a dedicated **7-day rolling Weekly Quota Estimate card**; model breakdown, daily stacked bars, 32-week activity heatmap (`Tokens / Requests / Cost`, single-day model filtering & drill-down); top-bar **Markdown / CSV / JSON** export |
| **Details & Sampling** | Sidebar **Usage Bar → Details** | Full per-model breakdown (uncached input, cache read, output with Thinking Token share, inline share bar); **high-usage conversation ranking** with human-readable titles, live title search, sort selector (`Tokens / Cost / Most Recent / Reqs`), expand-all toggle & click-to-jump navigation; **`GetUserStatus` sampling deltas**, cross-reset segments & **interactive step-line quota chart with crosshair hover tooltip** |
| **Benchmarks & Settings** | Sidebar **Usage Bar → Settings** | Plan selector (`AI Pro`, `AI Ultra 5×`, `AI Ultra 20×`, or auto-detect), primary window & inline display mode, low-quota threshold (`Off / 10% / 20% / 30%`), UI language (`Auto / 中文 / English`), **custom API rates for unpriced models**; **ModelDial benchmark table (2026-12-18 snapshot)** & live sync; **per-model Ridge self-calibration view** (median error, per-model `5h / weekly` factors, segment log & reset); **fail-closed SHA-256 GitHub updater with auto-rollback** & granular CDP diagnostics (supporting HTTP/HTTPS localhost hub targets) |
| **Isolation & Failover** | Plugin lifecycle | Samples, preferences, and calibration state are strictly keyed by **account hash**; displays a transparent note on the weekly card when multiple accounts share local chat DBs; read errors fall back only to same-account cached snapshots ("Stale"), and signing out clears previous account views immediately |

---

## Dashboard Previews

> Every screenshot automatically adapts to your GitHub light or dark theme preference, captured from `v2.42.0`:

<p align="center">
  <strong>Overview Dashboard (Dual 5h / Weekly Quota · Thinking Tokens · 7d WoW · 32-Week Heatmap)</strong>
</p>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/overview-light.png" />
    <img src="docs/assets/overview-light.png" alt="Antigravity Usage Bar Overview Dashboard" width="100%" />
  </picture>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <p align="center"><strong>Details &amp; Sampling (Thinking Tokens / Search / Timeline Tooltip)</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/details-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/details-light.png" />
        <img src="docs/assets/details-light.png" alt="Details and Sampling View" width="100%" />
      </picture>
    </td>
    <td width="50%" valign="top">
      <p align="center"><strong>Benchmarks &amp; Settings (Custom Rates / Ridge Calibration / Updater)</strong></p>
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/settings-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="docs/assets/settings-light.png" />
        <img src="docs/assets/settings-light.png" alt="Benchmarks and Settings View" width="100%" />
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

1. Download **`antigravity-usage-bar-v2.42.0.zip`** from the [latest GitHub Release](https://github.com/DrFanghaiz/antigravity-usage-bar/releases/latest) (optionally verify its SHA-256 against the attached `checksums.txt`).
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

- **Built-in 1-Click Updater**: Open **Usage Bar → Settings → Check Updates**; when a newer GitHub Release exists, click **Update to v...** to fetch and verify the ZIP's `SHA-256` checksum from `checksums.txt` / Release notes (**fail-closed**: aborts if checksum verification cannot complete), back up the prior install (with automatic rollback on error), extract, and hot-restart the sidecar.
- **Native Sidebar & Chat Overlays**: The dashboard works out of the box via **Customizations → Plugins**, while the top-level sidebar entry, live quota pill, header pill, floating popover, and bottom toolbar estimates attach through the local CDP debug port via `%APPDATA%\Antigravity\DevToolsActivePort` (supporting both HTTP and HTTPS localhost hub targets). When no debug port is detected or reachable, Settings shows granular diagnostics and a one-click copy button for `--remote-debugging-port=0`.

---

## How Estimation Works

1. **Read-Only Trajectory Aggregation**: Reads `~/.gemini/antigravity/conversations/*.db` (`PRAGMA query_only=ON`) with incremental WAL support, deduplicates `requestId`, tracks **Thinking Tokens** and `modelSlug` fallbacks, synthesizes turn 0 for userless special chats, folds compaction steps and child subagent trajectories into their parent turn, and computes exact token & public API equivalent costs.
2. **ModelDial Dual-Dimension Bounds & Pricing**: Bundles the verified 2026-12-18 [ModelDial](https://modeldial.com/subscriptions?period=week&view=insights) plan snapshot with live sync, supports versionless Gemini 4 codenames (Neon / Helium / Hydrogen / Carbon / Argon), Claude 5.5 / 4.6 pricing, and custom user-defined rates, clearly annotating indirect pool conversions (`≈`) or unbenchmarked models (`Partial`).
3. **Per-Model Ridge Self-Calibration Engine**: Continuously samples official `GetUserStatus` quota percentages across clean reset segments, trims trailing quantization plateaus, and fits both pool-wide and **per-model Ridge regression factors (`5h` & `weekly`)**, exposing median relative error, per-model factor tables, segment logs, and one-click reset in Settings.
4. **Exact Virtualized Turn Mapping**: Maps `[data-step-index]` attributes from Antigravity's rendered response blocks against `turnStartStepIndices` so long scrolled chats never misalign turn numbers.

---

## Privacy & Security

| Safeguard | Implementation |
| :--- | :--- |
| **Strict Read-Only SQLite** | Opens Antigravity databases with `readOnly: true` and `PRAGMA query_only=ON`; never modifies chat history |
| **Zero Prompts or Credentials** | Only numeric token counts (including Thinking Tokens), model identifiers, and timestamps are read; chat text, prompts, code, and auth tokens are never stored |
| **Per-Account Hash Isolation** | Samples, preferences, and calibration state are partitioned by `accountHash` and cleared immediately on logout |
| **Trusted HTTPS & Fail-Closed SHA-256** | In-app updater strictly restricts downloads to `https:` on `github.com` / `*.githubusercontent.com` / `objects.githubusercontent.com`, refuses installation if `checksums.txt` / Release `SHA-256` cannot be fetched or verified, and auto-restores `backup-prev` on failure |

---

## Development

```powershell
npm install            # Install dependencies
npm test               # TypeScript check + 32 unit tests (node:test)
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
│   ├── native/                     # CDP page injection (sidebar, header pill, popover, reply toolbar)
│   ├── server/                     # Usage reader, ModelDial, pricing, Ridge calibration, updater & MCP server
│   ├── shared/                     # Shared TypeScript contracts & zh/en localization
│   ├── sidecar/                    # Local HTTP sidecar, dashboard host & CDP bridge
│   └── ui/                         # 3-tab Apple-inspired dashboard controller, styling & web bundles
└── tests/                          # Unit tests (32/32 passing)
```

</details>

---

## FAQ

<details>
<summary><strong>Why do I not see the sidebar button or inline estimates after installing?</strong></summary>

Open **Usage Bar** via **Customizations → Plugins**, go to **Settings**, and check **Chat Injection (CDP)** diagnostics:
- If it reports **Debug port not found** or **Debug port unreachable**, append `--remote-debugging-port=0` to the end of your Antigravity shortcut target, quit Antigravity completely, and launch again.
- If it reports **Connected** right after first install, switch conversations once or reload Antigravity so the page mounts cleanly.

</details>

<details>
<summary><strong>What do <code>≈</code> and <code>(Partial)</code> mean in quota estimates?</strong></summary>

- **`≈`**: Estimated indirectly via shared quota pool API-equivalent ratios when a model lacks a direct token benchmark in ModelDial.
- **`Partial`**: The selected range or turn includes requests from models without public pricing or benchmark data, so actual quota consumption may be slightly higher. You can add custom USD rates for unpriced models under **Settings → Custom Model API Rates**.

</details>

<details>
<summary><strong>How do I uninstall cleanly?</strong></summary>

Run `npm run uninstall:local` from the cloned repository, or delete `%USERPROFILE%\.gemini\config\plugins\antigravity-usage-bar\` (and optionally `%USERPROFILE%\.gemini\antigravity\plugin_data\antigravity-usage-bar\`).

</details>
