import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  AntigravityPlanKey,
  ConversationUsageSummary,
  InlineDisplayMode,
  QuotaWindowKind,
  RangePreset,
  TurnUsageSummary,
  UsageDashboardPayload,
  UserPreferences,
} from '../shared/types.js';
import { CalibrationEngine } from './calibration.js';
import { LocalUsageReader } from './localUsage.js';
import { detectPlanFromTier, ModelDialStore } from './modelDial.js';
import { fetchLiveQuota } from './quotaClient.js';
import { QuotaHistoryStore } from './quotaHistory.js';
import { resolveRangeWindow } from './rangeUtils.js';
import { UpdateManager } from './updater.js';

export const PLUGIN_VERSION = '2.1.0';
const AUTO_MIN_FETCH_INTERVAL_MS = 5000;

export class UsageCore {
  readonly dataDir: string;
  private readonly history: QuotaHistoryStore;
  private readonly localUsage: LocalUsageReader;
  private readonly modelDial: ModelDialStore;
  private readonly calibration: CalibrationEngine;
  private readonly updater: UpdateManager;
  private readonly prefsPath: string;
  private prefsByAccount = new Map<string, UserPreferences>();
  private lastFetchAtMs = 0;
  private lastQuotaSnapshot: Awaited<ReturnType<typeof fetchLiveQuota>> | null = null;
  private inFlightFetch: Promise<Awaited<ReturnType<typeof fetchLiveQuota>>> | null = null;
  private cdpStatusProvider: (() => boolean) | null = null;

  constructor(dataDir: string, appDataDir: string) {
    this.dataDir = dataDir;
    this.history = new QuotaHistoryStore(dataDir);
    this.localUsage = new LocalUsageReader(appDataDir);
    this.modelDial = new ModelDialStore(dataDir);
    this.calibration = new CalibrationEngine();
    this.updater = new UpdateManager(dataDir, PLUGIN_VERSION);
    this.prefsPath = join(dataDir, 'preferences.json');
    this.loadPreferences();
  }

  setCdpStatusProvider(provider: () => boolean): void {
    this.cdpStatusProvider = provider;
  }

  private loadPreferences(): void {
    if (!existsSync(this.prefsPath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.prefsPath, 'utf8')) as Record<string, Partial<UserPreferences>>;
      if (raw && typeof raw === 'object') {
        for (const [acct, val] of Object.entries(raw)) {
          if (!val || typeof val !== 'object') continue;
          const planKey =
            val.planKey === 'pro' || val.planKey === 'ultra5x' || val.planKey === 'ultra20x'
              ? val.planKey
              : null;
          const windowKind: QuotaWindowKind = val.windowKind === 'weekly' ? 'weekly' : '5h';
          const inlineDisplayMode: InlineDisplayMode =
            val.inlineDisplayMode === '5h' || val.inlineDisplayMode === 'weekly' || val.inlineDisplayMode === 'both'
              ? val.inlineDisplayMode
              : 'both';
          this.prefsByAccount.set(acct, { planKey, windowKind, inlineDisplayMode });
        }
      }
    } catch {
      // Ignore corrupt preferences
    }
  }

  private savePreferences(): void {
    try {
      mkdirSync(this.dataDir, { recursive: true });
      const obj: Record<string, UserPreferences> = {};
      for (const [k, v] of this.prefsByAccount.entries()) {
        obj[k] = v;
      }
      writeFileSync(this.prefsPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
    } catch {
      // Ignore write error
    }
  }

  private resolveEffectivePlanAndWindow(): {
    accountHash: string;
    preferences: UserPreferences;
    detectedPlanKey: AntigravityPlanKey;
    effectivePlanKey: AntigravityPlanKey;
    effectiveWindow: QuotaWindowKind;
    effectiveInlineMode: InlineDisplayMode;
  } {
    const accountHash =
      this.lastQuotaSnapshot?.account?.accountHash || this.history.getActiveAccountHash() || 'default';
    const detectedPlanKey = detectPlanFromTier(
      this.lastQuotaSnapshot?.account?.planName,
      this.lastQuotaSnapshot?.account?.tierName,
    );
    const saved = this.prefsByAccount.get(accountHash) ?? {
      planKey: null,
      windowKind: '5h' as const,
      inlineDisplayMode: 'both' as const,
    };
    return {
      accountHash,
      preferences: saved,
      detectedPlanKey,
      effectivePlanKey: saved.planKey ?? detectedPlanKey,
      effectiveWindow: saved.windowKind ?? '5h',
      effectiveInlineMode: saved.inlineDisplayMode ?? 'both',
    };
  }

  setPreferences(patch: Partial<UserPreferences>): UserPreferences {
    const { accountHash, preferences } = this.resolveEffectivePlanAndWindow();
    const nextInline: InlineDisplayMode =
      patch.inlineDisplayMode === '5h' ||
      patch.inlineDisplayMode === 'weekly' ||
      patch.inlineDisplayMode === 'both'
        ? patch.inlineDisplayMode
        : preferences.inlineDisplayMode;
    const next: UserPreferences = {
      planKey:
        patch.planKey === 'pro' || patch.planKey === 'ultra5x' || patch.planKey === 'ultra20x'
          ? patch.planKey
          : patch.planKey === null
            ? null
            : preferences.planKey,
      windowKind:
        patch.windowKind === 'weekly' || patch.windowKind === '5h'
          ? patch.windowKind
          : preferences.windowKind,
      inlineDisplayMode: nextInline,
    };
    this.prefsByAccount.set(accountHash, next);
    this.savePreferences();
    return next;
  }

  async getQuota(forceRefresh = false) {
    const now = Date.now();
    if (
      !forceRefresh &&
      this.lastQuotaSnapshot &&
      now - this.lastFetchAtMs < AUTO_MIN_FETCH_INTERVAL_MS
    ) {
      return this.lastQuotaSnapshot;
    }
    if (this.inFlightFetch) return this.inFlightFetch;

    this.inFlightFetch = (async () => {
      try {
        const live = await fetchLiveQuota();
        const reconciled = this.history.reconcileFetch(live);
        this.lastQuotaSnapshot = reconciled;
        this.lastFetchAtMs = Date.now();
        return reconciled;
      } finally {
        this.inFlightFetch = null;
      }
    })();

    return this.inFlightFetch;
  }

  async syncModelDial(force = false) {
    return this.modelDial.syncIfNeeded(force);
  }

  async checkUpdate(force = false) {
    return this.updater.checkIfNeeded(force);
  }

  async applyUpdate(installDir?: string) {
    return this.updater.applyUpdate(installDir);
  }

  async buildDashboard(options: {
    preset?: RangePreset;
    startMs?: number;
    endMs?: number;
    refreshQuota?: boolean;
  } = {}): Promise<UsageDashboardPayload> {
    const nowMs = Date.now();
    const preset: RangePreset = options.preset ?? 'today';
    const range = resolveRangeWindow(preset, nowMs, options.startMs, options.endMs);

    const quota =
      options.refreshQuota !== false || !this.lastQuotaSnapshot
        ? await this.getQuota(Boolean(options.refreshQuota))
        : this.lastQuotaSnapshot;

    // Non-blocking background sync of ModelDial (24h cadence) & update check (12h cadence)
    void this.modelDial.syncIfNeeded(false);
    void this.updater.checkIfNeeded(false);
    const modelDial = this.modelDial.snapshot();

    const { accountHash, preferences, detectedPlanKey, effectivePlanKey, effectiveWindow } =
      this.resolveEffectivePlanAndWindow();

    const cal = this.calibration.computeForAccount(
      accountHash,
      effectivePlanKey,
      this.history,
      this.localUsage,
      modelDial.entries,
      nowMs,
    );

    const quotaDeltas =
      accountHash && accountHash !== 'default'
        ? this.history.computeRangeDeltas(accountHash, quota.groups, range.startMs, range.endMs)
        : [];

    const localUsage = this.localUsage.summarizeRange(
      range.preset,
      range.startMs,
      range.endMs,
      modelDial.entries,
      effectivePlanKey,
      effectiveWindow,
      cal.factor5h,
    );

    return {
      pluginVersion: PLUGIN_VERSION,
      generatedAtMs: nowMs,
      range,
      preferences,
      detectedPlanKey,
      quota,
      quotaDeltas,
      localUsage,
      modelDial,
      calibration: {
        factor5h: cal.factor5h,
        observedPp: cal.observedPp,
        segmentCount: cal.segmentCount,
      },
      update: this.updater.snapshot(),
      cdpAttached: this.cdpStatusProvider ? this.cdpStatusProvider() : undefined,
    };
  }

  getConversationSummary(conversationId: string): ConversationUsageSummary {
    const modelDial = this.modelDial.snapshot();
    const { accountHash, effectivePlanKey, effectiveWindow, effectiveInlineMode } = this.resolveEffectivePlanAndWindow();
    const cal = this.calibration.computeForAccount(
      accountHash,
      effectivePlanKey,
      this.history,
      this.localUsage,
      modelDial.entries,
    );
    return this.localUsage.summarizeConversation(
      conversationId,
      modelDial.entries,
      effectivePlanKey,
      effectiveWindow,
      effectiveInlineMode,
      cal.factor5h,
    );
  }

  getTurnSummaries(conversationId: string, turnIndices: number[]): TurnUsageSummary[] {
    const modelDial = this.modelDial.snapshot();
    const { accountHash, effectivePlanKey, effectiveWindow, effectiveInlineMode } = this.resolveEffectivePlanAndWindow();
    const cal = this.calibration.computeForAccount(
      accountHash,
      effectivePlanKey,
      this.history,
      this.localUsage,
      modelDial.entries,
    );
    return this.localUsage.summarizeTurns(
      conversationId,
      turnIndices,
      modelDial.entries,
      effectivePlanKey,
      effectiveWindow,
      effectiveInlineMode,
      cal.factor5h,
    );
  }
}
