import type {
  AntigravityPlanKey,
  ModelDialBenchmarkEntry,
  QuotaSample,
} from '../shared/types.js';
import type { LocalUsageReader } from './localUsage.js';
import { estimateQuotaUsage } from './modelDial.js';
import { computeGroupDelta, type QuotaHistoryStore } from './quotaHistory.js';

export interface CalibrationSummary {
  factor5h: number;
  observedPp: number;
  segmentCount: number;
  computedAtMs: number;
}

const CALIBRATION_TTL_MS = 5 * 60 * 1000;
const LOOKBACK_MS = 14 * 86_400_000;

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
      for (const seg of delta.segments) {
        if (seg.sampleCount < 2 || seg.deltaPp < 10) continue;
        // Extract raw records only inside [seg.startMs, seg.endMs] cleanly via lightweight window
        const res = localUsage.summarizeRange(
          'custom',
          seg.startMs,
          seg.endMs,
          benchmarkEntries,
          planKey,
          '5h',
          1,
          true,
        );
        if (res.status !== 'ok' || res.models.length === 0) continue;
        const baseEst = estimateQuotaUsage(res.models, benchmarkEntries, planKey, '5h', true, 1);
        if (baseEst.status !== 'ok' || baseEst.minPercent === null || baseEst.maxPercent === null) {
          continue;
        }
        const predMid = (baseEst.minPercent + baseEst.maxPercent) / 2;
        if (predMid < 5) continue;
        // Skip outlier segments distorted by delayed quota reporting (>2.5x divergence)
        const segRatio = seg.deltaPp / predMid;
        if (segRatio < 0.4 || segRatio > 2.5) continue;

        totalObservedPp += seg.deltaPp;
        totalPredictedMid += predMid;
        segmentCount += 1;
      }
    }

    let factor5h = 1;
    if (segmentCount >= 2 && totalObservedPp >= 30 && totalPredictedMid > 0) {
      const rawRatio = Math.max(0.5, Math.min(2.0, totalObservedPp / totalPredictedMid));
      const weight = Math.min(0.65, totalObservedPp / 150);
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
