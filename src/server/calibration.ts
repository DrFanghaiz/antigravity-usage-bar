import type {
  AntigravityPlanKey,
  CalibrationSampleRecord,
  CycleSegment,
  ModelDialBenchmarkEntry,
  ModelUsageSummary,
  QuotaSample,
  QuotaWindowKind,
} from '../shared/types.js';
import { aggregateRecords, collectRangeRecords, type LocalUsageReader } from './localUsage.js';
import { estimateQuotaUsage } from './modelDial.js';
import { normalizeModelKey } from './pricing.js';
import { computeGroupDelta, type QuotaHistoryStore } from './quotaHistory.js';

export interface CalibrationPoolSummary {
  factor5h: number;
  factorWeekly: number;
  observedPp: number;
  segmentCount: number;
}

export interface CalibrationSummary {
  factor5h: number;
  observedPp: number;
  segmentCount: number;
  factorWeekly: number;
  observedWeeklyPp: number;
  weeklySegmentCount: number;
  byPool: Record<string, CalibrationPoolSummary>;
  records: CalibrationSampleRecord[];
  resetAtMs: number;
  computedAtMs: number;
}

const CALIBRATION_TTL_MS = 5 * 60 * 1000;
const LOOKBACK_MS = 14 * 86_400_000;
const FIVE_HOUR_RESET_CEILING_MS = 6 * 3_600_000;
const START_LAG_LOOKBACK_MS = 5 * 60 * 1000;
const ACTIVE_END_LAG_MS = 3 * 60 * 1000;

function filterModelsForPool(groupKey: string, models: ModelUsageSummary[]): ModelUsageSummary[] {
  if (groupKey.startsWith('pool:gemini:')) {
    return models.filter((m) => normalizeModelKey(m.model).startsWith('gemini-'));
  }
  if (groupKey.includes('claude') || groupKey.includes('gpt') || groupKey.includes('third')) {
    return models.filter((m) => !normalizeModelKey(m.model).startsWith('gemini-'));
  }
  return models;
}

function calcCalFactor(observedPp: number, predictedMid: number): number {
  if (observedPp <= 0 || predictedMid <= 0) return 1;
  const rawRatio = Math.max(0.5, Math.min(2.0, observedPp / predictedMid));
  const weight = Math.min(0.65, observedPp / 120);
  return Number(Math.max(0.7, Math.min(1.45, 1 + weight * (rawRatio - 1))).toFixed(3));
}

export class CalibrationEngine {
  private cache = new Map<string, CalibrationSummary>();

  invalidateAccount(accountHash: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(`${accountHash}::`)) {
        this.cache.delete(key);
      }
    }
  }

  computeForAccount(
    accountHash: string,
    planKey: AntigravityPlanKey,
    history: QuotaHistoryStore,
    localUsage: LocalUsageReader,
    benchmarkEntries: ModelDialBenchmarkEntry[],
    nowMs = Date.now(),
    resetAtMs = 0,
  ): CalibrationSummary {
    const empty = (): CalibrationSummary => ({
      factor5h: 1,
      observedPp: 0,
      segmentCount: 0,
      factorWeekly: 1,
      observedWeeklyPp: 0,
      weeklySegmentCount: 0,
      byPool: {},
      records: [],
      resetAtMs,
      computedAtMs: nowMs,
    });

    if (!accountHash || accountHash === 'default') {
      return empty();
    }

    const cacheKey = `${accountHash}::${planKey}::${resetAtMs}`;
    const cached = this.cache.get(cacheKey);
    if (cached && nowMs - cached.computedAtMs < CALIBRATION_TTL_MS) {
      return cached;
    }

    const startMs = Math.max(nowMs - LOOKBACK_MS, resetAtMs || 0);
    const { samples } = history.loadSamples(accountHash, startMs, nowMs);
    if (samples.length < 4) {
      const res = empty();
      this.cache.set(cacheKey, res);
      return res;
    }

    const byGroup = new Map<string, QuotaSample[]>();
    for (const s of samples) {
      const list = byGroup.get(s.groupKey);
      if (list) list.push(s);
      else byGroup.set(s.groupKey, [s]);
    }

    let obs5h = 0;
    let pred5h = 0;
    let count5h = 0;
    let obsWeekly = 0;
    let predWeekly = 0;
    let countWeekly = 0;

    const poolAcc = new Map<
      string,
      { obs5h: number; pred5h: number; count5h: number; obsW: number; predW: number; countW: number }
    >();
    const records: CalibrationSampleRecord[] = [];

    const queries: Array<{
      groupKey: string;
      groupLabel: string;
      seg: CycleSegment;
      winKind: QuotaWindowKind;
      queryStartMs: number;
      queryEndMs: number;
    }> = [];
    let minQueryStartMs = Infinity;
    let maxQueryEndMs = -Infinity;
    for (const [groupKey, groupSamples] of byGroup) {
      const groupLabel = groupSamples[groupSamples.length - 1]?.groupLabel ?? groupKey;
      const delta = computeGroupDelta(groupKey, groupLabel, groupSamples, startMs, nowMs);
      let prevSegEndMs = startMs;
      poolAcc.set(groupKey, { obs5h: 0, pred5h: 0, count5h: 0, obsW: 0, predW: 0, countW: 0 });

      for (const seg of delta.segments) {
        const segPrevEnd = prevSegEndMs;
        prevSegEndMs = seg.endMs;
        if (seg.sampleCount < 2 || seg.deltaPp < 8) continue;

        const winKind: QuotaWindowKind =
          seg.resetTimeMs !== null && seg.resetTimeMs - seg.endMs > FIVE_HOUR_RESET_CEILING_MS
            ? 'weekly'
            : '5h';

        const queryStartMs =
          seg.startPercent >= 99.9
            ? Math.max(segPrevEnd, seg.startMs - START_LAG_LOOKBACK_MS)
            : seg.startMs;
        const queryEndMs =
          nowMs - seg.endMs < 10 * 60 * 1000 && seg.endMs - queryStartMs > 10 * 60 * 1000
            ? seg.endMs - ACTIVE_END_LAG_MS
            : seg.endMs;

        queries.push({ groupKey, groupLabel, seg, winKind, queryStartMs, queryEndMs });
        minQueryStartMs = Math.min(minQueryStartMs, queryStartMs);
        maxQueryEndMs = Math.max(maxQueryEndMs, queryEndMs);
      }
    }

    const usageRecords = queries.length > 0
      ? localUsage.collectRecordsInRange(minQueryStartMs, maxQueryEndMs)
      : [];
    const modelsByRange = new Map<string, ModelUsageSummary[]>();
    for (const { groupKey, groupLabel, seg, winKind, queryStartMs, queryEndMs } of queries) {
      const rangeKey = `${queryStartMs}:${queryEndMs}`;
      let models = modelsByRange.get(rangeKey);
      if (!models) {
        models = aggregateRecords(collectRangeRecords(usageRecords, queryStartMs, queryEndMs)).models;
        modelsByRange.set(rangeKey, models);
      }
      const poolModels = filterModelsForPool(groupKey, models);
      if (poolModels.length === 0) continue;

      const baseEst = estimateQuotaUsage(poolModels, benchmarkEntries, planKey, winKind, true, 1);
      if (baseEst.status !== 'ok' || baseEst.minPercent === null || baseEst.maxPercent === null) {
        continue;
      }

      const predMid = (baseEst.minPercent + baseEst.maxPercent) / 2;
      if (predMid < 4) continue;
      const segRatio = seg.deltaPp / predMid;
      if (segRatio < 0.45 || segRatio > 2.2) continue;

      records.push({
        groupKey,
        groupLabel,
        windowKind: winKind,
        startMs: seg.startMs,
        endMs: seg.endMs,
        observedPp: Number(seg.deltaPp.toFixed(1)),
        predictedPp: Number(predMid.toFixed(1)),
        ratio: Number(segRatio.toFixed(2)),
      });

      const pa = poolAcc.get(groupKey)!;
      if (winKind === '5h') {
        obs5h += seg.deltaPp;
        pred5h += predMid;
        count5h += 1;
        pa.obs5h += seg.deltaPp;
        pa.pred5h += predMid;
        pa.count5h += 1;
      } else {
        obsWeekly += seg.deltaPp;
        predWeekly += predMid;
        countWeekly += 1;
        pa.obsW += seg.deltaPp;
        pa.predW += predMid;
        pa.countW += 1;
      }
    }

    const factor5h = count5h >= 2 && obs5h >= 30 ? calcCalFactor(obs5h, pred5h) : 1;
    const factorWeekly = countWeekly >= 1 && obsWeekly >= 15 ? calcCalFactor(obsWeekly, predWeekly) : 1;

    const byPool: Record<string, CalibrationPoolSummary> = {};
    for (const [gk, pa] of poolAcc.entries()) {
      const f5 = pa.count5h >= 2 && pa.obs5h >= 30 ? calcCalFactor(pa.obs5h, pa.pred5h) : 1;
      const fw = pa.countW >= 1 && pa.obsW >= 15 ? calcCalFactor(pa.obsW, pa.predW) : 1;
      byPool[gk] = {
        factor5h: f5,
        factorWeekly: fw,
        observedPp: Number((pa.obs5h + pa.obsW).toFixed(1)),
        segmentCount: pa.count5h + pa.countW,
      };
    }

    records.sort((a, b) => b.endMs - a.endMs);

    const summary: CalibrationSummary = {
      factor5h,
      observedPp: Number(obs5h.toFixed(1)),
      segmentCount: count5h,
      factorWeekly,
      observedWeeklyPp: Number(obsWeekly.toFixed(1)),
      weeklySegmentCount: countWeekly,
      byPool,
      records: records.slice(0, 12),
      resetAtMs,
      computedAtMs: nowMs,
    };
    this.cache.set(cacheKey, summary);
    return summary;
  }
}
