import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import type {
  AntigravityPlanKey,
  CustomModelRate,
  InlineDisplayMode,
  QuotaWindowKind,
  RangePreset,
  UiLocale,
  UsageDashboardPayload,
} from '../shared/types.js';
import { PLUGIN_VERSION, UsageCore } from './usageCore.js';

const APP_URI = 'ui://antigravity-usage-bar/app.html';
const __dirname = dirname(fileURLToPath(import.meta.url));

function resolveDataDir(): string {
  const fromEnv = (process.env.PLUGIN_DATA || process.env.ANTIGRAVITY_USAGE_BAR_DATA_DIR || '').trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'antigravity-usage-bar');
}

function resolveAppDataDir(): string {
  const fromEnv = (process.env.ANTIGRAVITY_APP_DATA_DIR || '').trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), '.gemini', 'antigravity');
}

function readAppHtml(): string {
  const overridePath = (process.env.ANTIGRAVITY_USAGE_BAR_HTML || '').trim();
  const htmlPath = overridePath || join(__dirname, 'app.html');
  return readFileSync(htmlPath, 'utf8');
}

export class UsageBarService {
  private readonly core: UsageCore;

  constructor(dataDir = resolveDataDir(), appDataDir = resolveAppDataDir()) {
    this.core = new UsageCore(dataDir, appDataDir);
  }

  private async bridgeRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T | null> {
    const bridgePath = join(this.core.dataDir, 'bridge.json');
    if (!existsSync(bridgePath)) return null;
    try {
      const info = JSON.parse(readFileSync(bridgePath, 'utf8')) as { port?: number; token?: string };
      if (!info?.port || !info?.token) return null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(`http://127.0.0.1:${info.port}${path}`, {
          method,
          headers: {
            'x-bridge-token': info.token,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: controller.signal,
        });
        if (!res.ok) return null;
        return (await res.json()) as T;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return null;
    }
  }

  async getQuota(forceRefresh = false) {
    return this.core.getQuota(forceRefresh);
  }

  async setPreferences(patch: {
    planKey?: AntigravityPlanKey | null;
    windowKind?: QuotaWindowKind;
    inlineDisplayMode?: InlineDisplayMode;
    lowQuotaThreshold?: number;
    locale?: UiLocale;
    customModelRates?: Record<string, CustomModelRate>;
  }) {
    if (!process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN) {
      const bridged = await this.bridgeRequest('/preferences', 'POST', patch);
      if (bridged) return bridged;
    }
    return this.core.setPreferences(patch);
  }

  async resetCalibration() {
    if (!process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN) {
      const bridged = await this.bridgeRequest('/calibration/reset', 'POST', {});
      if (bridged) return bridged;
    }
    return this.core.resetCalibration();
  }

  async syncModelDial(force = true) {
    if (!process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN) {
      const bridged = await this.bridgeRequest('/modeldial/sync', 'POST', { force });
      if (bridged) return bridged;
    }
    return this.core.syncModelDial(force);
  }

  async checkUpdate(force = true) {
    if (!process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN) {
      const bridged = await this.bridgeRequest('/update/check', 'POST', { force });
      if (bridged) return bridged;
    }
    return this.core.checkUpdate(force);
  }

  async applyUpdate() {
    if (!process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN) {
      const bridged = await this.bridgeRequest('/update/apply', 'POST', {});
      if (bridged) return bridged;
    }
    return this.core.applyUpdate();
  }

  async buildDashboard(options: {
    preset?: RangePreset;
    startMs?: number;
    endMs?: number;
    refreshQuota?: boolean;
  } = {}): Promise<UsageDashboardPayload> {
    const preset: RangePreset = options.preset ?? 'today';
    if (!process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN) {
      const params = new URLSearchParams({
        preset,
        refresh: options.refreshQuota !== false ? '1' : '0',
      });
      if (options.startMs !== undefined) params.set('startMs', String(options.startMs));
      if (options.endMs !== undefined) params.set('endMs', String(options.endMs));
      const bridged = await this.bridgeRequest<UsageDashboardPayload>(`/dashboard?${params.toString()}`);
      if (bridged && bridged.quota) return bridged;
    }
    return this.core.buildDashboard(options);
  }
}

function formatTextSummary(payload: UsageDashboardPayload): string {
  const { quota, localUsage } = payload;
  const est = localUsage.estimate;
  const estStr =
    est.status === 'unavailable' || est.minPercent === null || est.maxPercent === null
      ? '不可用'
      : est.status === 'zero'
        ? '0%'
        : Math.abs(est.maxPercent - est.minPercent) < 0.05
          ? `${((est.minPercent + est.maxPercent) / 2).toFixed(2)}%`
          : `${est.minPercent.toFixed(2)}–${est.maxPercent.toFixed(2)}%`;

  if (quota.status === 'unavailable' && quota.groups.length === 0) {
    return `Antigravity Usage Bar / 额度不可用（${quota.errorMessage ?? '未知'}）。本机估算 (${est.basisNote}): ${estStr}`;
  }
  const acct = quota.account
    ? `${quota.account.planName || quota.account.tierName || 'Account'} (${quota.account.email})`
    : '未知账号';
  const groupLines = quota.groups.map((g) => {
    const pct = g.remainingPercent !== null ? `${g.remainingPercent}%` : '不可用';
    return `- ${g.label}: 剩余 ${pct}`;
  });
  return [
    `Antigravity Usage Bar / ${acct}`,
    `本机额度估算 (${est.basisNote}): ${est.isIndirect ? '≈ ' : ''}${estStr}`,
    ...groupLines,
    `Token: ${localUsage.totalTokens.toLocaleString()} / API 等值: ${localUsage.apiEquivalentUsd !== null ? `$${localUsage.apiEquivalentUsd.toFixed(2)}` : '不可用'}`,
  ].join('\n');
}

export async function startServer(): Promise<void> {
  const service = new UsageBarService();
  const server = new McpServer({
    name: 'antigravity-usage-bar',
    version: PLUGIN_VERSION,
  });

  registerAppResource(
    server,
    'Antigravity Usage Bar UI',
    APP_URI,
    { description: 'Antigravity 2.0 本机用量估算、账号变化与 ModelDial 基准面板' },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: readAppHtml(),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    }),
  );

  registerAppTool(
    server,
    'usage_bar_open',
    {
      title: 'Usage Bar',
      description: '查看 Antigravity 账号额度变化、基于 ModelDial 的本机用量估算与会话明细',
      inputSchema: {
        preset: z.enum(['10m', 'today', 'week', '30d', 'custom']).optional(),
        startMs: z.number().optional(),
        endMs: z.number().optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        'com.google.antigravity/ui': {
          entrypoints: [{ type: 'aux_pane', title: 'Usage Bar' }],
        },
      },
    },
    async (args) => {
      const payload = await service.buildDashboard({
        preset: args?.preset,
        startMs: args?.startMs,
        endMs: args?.endMs,
        refreshQuota: true,
      });
      return {
        content: [{ type: 'text', text: formatTextSummary(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  registerAppTool(
    server,
    'usage_bar_refresh',
    {
      title: 'Refresh Usage Bar',
      description: '刷新实时额度与本机估算',
      inputSchema: {
        preset: z.enum(['10m', 'today', 'week', '30d', 'custom']).optional(),
        startMs: z.number().optional(),
        endMs: z.number().optional(),
        force: z.boolean().optional(),
      },
      _meta: { ui: { resourceUri: APP_URI, visibility: ['app'] } },
    },
    async (args) => {
      const payload = await service.buildDashboard({
        preset: args?.preset,
        startMs: args?.startMs,
        endMs: args?.endMs,
        refreshQuota: args?.force ?? true,
      });
      return {
        content: [{ type: 'text', text: formatTextSummary(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  registerAppTool(
    server,
    'usage_bar_query_range',
    {
      title: 'Query Usage Range',
      description: '查询选定区间的采样变化与本机用量估算',
      inputSchema: {
        preset: z.enum(['10m', 'today', 'week', '30d', 'custom']).optional(),
        startMs: z.number().optional(),
        endMs: z.number().optional(),
      },
      _meta: { ui: { resourceUri: APP_URI, visibility: ['app'] } },
    },
    async (args) => {
      const payload = await service.buildDashboard({
        preset: args?.preset,
        startMs: args?.startMs,
        endMs: args?.endMs,
        refreshQuota: false,
      });
      return {
        content: [{ type: 'text', text: formatTextSummary(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  registerAppTool(
    server,
    'usage_bar_set_preferences',
    {
      title: 'Set Usage Bar Preferences',
      description: '设置 ModelDial 参考套餐、窗口与会话行内显示模式',
      inputSchema: {
        planKey: z.enum(['pro', 'ultra5x', 'ultra20x']).nullable().optional(),
        windowKind: z.enum(['5h', 'weekly']).optional(),
        inlineDisplayMode: z.enum(['5h', 'weekly', 'both']).optional(),
        lowQuotaThreshold: z.number().int().min(0).max(50).optional(),
        locale: z.enum(['auto', 'zh', 'en']).optional(),
        customModelRates: z
          .record(
            z.string(),
            z.object({
              inputPerMillionUsd: z.number().min(0).max(10_000),
              cacheReadPerMillionUsd: z.number().min(0).max(10_000),
              outputPerMillionUsd: z.number().min(0).max(10_000),
            }),
          )
          .optional(),
        preset: z.enum(['10m', 'today', 'week', '30d', 'custom']).optional(),
        startMs: z.number().optional(),
        endMs: z.number().optional(),
      },
      _meta: { ui: { resourceUri: APP_URI, visibility: ['app'] } },
    },
    async (args) => {
      await service.setPreferences({
        planKey: args?.planKey,
        windowKind: args?.windowKind,
        inlineDisplayMode: args?.inlineDisplayMode,
        lowQuotaThreshold: args?.lowQuotaThreshold,
        locale: args?.locale,
        customModelRates: args?.customModelRates,
      });
      const payload = await service.buildDashboard({
        preset: args?.preset ?? 'today',
        startMs: args?.startMs,
        endMs: args?.endMs,
        refreshQuota: false,
      });
      return {
        content: [{ type: 'text', text: formatTextSummary(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  registerAppTool(
    server,
    'usage_bar_sync_modeldial',
    {
      title: 'Sync ModelDial Benchmarks',
      description: '同步 ModelDial 最新 Antigravity 套餐基准',
      inputSchema: {
        preset: z.enum(['10m', 'today', 'week', '30d', 'custom']).optional(),
        startMs: z.number().optional(),
        endMs: z.number().optional(),
      },
      _meta: { ui: { resourceUri: APP_URI, visibility: ['app'] } },
    },
    async (args) => {
      await service.syncModelDial(true);
      const payload = await service.buildDashboard({
        preset: args?.preset ?? 'today',
        startMs: args?.startMs,
        endMs: args?.endMs,
        refreshQuota: false,
      });
      return {
        content: [{ type: 'text', text: formatTextSummary(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  registerAppTool(
    server,
    'usage_bar_check_update',
    {
      title: 'Check Plugin Update',
      description: '检查 GitHub Release 是否有新版 Antigravity Usage Bar',
      inputSchema: {
        preset: z.enum(['10m', 'today', 'week', '30d', 'custom']).optional(),
        startMs: z.number().optional(),
        endMs: z.number().optional(),
      },
      _meta: { ui: { resourceUri: APP_URI, visibility: ['app'] } },
    },
    async (args) => {
      await service.checkUpdate(true);
      const payload = await service.buildDashboard({
        preset: args?.preset ?? 'today',
        startMs: args?.startMs,
        endMs: args?.endMs,
        refreshQuota: false,
      });
      return {
        content: [{ type: 'text', text: formatTextSummary(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  registerAppTool(
    server,
    'usage_bar_apply_update',
    {
      title: 'Update Plugin',
      description: '从 GitHub Release 下载并一键更新 Antigravity Usage Bar',
      inputSchema: {
        preset: z.enum(['10m', 'today', 'week', '30d', 'custom']).optional(),
        startMs: z.number().optional(),
        endMs: z.number().optional(),
      },
      _meta: { ui: { resourceUri: APP_URI, visibility: ['app'] } },
    },
    async (args) => {
      await service.applyUpdate();
      const payload = await service.buildDashboard({
        preset: args?.preset ?? 'today',
        startMs: args?.startMs,
        endMs: args?.endMs,
        refreshQuota: false,
      });
      return {
        content: [{ type: 'text', text: formatTextSummary(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  registerAppTool(
    server,
    'usage_bar_reset_calibration',
    {
      title: 'Reset Calibration',
      description: '重置账号历史自校准样本起算时间并重算比例系数',
      inputSchema: {
        preset: z.enum(['10m', 'today', 'week', '30d', 'custom']).optional(),
        startMs: z.number().optional(),
        endMs: z.number().optional(),
      },
      _meta: { ui: { resourceUri: APP_URI, visibility: ['app'] } },
    },
    async (args) => {
      await service.resetCalibration();
      const payload = await service.buildDashboard({
        preset: args?.preset ?? 'today',
        startMs: args?.startMs,
        endMs: args?.endMs,
        refreshQuota: false,
      });
      return {
        content: [{ type: 'text', text: formatTextSummary(payload) }],
        structuredContent: payload as unknown as Record<string, unknown>,
      };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  void (async () => {
    const dataDir = resolveDataDir();
    try {
      const snap = await service.getQuota(false);
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(
        join(dataDir, 'startup-check.json'),
        JSON.stringify(
          {
            checkedAtMs: Date.now(),
            hasLsAddress: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS),
            hasCsrfToken: Boolean(process.env.ANTIGRAVITY_CSRF_TOKEN),
            quotaStatus: snap.status,
            groupCount: snap.groups.length,
          },
          null,
          2,
        ) + '\n',
        'utf8',
      );
    } catch {
      // Ignore probe write errors
    }
  })();
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === process.argv[1].toLowerCase();
if (isMain) {
  startServer().catch((err) => {
    console.error('[antigravity-usage-bar] fatal error:', err);
    process.exit(1);
  });
}
