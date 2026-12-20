import type {
  AntigravityPlanKey,
  CalibrationSampleRecord,
  CustomModelRate,
  CycleSegment,
  ModelCalibrationFactor,
  ModelDialBenchmarkEntry,
  ModelUsageSummary,
  QuotaSample,
  QuotaWindowKind,
} from '../shared/types.js';
import { aggregateRecords, collectRangeRecords, type LocalUsageReader } from './localUsage.js';
import { estimateQuotaUsage, type ModelCalibration, type PoolCalibration } from './modelDial.js';
import { resolveCanonicalModelKey } from './pricing.js';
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
  byModel: Record<string, ModelCalibrationFactor>;
  maePp: number | null;
  medianRelErrorPct: number | null;
  records: CalibrationSampleRecord[];
  resetAtMs: number;
  computedAtMs: number;
}

const CALIBRATION_TTL_MS = 5 * 60 * 1000;
const LOOKBACK_MS = 14 * 86_400_000;
const DAY_MS = 86_400_000;
const RECENCY_TAU_DAYS = 10;
const FIVE_HOUR_RESET_CEILING_MS = 6 * 3_600_000;
const START_LAG_LOOKBACK_MS = 5 * 60 * 1000;
const ACTIVE_END_LAG_MS = 3 * 60 * 1000;
const PRIOR_PP_5H = 30;
const PRIOR_PP_WEEKLY = 20;
const RIDGE_LAMBDA_5H = 45;
const RIDGE_LAMBDA_WEEKLY = 35;
const MIN_MODEL_CAL_PP = 15;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function isHeavyGeminiModel(key: string): boolean {
  return key.startsWith('gemini-4-carbon') || key.startsWith('gemini-4-argon');
}

function isFlashGeminiModel(key: string): boolean {
  return key.startsWith('gemini-') && key.includes('flash');
}

function filterModelsForPool(
  groupKey: string,
  groupLabel: string,
  models: ModelUsageSummary[],
  hasSeparateHeavyPool: boolean,
  hasSeparateFlashPool: boolean,
): ModelUsageSummary[] {
  const lbl = groupLabel.toLowerCase();
  if (groupKey.startsWith('pool:gemini:')) {
    const gemini = models.filter((m) => resolveCanonicalModelKey(m.model, m.modelSlug).startsWith('gemini-'));
    const labelHeavy = /\bcarbon\b|\bargon\b/.test(lbl) && !/\bneon\b|\bhydrogen\b/.test(lbl);
    const labelFlash = /\bflash\b/.test(lbl) && !/\bneon\b|\bhydrogen\b|\bpro\b|\bgemini 4\b/.test(lbl);
    if (labelHeavy) {
      return gemini.filter((m) => isHeavyGeminiModel(resolveCanonicalModelKey(m.model, m.modelSlug)));
    }
    if (labelFlash) {
      return gemini.filter((m) => isFlashGeminiModel(resolveCanonicalModelKey(m.model, m.modelSlug)));
    }
    if (hasSeparateHeavyPool || hasSeparateFlashPool) {
      return gemini.filter((m) => {
        const k = resolveCanonicalModelKey(m.model, m.modelSlug);
        if (hasSeparateHeavyPool && isHeavyGeminiModel(k)) return false;
        if (hasSeparateFlashPool && isFlashGeminiModel(k)) return false;
        return true;
      });
    }
    return gemini;
  }
  if (groupKey.includes('claude') || /\bclaude\b|\bopus\b|\bsonnet\b/.test(lbl)) {
    return models.filter((m) => resolveCanonicalModelKey(m.model, m.modelSlug).includes('claude'));
  }
  if (groupKey.includes('gpt') || groupKey.includes('openai') || /\bgpt\b|\bo1\b|\bo3\b|\bo4\b/.test(lbl)) {
    return models.filter((m) => /\bgpt\b|^o[134]-/.test(resolveCanonicalModelKey(m.model, m.modelSlug)));
  }
  if (groupKey.includes('third')) {
    return models.filter((m) => !resolveCanonicalModelKey(m.model, m.modelSlug).startsWith('gemini-'));
  }
  return models;
}

/**
 * Estimates the server's empirical quantization step size (e.g. 1%, 5%, 20%) from consecutive drops.
 */
function estimateQuantizationStep(samples: QuotaSample[]): number {
  let minDrop = Infinity;
  for (let i = 1; i < samples.length; i++) {
    const drop = samples[i - 1].remainingPercent - samples[i].remainingPercent;
    if (drop >= 0.05 && drop < minDrop) {
      minDrop = drop;
    }
  }
  if (!Number.isFinite(minDrop)) return 1;
  return clamp(Number(minDrop.toFixed(1)), 0.5, 25);
}

/**
 * Anchors the segment end to the exact first sample that reached `seg.endPercent`,
 * trimming trailing flat-plateau samples where local tokens kept burning without
 * crossing the next server quantization threshold.
 */
function findStepEdgeEndMs(samples: QuotaSample[], seg: CycleSegment): number {
  for (const s of samples) {
    if (s.tsMs < seg.startMs || s.tsMs > seg.endMs) continue;
    if (s.remainingPercent <= seg.endPercent + 0.05 && s.tsMs > seg.startMs) {
      return s.tsMs;
    }
  }
  return seg.endMs;
}

function weightedMedian(values: Array<{ v: number; w: number }>): number {
  if (values.length === 0) return 1;
  const sorted = values.slice().sort((a, b) => a.v - b.v);
  const totalW = sorted.reduce((acc, item) => acc + item.w, 0);
  if (totalW <= 0) return sorted[Math.floor(sorted.length / 2)].v;
  let acc = 0;
  for (const item of sorted) {
    acc += item.w;
    if (acc >= totalW / 2) return item.v;
  }
  return sorted[sorted.length - 1].v;
}

/**
 * Asymptotic Empirical Bayes shrinkage: shrinks softly toward 1.0 when observed pp is small,
 * and converges asymptotically toward the true empirical ratio as clean data accumulates
 * (eliminating the previous 65% hard-cap systematic bias).
 */
function calcEmpiricalBayesFactor(
  items: Array<{ obs: number; pred: number; baseWeight: number; recencyWeight: number }>,
  priorPp: number,
): number {
  if (items.length === 0) return 1;
  const med = weightedMedian(items.map((it) => ({ v: it.obs / it.pred, w: it.baseWeight * it.obs })));

  let wObs = 0;
  let wPred = 0;
  let effObs = 0;
  for (const it of items) {
    const r = it.obs / it.pred;
    const relDev = Math.abs(r - med) / Math.max(0.15, med);
    const huber = relDev > 0.25 ? 0.25 / relDev : 1;
    const w = it.baseWeight * huber;
    wObs += w * it.obs;
    wPred += w * it.pred;
    effObs += it.recencyWeight * huber * it.obs;
  }
  if (wObs <= 0 || wPred <= 0 || effObs <= 0) return 1;
  const rawRatio = clamp(wObs / wPred, 0.45, 2.2);
  const shrink = effObs / (effObs + priorPp);
  return Number(clamp(1 + shrink * (rawRatio - 1), 0.55, 1.85).toFixed(3));
}

/**
 * Solves A * x = b via Gauss-Jordan elimination with partial pivoting (for small SPD Ridge systems).
 */
function solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  if (n === 0) return [];
  const a = matrix.map((row, i) => [...row, rhs[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(a[col][col]);
    for (let r = col + 1; r < n; r++) {
      const val = Math.abs(a[r][col]);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmp;
    }
    const diag = a[col][col];
    for (let j = col; j <= n; j++) {
      a[col][j] /= diag;
    }
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = a[r][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) {
        a[r][j] -= factor * a[col][j];
      }
    }
  }
  return a.map((row) => row[n]);
}

interface CalSegmentEntry {
  groupKey: string;
  groupLabel: string;
  winKind: QuotaWindowKind;
  startMs: number;
  endMs: number;
  observedPp: number;
  predictedPp: number;
  baseWeight: number;
  recencyWeight: number;
  poolModels: ModelUsageSummary[];
  perModelBase: Map<string, number>;
}

/**
 * Solves per-model multipliers around their pool prior via Huber-weighted Ridge Regression:
 *   min_delta  sum_k W_k (sum_m x_{k,m} delta_m - (y_k - sum_m prior_m x_{k,m}))^2 + lambda ||delta||^2
 */
function solvePerModelFactors(
  entries: CalSegmentEntry[],
  priorForGroup: (groupKey: string) => number,
  lambda: number,
): Map<string, { factor: number; observedPp: number }> {
  const out = new Map<string, { factor: number; observedPp: number }>();
  if (entries.length === 0) return out;

  const modelKeys = Array.from(
    new Set(entries.flatMap((e) => Array.from(e.perModelBase.keys()))),
  ).sort();
  if (modelKeys.length === 0) return out;

  // Compute each model's attributed usage mass & default prior
  const modelMass = new Map<string, number>();
  const modelPriorNum = new Map<string, number>();
  const modelPriorDen = new Map<string, number>();
  for (const e of entries) {
    const pFactor = priorForGroup(e.groupKey);
    for (const [mk, basePp] of e.perModelBase.entries()) {
      const share = e.predictedPp > 0 ? basePp / e.predictedPp : 0;
      modelMass.set(mk, (modelMass.get(mk) ?? 0) + share * e.observedPp);
      modelPriorNum.set(mk, (modelPriorNum.get(mk) ?? 0) + pFactor * basePp * e.recencyWeight);
      modelPriorDen.set(mk, (modelPriorDen.get(mk) ?? 0) + basePp * e.recencyWeight);
    }
  }

  const priors = modelKeys.map((mk) => {
    const den = modelPriorDen.get(mk) ?? 0;
    return den > 0 ? (modelPriorNum.get(mk) ?? den) / den : 1;
  });

  const n = modelKeys.length;
  const xs = entries.map((e) => modelKeys.map((mk) => e.perModelBase.get(mk) ?? 0));

  const runPass = (huberWeights: number[]): number[] | null => {
    const xtx: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const xtr: number[] = new Array<number>(n).fill(0);
    for (let k = 0; k < entries.length; k++) {
      const e = entries[k];
      const w = e.baseWeight * huberWeights[k];
      const x = xs[k];
      let priorPred = 0;
      for (let i = 0; i < n; i++) priorPred += priors[i] * x[i];
      const residual = e.observedPp - priorPred;

      for (let i = 0; i < n; i++) {
        if (x[i] === 0) continue;
        xtr[i] += w * x[i] * residual;
        for (let j = i; j < n; j++) {
          if (x[j] === 0) continue;
          const prod = w * x[i] * x[j];
          xtx[i][j] += prod;
          if (i !== j) xtx[j][i] += prod;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      xtx[i][i] += lambda;
    }
    return solveLinearSystem(xtx, xtr);
  };

  // Pass 1: initial Ridge fit; Pass 2: Huber IRLS using per-model residuals (so distinct models aren't misflagged as outliers)
  const deltas1 = runPass(entries.map(() => 1));
  if (!deltas1) return out;
  const theta1 = priors.map((p, i) => clamp(p + deltas1[i], 0.55, 1.85));
  const huber2 = entries.map((e, k) => {
    let fitted = 0;
    for (let i = 0; i < n; i++) fitted += theta1[i] * xs[k][i];
    const relErr = Math.abs(e.observedPp - fitted) / Math.max(4, e.observedPp);
    return relErr > 0.18 ? 0.18 / relErr : 1;
  });
  const deltas = runPass(huber2) ?? deltas1;

  for (let i = 0; i < n; i++) {
    const mk = modelKeys[i];
    const mass = modelMass.get(mk) ?? 0;
    if (mass < MIN_MODEL_CAL_PP) continue;
    const solved = Number(clamp(priors[i] + deltas[i], 0.55, 1.85).toFixed(3));
    out.set(mk, { factor: solved, observedPp: Number(mass.toFixed(1)) });
  }
  return out;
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
    customRates?: Record<string, CustomModelRate>,
  ): CalibrationSummary {
    const empty = (): CalibrationSummary => ({
      factor5h: 1,
      observedPp: 0,
      segmentCount: 0,
      factorWeekly: 1,
      observedWeeklyPp: 0,
      weeklySegmentCount: 0,
      byPool: {},
      byModel: {},
      maePp: null,
      medianRelErrorPct: null,
      records: [],
      resetAtMs,
      computedAtMs: nowMs,
    });

    if (!accountHash || accountHash === 'default') {
      return empty();
    }

    const ratesSig = customRates ? JSON.stringify(customRates) : '';
    const cacheKey = `${accountHash}::${planKey}::${resetAtMs}::${ratesSig}`;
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

    const groupLabels = new Map<string, string>();
    for (const [gk, list] of byGroup.entries()) {
      groupLabels.set(gk, list[list.length - 1]?.groupLabel ?? gk);
    }
    const allGeminiLabels = Array.from(byGroup.keys())
      .filter((k) => k.startsWith('pool:gemini:'))
      .map((k) => (groupLabels.get(k) ?? '').toLowerCase());
    const hasSeparateHeavyPool = allGeminiLabels.some(
      (l) => /\bcarbon\b|\bargon\b/.test(l) && !/\bneon\b|\bhydrogen\b/.test(l),
    );
    const hasSeparateFlashPool = allGeminiLabels.some(
      (l) => /\bflash\b/.test(l) && !/\bneon\b|\bhydrogen\b|\bpro\b|\bgemini 4\b/.test(l),
    );

    const poolItems5h = new Map<string, Array<{ obs: number; pred: number; baseWeight: number; recencyWeight: number }>>();
    const poolItemsWeekly = new Map<string, Array<{ obs: number; pred: number; baseWeight: number; recencyWeight: number }>>();
    const entries5h: CalSegmentEntry[] = [];
    const entriesWeekly: CalSegmentEntry[] = [];

    const queries: Array<{
      groupKey: string;
      groupLabel: string;
      seg: CycleSegment;
      winKind: QuotaWindowKind;
      queryStartMs: number;
      queryEndMs: number;
      quantStep: number;
    }> = [];
    let minQueryStartMs = Infinity;
    let maxQueryEndMs = -Infinity;

    for (const [groupKey, groupSamples] of byGroup) {
      const groupLabel = groupLabels.get(groupKey) ?? groupKey;
      const quantStep = estimateQuantizationStep(groupSamples);
      const delta = computeGroupDelta(groupKey, groupLabel, groupSamples, startMs, nowMs);
      let prevSegEndMs = startMs;
      poolItems5h.set(groupKey, []);
      poolItemsWeekly.set(groupKey, []);

      for (const seg of delta.segments) {
        const segPrevEnd = prevSegEndMs;
        prevSegEndMs = seg.endMs;
        if (seg.sampleCount < 2 || seg.deltaPp < Math.max(8, quantStep)) continue;

        const winKind: QuotaWindowKind =
          seg.resetTimeMs !== null && seg.resetTimeMs - seg.endMs > FIVE_HOUR_RESET_CEILING_MS
            ? 'weekly'
            : '5h';

        // Anchor endMs to the exact first arrival at seg.endPercent (removes trailing flat-plateau bias)
        const edgeEndMs = findStepEdgeEndMs(groupSamples, seg);
        const trimmedPlateau = edgeEndMs < seg.endMs;

        const queryStartMs =
          seg.startPercent >= 99.9
            ? Math.max(segPrevEnd, seg.startMs - START_LAG_LOOKBACK_MS)
            : seg.startMs;
        const queryEndMs =
          !trimmedPlateau && nowMs - edgeEndMs < 10 * 60 * 1000 && edgeEndMs - queryStartMs > 10 * 60 * 1000
            ? edgeEndMs - ACTIVE_END_LAG_MS
            : edgeEndMs;

        if (queryEndMs <= queryStartMs) continue;

        queries.push({ groupKey, groupLabel, seg, winKind, queryStartMs, queryEndMs, quantStep });
        minQueryStartMs = Math.min(minQueryStartMs, queryStartMs);
        maxQueryEndMs = Math.max(maxQueryEndMs, queryEndMs);
      }
    }

    const usageRecords =
      queries.length > 0 ? localUsage.collectRecordsInRange(minQueryStartMs, maxQueryEndMs) : [];
    const modelsByRange = new Map<string, ModelUsageSummary[]>();

    const hasMultipleAccounts = history.listAccountHashes().length > 1;
    for (const { groupKey, groupLabel, seg, winKind, queryStartMs, queryEndMs, quantStep } of queries) {
      // Skip segments overlapping another account's activity since local conversation DBs are machine-wide.
      if (hasMultipleAccounts && history.hasOtherAccountOverlap(accountHash, queryStartMs, queryEndMs)) {
        continue;
      }
      const rangeKey = `${queryStartMs}:${queryEndMs}`;
      let models = modelsByRange.get(rangeKey);
      if (!models) {
        models = aggregateRecords(collectRangeRecords(usageRecords, queryStartMs, queryEndMs), [], customRates).models;
        modelsByRange.set(rangeKey, models);
      }
      const poolModels = filterModelsForPool(
        groupKey,
        groupLabel,
        models,
        hasSeparateHeavyPool,
        hasSeparateFlashPool,
      );
      if (poolModels.length === 0) continue;

      const baseEst = estimateQuotaUsage(poolModels, benchmarkEntries, planKey, winKind, true, 1);
      if (baseEst.status !== 'ok' || baseEst.minPercent === null || baseEst.maxPercent === null) {
        continue;
      }

      const predMid = (baseEst.minPercent + baseEst.maxPercent) / 2;
      if (predMid < 4) continue;
      const segRatio = seg.deltaPp / predMid;
      if (segRatio < 0.45 || segRatio > 2.2) continue;

      const ageDays = Math.max(0, (nowMs - queryEndMs) / DAY_MS);
      const recencyWeight = Math.exp(-ageDays / RECENCY_TAU_DAYS);
      const snrWeight = seg.deltaPp / (seg.deltaPp + quantStep);
      const baseWeight = recencyWeight * snrWeight;

      // Compute per-model uncalibrated base predictions for Ridge regression
      const perModelBase = new Map<string, number>();
      for (const pm of poolModels) {
        if (pm.totalTokens <= 0) continue;
        const single = estimateQuotaUsage([pm], benchmarkEntries, planKey, winKind, true, 1);
        if (single.status !== 'ok' || single.minPercent === null || single.maxPercent === null) continue;
        const mPred = (single.minPercent + single.maxPercent) / 2;
        if (mPred > 0) {
          const mk = resolveCanonicalModelKey(pm.model, pm.modelSlug);
          perModelBase.set(mk, (perModelBase.get(mk) ?? 0) + mPred);
        }
      }

      const entry: CalSegmentEntry = {
        groupKey,
        groupLabel,
        winKind,
        startMs: seg.startMs,
        endMs: queryEndMs,
        observedPp: seg.deltaPp,
        predictedPp: predMid,
        baseWeight,
        recencyWeight,
        poolModels,
        perModelBase,
      };

      const item = { obs: seg.deltaPp, pred: predMid, baseWeight, recencyWeight };
      if (winKind === '5h') {
        entries5h.push(entry);
        poolItems5h.get(groupKey)!.push(item);
      } else {
        entriesWeekly.push(entry);
        poolItemsWeekly.get(groupKey)!.push(item);
      }
    }

    const obs5h = entries5h.reduce((s, e) => s + e.observedPp, 0);
    const count5h = entries5h.length;
    const obsWeekly = entriesWeekly.reduce((s, e) => s + e.observedPp, 0);
    const countWeekly = entriesWeekly.length;

    const allItems5h = entries5h.map((e) => ({
      obs: e.observedPp,
      pred: e.predictedPp,
      baseWeight: e.baseWeight,
      recencyWeight: e.recencyWeight,
    }));
    const allItemsWeekly = entriesWeekly.map((e) => ({
      obs: e.observedPp,
      pred: e.predictedPp,
      baseWeight: e.baseWeight,
      recencyWeight: e.recencyWeight,
    }));

    const factor5h = count5h >= 2 && obs5h >= 30 ? calcEmpiricalBayesFactor(allItems5h, PRIOR_PP_5H) : 1;
    const factorWeekly =
      countWeekly >= 1 && obsWeekly >= 15 ? calcEmpiricalBayesFactor(allItemsWeekly, PRIOR_PP_WEEKLY) : 1;

    const byPool: Record<string, CalibrationPoolSummary> = {};
    for (const gk of byGroup.keys()) {
      const list5 = poolItems5h.get(gk) ?? [];
      const listW = poolItemsWeekly.get(gk) ?? [];
      const o5 = list5.reduce((s, x) => s + x.obs, 0);
      const oW = listW.reduce((s, x) => s + x.obs, 0);
      const f5 = list5.length >= 2 && o5 >= 30 ? calcEmpiricalBayesFactor(list5, PRIOR_PP_5H) : 1;
      const fw = listW.length >= 1 && oW >= 15 ? calcEmpiricalBayesFactor(listW, PRIOR_PP_WEEKLY) : 1;
      byPool[gk] = {
        factor5h: f5,
        factorWeekly: fw,
        observedPp: Number((o5 + oW).toFixed(1)),
        segmentCount: list5.length + listW.length,
      };
    }

    const model5hMap =
      count5h >= 2 && obs5h >= 30
        ? solvePerModelFactors(entries5h, (gk) => (byPool[gk]?.factor5h !== 1 ? byPool[gk].factor5h : factor5h), RIDGE_LAMBDA_5H)
        : new Map<string, { factor: number; observedPp: number }>();
    const modelWMap =
      countWeekly >= 1 && obsWeekly >= 15
        ? solvePerModelFactors(entriesWeekly, (gk) => (byPool[gk]?.factorWeekly !== 1 ? byPool[gk].factorWeekly : factorWeekly), RIDGE_LAMBDA_WEEKLY)
        : new Map<string, { factor: number; observedPp: number }>();

    const byModel: Record<string, ModelCalibrationFactor> = {};
    const allModelKeys = new Set([...model5hMap.keys(), ...modelWMap.keys()]);
    for (const mk of allModelKeys) {
      const m5 = model5hMap.get(mk);
      const mw = modelWMap.get(mk);
      byModel[mk] = {
        factor5h: m5?.factor ?? 1,
        factorWeekly: mw?.factor ?? 1,
        observedPp: Number(((m5?.observedPp ?? 0) + (mw?.observedPp ?? 0)).toFixed(1)),
      };
    }

    // Evaluate post-calibration accuracy across all clean segments
    const poolCalForEval: PoolCalibration = byPool;
    const modelCalForEval: ModelCalibration = byModel;
    const allEntries = [...entries5h, ...entriesWeekly];
    const absErrors: number[] = [];
    const relErrorsPct: number[] = [];
    const records: CalibrationSampleRecord[] = allEntries.map((e) => {
      const globalF = e.winKind === '5h' ? factor5h : factorWeekly;
      const calEst = estimateQuotaUsage(
        e.poolModels,
        benchmarkEntries,
        planKey,
        e.winKind,
        true,
        globalF,
        poolCalForEval,
        modelCalForEval,
      );
      const calMid =
        calEst.minPercent !== null && calEst.maxPercent !== null
          ? (calEst.minPercent + calEst.maxPercent) / 2
          : e.predictedPp * globalF;
      const absErr = Math.abs(e.observedPp - calMid);
      absErrors.push(absErr);
      if (e.observedPp > 0) {
        relErrorsPct.push((absErr / e.observedPp) * 100);
      }
      return {
        groupKey: e.groupKey,
        groupLabel: e.groupLabel,
        windowKind: e.winKind,
        startMs: e.startMs,
        endMs: e.endMs,
        observedPp: Number(e.observedPp.toFixed(1)),
        predictedPp: Number(e.predictedPp.toFixed(1)),
        calibratedPp: Number(calMid.toFixed(1)),
        ratio: Number((e.observedPp / e.predictedPp).toFixed(2)),
      };
    });

    records.sort((a, b) => b.endMs - a.endMs);
    const maePp =
      absErrors.length > 0
        ? Number((absErrors.reduce((a, b) => a + b, 0) / absErrors.length).toFixed(2))
        : null;
    relErrorsPct.sort((a, b) => a - b);
    const medianRelErrorPct =
      relErrorsPct.length > 0
        ? Number(relErrorsPct[Math.floor(relErrorsPct.length / 2)].toFixed(1))
        : null;

    const summary: CalibrationSummary = {
      factor5h,
      observedPp: Number(obs5h.toFixed(1)),
      segmentCount: count5h,
      factorWeekly,
      observedWeeklyPp: Number(obsWeekly.toFixed(1)),
      weeklySegmentCount: countWeekly,
      byPool,
      byModel,
      maePp,
      medianRelErrorPct,
      records: records.slice(0, 12),
      resetAtMs,
      computedAtMs: nowMs,
    };
    this.cache.set(cacheKey, summary);
    return summary;
  }
}
