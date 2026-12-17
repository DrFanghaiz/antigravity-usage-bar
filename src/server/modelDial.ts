import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AntigravityPlanKey,
  ModelDialBenchmarkEntry,
  ModelDialCatalogSnapshot,
  ModelUsageSummary,
  QuotaEstimateResult,
  QuotaWindowKind,
} from '../shared/types.js';
import { normalizeModelKey } from './pricing.js';

export const MODELDIAL_SUBSCRIPTIONS_URL = 'https://modeldial.com/subscriptions?period=week&view=insights';
const MODELDIAL_SNAPSHOT_DATE = '2026-12-02';
const SUCCESS_TTL_MS = 24 * 60 * 60 * 1000;
const FAILURE_BACKOFF_MS = [1, 3, 6].map((h) => h * 60 * 60 * 1000);
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_CHUNK_BYTES = 2 * 1024 * 1024;

/**
 * Fallback snapshot verified against ModelDial (2026-12-02) for offline startup.
 */
export const FALLBACK_MODELDIAL_ENTRIES: ModelDialBenchmarkEntry[] = [
  // AI Pro · Antigravity ($19.99)
  {
    id: 'google-pro-neon-20261119',
    planKey: 'pro',
    planLabel: 'AI Pro · Antigravity',
    modelKey: 'gemini-4-neon',
    modelName: 'Gemini 4 Neon',
    weeklyTokens: 192_500_000,
    weeklyApiUsd: 105.12911832946637,
    fiveHourTokens: 55_000_000,
    fiveHourApiUsd: 30.036890951276103,
    sourceUrl: 'https://gemini.google/us/subscriptions/?hl=en',
  },
  {
    id: 'google-pro-hydrogen-20261119',
    planKey: 'pro',
    planLabel: 'AI Pro · Antigravity',
    modelKey: 'gemini-4-hydrogen',
    modelName: 'Gemini 4 Hydrogen',
    weeklyTokens: 385_000_000,
    weeklyApiUsd: null,
    fiveHourTokens: 110_000_000,
    fiveHourApiUsd: null,
    sourceUrl: 'https://www.reddit.com/r/google_antigravity/comments/1xyzwfl/',
  },
  {
    id: 'google-pro-flash-20261119',
    planKey: 'pro',
    planLabel: 'AI Pro · Antigravity',
    modelKey: 'gemini-3-8-flash',
    modelName: 'Gemini 3.8 Flash',
    weeklyTokens: 618_744_872.8465956,
    weeklyApiUsd: 105,
    fiveHourTokens: 176_784_249.3847416,
    fiveHourApiUsd: 30,
    sourceUrl: 'https://www.reddit.com/r/google_antigravity/comments/1xyzwfl/',
  },
  {
    id: 'google-pro-argon-20261031',
    planKey: 'pro',
    planLabel: 'AI Pro · Antigravity',
    modelKey: 'gemini-4-argon',
    modelName: 'Gemini 4 Argon',
    weeklyTokens: 2_987_273.954682096,
    weeklyApiUsd: 15.00001285886987,
    fiveHourTokens: null,
    fiveHourApiUsd: null,
    sourceUrl: 'https://toriset.glorious.host/blog/probing-gemini-4-argon-limits',
  },
  // AI Ultra 5x ($99.99)
  {
    id: 'google-ultra-5x-neon-20261119',
    planKey: 'ultra5x',
    planLabel: 'AI Ultra 5×',
    modelKey: 'gemini-4-neon',
    modelName: 'Gemini 4 Neon',
    weeklyTokens: 1_100_000_000,
    weeklyApiUsd: 600.7378190255221,
    fiveHourTokens: 275_000_000,
    fiveHourApiUsd: 150.18445475638052,
    sourceUrl: 'https://gemini.google/us/subscriptions/?hl=en',
  },
  {
    id: 'google-ultra-5x-hydrogen-20261119',
    planKey: 'ultra5x',
    planLabel: 'AI Ultra 5×',
    modelKey: 'gemini-4-hydrogen',
    modelName: 'Gemini 4 Hydrogen',
    weeklyTokens: 2_200_000_000,
    weeklyApiUsd: null,
    fiveHourTokens: 550_000_000,
    fiveHourApiUsd: null,
    sourceUrl: 'https://discuss.ai.google.dev/t/196351',
  },
  {
    id: 'google-ultra-5x-carbon-20261113',
    planKey: 'ultra5x',
    planLabel: 'AI Ultra 5×',
    modelKey: 'gemini-4-carbon',
    modelName: 'Gemini 4 Carbon',
    weeklyTokens: 550_000_000,
    weeklyApiUsd: null,
    fiveHourTokens: 137_500_000,
    fiveHourApiUsd: null,
    sourceUrl: 'https://gemini.google/us/subscriptions/?hl=en',
  },
  {
    id: 'google-ultra-5x-argon-20261113',
    planKey: 'ultra5x',
    planLabel: 'AI Ultra 5×',
    modelKey: 'gemini-4-argon',
    modelName: 'Gemini 4 Argon',
    weeklyTokens: 550_000_000,
    weeklyApiUsd: 200.72555017317512,
    fiveHourTokens: 137_500_000,
    fiveHourApiUsd: 50.18138754329378,
    sourceUrl: 'https://www.reddit.com/r/google_antigravity/comments/1xt8owo/',
  },
  {
    id: 'google-ultra-5x-flash-20261119',
    planKey: 'ultra5x',
    planLabel: 'AI Ultra 5×',
    modelKey: 'gemini-3-8-flash',
    modelName: 'Gemini 3.8 Flash',
    weeklyTokens: 3_535_684_987.6948323,
    weeklyApiUsd: 600,
    fiveHourTokens: 883_921_246.9237081,
    fiveHourApiUsd: 150,
    sourceUrl: 'https://discuss.ai.google.dev/t/196351',
  },
  // AI Ultra 20x ($199.99)
  {
    id: 'google-ultra-20x-neon-20261119',
    planKey: 'ultra20x',
    planLabel: 'AI Ultra 20×',
    modelKey: 'gemini-4-neon',
    modelName: 'Gemini 4 Neon',
    weeklyTokens: 4_400_000_000,
    weeklyApiUsd: 2402.9512761020883,
    fiveHourTokens: 1_100_000_000,
    fiveHourApiUsd: 600.7378190255221,
    sourceUrl: 'https://gemini.google/us/subscriptions/?hl=en',
  },
  {
    id: 'google-ultra-20x-hydrogen-20261119',
    planKey: 'ultra20x',
    planLabel: 'AI Ultra 20×',
    modelKey: 'gemini-4-hydrogen',
    modelName: 'Gemini 4 Hydrogen',
    weeklyTokens: 8_800_000_000,
    weeklyApiUsd: null,
    fiveHourTokens: 2_200_000_000,
    fiveHourApiUsd: null,
    sourceUrl: 'https://discuss.ai.google.dev/t/196351',
  },
  {
    id: 'google-ultra-20x-carbon-20261113',
    planKey: 'ultra20x',
    planLabel: 'AI Ultra 20×',
    modelKey: 'gemini-4-carbon',
    modelName: 'Gemini 4 Carbon',
    weeklyTokens: 2_200_000_000,
    weeklyApiUsd: null,
    fiveHourTokens: 550_000_000,
    fiveHourApiUsd: null,
    sourceUrl: 'https://gemini.google/us/subscriptions/?hl=en',
  },
  {
    id: 'google-ultra-20x-argon-20261113',
    planKey: 'ultra20x',
    planLabel: 'AI Ultra 20×',
    modelKey: 'gemini-4-argon',
    modelName: 'Gemini 4 Argon',
    weeklyTokens: 2_200_000_000,
    weeklyApiUsd: 802.9022006927005,
    fiveHourTokens: 550_000_000,
    fiveHourApiUsd: 200.72555017317512,
    sourceUrl: 'https://www.reddit.com/r/google_antigravity/comments/1xt8owo/',
  },
  {
    id: 'google-ultra-20x-flash-20261119',
    planKey: 'ultra20x',
    planLabel: 'AI Ultra 20×',
    modelKey: 'gemini-3-8-flash',
    modelName: 'Gemini 3.8 Flash',
    weeklyTokens: 14_142_739_950.77933,
    weeklyApiUsd: 2400,
    fiveHourTokens: 3_535_684_987.6948323,
    fiveHourApiUsd: 600,
    sourceUrl: 'https://discuss.ai.google.dev/t/196351',
  },
];

function mapPlanKey(rawPlan: string, rawId: string): AntigravityPlanKey | null {
  const text = `${rawId} ${rawPlan}`.toLowerCase();
  if (/ultra[\s_-]*20x|20×/.test(text)) return 'ultra20x';
  if (/ultra[\s_-]*5x|5×/.test(text)) return 'ultra5x';
  if (/\bpro\b/.test(text)) return 'pro';
  return null;
}

function mapModelKey(rawModel: string): string | null {
  const norm = normalizeModelKey(rawModel);
  if (norm.startsWith('gemini-4-neon')) return 'gemini-4-neon';
  if (norm.startsWith('gemini-4-hydrogen')) return 'gemini-4-hydrogen';
  if (norm.startsWith('gemini-4-carbon')) return 'gemini-4-carbon';
  if (norm.startsWith('gemini-4-argon')) return 'gemini-4-argon';
  if (norm.startsWith('gemini-3-8-flash')) return 'gemini-3-8-flash';
  return null;
}

function asPositiveFinite(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

/**
 * Extracts literal JSON objects for google-antigravity rows without executing any downloaded script.
 */
export function parseModelDialChunk(script: string): ModelDialBenchmarkEntry[] {
  if (!script || script.length > MAX_CHUNK_BYTES) {
    throw new Error('ModelDial chunk size invalid');
  }
  const byKey = new Map<string, ModelDialBenchmarkEntry>();
  const re = /\{"id":"[^"]+"[^}]*"provider":"google-antigravity"/g;
  let match: RegExpExecArray | null;

  while ((match = re.exec(script)) !== null) {
    const start = match.index;
    let depth = 0;
    let end = -1;
    let inQuote = false;
    let escaped = false;
    for (let i = start; i < script.length; i++) {
      const c = script[i];
      if (inQuote) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inQuote = false;
      } else if (c === '"') {
        inQuote = true;
      } else if (c === '{') {
        depth++;
      } else if (c === '}') {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end < 0) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(script.slice(start, end)) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (
      row.provider !== 'google-antigravity' ||
      row.record_status !== 'current' ||
      row.archive === true ||
      row.conflict === true
    ) {
      continue;
    }

    const id = typeof row.id === 'string' ? row.id : '';
    const planRaw = typeof row.plan === 'string' ? row.plan : '';
    const modelRaw = typeof row.model_en === 'string' ? row.model_en : '';
    const planKey = mapPlanKey(planRaw, id);
    const modelKey = mapModelKey(modelRaw);
    if (!planKey || !modelKey) continue;

    const weeklyTokens = asPositiveFinite(row.weekly_tokens);
    const weeklyApiUsd = asPositiveFinite(row.weekly_api_equivalent_usd);
    const fiveHourTokens = asPositiveFinite(row.five_hour_tokens);
    const fiveHourApiUsd = asPositiveFinite(row.five_hour_api_equivalent_usd);
    if (!weeklyTokens && !fiveHourTokens && !weeklyApiUsd && !fiveHourApiUsd) continue;

    const dedupKey = `${planKey}::${modelKey}`;
    if (!byKey.has(dedupKey)) {
      byKey.set(dedupKey, {
        id,
        planKey,
        planLabel: planRaw || planKey,
        modelKey,
        modelName: modelRaw || modelKey,
        weeklyTokens,
        weeklyApiUsd,
        fiveHourTokens,
        fiveHourApiUsd,
        sourceUrl: typeof row.source_url === 'string' ? row.source_url : MODELDIAL_SUBSCRIPTIONS_URL,
      });
    }
  }

  return Array.from(byKey.values());
}

export function extractModelDialChunkPaths(html: string): string[] {
  if (!html || html.length > MAX_HTML_BYTES) return [];
  const paths: string[] = [];
  const seen = new Set<string>();
  const re = /\/_next\/static\/chunks\/[A-Za-z0-9_-]+\.js/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (!seen.has(m[0])) {
      seen.add(m[0]);
      paths.push(m[0]);
    }
  }
  return paths;
}

interface PersistedModelDialState {
  lastSuccessAtIso: string | null;
  lastAttemptAtIso: string | null;
  failureCount: number;
  chunkUrl: string | null;
  errorMessage: string | null;
  entries: ModelDialBenchmarkEntry[];
}

export class ModelDialStore {
  private readonly statePath: string;
  private state: PersistedModelDialState;
  private syncInFlight: Promise<ModelDialCatalogSnapshot> | null = null;

  constructor(dataDir: string) {
    this.statePath = join(dataDir, 'modeldial-state.json');
    this.state = this.load();
  }

  private load(): PersistedModelDialState {
    if (existsSync(this.statePath)) {
      try {
        const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<PersistedModelDialState>;
        if (Array.isArray(parsed.entries) && parsed.entries.length > 0) {
          return {
            lastSuccessAtIso: typeof parsed.lastSuccessAtIso === 'string' ? parsed.lastSuccessAtIso : null,
            lastAttemptAtIso: typeof parsed.lastAttemptAtIso === 'string' ? parsed.lastAttemptAtIso : null,
            failureCount: typeof parsed.failureCount === 'number' ? parsed.failureCount : 0,
            chunkUrl: typeof parsed.chunkUrl === 'string' ? parsed.chunkUrl : null,
            errorMessage: typeof parsed.errorMessage === 'string' ? parsed.errorMessage : null,
            entries: parsed.entries,
          };
        }
      } catch {
        // Fallback to embedded verified snapshot
      }
    }
    return {
      lastSuccessAtIso: null,
      lastAttemptAtIso: null,
      failureCount: 0,
      chunkUrl: null,
      errorMessage: null,
      entries: FALLBACK_MODELDIAL_ENTRIES,
    };
  }

  private save(): void {
    try {
      mkdirSync(join(this.statePath, '..'), { recursive: true });
      writeFileSync(this.statePath, JSON.stringify(this.state, null, 2) + '\n', 'utf8');
    } catch {
      // Ignore persistence write error
    }
  }

  snapshot(): ModelDialCatalogSnapshot {
    const isLiveSynced = Boolean(this.state.lastSuccessAtIso);
    const status: ModelDialCatalogSnapshot['status'] = isLiveSynced
      ? this.state.errorMessage
        ? 'cached'
        : 'live'
      : 'snapshot';
    return {
      status,
      lastSuccessAtIso: this.state.lastSuccessAtIso ?? `${MODELDIAL_SNAPSHOT_DATE} (内置快照)`,
      lastAttemptAtIso: this.state.lastAttemptAtIso,
      sourceUrl: MODELDIAL_SUBSCRIPTIONS_URL,
      chunkUrl: this.state.chunkUrl,
      errorMessage: this.state.errorMessage,
      entries: this.state.entries,
    };
  }

  async syncIfNeeded(force = false, fetchImpl: typeof fetch = fetch): Promise<ModelDialCatalogSnapshot> {
    const nowMs = Date.now();
    const lastAttemptMs = this.state.lastAttemptAtIso ? Date.parse(this.state.lastAttemptAtIso) : 0;
    const lastSuccessMs = this.state.lastSuccessAtIso ? Date.parse(this.state.lastSuccessAtIso) : 0;

    if (!force) {
      if (lastSuccessMs && nowMs - lastSuccessMs < SUCCESS_TTL_MS && !this.state.errorMessage) {
        return this.snapshot();
      }
      if (lastAttemptMs && this.state.failureCount > 0) {
        const backoff = FAILURE_BACKOFF_MS[Math.min(this.state.failureCount - 1, FAILURE_BACKOFF_MS.length - 1)];
        if (nowMs - lastAttemptMs < backoff) {
          return this.snapshot();
        }
      }
    }

    if (this.syncInFlight) return this.syncInFlight;

    this.syncInFlight = (async () => {
      this.state.lastAttemptAtIso = new Date(nowMs).toISOString();
      this.save();

      try {
        const htmlRes = await fetchImpl(MODELDIAL_SUBSCRIPTIONS_URL);
        if (!htmlRes.ok) throw new Error(`HTTP ${htmlRes.status}`);
        const html = await htmlRes.text();
        const chunkPaths = extractModelDialChunkPaths(html);
        if (chunkPaths.length === 0) throw new Error('ModelDial 页面未发现基准数据块');

        let foundEntries: ModelDialBenchmarkEntry[] = [];
        let foundChunkUrl: string | null = null;
        for (let i = chunkPaths.length - 1; i >= 0; i--) {
          const chunkUrl = `https://modeldial.com${chunkPaths[i]}`;
          const chunkRes = await fetchImpl(chunkUrl);
          if (!chunkRes.ok) continue;
          const script = await chunkRes.text();
          if (!script.includes('google-antigravity')) continue;
          const parsed = parseModelDialChunk(script);
          if (parsed.length >= 4) {
            foundEntries = parsed;
            foundChunkUrl = chunkUrl;
            break;
          }
        }

        if (foundEntries.length === 0) {
          throw new Error('ModelDial 中未解析到有效的 Antigravity 基准记录');
        }

        this.state = {
          lastSuccessAtIso: new Date(Date.now()).toISOString(),
          lastAttemptAtIso: this.state.lastAttemptAtIso,
          failureCount: 0,
          chunkUrl: foundChunkUrl,
          errorMessage: null,
          entries: foundEntries,
        };
        this.save();
        return this.snapshot();
      } catch (err) {
        this.state.failureCount += 1;
        this.state.errorMessage = err instanceof Error ? err.message : String(err);
        this.save();
        return this.snapshot();
      } finally {
        this.syncInFlight = null;
      }
    })();

    return this.syncInFlight;
  }
}

export function detectPlanFromTier(planName = '', tierName = ''): AntigravityPlanKey {
  const combined = `${planName} ${tierName}`.toLowerCase();
  if (/ultra[\s_-]*20|20x/.test(combined)) return 'ultra20x';
  if (/ultra/.test(combined)) return 'ultra5x';
  return 'pro';
}

function roundPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(2));
}

function entryForWindow(
  entry: ModelDialBenchmarkEntry,
  windowKind: QuotaWindowKind,
): { tokens: number | null; apiUsd: number | null } {
  if (windowKind === '5h') {
    return { tokens: entry.fiveHourTokens, apiUsd: entry.fiveHourApiUsd };
  }
  return { tokens: entry.weeklyTokens, apiUsd: entry.weeklyApiUsd };
}

/**
 * Derives empirical cross-tier ratios (e.g. Carbon/Argon 3x heavy pool vs Neon) from catalog entries.
 */
function resolveTierRatios(catalogEntries: ModelDialBenchmarkEntry[]): {
  heavyApiRatio: number;
  heavyTokenRatio: number;
} {
  const apiRatios: number[] = [];
  const tokRatios: number[] = [];
  for (const plan of ['ultra5x', 'ultra20x', 'pro'] as AntigravityPlanKey[]) {
    const neon = catalogEntries.find((e) => e.planKey === plan && e.modelKey === 'gemini-4-neon');
    if (!neon) continue;
    for (const heavyKey of ['gemini-4-carbon', 'gemini-4-argon']) {
      const heavy = catalogEntries.find((e) => e.planKey === plan && e.modelKey === heavyKey);
      if (!heavy) continue;
      if (neon.fiveHourApiUsd && heavy.fiveHourApiUsd) {
        apiRatios.push(heavy.fiveHourApiUsd / neon.fiveHourApiUsd);
      }
      if (neon.fiveHourTokens && heavy.fiveHourTokens) {
        tokRatios.push(heavy.fiveHourTokens / neon.fiveHourTokens);
      }
    }
  }
  const heavyApiRatio =
    apiRatios.length > 0 ? apiRatios.reduce((a, b) => a + b, 0) / apiRatios.length : 1 / 3;
  const heavyTokenRatio =
    tokRatios.length > 0 ? tokRatios.reduce((a, b) => a + b, 0) / tokRatios.length : 0.5;
  return { heavyApiRatio, heavyTokenRatio };
}

export type PoolCalibration = Record<string, { factor5h: number; factorWeekly: number }>;
export type ModelCalibration = Record<string, { factor5h: number; factorWeekly: number }>;

function isCalibrationFactor(factor: number): boolean {
  return Number.isFinite(factor) && factor >= 0.5 && factor <= 2;
}

/**
 * Estimates quota percentage consumed against ModelDial Antigravity benchmarks.
 * Uses API compute-cost (USD) as the primary scale so high-cache-hit sessions
 * accurately reflect Gemini 4's 95% cache discount, with 3x heavy-tier scaling
 * for Gemini 4 Carbon / Argon, empirical Hydrogen pool ratio, token-cap fallback
 * for unpriced models, and optional per-account / per-model empirical calibration.
 */
export function estimateQuotaUsage(
  models: ModelUsageSummary[],
  catalogEntries: ModelDialBenchmarkEntry[],
  planKey: AntigravityPlanKey,
  windowKind: QuotaWindowKind,
  hasRecords: boolean,
  calibrationFactor = 1,
  poolCalibration: PoolCalibration = {},
  modelCalibration: ModelCalibration = {},
): QuotaEstimateResult {
  const globalCal = isCalibrationFactor(calibrationFactor) ? calibrationFactor : 1;
  let geminiCal: number | undefined;
  let thirdPartyCal: number | undefined;
  for (const [pool, factors] of Object.entries(poolCalibration)) {
    const factor = windowKind === '5h' ? factors.factor5h : factors.factorWeekly;
    if (factor === 1 || !isCalibrationFactor(factor)) continue;
    if (pool.startsWith('pool:gemini:')) geminiCal ??= factor;
    else if (/claude|gpt|third/.test(pool)) thirdPartyCal ??= factor;
  }
  const windowLabel = windowKind === '5h' ? '5小时窗口' : '周参考窗口';
  const planEntries = catalogEntries.filter((e) => e.planKey === planKey);
  const entryMap = new Map<string, ModelDialBenchmarkEntry>(planEntries.map((e) => [e.modelKey, e]));

  if (!hasRecords) {
    return {
      status: 'zero',
      minPercent: 0,
      maxPercent: 0,
      tokenPercent: 0,
      apiPercent: 0,
      isIndirect: false,
      isIncomplete: false,
      unbenchmarkedModels: [],
      planKey,
      windowKind,
      basisNote: `ModelDial ${planEntries[0]?.planLabel ?? planKey} / ${windowLabel}`,
    };
  }

  // Reference pool API USD range from established models in the same plan/window (e.g. Neon & Flash)
  const establishedPoolEntries = planEntries.filter(
    (e) => e.modelKey === 'gemini-4-neon' || e.modelKey === 'gemini-3-8-flash',
  );
  const poolApiRefs = planEntries
    .map((e) => entryForWindow(e, windowKind).apiUsd)
    .filter((v): v is number => v !== null && v > 0);
  const establishedPoolRefs = establishedPoolEntries
    .map((e) => entryForWindow(e, windowKind).apiUsd)
    .filter((v): v is number => v !== null && v > 0);
  const activePoolRefs = establishedPoolRefs.length > 0 ? establishedPoolRefs : poolApiRefs;
  const minPoolApiRef = activePoolRefs.length > 0 ? Math.min(...activePoolRefs) : null;
  const maxPoolApiRef = activePoolRefs.length > 0 ? Math.max(...activePoolRefs) : null;
  const avgPoolApiRef =
    activePoolRefs.length > 0
      ? activePoolRefs.reduce((a, b) => a + b, 0) / activePoolRefs.length
      : null;
  const neonEntry = entryMap.get('gemini-4-neon');
  const neonWin = neonEntry ? entryForWindow(neonEntry, windowKind) : { tokens: null, apiUsd: null };
  const { heavyApiRatio, heavyTokenRatio } = resolveTierRatios(catalogEntries);

  let totalMin = 0;
  let totalMax = 0;
  let tokenPctSum = 0;
  let apiPctSum = 0;
  let hasAnyDirectToken = false;
  let hasAnyDirectApi = false;
  let isIndirect = false;
  const unbenchmarked: string[] = [];
  const appliedFactors = new Set<number>();

  for (const m of models) {
    if (m.totalTokens <= 0) continue;
    const key = normalizeModelKey(m.model);
    const directEntry = entryMap.get(key);
    const direct = directEntry ? entryForWindow(directEntry, windowKind) : { tokens: null, apiUsd: null };
    const isGooglePool = key.startsWith('gemini-');
    const modelCalEntry = modelCalibration[key];
    const rawModelCal = modelCalEntry
      ? windowKind === '5h'
        ? modelCalEntry.factor5h
        : modelCalEntry.factorWeekly
      : undefined;
    const modelCal =
      rawModelCal !== undefined && rawModelCal !== 1 && isCalibrationFactor(rawModelCal)
        ? rawModelCal
        : undefined;
    const safeCal = modelCal ?? (isGooglePool ? geminiCal : thirdPartyCal) ?? globalCal;
    const isHeavy3x = key.startsWith('gemini-4-carbon') || key.startsWith('gemini-4-argon');
    const isHydrogen = key.startsWith('gemini-4-hydrogen');

    // Resolve effective token cap and API USD cap
    let tokCap: number | null = direct.tokens && direct.tokens > 0 ? direct.tokens : null;
    let usdCap: number | null = direct.apiUsd && direct.apiUsd > 0 ? direct.apiUsd : null;

    // Older Oct 31 Argon Pro zero-cache probe (2.99M tokens / $15 weekly) is far below Carbon/Argon 0.5x Neon token band
    if (isHeavy3x && planKey === 'pro' && directEntry?.id?.includes('20261031')) {
      tokCap = null;
      usdCap = null;
    }

    if (isHeavy3x) {
      if (!tokCap && neonWin.tokens) {
        tokCap = neonWin.tokens * heavyTokenRatio;
        isIndirect = true;
      }
      if (!usdCap && (neonWin.apiUsd || avgPoolApiRef)) {
        usdCap = (neonWin.apiUsd ?? avgPoolApiRef!) * heavyApiRatio;
        isIndirect = true;
      }
    } else if (isHydrogen) {
      if (!usdCap && (neonWin.apiUsd || avgPoolApiRef)) {
        // Hydrogen is priced at half Neon per token; empirically draws ~1.30x per API dollar (~0.77x Neon USD cap)
        usdCap = (neonWin.apiUsd ?? avgPoolApiRef!) * 0.77;
        isIndirect = true;
      }
    }

    let pTok: number | null = null;
    let pUsd: number | null = null;
    let loOnly: number | null = null;
    let hiOnly: number | null = null;

    if (tokCap && tokCap > 0) {
      pTok = (m.totalTokens / tokCap) * 100 * safeCal;
      tokenPctSum += pTok;
      hasAnyDirectToken = true;
    }

    if (usdCap && usdCap > 0 && m.apiEquivalentUsd !== null) {
      pUsd = (m.apiEquivalentUsd / usdCap) * 100 * safeCal;
      apiPctSum += pUsd;
      hasAnyDirectApi = true;
    } else if (
      isGooglePool &&
      m.apiEquivalentUsd !== null &&
      minPoolApiRef !== null &&
      maxPoolApiRef !== null
    ) {
      loOnly = (m.apiEquivalentUsd / maxPoolApiRef) * 100 * safeCal;
      hiOnly = (m.apiEquivalentUsd / minPoolApiRef) * 100 * safeCal;
      apiPctSum += (loOnly + hiOnly) / 2;
      isIndirect = true;
    }

    if (pUsd !== null) {
      // Compute-cost (API USD) governs quota deduction and preserves the 95% cache-read discount.
      totalMin += pUsd;
      totalMax += pUsd;
    } else if (loOnly !== null && hiOnly !== null) {
      totalMin += loOnly;
      totalMax += hiOnly;
    } else if (pTok !== null) {
      totalMin += pTok;
      totalMax += pTok;
    } else {
      unbenchmarked.push(m.model);
      continue;
    }
    appliedFactors.add(safeCal);
  }

  if (!hasAnyDirectToken && !hasAnyDirectApi && !isIndirect) {
    return {
      status: 'unavailable',
      minPercent: null,
      maxPercent: null,
      tokenPercent: null,
      apiPercent: null,
      isIndirect: false,
      isIncomplete: unbenchmarked.length > 0,
      unbenchmarkedModels: unbenchmarked,
      planKey,
      windowKind,
      basisNote: `缺少对应模型在 ModelDial (${planKey}) 的基准`,
    };
  }

  const minPercent = roundPct(totalMin);
  const maxPercent = roundPct(totalMax);
  const isIncomplete = unbenchmarked.length > 0;
  const [factor = 1] = appliedFactors;
  const calNote = appliedFactors.size > 1
    ? ' / 分池实测校准'
    : Math.abs(factor - 1) >= 0.02 ? ` / 实测校准 ×${factor.toFixed(2)}` : '';

  return {
    status: isIncomplete ? 'partial' : 'ok',
    minPercent,
    maxPercent,
    tokenPercent: hasAnyDirectToken ? roundPct(tokenPctSum) : null,
    apiPercent: hasAnyDirectApi || isIndirect ? roundPct(apiPctSum) : null,
    isIndirect,
    isIncomplete,
    unbenchmarkedModels: unbenchmarked,
    planKey,
    windowKind,
    basisNote: `ModelDial ${planEntries[0]?.planLabel ?? planKey} / ${windowLabel}${calNote}`,
  };
}
