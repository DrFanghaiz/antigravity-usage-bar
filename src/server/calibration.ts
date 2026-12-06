import type {
  AntigravityPlanKey,
  ModelDialBenchmarkEntry,
  QuotaSample,
} from '../shared/types.js';
import type { LocalUsageReader } from './localUsage.js';
import { estimateQuotaUsage } from './modelDial.js';
import { normalizeModelKey } from './pricing.js';
import { computeGroupDelta, type QuotaHistoryStore } from './quotaHistory.js';

export interface CalibrationSummary {
  factor5h: number;
  observedPp: number;
  segmentCount: number;
  computedAtMs: number;
}

const CALIBRATION_TTL_MS = 5 * 60 * 1000;
const LOOKBACK_MS = 14 * 86_400_000;
const FIVE_HOUR_RESET_CEILING_MS = 6 * 3_600_000;
const START_LAG_LOOKBACK_MS = 5 * 60 * 1000;
const ACTIVE_END_LAG_MS = 3 * 60 * 1000;

export class CalibrationEngine {
  private cache = new Map<string, CalibrationSummary>();

  computeForAccount(
    accountHash: string,
    planKey: AntigravityPlanKey,
    history: QuotaHistoryStore,
    localUsage: LocalUsageReader,
    benchmarkEntries: ModelDialBenchmarkEntry[],
    nowMs = Date.now(),
  ): CalibrationSummary {
    if (!accountHash || accountHash === 'default') {
      return { factor5h: 1, observedPp: 0, segmentCount: 0, computedAtMs: nowMs };
    }

    const cacheKey = `${accountHash}::${planKey}`;
    const cached = this.cache.get(cacheKey);
    if (cached && nowMs - cached.computedAtMs < CALIBRATION_TTL_MS) {
      return cached;
    }

    const { samples } = history.loadSamples(accountHash, nowMs - LOOKBACK_MS, nowMs);
    if (samples.length < 4) {
      const empty = { factor5h: 1, observedPp: 0, segmentCount: 0, computedAtMs: nowMs };
      this.cache.set(cacheKey, empty);
      return empty;
    }

    const byGroup = new Map<string, QuotaSample[]>();
    for (const s of samples) {
      if (!s.groupKey.startsWith('pool:gemini:')) continue;
      const list = byGroup.get(s.groupKey);
      if (list) list.push(s);
      else byGroup.set(s.groupKey, [s]);
    }

    let totalObservedPp = 0;
    let totalPredictedMid = 0;
    let segmentCount = 0;

    for (const [groupKey, groupSamples] of byGroup.entries()) {
      const delta = computeGroupDelta(
        groupKey,
        groupSamples[0]?.groupLabel ?? 'Gemini',
        groupSamples,
        nowMs - LOOKBACK_MS,
        nowMs,
      );
      let prevSegEndMs = 0;
      for (const seg of delta.segments) {
        const segPrevEnd = prevSegEndMs;
        prevSegEndMs = seg.endMs;
        if (seg.sampleCount < 2 || seg.deltaPp < 8) continue;
        // Skip weekly-capped segments (resetTime > 6h ahead) so weekly drops never corrupt 5h calibration.
        if (seg.resetTimeMs !== null && seg.resetTimeMs - seg.endMs > FIVE_HOUR_RESET_CEILING_MS) {
          continue;
        }
        // When a cycle begins at 100%, include up to 5 min of pre-drop server reporting lag.
        const queryStartMs =
          seg.startPercent >= 99.9
            ? Math.max(segPrevEnd, seg.startMs - START_LAG_LOOKBACK_MS)
            : seg.startMs;
        // For an actively running segment near nowMs, trim the last 3 min of in-flight lag.
        const queryEndMs =
          nowMs - seg.endMs < 10 * 60 * 1000 && seg.endMs - queryStartMs > 10 * 60 * 1000
            ? seg.endMs - ACTIVE_END_LAG_MS
            : seg.endMs;
        // Extract raw records only inside [queryStartMs, queryEndMs] cleanly via lightweight window
        const res = localUsage.summarizeRange(
          'custom',
          queryStartMs,
          queryEndMs,
          benchmarkEntries,
          planKey,
          '5h',
          1,
          true,
        );
        if (res.status !== 'ok' || res.models.length === 0) continue;
        const geminiModels = res.models.filter((m) => normalizeModelKey(m.model).startsWith('gemini-'));
        if (geminiModels.length === 0) continue;
        const baseEst = estimateQuotaUsage(geminiModels, benchmarkEntries, planKey, '5h', true, 1);
        if (baseEst.status !== 'ok' || baseEst.minPercent === null || baseEst.maxPercent === null) {
          continue;
        }
        const predMid = (baseEst.minPercent + baseEst.maxPercent) / 2;
        if (predMid < 5) continue;
        // Skip outlier segments distorted by delayed quota reporting (>2.2x divergence)
        const segRatio = seg.deltaPp / predMid;
        if (segRatio < 0.45 || segRatio > 2.2) continue;

        totalObservedPp += seg.deltaPp;
        totalPredictedMid += predMid;
        segmentCount += 1;
      }
    }

    let factor5h = 1;
    if (segmentCount >= 1 && totalObservedPp >= 15 && totalPredictedMid > 0) {
      const rawRatio = Math.max(0.5, Math.min(2.0, totalObservedPp / totalPredictedMid));
      const weight = Math.min(0.65, totalObservedPp / 120);
      factor5h = Number(Math.max(0.7, Math.min(1.45, 1 + weight * (rawRatio - 1))).toFixed(3));
    }

    const summary: CalibrationSummary = {
      factor5h,
      observedPp: Number(totalObservedPp.toFixed(1)),
      segmentCount,
      computedAtMs: nowMs,
    };
    this.cache.set(cacheKey, summary);
    return summary;
  }
}
