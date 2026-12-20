import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type {
  CycleSegment,
  GroupRangeDelta,
  QuotaBurnEstimate,
  QuotaGroup,
  QuotaSample,
  QuotaSnapshot,
  QuotaTimelinePoint,
  QuotaTimelineSeries,
} from '../shared/types.js';
import { LS_SOURCE_LABEL, QUOTA_FALLBACK_GUIDANCE } from './quotaClient.js';

const MAX_GAP_MS = 15 * 60 * 1000;
const DAY_MS = 86_400_000;

function utcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function listUtcDatesBetween(startMs: number, endMs: number): string[] {
  const dates: string[] = [];
  const startDay = Math.floor(startMs / DAY_MS) * DAY_MS;
  const endDay = Math.floor(endMs / DAY_MS) * DAY_MS;
  for (let d = startDay; d <= endDay; d += DAY_MS) {
    dates.push(utcDateKey(d));
  }
  return dates;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export class QuotaHistoryStore {
  private readonly baseDir: string;
  private readonly sessionSeq: number;
  private activeAccountHash = '';
  private lastSuccessByAccount = new Map<string, QuotaSnapshot>();
  private lastRecordedSampleByKey = new Map<string, QuotaSample>();
  private readonly sampleFiles = new Map<string, { stamp: string; samples: QuotaSample[]; corruptLines: number }>();
  private writeError: string | null = null;
  private prunedOnBoot = false;

  constructor(dataDir: string, sessionSeq = Date.now()) {
    this.baseDir = join(dataDir, 'quota-history');
    this.sessionSeq = sessionSeq;
  }

  getLastWriteError(): string | null {
    return this.writeError;
  }

  getActiveAccountHash(): string {
    return this.activeAccountHash;
  }

  listAccountHashes(): string[] {
    const hashes = new Set<string>();
    if (this.activeAccountHash) hashes.add(this.activeAccountHash);
    if (existsSync(this.baseDir)) {
      try {
        for (const entry of readdirSync(this.baseDir, { withFileTypes: true })) {
          if (entry.isDirectory() && /^[a-f0-9]{8,64}$/i.test(entry.name)) {
            hashes.add(entry.name);
          }
        }
      } catch {
        // Ignore unreadable history root
      }
    }
    return Array.from(hashes);
  }

  hasOtherAccountOverlap(accountHash: string, startMs: number, endMs: number): boolean {
    if (!accountHash || endMs <= startMs) return false;
    for (const other of this.listAccountHashes()) {
      if (other === accountHash) continue;
      const { samples } = this.loadSamples(other, startMs, endMs);
      if (samples.length > 0) return true;
    }
    return false;
  }

  /**
   * Reconciles a live quota fetch against account isolation and stale-fallback rules.
   * Never leaks previous account's snapshot when the active account changes.
   */
  reconcileFetch(live: QuotaSnapshot): QuotaSnapshot {
    if (live.status === 'ok' && live.account) {
      const nextHash = live.account.accountHash;
      const accountChanged = Boolean(this.activeAccountHash && this.activeAccountHash !== nextHash);
      if (accountChanged) {
        this.lastRecordedSampleByKey.clear();
      }
      this.activeAccountHash = nextHash;
      const normalized: QuotaSnapshot = {
        ...live,
        accountChanged,
      };
      this.lastSuccessByAccount.set(nextHash, normalized);
      this.appendSamples(nextHash, normalized.fetchedAtMs, normalized.groups);
      return normalized;
    }

    // Explicit sign-out / unauthenticated response: never preserve previous account's stale data.
    if (live.unauthenticated) {
      const hadActive = Boolean(this.activeAccountHash);
      this.clearActiveAccount();
      return {
        ...live,
        status: 'unavailable',
        guidance: live.guidance ?? QUOTA_FALLBACK_GUIDANCE,
        accountChanged: hadActive,
      };
    }

    // Live fetch failed or returned unavailable (transient error).
    // Only preserve cached snapshot for the SAME active account.
    if (this.activeAccountHash) {
      const cached = this.lastSuccessByAccount.get(this.activeAccountHash);
      if (cached) {
        return {
          ...cached,
          status: 'stale',
          fetchedAtMs: live.fetchedAtMs,
          errorMessage: live.errorMessage ?? '刷新失败，显示上次成功数据',
          guidance: QUOTA_FALLBACK_GUIDANCE,
          accountChanged: false,
        };
      }
    }

    return {
      ...live,
      status: 'unavailable',
      guidance: live.guidance ?? QUOTA_FALLBACK_GUIDANCE,
      accountChanged: false,
    };
  }

  /**
   * Explicitly switches or clears active account context (e.g. if user signs out).
   */
  clearActiveAccount(): void {
    this.activeAccountHash = '';
    this.lastRecordedSampleByKey.clear();
  }

  private accountDir(accountHash: string): string {
    return join(this.baseDir, accountHash);
  }

  private appendSamples(accountHash: string, tsMs: number, groups: QuotaGroup[]): void {
    if (!accountHash || groups.length === 0) return;
    const dir = this.accountDir(accountHash);
    const file = join(dir, `${utcDateKey(tsMs)}.jsonl`);
    const lines: string[] = [];

    for (const g of groups) {
      if (g.remainingPercent === null) continue;
      const dedupKey = `${accountHash}::${g.key}`;
      const prev = this.lastRecordedSampleByKey.get(dedupKey);
      // Record immediately when remainingPercent or resetTime changes; throttle identical idle writes to 3m.
      if (
        prev &&
        tsMs - prev.tsMs < 3 * 60_000 &&
        prev.remainingPercent === g.remainingPercent &&
        prev.resetTimeMs === g.resetTimeMs &&
        prev.sessionSeq === this.sessionSeq
      ) {
        continue;
      }
      const sample: QuotaSample = {
        tsMs,
        groupKey: g.key,
        groupLabel: g.label,
        remainingPercent: g.remainingPercent,
        resetTimeMs: g.resetTimeMs,
        sessionSeq: this.sessionSeq,
      };
      this.lastRecordedSampleByKey.set(dedupKey, sample);
      lines.push(JSON.stringify(sample));
    }

    if (lines.length === 0) return;
    if (!this.prunedOnBoot) {
      this.prunedOnBoot = true;
      this.pruneOldSamples(30, tsMs);
    }
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(file, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
      this.sampleFiles.delete(file);
      this.writeError = null;
    } catch (err) {
      this.writeError = err instanceof Error ? err.message : String(err);
    }
  }

  pruneOldSamples(maxAgeDays = 30, nowMs = Date.now()): number {
    if (!existsSync(this.baseDir) || !Number.isFinite(maxAgeDays) || maxAgeDays < 1) return 0;
    const cutoffKey = utcDateKey(nowMs - Math.floor(maxAgeDays) * DAY_MS);
    let pruned = 0;
    try {
      for (const entry of readdirSync(this.baseDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const acctDir = join(this.baseDir, entry.name);
        try {
          for (const fileName of readdirSync(acctDir)) {
            const m = fileName.match(/^(\d{4}-\d{2}-\d{2})\.jsonl$/);
            if (!m || m[1] >= cutoffKey) continue;
            const fullPath = join(acctDir, fileName);
            try {
              unlinkSync(fullPath);
              this.sampleFiles.delete(fullPath);
              pruned++;
            } catch {
              // Ignore locked or already deleted sample file
            }
          }
        } catch {
          // Ignore unreadable account directory
        }
      }
    } catch {
      // Ignore unreadable history root
    }
    return pruned;
  }

  loadSamples(accountHash: string, startMs: number, endMs: number): { samples: QuotaSample[]; corruptLines: number } {
    if (!accountHash || endMs < startMs) return { samples: [], corruptLines: 0 };
    const dir = this.accountDir(accountHash);
    if (!existsSync(dir)) return { samples: [], corruptLines: 0 };

    const dates = new Set(listUtcDatesBetween(startMs, endMs));
    let files: string[];
    try {
      files = readdirSync(dir).filter((name) => name.endsWith('.jsonl') && dates.has(name.slice(0, 10)));
    } catch {
      return { samples: [], corruptLines: 0 };
    }

    const samples: QuotaSample[] = [];
    let corruptLines = 0;
    for (const name of files.sort()) {
      const file = join(dir, name);
      try {
        const day = this.readSampleFile(file);
        corruptLines += day.corruptLines;
        for (const sample of day.samples) {
          if (sample.tsMs > startMs && sample.tsMs <= endMs) samples.push({ ...sample });
        }
      } catch {
        this.sampleFiles.delete(file);
        corruptLines++;
      }
    }

    samples.sort((a, b) => a.tsMs - b.tsMs);
    return { samples, corruptLines };
  }

  private readSampleFile(file: string): { samples: QuotaSample[]; corruptLines: number } {
    const { mtimeMs, size } = statSync(file);
    const stamp = `${mtimeMs}:${size}`;
    const cached = this.sampleFiles.get(file);
    if (cached?.stamp === stamp) return cached;

    const content = readFileSync(file, 'utf8');
    const samples: QuotaSample[] = [];
    let corruptLines = 0;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as Partial<QuotaSample>;
        if (
          typeof parsed.tsMs === 'number' &&
          Number.isFinite(parsed.tsMs) &&
          typeof parsed.groupKey === 'string' &&
          typeof parsed.groupLabel === 'string' &&
          typeof parsed.remainingPercent === 'number' &&
          Number.isFinite(parsed.remainingPercent)
        ) {
          samples.push({
            tsMs: parsed.tsMs,
            groupKey: parsed.groupKey,
            groupLabel: parsed.groupLabel,
            remainingPercent: parsed.remainingPercent,
            resetTimeMs:
              typeof parsed.resetTimeMs === 'number' && Number.isFinite(parsed.resetTimeMs)
                ? parsed.resetTimeMs
                : null,
            sessionSeq:
              typeof parsed.sessionSeq === 'number' && Number.isFinite(parsed.sessionSeq)
                ? parsed.sessionSeq
                : 0,
          });
        } else {
          corruptLines++;
        }
      } catch {
        corruptLines++;
      }
    }
    const day = { stamp, samples, corruptLines };
    this.sampleFiles.set(file, day);
    return day;
  }

  computeRangeDeltas(
    accountHash: string,
    groups: QuotaGroup[],
    startMs: number,
    endMs: number,
  ): GroupRangeDelta[] {
    if (!accountHash) return [];
    const { samples, corruptLines } = this.loadSamples(accountHash, startMs, endMs);

    const byGroup = new Map<string, { label: string; list: QuotaSample[] }>();
    for (const g of groups) {
      byGroup.set(g.key, { label: g.label, list: [] });
    }
    for (const s of samples) {
      const entry = byGroup.get(s.groupKey);
      if (entry) {
        entry.list.push(s);
        entry.label = s.groupLabel || entry.label;
      } else {
        byGroup.set(s.groupKey, { label: s.groupLabel, list: [s] });
      }
    }

    const out: GroupRangeDelta[] = [];
    for (const [groupKey, entry] of byGroup.entries()) {
      out.push(computeGroupDelta(groupKey, entry.label, entry.list, startMs, endMs, corruptLines));
    }
    return out;
  }

  buildTimeline(
    accountHash: string,
    groups: QuotaGroup[],
    startMs: number,
    endMs: number,
    maxPointsPerGroup = 100,
  ): QuotaTimelineSeries[] {
    if (!accountHash) return [];
    const { samples } = this.loadSamples(accountHash, startMs, endMs);
    const byGroup = new Map<string, { label: string; list: QuotaSample[] }>();
    for (const g of groups) {
      byGroup.set(g.key, { label: g.label, list: [] });
    }
    for (const s of samples) {
      const entry = byGroup.get(s.groupKey);
      if (entry) {
        entry.list.push(s);
        if (s.groupLabel) entry.label = s.groupLabel;
      } else {
        byGroup.set(s.groupKey, { label: s.groupLabel, list: [s] });
      }
    }

    const series: QuotaTimelineSeries[] = [];
    for (const [groupKey, entry] of byGroup.entries()) {
      if (entry.list.length === 0) continue;
      const rawPoints: QuotaTimelinePoint[] = entry.list.map((s, idx) => {
        const prev = idx > 0 ? entry.list[idx - 1] : null;
        const isReset = Boolean(prev && s.remainingPercent - prev.remainingPercent >= 15);
        return {
          tsMs: s.tsMs,
          remainingPercent: round1(s.remainingPercent),
          isReset: isReset || undefined,
        };
      });

      let points: QuotaTimelinePoint[];
      if (rawPoints.length <= maxPointsPerGroup) {
        points = rawPoints;
      } else {
        points = [];
        const step = (rawPoints.length - 1) / (maxPointsPerGroup - 1);
        const keep = new Set<number>([0, rawPoints.length - 1]);
        for (let i = 0; i < rawPoints.length; i++) {
          if (rawPoints[i].isReset) {
            keep.add(i);
            if (i > 0) keep.add(i - 1);
          }
        }
        for (let k = 0; k < maxPointsPerGroup; k++) {
          keep.add(Math.round(k * step));
        }
        for (let i = 0; i < rawPoints.length; i++) {
          if (keep.has(i)) points.push(rawPoints[i]);
        }
      }

      series.push({
        groupKey,
        groupLabel: entry.label,
        points,
      });
    }
    return series;
  }

  computeBurnEstimates(
    accountHash: string,
    groups: QuotaGroup[],
    nowMs: number,
    lowQuotaThreshold = 20,
  ): Record<string, QuotaBurnEstimate> {
    const result: Record<string, QuotaBurnEstimate> = {};
    const lookbackStart = nowMs - 2 * 3_600_000;
    const { samples } = accountHash ? this.loadSamples(accountHash, lookbackStart, nowMs) : { samples: [] };
    const byGroup = new Map<string, QuotaSample[]>();
    for (const s of samples) {
      const list = byGroup.get(s.groupKey);
      if (list) list.push(s);
      else byGroup.set(s.groupKey, [s]);
    }

    for (const g of groups) {
      const rem = g.remainingPercent;
      const isLow = lowQuotaThreshold > 0 && rem !== null && rem <= lowQuotaThreshold;
      let burnRatePpPerHour: number | null = null;
      let etaMinutes: number | null = null;

      const list = byGroup.get(g.key);
      if (list && list.length >= 2 && rem !== null && rem > 0) {
        const delta = computeGroupDelta(g.key, g.label, list, lookbackStart, nowMs);
        for (let i = delta.segments.length - 1; i >= 0; i--) {
          const seg = delta.segments[i];
          const elapsedMs = seg.endMs - seg.startMs;
          if (seg.sampleCount >= 2 && elapsedMs >= 5 * 60_000 && seg.deltaPp >= 2 && nowMs - seg.endMs <= 60 * 60_000) {
            const rate = seg.deltaPp / (elapsedMs / 3_600_000);
            if (rate > 0.5 && Number.isFinite(rate)) {
              burnRatePpPerHour = Number(rate.toFixed(1));
              const rawEtaMin = Math.round((rem / rate) * 60);
              const resetMins =
                g.resetTimeMs !== null && g.resetTimeMs > nowMs
                  ? Math.round((g.resetTimeMs - nowMs) / 60_000)
                  : null;
              if (rawEtaMin >= 1 && (resetMins === null || rawEtaMin < resetMins)) {
                etaMinutes = rawEtaMin;
              }
            }
            break;
          }
        }
      }

      result[g.key] = {
        groupKey: g.key,
        burnRatePpPerHour,
        etaMinutes,
        isLow,
      };
    }

    return result;
  }
}

export function computeGroupDelta(
  groupKey: string,
  groupLabel: string,
  samples: QuotaSample[],
  startMs: number,
  endMs: number,
  corruptLines = 0,
): GroupRangeDelta {
  if (samples.length < 2) {
    return {
      groupKey,
      groupLabel,
      status: 'unavailable',
      deltaPp: null,
      sampleCount: samples.length,
      isPartial: true,
      partialReasons: [samples.length === 0 ? '该区间暂无已采集样本' : '仅 1 个样本，至少需 2 点计算变化'],
      segments: [],
      source: LS_SOURCE_LABEL,
    };
  }

  const partialReasons: string[] = [];
  if (corruptLines > 0) {
    partialReasons.push(`存在 ${corruptLines} 条损坏采样记录`);
  }
  if (samples[0].tsMs - startMs > MAX_GAP_MS) {
    partialReasons.push('起始边界存在采样缺口');
  }
  if (endMs - samples[samples.length - 1].tsMs > MAX_GAP_MS) {
    partialReasons.push('结束边界存在采样缺口');
  }

  // Split into segments across true reset boundaries or large unexpected jumps (>5%).
  // Service restarts with identical resetTimeMs and minor server jitter (+0.5..2%) stay in the same cycle.
  const rawRuns: QuotaSample[][] = [[samples[0]]];
  let hasResetBoundary = false;
  let hasSessionGap = false;
  let hasAmbiguousJump = false;

  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const curr = samples[i];
    const bothIdleFull = prev.remainingPercent >= 100 && curr.remainingPercent >= 100;
    const currIsFiveHourWindow =
      curr.resetTimeMs === null || curr.resetTimeMs - curr.tsMs <= 6 * 3_600_000;
    // While idle at 100%, Antigravity rolls resetTime forward every poll; the first drop below 100%
    // anchors resetTime to burnStart + 5h and must stay in the same segment rather than dropping the initial burn.
    const startingFromFull =
      prev.remainingPercent >= 100 &&
      curr.remainingPercent < 100 &&
      currIsFiveHourWindow &&
      curr.tsMs - prev.tsMs <= MAX_GAP_MS;
    const resetChanged =
      !bothIdleFull &&
      !startingFromFull &&
      prev.resetTimeMs !== null &&
      curr.resetTimeMs !== null &&
      Math.abs(curr.resetTimeMs - prev.resetTimeMs) > 60_000;
    const upwardJump = curr.remainingPercent > prev.remainingPercent + 5.0;
    const sessionChanged = curr.sessionSeq !== prev.sessionSeq;
    const timeGap = curr.tsMs - prev.tsMs > MAX_GAP_MS;

    if (resetChanged || upwardJump) {
      if (resetChanged) hasResetBoundary = true;
      if (upwardJump && !resetChanged) hasAmbiguousJump = true;
      rawRuns.push([curr]);
    } else {
      if (sessionChanged) hasSessionGap = true;
      if (timeGap && !bothIdleFull) {
        partialReasons.push('周期内存在采样间隔缺口');
      }
      rawRuns[rawRuns.length - 1].push(curr);
    }
  }

  if (hasResetBoundary) partialReasons.push('跨越额度重置周期（已分段）');
  if (hasSessionGap) partialReasons.push('采样期间服务重启或中断');
  if (hasAmbiguousJump) partialReasons.push('检测到重置时间异常回弹，仅分段展示');

  const segments: CycleSegment[] = rawRuns.map((rawRun, idx) => {
    // Trim leading redundant idle 100% points so segment startMs marks the actual start of consumption.
    let startIdx = 0;
    if (
      rawRun.length >= 2 &&
      rawRun[0].remainingPercent >= 100 &&
      rawRun[rawRun.length - 1].remainingPercent < 100
    ) {
      while (
        startIdx + 1 < rawRun.length &&
        rawRun[startIdx + 1].remainingPercent >= 100
      ) {
        startIdx++;
      }
    }
    const run = startIdx > 0 ? rawRun.slice(startIdx) : rawRun;
    const first = run[0];
    const last = run[run.length - 1];
    // Consumed percentage points = startRemaining - endRemaining (positive = consumed, negative = restored)
    const deltaPp = round1(first.remainingPercent - last.remainingPercent);
    return {
      index: idx + 1,
      startMs: first.tsMs,
      endMs: last.tsMs,
      startPercent: round1(first.remainingPercent),
      endPercent: round1(last.remainingPercent),
      deltaPp,
      resetTimeMs: last.resetTimeMs,
      sampleCount: run.length,
      isPartial: run.length < 2 || hasSessionGap || hasAmbiguousJump,
    };
  });

  // If there was an ambiguous jump without explicit reset change, don't sum across segments.
  const validSegments = segments.filter((s) => s.sampleCount >= 2 && s.deltaPp >= 0);
  let totalDeltaPp: number | null = null;
  if (!hasAmbiguousJump && validSegments.length > 0) {
    totalDeltaPp = round1(validSegments.reduce((acc, seg) => acc + seg.deltaPp, 0));
  } else if (segments.length === 1) {
    totalDeltaPp = segments[0].deltaPp;
  }

  const isPartial =
    partialReasons.length > 0 ||
    segments.some((s) => s.sampleCount < 2) ||
    totalDeltaPp === null;

  return {
    groupKey,
    groupLabel,
    status: totalDeltaPp === null ? 'unavailable' : isPartial ? 'partial' : 'ok',
    deltaPp: totalDeltaPp,
    sampleCount: samples.length,
    isPartial,
    partialReasons: Array.from(new Set(partialReasons)),
    segments,
    source: LS_SOURCE_LABEL,
  };
}
