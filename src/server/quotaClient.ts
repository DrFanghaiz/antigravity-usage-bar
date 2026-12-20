import { createHash } from 'node:crypto';
import type { AccountIdentity, QuotaGroup, QuotaModelItem, QuotaSnapshot } from '../shared/types.js';

export const LS_SOURCE_LABEL = 'Antigravity LanguageServerService/GetUserStatus';
export const QUOTA_FALLBACK_GUIDANCE = '请前往 Antigravity Settings → Models 查看实时模型额度。';

export function hashAccountEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return '';
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

interface RawClientModelConfig {
  label?: unknown;
  modelId?: unknown;
  quotaInfo?: {
    remainingFraction?: unknown;
    resetTime?: unknown;
  } | null;
}

interface RawUserStatusResponse {
  userStatus?: {
    name?: unknown;
    email?: unknown;
    planStatus?: {
      planInfo?: {
        planName?: unknown;
        teamsTier?: unknown;
      } | null;
      availablePromptCredits?: unknown;
      availableFlowCredits?: unknown;
    } | null;
    userTier?: {
      id?: unknown;
      name?: unknown;
    } | null;
    cascadeModelConfigData?: {
      clientModelConfigs?: RawClientModelConfig[];
    } | null;
  } | null;
}

function asNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clampFraction(value: unknown): number | null {
  const num = asFiniteNumber(value);
  if (num === null) return null;
  return Math.max(0, Math.min(1, num));
}

function inferVendorFamily(label: string, modelId: string): string {
  const text = `${label} ${modelId}`.toLowerCase();
  if (/\bclaude\b/.test(text)) return 'claude';
  if (/\bgpt\b|\bo1\b|\bo3\b|\bo4\b/.test(text)) return 'openai';
  if (/\bgemini\b|\borchestrator\b/.test(text)) return 'gemini';
  return 'other';
}

function stripThinkingLevel(label: string): string {
  return label.replace(/\s*\((?:Low|Medium|High|XHigh|Extra High|Thinking)\)\s*$/i, '').trim();
}

function buildGroupLabel(models: QuotaModelItem[]): string {
  const baseNames: string[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    const base = stripThinkingLevel(m.label) || m.modelId;
    if (!seen.has(base)) {
      seen.add(base);
      baseNames.push(base);
    }
  }
  if (baseNames.length === 0) return '未命名模型组';
  if (baseNames.length <= 2) return baseNames.join(' / ');
  const hasGemini4 = baseNames.some((n) =>
    /^Gemini\s+(?:4\b|(?:Carbon|Argon|Neon|Hydrogen|Helium)\b)/i.test(n),
  );
  const hasOrch = baseNames.some((n) => /\bOrchestrator\b/i.test(n));
  if (hasGemini4 && hasOrch) return 'Gemini 4 / Orchestrator';
  if (hasGemini4) return 'Gemini 4 系列';
  return `${baseNames[0]} / ${baseNames[1]} 等`;
}

function canonicalGroupModelName(m: QuotaModelItem): string {
  const base = stripThinkingLevel(m.label).toLowerCase() || m.modelId.toLowerCase();
  // Keep pool SHA-1 keys invariant if GetUserStatus omits "4" from Gemini 4 codenames.
  return base.replace(/^gemini\s+(carbon|argon|neon|hydrogen|helium)\b/i, 'gemini 4 $1');
}

function buildStableGroupKey(family: string, models: QuotaModelItem[]): string {
  const bases = Array.from(
    new Set(models.map(canonicalGroupModelName)),
  ).sort();
  if (bases.length === 0) return `pool:${family}:empty`;
  const digest = createHash('sha1').update(bases.join('|')).digest('hex').slice(0, 8);
  return `pool:${family}:${digest}`;
}

export function parseUserStatusResponse(
  raw: unknown,
  fetchedAtMs = Date.now(),
): { account: AccountIdentity | null; groups: QuotaGroup[] } {
  const data = (raw ?? {}) as RawUserStatusResponse;
  const us = data.userStatus;
  if (!us || typeof us !== 'object') {
    throw new Error('GetUserStatus 返回缺少 userStatus 字段');
  }

  const email = asNonEmptyString(us.email);
  const name = asNonEmptyString(us.name);
  const planName = asNonEmptyString(us.planStatus?.planInfo?.planName);
  const tierName = asNonEmptyString(us.userTier?.name) || asNonEmptyString(us.planStatus?.planInfo?.teamsTier);
  const availablePromptCredits = asFiniteNumber(us.planStatus?.availablePromptCredits);
  const availableFlowCredits = asFiniteNumber(us.planStatus?.availableFlowCredits);

  const account: AccountIdentity | null = email
    ? {
        accountHash: hashAccountEmail(email),
        email,
        name,
        planName,
        tierName,
        availablePromptCredits,
        availableFlowCredits,
      }
    : null;

  const configs = Array.isArray(us.cascadeModelConfigData?.clientModelConfigs)
    ? us.cascadeModelConfigData.clientModelConfigs
    : [];

  const groupMap = new Map<string, { models: QuotaModelItem[]; remainingFraction: number | null; resetTimeIso: string | null; resetTimeMs: number | null }>();

  for (const cfg of configs) {
    if (!cfg || typeof cfg !== 'object') continue;
    const label = asNonEmptyString(cfg.label);
    const modelId = asNonEmptyString(cfg.modelId);
    if (!label && !modelId) continue;

    const remainingFraction = clampFraction(cfg.quotaInfo?.remainingFraction);
    const remainingPercent = remainingFraction === null ? null : Number((remainingFraction * 100).toFixed(1));
    const resetTimeIsoRaw = asNonEmptyString(cfg.quotaInfo?.resetTime);
    const parsedResetMs = resetTimeIsoRaw ? Date.parse(resetTimeIsoRaw) : Number.NaN;
    const resetTimeMs = Number.isFinite(parsedResetMs) ? parsedResetMs : null;
    const resetTimeIso = resetTimeMs !== null ? new Date(resetTimeMs).toISOString() : null;

    const item: QuotaModelItem = {
      label: label || modelId,
      modelId: modelId || label,
      remainingFraction,
      remainingPercent,
      resetTimeIso,
      resetTimeMs,
    };

    const family = inferVendorFamily(item.label, item.modelId);
    const fracKey = remainingFraction === null ? 'none' : remainingFraction.toFixed(6);
    const resetKey = resetTimeIso ?? 'none';
    const key = `${family}::${resetKey}::${fracKey}`;

    const existing = groupMap.get(key);
    if (existing) {
      existing.models.push(item);
    } else {
      groupMap.set(key, {
        models: [item],
        remainingFraction,
        resetTimeIso,
        resetTimeMs,
      });
    }
  }

  const groups: QuotaGroup[] = [];
  for (const [, entry] of groupMap.entries()) {
    const remainingPercent =
      entry.remainingFraction === null ? null : Number((entry.remainingFraction * 100).toFixed(1));
    const family = inferVendorFamily(entry.models[0]?.label ?? '', entry.models[0]?.modelId ?? '');
    groups.push({
      key: buildStableGroupKey(family, entry.models),
      label: buildGroupLabel(entry.models),
      remainingFraction: entry.remainingFraction,
      remainingPercent,
      resetTimeIso: entry.resetTimeIso,
      resetTimeMs: entry.resetTimeMs,
      models: entry.models,
    });
  }

  // Sort lowest remaining quota first so constrained pools surface immediately.
  groups.sort((a, b) => {
    const pa = a.remainingPercent ?? 101;
    const pb = b.remainingPercent ?? 101;
    if (pa !== pb) return pa - pb;
    return a.label.localeCompare(b.label);
  });

  if (groups.length === 0 && !account) {
    throw new Error(`GetUserStatus 返回空模型与账号数据 (${new Date(fetchedAtMs).toISOString()})`);
  }

  return { account, groups };
}

export interface FetchQuotaOptions {
  lsAddress?: string;
  csrfToken?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function fetchLiveQuota(options: FetchQuotaOptions = {}): Promise<QuotaSnapshot> {
  const nowMs = Date.now();
  const lsAddress = (options.lsAddress ?? process.env.ANTIGRAVITY_LS_ADDRESS ?? '').trim();
  const csrfToken = (options.csrfToken ?? process.env.ANTIGRAVITY_CSRF_TOKEN ?? '').trim();
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;

  if (!lsAddress || !csrfToken) {
    return {
      status: 'unavailable',
      fetchedAtMs: nowMs,
      lastSuccessAtMs: null,
      source: LS_SOURCE_LABEL,
      errorMessage: '未检测到官方 Language Server 连接信息（ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN 缺失）',
      guidance: QUOTA_FALLBACK_GUIDANCE,
      accountChanged: false,
      account: null,
      groups: [],
    };
  }

  const url = `http://${lsAddress}/exa.language_server_pb.LanguageServerService/GetUserStatus`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-codeium-csrf-token': csrfToken,
      },
      body: '{}',
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }

    const json: unknown = await response.json();
    const { account, groups } = parseUserStatusResponse(json, nowMs);

    if (!account) {
      return {
        status: 'unavailable',
        fetchedAtMs: nowMs,
        lastSuccessAtMs: null,
        source: LS_SOURCE_LABEL,
        errorMessage: '当前 Antigravity 未登录账号或账号信息未就绪',
        guidance: QUOTA_FALLBACK_GUIDANCE,
        accountChanged: false,
        unauthenticated: true,
        account: null,
        groups,
      };
    }

    return {
      status: 'ok',
      fetchedAtMs: nowMs,
      lastSuccessAtMs: nowMs,
      source: LS_SOURCE_LABEL,
      errorMessage: null,
      guidance: null,
      accountChanged: false,
      account,
      groups,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: 'unavailable',
      fetchedAtMs: nowMs,
      lastSuccessAtMs: null,
      source: LS_SOURCE_LABEL,
      errorMessage: `读取额度失败: ${message}`,
      guidance: QUOTA_FALLBACK_GUIDANCE,
      accountChanged: false,
      account: null,
      groups: [],
    };
  } finally {
    clearTimeout(timer);
  }
}
