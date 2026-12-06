import type {
  AntigravityPlanKey,
  DailyUsageBucket,
  GroupRangeDelta,
  HeatmapBucket,
  InlineDisplayMode,
  QuotaEstimateResult,
  QuotaGroup,
  QuotaWindowKind,
  RangePreset,
  SparklinePoint,
  UsageDashboardPayload,
} from '../shared/types.js';

const AUTO_REFRESH_MS = 5 * 60 * 1000;

export type DashboardTab = 'overview' | 'details' | 'settings';
export type HeatmapMetric = 'tokens' | 'requests' | 'usd';

export interface DashboardTransport {
  refresh(args: { preset: RangePreset; startMs?: number; endMs?: number; force: boolean }): Promise<UsageDashboardPayload>;
  queryRange(args: { preset: RangePreset; startMs?: number; endMs?: number }): Promise<UsageDashboardPayload>;
  setPreferences(args: {
    planKey?: AntigravityPlanKey | null;
    windowKind?: QuotaWindowKind;
    inlineDisplayMode?: InlineDisplayMode;
    preset: RangePreset;
    startMs?: number;
    endMs?: number;
  }): Promise<UsageDashboardPayload>;
  syncModelDial(args: { preset: RangePreset; startMs?: number; endMs?: number }): Promise<UsageDashboardPayload>;
  checkUpdate(args: { preset: RangePreset; startMs?: number; endMs?: number }): Promise<UsageDashboardPayload>;
  applyUpdate(args: { preset: RangePreset; startMs?: number; endMs?: number }): Promise<UsageDashboardPayload>;
}

interface UiState {
  payload: UsageDashboardPayload | null;
  activeTab: DashboardTab;
  heatmapMetric: HeatmapMetric;
  preset: RangePreset;
  customStartInput: string;
  customEndInput: string;
  customAppliedStartMs?: number;
  customAppliedEndMs?: number;
  loading: boolean;
  localError: string | null;
  expandedGroups: Set<string>;
  expandedSegments: Set<string>;
  selectedDayKey: string | null;
  lastAccountHash: string;
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toDatetimeLocalValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function fmtClock(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function fmtShortDateTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtIsoLocal(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? fmtShortDateTime(ms) : '—';
}

function fmtCountdown(resetTimeMs: number | null, nowMs: number): string {
  if (!resetTimeMs || !Number.isFinite(resetTimeMs)) return '重置时间未知';
  const diff = resetTimeMs - nowMs;
  const clock = new Date(resetTimeMs).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (diff <= 0) return `已到重置窗口 ${clock}`;
  const mins = Math.floor(diff / 60_000);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return `${days}d ${remHours}h 后重置 (${clock})`;
  }
  if (hours > 0) return `${hours}h ${String(remMins).padStart(2, '0')}m 后重置 (${clock})`;
  return `${Math.max(1, remMins)}m 后重置 (${clock})`;
}

function fmtTokens(n: number): string {
  if (!Number.isFinite(n)) return '不可用';
  if (n === 0) return '0';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return n.toLocaleString('en-US');
}

function fmtUsd(usd: number | null, status: string): string {
  if (status === 'zero') return '$0.00';
  if (usd === null || status === 'unavailable') return '不可用';
  const formatted = usd < 0.01 && usd > 0 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
  return status === 'partial' ? `≈ ${formatted} (部分)` : `≈ ${formatted}`;
}

function fmtEstimatePct(est: QuotaEstimateResult | null | undefined): string {
  if (!est || est.status === 'unavailable' || est.minPercent === null || est.maxPercent === null) {
    return '不可用';
  }
  if (est.status === 'zero') return '0%';
  const fmt = (v: number) => (v < 0.01 && v > 0 ? '<0.01' : v.toFixed(2));
  const core =
    Math.abs(est.maxPercent - est.minPercent) < 0.05
      ? `${fmt((est.minPercent + est.maxPercent) / 2)}%`
      : `${fmt(est.minPercent)}–${fmt(est.maxPercent)}%`;
  return est.isIndirect ? `≈ ${core}` : core;
}

function planDisplayName(planKey: AntigravityPlanKey): string {
  if (planKey === 'ultra20x') return 'AI Ultra 20×';
  if (planKey === 'ultra5x') return 'AI Ultra 5×';
  return 'AI Pro';
}

function windowShortName(windowKind: QuotaWindowKind): string {
  return windowKind === 'weekly' ? '周窗口' : '5h 窗口';
}

function toneClass(pct: number | null): string {
  if (pct === null) return '';
  if (pct <= 10) return 'critical';
  if (pct <= 25) return 'warn';
  return '';
}

function renderSparkline(points: SparklinePoint[], accessor: (p: SparklinePoint) => number, uid: string): string {
  const vals = points.length >= 2 ? points.map(accessor) : [0, 0];
  const maxVal = Math.max(...vals);
  const w = 220;
  const h = 30;
  const padY = 3;
  const coords = vals.map((v, i) => {
    const x = (i / Math.max(1, vals.length - 1)) * w;
    const ratio = maxVal > 0 ? v / maxVal : 0;
    const y = h - padY - ratio * (h - padY * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const lineD = `M ${coords.join(' L ')}`;
  const areaD = `${lineD} L ${w},${h} L 0,${h} Z`;

  return `
    <div class="spark-wrap" aria-hidden="true">
      <svg class="spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="sp-${esc(uid)}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent-line)" stop-opacity="0.22"/>
            <stop offset="100%" stop-color="var(--accent-line)" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        <path d="${areaD}" fill="url(#sp-${esc(uid)})"/>
        <path d="${lineD}" fill="none" stroke="var(--accent-line)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </div>
  `;
}

export function createDashboardController(transport: DashboardTransport) {
  const nowInitial = Date.now();
  const state: UiState = {
    payload: null,
    activeTab: 'overview',
    heatmapMetric: 'tokens',
    preset: 'today',
    customStartInput: toDatetimeLocalValue(nowInitial - 60 * 60 * 1000),
    customEndInput: toDatetimeLocalValue(nowInitial),
    loading: true,
    localError: null,
    expandedGroups: new Set(),
    expandedSegments: new Set(),
    selectedDayKey: null,
    lastAccountHash: '',
  };

  let requestSeq = 0;
  let autoRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  function scheduleAutoRefresh(): void {
    if (autoRefreshTimer) {
      clearTimeout(autoRefreshTimer);
      autoRefreshTimer = null;
    }
    if (document.visibilityState !== 'visible') return;
    autoRefreshTimer = setTimeout(() => {
      autoRefreshTimer = null;
      if (document.visibilityState === 'visible') {
        void triggerRefresh(false);
      }
    }, AUTO_REFRESH_MS);
  }

  function applyPayload(next: UsageDashboardPayload | undefined): void {
    if (!next || typeof next !== 'object' || !next.quota) return;
    const incomingHash = next.quota.account?.accountHash ?? '';
    if (
      next.quota.accountChanged ||
      (state.lastAccountHash && incomingHash && state.lastAccountHash !== incomingHash) ||
      (state.lastAccountHash && !incomingHash && next.quota.status === 'unavailable')
    ) {
      state.expandedGroups.clear();
      state.expandedSegments.clear();
      state.selectedDayKey = null;
    }
    if (incomingHash) {
      state.lastAccountHash = incomingHash;
    } else if (next.quota.status === 'unavailable') {
      state.lastAccountHash = '';
    }
    state.payload = next;
    state.preset = next.range.preset;
    state.loading = false;
    state.localError = null;

    if (state.selectedDayKey && !next.localUsage.dailyBuckets.some((b) => b.dateKey === state.selectedDayKey)) {
      state.selectedDayKey = null;
    }
    render();
    scheduleAutoRefresh();
  }

  async function runRequest(fn: () => Promise<UsageDashboardPayload>): Promise<void> {
    const seq = ++requestSeq;
    state.loading = true;
    state.localError = null;
    render();

    try {
      const payload = await fn();
      if (seq !== requestSeq) return;
      if (payload && payload.quota) {
        applyPayload(payload);
      } else {
        state.loading = false;
        state.localError = '未返回有效额度数据';
        render();
      }
    } catch (err) {
      if (seq !== requestSeq) return;
      state.loading = false;
      state.localError = err instanceof Error ? err.message : String(err);
      render();
    }
  }

  function rangeArgs(): { preset: RangePreset; startMs?: number; endMs?: number } {
    return {
      preset: state.preset,
      ...(state.preset === 'custom' && state.customAppliedStartMs && state.customAppliedEndMs
        ? { startMs: state.customAppliedStartMs, endMs: state.customAppliedEndMs }
        : {}),
    };
  }

  async function triggerRefresh(force: boolean): Promise<void> {
    await runRequest(() =>
      transport.refresh({
        ...rangeArgs(),
        force,
      }),
    );
  }

  async function selectPreset(preset: RangePreset): Promise<void> {
    state.preset = preset;
    state.selectedDayKey = null;
    if (preset === 'custom') {
      const end = Date.now();
      const start = state.customAppliedStartMs ?? end - 60 * 60 * 1000;
      const endResolved = state.customAppliedEndMs ?? end;
      state.customStartInput = toDatetimeLocalValue(start);
      state.customEndInput = toDatetimeLocalValue(endResolved);
      render();
      return;
    }
    await runRequest(() => transport.queryRange({ preset }));
  }

  async function applyCustomRange(): Promise<void> {
    const startMs = Date.parse(state.customStartInput);
    const endMs = Date.parse(state.customEndInput);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) {
      state.localError = '自选区间无效：开始时间必须早于结束时间';
      render();
      return;
    }
    state.customAppliedStartMs = startMs;
    state.customAppliedEndMs = endMs;
    state.selectedDayKey = null;
    await runRequest(() =>
      transport.queryRange({
        preset: 'custom',
        startMs,
        endMs,
      }),
    );
  }

  function renderQuotaCard(group: QuotaGroup, nowMs: number): string {
    const pct = group.remainingPercent;
    const tone = toneClass(pct);
    const pctText = pct !== null ? `${pct}%` : '—';
    const fillWidth = pct !== null ? Math.max(0, Math.min(100, pct)) : 0;
    const circumference = 113.097;
    const dashOffset = circumference * (1 - fillWidth / 100);
    const resetText = fmtCountdown(group.resetTimeMs, nowMs);
    const isWeeklyCapped =
      group.resetTimeMs !== null &&
      group.resetTimeMs - nowMs > 6 * 3_600_000 &&
      pct !== null &&
      pct < 100;
    const weeklyBadge = isWeeklyCapped
      ? `<span class="badge-soft badge-warn" title="当前剩余百分比受周额度上限约束（非 5h 窗口）">周额度受限</span>`
      : '';
    const isExpanded = state.expandedGroups.has(group.key);
    const chips = isExpanded
      ? `<div class="model-chips">${group.models
          .map((m) => `<span class="model-chip">${esc(m.label)}</span>`)
          .join('')}</div>`
      : '';

    return `
      <article class="quota-row-card" aria-label="${esc(group.label)}">
        <div class="quota-card-main">
          <div class="quota-ring-wrap" role="progressbar" aria-label="${esc(group.label)} 剩余 ${esc(pctText)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct ?? 0}">
            <svg class="quota-ring" viewBox="0 0 44 44" aria-hidden="true">
              <circle class="quota-ring-track" cx="22" cy="22" r="18" fill="none" stroke-width="4" />
              <circle class="quota-ring-fill ${tone || 'ok'}" cx="22" cy="22" r="18" fill="none" stroke-width="4" stroke-linecap="round" stroke-dasharray="113.1" stroke-dashoffset="${dashOffset.toFixed(2)}" transform="rotate(-90 22 22)" />
            </svg>
            <span class="quota-ring-text ${tone}">${esc(pctText)}</span>
          </div>
          <div class="quota-body">
            <div class="quota-card-head">
              <div class="quota-group-name" title="${esc(group.label)}">${esc(group.label)} ${weeklyBadge}</div>
            </div>
            <div class="quota-card-meta">
              <span>${esc(resetText)}</span>
              <button type="button" class="btn btn-ghost" data-action="toggle-group" data-group="${esc(group.key)}" aria-expanded="${isExpanded}">
                ${group.models.length} 个模型 ${isExpanded ? '▴' : '▾'}
              </button>
            </div>
          </div>
        </div>
        ${chips}
      </article>
    `;
  }

  function renderDeltaRow(delta: GroupRangeDelta): string {
    const isExpanded = state.expandedSegments.has(delta.groupKey);
    const deltaText =
      delta.deltaPp === null
        ? '不可用'
        : delta.deltaPp > 0
          ? `−${delta.deltaPp.toFixed(1)} 百分点`
          : delta.deltaPp === 0
            ? '0.0 百分点'
            : `+${Math.abs(delta.deltaPp).toFixed(1)} 百分点`;

    const partialBadge = delta.isPartial ? `<span class="badge-soft badge-warn">部分</span>` : '';
    const segBtn =
      delta.segments.length > 0
        ? `<button type="button" class="btn btn-ghost" data-action="toggle-segments" data-group="${esc(delta.groupKey)}" aria-expanded="${isExpanded}">采样 ${delta.segments.length} 段 ${isExpanded ? '▴' : '▾'}</button>`
        : '';

    const segList =
      isExpanded && delta.segments.length > 0
        ? `<div class="segments-list">
            ${delta.partialReasons.length ? `<div>提示：${esc(delta.partialReasons.join('；'))}</div>` : ''}
            ${delta.segments
              .map(
                (seg) => {
                  const winTag =
                    seg.resetTimeMs !== null && seg.resetTimeMs - seg.endMs > 6 * 3_600_000
                      ? ' [周]'
                      : '';
                  return `<div class="segment-item"><span>第 ${seg.index} 段${winTag} / ${fmtShortDateTime(seg.startMs)} → ${fmtShortDateTime(seg.endMs)} (${seg.sampleCount}点)</span><span>${seg.startPercent}% → ${seg.endPercent}% (${seg.deltaPp >= 0 ? `−${seg.deltaPp}` : `+${Math.abs(seg.deltaPp)}`} pp)</span></div>`;
                },
              )
              .join('')}
          </div>`
        : delta.partialReasons.length > 0 && delta.segments.length === 0
          ? `<div class="card-sub">${esc(delta.partialReasons[0])}</div>`
          : '';

    return `
      <div class="delta-row">
        <div class="delta-main">
          <span>${esc(delta.groupLabel)}</span>
          <span class="delta-value">${esc(deltaText)} ${partialBadge} ${segBtn}</span>
        </div>
        ${segList}
      </div>
    `;
  }

  function renderDailyChart(buckets: DailyUsageBucket[]): string {
    if (buckets.length <= 1) return '';
    const maxTokens = Math.max(1, ...buckets.map((b) => b.totalTokens));
    const isCompact = buckets.length > 10;
    const step = isCompact ? Math.ceil(buckets.length / 6) : 1;
    const minTailGap = Math.ceil(step / 2);
    return `
      <div class="daily-chart${isCompact ? ' compact' : ''}" role="group" aria-label="每日用量柱状图">
        ${buckets
          .map((b, idx) => {
            const totalH = b.totalTokens > 0 ? Math.max(3, Math.round((b.totalTokens / maxTokens) * 42)) : 0;
            const cacheH = b.totalTokens > 0 ? Math.round((b.cacheReadTokens / b.totalTokens) * totalH) : 0;
            const inputH = b.totalTokens > 0 ? Math.round((b.inputTokens / b.totalTokens) * totalH) : 0;
            const outputH = Math.max(0, totalH - cacheH - inputH);
            const pressed = state.selectedDayKey === b.dateKey;
            const shortDay = b.dateKey.slice(5);
            const showLabel =
              !isCompact ||
              idx === 0 ||
              idx === buckets.length - 1 ||
              (idx % step === 0 && buckets.length - 1 - idx >= minTailGap);
            return `
              <button type="button" class="day-col" data-action="select-day" data-day="${esc(b.dateKey)}" aria-pressed="${pressed}" title="${esc(b.dateKey)} / ${fmtTokens(b.totalTokens)} tokens">
                <div class="day-bar-wrap">
                  <div class="day-bar-stack" style="height: ${totalH}px">
                    <div class="comp-seg-cache" style="height: ${cacheH}px"></div>
                    <div class="comp-seg-input" style="height: ${inputH}px"></div>
                    <div class="comp-seg-output" style="height: ${outputH}px"></div>
                  </div>
                </div>
                ${showLabel ? `<span class="day-label">${esc(shortDay)}</span>` : '<span class="day-label" aria-hidden="true"></span>'}
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderHeatmap(buckets: HeatmapBucket[], inRangeKeys: Set<string>): string {
    if (!buckets || buckets.length === 0) {
      return '';
    }
    const metricVal = (b: HeatmapBucket) =>
      state.heatmapMetric === 'requests'
        ? b.requestCount
        : state.heatmapMetric === 'usd'
          ? b.apiEquivalentUsd
          : b.totalTokens;

    const nonZero = buckets.map(metricVal).filter((v) => v > 0).sort((a, b) => a - b);
    const maxVal = nonZero.length > 0 ? nonZero[nonZero.length - 1] : 0;
    const q1 = nonZero.length > 0 ? nonZero[Math.floor(nonZero.length * 0.25)] : 0;
    const q2 = nonZero.length > 0 ? nonZero[Math.floor(nonZero.length * 0.5)] : 0;
    const q3 = nonZero.length > 0 ? nonZero[Math.floor(nonZero.length * 0.78)] : 0;

    const levelFor = (v: number): number => {
      if (v <= 0 || maxVal <= 0) return 0;
      if (v >= q3) return 4;
      if (v >= q2) return 3;
      if (v >= q1) return 2;
      return 1;
    };

    const totalCols = Math.ceil(buckets.length / 7);
    const paddedCells = totalCols * 7;
    const cellsHtml: string[] = [];
    for (let i = 0; i < paddedCells; i++) {
      if (i >= buckets.length) {
        cellsHtml.push('<span class="heat-cell heat-empty-pad" aria-hidden="true"></span>');
        continue;
      }
      const b = buckets[i];
      const v = metricVal(b);
      const lvl = levelFor(v);
      const isSelected = state.selectedDayKey === b.dateKey ? '1' : '0';
      const clickable = inRangeKeys.has(b.dateKey);
      const tip = `${b.dateKey} | Token: ${fmtTokens(b.totalTokens)} | 请求: ${b.requestCount} 次 | API: ${b.apiEquivalentUsd > 0 ? `$${b.apiEquivalentUsd.toFixed(2)}` : '$0.00'}`;
      cellsHtml.push(
        `<button type="button" class="heat-cell" data-level="${lvl}" data-selected="${isSelected}" ${clickable ? `data-action="select-day" data-day="${esc(b.dateKey)}"` : 'disabled'} title="${esc(tip)}" aria-label="${esc(tip)}"></button>`,
      );
    }

    const activeDays = buckets.filter((b) => b.requestCount > 0).length;
    const axisIndices = [0, Math.floor(buckets.length * 0.33), Math.floor(buckets.length * 0.66), buckets.length - 1];
    const axisLabels = Array.from(new Set(axisIndices.map((idx) => buckets[idx]?.dateKey.slice(5).replace('-', '/') ?? ''))).filter(Boolean);

    return `
      <section class="section-card" aria-label="用量热力图">
        <div class="card-head">
          <div class="card-title">
            <span>用量热力图</span>
            <span class="card-sub">近 32 周 / 活跃 ${activeDays} 天</span>
          </div>
          <div class="pill-group" role="tablist" aria-label="热力图维度">
            <button type="button" class="pill-btn" role="tab" data-action="heat-metric" data-metric="tokens" aria-selected="${state.heatmapMetric === 'tokens'}">Token</button>
            <button type="button" class="pill-btn" role="tab" data-action="heat-metric" data-metric="requests" aria-selected="${state.heatmapMetric === 'requests'}">请求</button>
            <button type="button" class="pill-btn" role="tab" data-action="heat-metric" data-metric="usd" aria-selected="${state.heatmapMetric === 'usd'}">费用</button>
          </div>
        </div>
        <div class="heatmap-grid">${cellsHtml.join('')}</div>
        <div class="heatmap-axis">
          <div class="heatmap-ticks">${axisLabels.map((lbl) => `<span>${esc(lbl)}</span>`).join('')}</div>
          <div class="heatmap-legend">
            <span>少</span>
            <i class="legend-sq" style="background:var(--heat-0)"></i>
            <i class="legend-sq" style="background:var(--heat-1)"></i>
            <i class="legend-sq" style="background:var(--heat-2)"></i>
            <i class="legend-sq" style="background:var(--heat-3)"></i>
            <i class="legend-sq" style="background:var(--heat-4)"></i>
            <span>多</span>
          </div>
        </div>
      </section>
    `;
  }

  function render(): void {
    const root = document.getElementById('app');
    if (!root) return;

    const payload = state.payload;
    if (!payload) {
      root.innerHTML = `
        <div class="section-card">
          <div class="empty-note">${state.localError ? esc(state.localError) : '正在读取 Antigravity 额度与本机用量…'}</div>
          ${state.localError ? `<button type="button" class="btn" data-action="refresh">重试</button>` : ''}
        </div>
      `;
      return;
    }

    const { quota, quotaDeltas, localUsage, generatedAtMs } = payload;
    const acctHtml = quota.account
      ? `<span class="plan-badge">${esc(quota.account.planName || quota.account.tierName || 'Pro')}</span><span class="account-email" title="${esc(quota.account.email)}">${esc(quota.account.email)}</span>`
      : `<span class="plan-badge">未登录</span>`;

    let statusChipClass = 'status-chip';
    let statusChipText = `${fmtClock(quota.lastSuccessAtMs ?? quota.fetchedAtMs)} 更新`;
    if (quota.status === 'stale') {
      statusChipClass = 'status-chip stale';
      statusChipText = `数据已过期 / ${fmtClock(quota.lastSuccessAtMs)}`;
    } else if (quota.status === 'unavailable') {
      statusChipClass = 'status-chip error';
      statusChipText = '额度不可用';
    }

    const banners: string[] = [];
    if (quota.status === 'stale') {
      banners.push(
        `<div class="banner stale" role="status"><strong>数据已过期</strong><span>${esc(quota.errorMessage ?? '刷新失败')}，当前保留同一账号上次成功于 ${fmtClock(quota.lastSuccessAtMs)} 的额度快照。</span></div>`,
      );
    } else if (quota.status === 'unavailable') {
      banners.push(
        `<div class="banner error" role="alert"><strong>额度不可用</strong><span>${esc(quota.errorMessage ?? '无法读取官方额度')}</span><span>${esc(quota.guidance ?? '请前往 Settings → Models 查看。')}</span></div>`,
      );
    }
    if (state.localError) {
      banners.push(`<div class="banner error" role="alert">${esc(state.localError)}</div>`);
    }

    const tabsHtml = ([
      ['overview', '概览'],
      ['details', '明细与采样'],
      ['settings', '基准与设置'],
    ] as Array<[DashboardTab, string]>)
      .map(
        ([tabId, label]) =>
          `<button type="button" class="nav-pill" role="tab" data-action="tab" data-tab="${tabId}" aria-selected="${state.activeTab === tabId}">${label}</button>`,
      )
      .join('');

    const presetPillsHtml = ([
      ['10m', '10 分钟'],
      ['today', '今日'],
      ['week', '本周'],
      ['30d', '近 30 天'],
      ['custom', '自选'],
    ] as Array<[RangePreset, string]>)
      .map(
        ([p, label]) =>
          `<button type="button" class="pill-btn" role="tab" data-action="preset" data-preset="${p}" aria-selected="${state.preset === p}">${label}</button>`,
      )
      .join('');

    const customRangeHtml =
      state.preset === 'custom'
        ? `<div class="custom-range-box">
            <div class="custom-inputs">
              <label class="field-label">开始时间
                <input id="custom-start" class="field-input" type="datetime-local" step="1" value="${esc(state.customStartInput)}" />
              </label>
              <label class="field-label">结束时间
                <input id="custom-end" class="field-input" type="datetime-local" step="1" value="${esc(state.customEndInput)}" />
              </label>
            </div>
            <div class="custom-actions">
              <div class="quick-chips" role="group" aria-label="快捷时长">
                <button type="button" class="btn" data-action="quick-mins" data-mins="30">30m</button>
                <button type="button" class="btn" data-action="quick-mins" data-mins="60">1h</button>
                <button type="button" class="btn" data-action="quick-mins" data-mins="180">3h</button>
                <button type="button" class="btn" data-action="quick-mins" data-mins="300">5h</button>
              </div>
              <button type="button" class="btn btn-primary" data-action="apply-custom">应用</button>
            </div>
          </div>`
        : '';

    const selectedDay = state.selectedDayKey
      ? localUsage.dailyBuckets.find((b) => b.dateKey === state.selectedDayKey) ?? null
      : null;

    const activeInput = selectedDay ? selectedDay.inputTokens : localUsage.inputTokens;
    const activeCache = selectedDay ? selectedDay.cacheReadTokens : localUsage.cacheReadTokens;
    const activeOutput = selectedDay ? selectedDay.outputTokens : localUsage.outputTokens;
    const activeTotal = selectedDay ? selectedDay.totalTokens : localUsage.totalTokens;
    const activeUsd = selectedDay ? selectedDay.apiEquivalentUsd : localUsage.apiEquivalentUsd;
    const activeRequests = selectedDay ? (selectedDay.requestCount ?? 0) : localUsage.totalRequests;
    const activeUsdStatus = selectedDay
      ? selectedDay.totalTokens === 0
        ? 'zero'
        : selectedDay.isPartialPricing
          ? localUsage.apiEquivalentStatus === 'unavailable'
            ? 'unavailable'
            : 'partial'
          : 'ok'
      : localUsage.apiEquivalentStatus;

    const totalTokensLabel = localUsage.status === 'unavailable' ? '不可用' : fmtTokens(activeTotal);
    const totalInSum = activeInput + activeCache;
    const cacheRate = totalInSum > 0 ? ((activeCache / totalInSum) * 100).toFixed(1) : null;

    const primaryWin = payload.preferences.windowKind ?? '5h';
    const est5h = selectedDay?.estimate5h ?? localUsage.estimate5h ?? localUsage.estimate;
    const estWeekly = selectedDay?.estimateWeekly ?? localUsage.estimateWeekly ?? localUsage.estimate;
    const est = primaryWin === 'weekly' ? estWeekly : est5h;
    const secondaryEst = primaryWin === 'weekly' ? est5h : estWeekly;
    const secondaryLabel = primaryWin === 'weekly' ? '5h' : '周';

    const estValueLabel = fmtEstimatePct(est);
    const estTag = est.isIncomplete
      ? `<span class="badge-soft badge-warn" title="未计入模型: ${esc(est.unbenchmarkedModels.join(', '))}">部分</span>`
      : est.isIndirect
        ? '<span class="badge-soft badge-neutral">间接</span>'
        : '';
    const winTag = selectedDay ? `${windowShortName(est.windowKind)} / ${selectedDay.dateKey.slice(5)}` : windowShortName(est.windowKind);
    const unbenchTip = est.unbenchmarkedModels.length > 0 ? ` / 未计入: ${est.unbenchmarkedModels.join(', ')}` : '';
    const estSub1 = `${secondaryLabel}窗口 ${fmtEstimatePct(secondaryEst)} / ${planDisplayName(est.planKey)}`;
    const calSuffix =
      est.windowKind === '5h' && payload.calibration && Math.abs(payload.calibration.factor5h - 1) >= 0.02
        ? ` / 校准 ×${payload.calibration.factor5h.toFixed(2)}`
        : '';
    const estSub2 =
      est.unbenchmarkedModels.length > 0
        ? `未计入: ${est.unbenchmarkedModels.join(', ')}`
        : `${est.isIndirect ? '基于 API 等值推算' : 'ModelDial API 等值基准'}${calSuffix}`;

    const avgUsdPerReq =
      activeUsd !== null && activeRequests > 0
        ? activeUsd / activeRequests
        : null;
    const pricedReqCount = selectedDay
      ? (selectedDay.pricedRequestCount ?? 0)
      : localUsage.models.reduce((sum, m) => (m.pricingStatus === 'priced' ? sum + m.requestCount : sum), 0);

    const spark = localUsage.sparkline ?? [];
    const kpiGridHtml = `
      <section class="kpi-grid" aria-label="核心指标">
        <article class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-title"><span>本机估算 (${esc(winTag)})</span>${estTag}</span>
            <span class="kpi-icon-badge" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v4l2.5 1.5"/><circle cx="8" cy="8" r="6"/></svg>
            </span>
          </div>
          <div class="kpi-hero">${esc(estValueLabel)}</div>
          <div class="kpi-sub-stack">
            <span class="kpi-sub-line">${esc(estSub1)}</span>
            <span class="kpi-sub-line" title="${esc(est.basisNote + unbenchTip)}">${esc(estSub2)}</span>
          </div>
          ${renderSparkline(spark, (p) => p.estPercent, 'est')}
        </article>

        <article class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-title">累计 Token${selectedDay ? ` (${esc(selectedDay.dateKey.slice(5))})` : ''}</span>
            <span class="kpi-icon-badge" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 5.5 8 2l6 3.5L8 9 2 5.5Z"/><path d="m2 8.5 6 3.5 6-3.5"/><path d="m2 11.5 6 3 6-3"/></svg>
            </span>
          </div>
          <div class="kpi-hero">${esc(totalTokensLabel)}</div>
          <div class="kpi-sub-stack">
            <span class="kpi-sub-line">${fmtTokens(activeInput)} 非缓存输入 / ${fmtTokens(activeOutput)} 输出</span>
            <span class="kpi-sub-line">${cacheRate ? `缓存命中 <span class="kpi-highlight">${cacheRate}%</span> (${fmtTokens(activeCache)})` : `${activeRequests} 次请求`}</span>
          </div>
          ${renderSparkline(spark, (p) => p.totalTokens, 'tok')}
        </article>

        <article class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-title">API 等值费用</span>
            <span class="kpi-icon-badge" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3.5" width="11" height="9" rx="1.8"/><path d="M5.5 7h5M5.5 9.5h3"/></svg>
            </span>
          </div>
          <div class="kpi-hero">${esc(fmtUsd(activeUsd, activeUsdStatus))}</div>
          <div class="kpi-sub-stack">
            <span class="kpi-sub-line">${avgUsdPerReq !== null ? `单次均价 $${avgUsdPerReq.toFixed(3)}` : `区间请求 ${activeRequests} 次`}</span>
            <span class="kpi-sub-line">已定价 ${pricedReqCount} / ${activeRequests} 次请求</span>
          </div>
          ${renderSparkline(spark, (p) => p.apiEquivalentUsd, 'usd')}
        </article>
      </section>
    `;

    const inRangeDayKeys = new Set(localUsage.dailyBuckets.map((b) => b.dateKey));
    const heatmapHtml = renderHeatmap(localUsage.heatmapBuckets ?? [], inRangeDayKeys);

    const inPct = activeTotal > 0 ? Math.round((activeInput / activeTotal) * 100) : 0;
    const cachePct = activeTotal > 0 ? Math.round((activeCache / activeTotal) * 100) : 0;
    const outPct = activeTotal > 0 ? Math.max(0, 100 - inPct - cachePct) : 0;
    const compBarHtml =
      localUsage.status === 'ok' && activeTotal > 0
        ? `<div class="comp-bar" aria-label="Token 构成">
            <div class="comp-seg-input" style="width:${((activeInput / activeTotal) * 100).toFixed(1)}%"></div>
            <div class="comp-seg-cache" style="width:${((activeCache / activeTotal) * 100).toFixed(1)}%"></div>
            <div class="comp-seg-output" style="width:${((activeOutput / activeTotal) * 100).toFixed(1)}%"></div>
          </div>
          <div class="legend-row">
            <span class="legend-item"><i class="dot" style="background:var(--bar-input)"></i>输入 ${fmtTokens(activeInput)} (${inPct}%)</span>
            <span class="legend-item"><i class="dot" style="background:var(--bar-cache)"></i>缓存 ${fmtTokens(activeCache)} (${cachePct}%)</span>
            <span class="legend-item"><i class="dot" style="background:var(--bar-output)"></i>输出 ${fmtTokens(activeOutput)} (${outPct}%)</span>
          </div>`
        : '<div class="empty-note">当前时间段暂无本地 Token 记录</div>';

    const totalRangeTok = Math.max(1, localUsage.totalTokens);
    const fmtSharePct = (tok: number): string => {
      if (localUsage.totalTokens <= 0 || tok <= 0) return '0%';
      const p = (tok / totalRangeTok) * 100;
      return p >= 1 ? `${Math.round(p)}%` : '<1%';
    };

    const topModelsBarsHtml =
      localUsage.models.length > 0
        ? `<div class="model-bars">
            ${localUsage.models
              .slice(0, 5)
              .map((m) => {
                const maxTok = Math.max(1, localUsage.models[0].totalTokens);
                const pctW = Math.max(3, Math.round((m.totalTokens / maxTok) * 100));
                const usdPart =
                  m.pricingStatus === 'priced' && m.apiEquivalentUsd !== null
                    ? ` / ${fmtUsd(m.apiEquivalentUsd, 'ok').replace(/^≈\s*/, '')}`
                    : ' / 未计价';
                return `
                  <div class="model-bar-item">
                    <div class="model-bar-top">
                      <span class="model-bar-name" title="${esc(m.model)}">${esc(m.model)}</span>
                      <span class="model-bar-meta">${fmtTokens(m.totalTokens)} (${fmtSharePct(m.totalTokens)} / ${m.requestCount}次)${esc(usdPart)}</span>
                    </div>
                    <div class="model-bar-track"><div class="model-bar-fill" style="width:${pctW}%"></div></div>
                  </div>
                `;
              })
              .join('')}
          </div>`
        : '';

    const fullModelTableHtml =
      localUsage.models.length > 0
        ? `<div class="table-wrap"><table class="model-table">
            <thead>
              <tr>
                <th>模型</th>
                <th>请求</th>
                <th>非缓存输入 / 缓存读取</th>
                <th>输出</th>
                <th>总计</th>
                <th>API 等值</th>
              </tr>
            </thead>
            <tbody>
              ${localUsage.models
                .map((m) => {
                  const shareW = localUsage.totalTokens > 0 ? Math.max(2, Math.round((m.totalTokens / totalRangeTok) * 100)) : 0;
                  return `<tr>
                    <td>${esc(m.model)}</td>
                    <td>${m.requestCount}</td>
                    <td>${fmtTokens(m.inputTokens)} / ${fmtTokens(m.cacheReadTokens)}${m.cacheHitPercent !== null ? ` (${m.cacheHitPercent}%)` : ''}</td>
                    <td>${fmtTokens(m.outputTokens)}</td>
                    <td><div class="tbl-share-cell"><span>${fmtTokens(m.totalTokens)}</span><span class="tbl-mini-bar" aria-hidden="true"><span class="tbl-mini-fill" style="width:${shareW}%"></span></span></div></td>
                    <td>${m.pricingStatus === 'priced' && m.apiEquivalentUsd !== null ? fmtUsd(m.apiEquivalentUsd, 'ok') : '未计价'}</td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table></div>`
        : '<div class="empty-note">当前时间段暂无模型调用记录</div>';

    const topConversations = localUsage.topConversations ?? [];
    const fullConvTableHtml =
      topConversations.length > 0
        ? `<div class="table-wrap"><table class="model-table">
            <thead>
              <tr>
                <th>会话 ID</th>
                <th>最近活跃</th>
                <th>请求</th>
                <th>Token</th>
                <th>5h 窗口估算</th>
                <th>周额度估算</th>
                <th>API 等值</th>
              </tr>
            </thead>
            <tbody>
              ${topConversations
                .map(
                  (c) => `<tr>
                    <td title="${esc(c.conversationId)}">${esc(c.conversationId.slice(0, 10))}</td>
                    <td class="cell-muted">${fmtShortDateTime(c.lastActivityMs)}</td>
                    <td>${c.requestCount}</td>
                    <td>${fmtTokens(c.totalTokens)}</td>
                    <td>${esc(fmtEstimatePct(c.estimate5h))}</td>
                    <td>${esc(fmtEstimatePct(c.estimateWeekly))}</td>
                    <td>${esc(fmtUsd(c.apiEquivalentUsd, c.apiEquivalentStatus))}</td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table></div>`
        : '<div class="empty-note">当前时间段暂无会话记录</div>';

    const quotaCardsHtml =
      quota.groups.length > 0
        ? `<div class="quota-list">${quota.groups.map((g) => renderQuotaCard(g, generatedAtMs)).join('')}</div>`
        : '<div class="empty-note">暂无官方额度分组数据</div>';

    const activePlanKey = payload.preferences.planKey ?? payload.detectedPlanKey;
    const activeBenchmarks = payload.modelDial.entries.filter((e) => e.planKey === activePlanKey);
    const benchmarkTableHtml =
      activeBenchmarks.length > 0
        ? `<div class="table-wrap"><table class="model-table">
            <thead>
              <tr>
                <th>模型 (${esc(planDisplayName(activePlanKey))})</th>
                <th>5h Token 基准</th>
                <th>5h API 等值</th>
                <th>周 Token 基准</th>
                <th>周 API 等值</th>
              </tr>
            </thead>
            <tbody>
              ${activeBenchmarks
                .map(
                  (b) => `<tr>
                    <td>${esc(b.modelName)}</td>
                    <td>${b.fiveHourTokens ? fmtTokens(b.fiveHourTokens) : '<span class="cell-muted">—</span>'}</td>
                    <td>${b.fiveHourApiUsd ? `$${b.fiveHourApiUsd.toFixed(2)}` : '<span class="cell-muted">—</span>'}</td>
                    <td>${b.weeklyTokens ? fmtTokens(b.weeklyTokens) : '<span class="cell-muted">—</span>'}</td>
                    <td>${b.weeklyApiUsd ? `$${b.weeklyApiUsd.toFixed(2)}` : '<span class="cell-muted">—</span>'}</td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table></div>`
        : '<div class="empty-note">当前套餐暂无 ModelDial 对照基准</div>';

    const cal = payload.calibration;
    const calReady = Boolean(cal && cal.segmentCount >= 1 && cal.observedPp >= 15);
    const calText =
      cal && calReady
        ? `5h ×${cal.factor5h.toFixed(3)} (${cal.segmentCount} 段 / ${cal.observedPp} pp)`
        : '采样积累中，满 15 pp 自动启用';
    const mdStateLabel =
      payload.modelDial.status === 'live'
        ? '已同步'
        : payload.modelDial.status === 'snapshot'
          ? '内置快照'
          : payload.modelDial.status;
    const upd = payload.update;
    const updBadge = upd?.hasUpdate && upd.latestVersion
      ? `<span class="badge-soft badge-warn">有新版本 v${esc(upd.latestVersion)}</span>`
      : upd?.status === 'error'
        ? '<span class="badge-soft badge-danger">检测失败</span>'
        : upd?.status === 'up_to_date'
          ? '<span class="badge-soft badge-success">已是最新</span>'
          : '<span class="badge-soft badge-neutral">未检测</span>';
    const showUpdMsg = Boolean(
      upd?.message && (upd.status === 'error' || upd.hasUpdate || upd.status === 'updated'),
    );

    let bodyHtml = '';
    if (state.activeTab === 'overview') {
      bodyHtml = `
        ${kpiGridHtml}
        ${heatmapHtml}
        <div class="split-grid">
          <section class="section-card" aria-label="模型剩余额度">
            <div class="card-head">
              <h2 class="card-title">官方实时剩余额度</h2>
              <button type="button" class="btn btn-ghost" data-action="tab" data-tab="details">采样变化 →</button>
            </div>
            ${quotaCardsHtml}
          </section>
          <section class="section-card" aria-label="模型消耗分布">
            <div class="card-head">
              <h2 class="card-title">模型分布${selectedDay ? ` (${esc(selectedDay.dateKey.slice(5))})` : ''}</h2>
              <button type="button" class="btn btn-ghost" data-action="tab" data-tab="details">会话与明细 →</button>
            </div>
            ${compBarHtml}
            ${topModelsBarsHtml}
            ${renderDailyChart(localUsage.dailyBuckets)}
          </section>
        </div>
      `;
    } else if (state.activeTab === 'details') {
      bodyHtml = `
        <section class="section-card" aria-label="按模型用量明细">
          <div class="card-head">
            <h2 class="card-title">模型用量明细</h2>
            <span class="card-sub">共 ${localUsage.models.length} 个模型 / ${localUsage.totalRequests} 次请求</span>
          </div>
          ${fullModelTableHtml}
        </section>
        <section class="section-card" aria-label="高消耗会话排行">
          <div class="card-head">
            <h2 class="card-title">会话消耗排行</h2>
            <span class="card-sub">已合并子代理调用</span>
          </div>
          ${fullConvTableHtml}
        </section>
        <section class="section-card" aria-label="账号采样变化与分段">
          <div class="card-head">
            <div class="card-title-group">
              <h2 class="card-title">账号采样变化</h2>
              <span class="card-sub">跨重置自动分段</span>
            </div>
            <button type="button" class="btn btn-ghost" data-action="tab" data-tab="settings">套餐与基准 →</button>
          </div>
          ${quotaDeltas.length > 0 ? `<div class="delta-list">${quotaDeltas.map(renderDeltaRow).join('')}</div>` : '<div class="empty-note">当前账号在该区间暂无采样变化记录</div>'}
        </section>
      `;
    } else {
      bodyHtml = `
        <div class="settings-grid">
          <section class="section-card" aria-label="估算与显示偏好">
            <div class="card-head">
              <h2 class="card-title">估算与显示偏好</h2>
              <span class="card-sub">修改后立即生效</span>
            </div>
            <div class="setting-list">
              <div class="setting-row">
                <div class="setting-info">
                  <label class="setting-label" for="ui-plan-select">参考套餐</label>
                  <span class="setting-desc">用于本机 5h 与周额度估算的对照基准</span>
                </div>
                <select id="ui-plan-select" class="field-input setting-control">
                  <option value="auto" ${payload.preferences.planKey === null ? 'selected' : ''}>自动识别 (${esc(planDisplayName(payload.detectedPlanKey))})</option>
                  <option value="pro" ${payload.preferences.planKey === 'pro' ? 'selected' : ''}>AI Pro ($19.99)</option>
                  <option value="ultra5x" ${payload.preferences.planKey === 'ultra5x' ? 'selected' : ''}>AI Ultra 5× ($99.99)</option>
                  <option value="ultra20x" ${payload.preferences.planKey === 'ultra20x' ? 'selected' : ''}>AI Ultra 20× ($199.99)</option>
                </select>
              </div>
              <div class="setting-row">
                <div class="setting-info">
                  <label class="setting-label" for="ui-win-select">面板主估算窗口</label>
                  <span class="setting-desc">概览页首张核心指标卡优先展示的窗口</span>
                </div>
                <select id="ui-win-select" class="field-input setting-control">
                  <option value="5h" ${payload.preferences.windowKind === '5h' ? 'selected' : ''}>5 小时窗口</option>
                  <option value="weekly" ${payload.preferences.windowKind === 'weekly' ? 'selected' : ''}>周参考窗口</option>
                </select>
              </div>
              <div class="setting-row">
                <div class="setting-info">
                  <label class="setting-label" for="ui-inline-mode-select">会话与单轮显示模式</label>
                  <span class="setting-desc">控制聊天顶部徽章与回复底栏的内联展示</span>
                </div>
                <select id="ui-inline-mode-select" class="field-input setting-control">
                  <option value="both" ${(payload.preferences.inlineDisplayMode ?? 'both') === 'both' ? 'selected' : ''}>同时显示 (5h / 周)</option>
                  <option value="5h" ${payload.preferences.inlineDisplayMode === '5h' ? 'selected' : ''}>仅显示 5h 窗口</option>
                  <option value="weekly" ${payload.preferences.inlineDisplayMode === 'weekly' ? 'selected' : ''}>仅显示周额度</option>
                </select>
              </div>
            </div>
            <div class="privacy-note">本地仅读取对话数值计数与时间，不保存聊天正文、提示词或凭证。</div>
          </section>

          <div class="settings-side">
            <section class="section-card" aria-label="插件版本与更新">
              <div class="card-head">
                <h2 class="card-title">插件版本与更新</h2>
                ${updBadge}
              </div>
              <div class="status-kv-list">
                <div class="status-kv-row">
                  <span class="status-kv-key">版本</span>
                  <span class="status-kv-val">v${esc(payload.pluginVersion)}${upd?.latestVersion ? ` / 最新 v${esc(upd.latestVersion)}` : ''}</span>
                </div>
                <div class="status-kv-row">
                  <span class="status-kv-key">上次检测</span>
                  <span class="status-kv-val">${esc(fmtIsoLocal(upd?.checkedAtIso))}</span>
                </div>
              </div>
              ${showUpdMsg && upd?.message ? `<div class="card-sub">${esc(upd.message)}</div>` : ''}
              <div class="update-actions">
                <button type="button" class="btn" data-action="check-update" ${state.loading ? 'disabled' : ''}>检查更新</button>
                ${upd?.hasUpdate && upd.latestVersion ? `<button type="button" class="btn btn-primary" data-action="apply-update" ${state.loading ? 'disabled' : ''}>一键更新到 v${esc(upd.latestVersion)}</button>` : ''}
                <a class="btn btn-ghost" href="${esc(upd?.releaseUrl ?? 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases')}" target="_blank" rel="noreferrer">Release 页面</a>
              </div>
            </section>

            <section class="section-card" aria-label="运行状态与自校准">
              <div class="card-head">
                <h2 class="card-title">运行状态与自校准</h2>
              </div>
              <div class="status-kv-list">
                <div class="status-kv-row">
                  <span class="status-kv-key">自校准引擎</span>
                  <span class="status-kv-val"><i class="status-dot ${calReady ? 'ok' : 'neutral'}"></i><span>${esc(calText)}</span></span>
                </div>
                <div class="status-kv-row">
                  <span class="status-kv-key">ModelDial 基准</span>
                  <span class="status-kv-val"><i class="status-dot ${payload.modelDial.status === 'live' ? 'ok' : 'neutral'}"></i><span>${esc(mdStateLabel)}</span></span>
                </div>
                ${
                  payload.cdpAttached !== undefined
                    ? `<div class="status-kv-row">
                        <span class="status-kv-key">聊天页注入 (CDP)</span>
                        <span class="status-kv-val"><i class="status-dot ${payload.cdpAttached ? 'ok' : 'warn'}"></i><span>${payload.cdpAttached ? '已连接' : '未检测到调试端口'}</span></span>
                      </div>`
                    : ''
                }
              </div>
            </section>
          </div>
        </div>

        <section class="section-card" aria-label="ModelDial 套餐基准">
          <div class="card-head">
            <div class="card-title-group">
              <h2 class="card-title">ModelDial 套餐基准</h2>
              <span class="plan-badge">${esc(planDisplayName(activePlanKey))}</span>
            </div>
            <div class="card-head-actions">
              <span class="card-sub">更新于 ${esc(fmtIsoLocal(payload.modelDial.lastSuccessAtIso))}</span>
              <button type="button" class="btn" data-action="sync-modeldial" ${state.loading ? 'disabled' : ''}>同步基准</button>
            </div>
          </div>
          ${benchmarkTableHtml}
        </section>
      `;
    }

    const clearDayPillHtml = selectedDay
      ? `<button type="button" class="day-filter-chip" data-action="clear-day" title="点击清除单日筛选">已筛选 ${esc(selectedDay.dateKey.slice(5))} ×</button>`
      : '';

    const filterSectionHtml =
      state.activeTab !== 'settings'
        ? `<div class="filter-bar">
            <div class="filter-left">
              <div class="pill-group" role="tablist" aria-label="统计周期">${presetPillsHtml}</div>
              <div class="account-chip">${acctHtml}</div>
              ${clearDayPillHtml}
            </div>
            <div class="filter-right">
              <span>${fmtShortDateTime(payload.range.startMs)} → ${fmtShortDateTime(payload.range.endMs)}</span>
              <span class="${statusChipClass}">${esc(statusChipText)}</span>
            </div>
          </div>
          ${customRangeHtml}`
        : '';

    root.innerHTML = `
      <header class="pt-header">
        <div class="pt-brand">
          <span class="pt-brand-icon" aria-hidden="true">
            <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 -960 960 960" fill="currentColor"><path d="M170-170v-300h60v300h-60Zm280 0v-620h60v620h-60Zm280 0v-440h60v440h-60Z"/></svg>
          </span>
          <h1 class="pt-brand-title">Usage Bar</h1>
          ${payload.update?.hasUpdate && payload.update.latestVersion ? `<button type="button" class="badge-soft badge-warn" style="cursor:pointer;border:none" data-action="tab" data-tab="settings" title="前往设置页更新">新版 v${esc(payload.update.latestVersion)}</button>` : ''}
        </div>
        <div class="pt-header-right">
          <nav class="nav-pills" role="tablist" aria-label="页面导航">${tabsHtml}</nav>
          <button type="button" class="icon-btn" data-action="refresh" ${state.loading ? 'disabled' : ''} title="手动刷新 (R)" aria-label="手动刷新">
            <svg class="${state.loading ? 'spinning' : ''}" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65"/><path d="M13.5 2.5v2.75h-2.75"/></svg>
          </button>
        </div>
      </header>

      ${filterSectionHtml}
      ${banners.join('')}
      ${bodyHtml}

      <footer class="sources-footer">
        <span>Antigravity 本机统计 / ModelDial / Google AI Pricing</span>
        <span>v${esc(payload.pluginVersion)}</span>
      </footer>
    `;
  }

  function bindEvents(): void {
    document.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
      if (!target) return;
      const action = target.dataset.action;

      if (action === 'refresh') {
        void triggerRefresh(true);
      } else if (action === 'tab') {
        const nextTab = target.dataset.tab as DashboardTab;
        if (nextTab) {
          state.activeTab = nextTab;
          render();
        }
      } else if (action === 'heat-metric') {
        const metric = target.dataset.metric as HeatmapMetric;
        if (metric) {
          state.heatmapMetric = metric;
          render();
        }
      } else if (action === 'toggle-group') {
        const key = target.dataset.group || '';
        if (state.expandedGroups.has(key)) state.expandedGroups.delete(key);
        else state.expandedGroups.add(key);
        render();
      } else if (action === 'toggle-segments') {
        const key = target.dataset.group || '';
        if (state.expandedSegments.has(key)) state.expandedSegments.delete(key);
        else state.expandedSegments.add(key);
        render();
      } else if (action === 'preset') {
        const preset = target.dataset.preset as RangePreset;
        if (preset) void selectPreset(preset);
      } else if (action === 'select-day') {
        const dk = target.dataset.day || '';
        state.selectedDayKey = state.selectedDayKey === dk ? null : dk;
        render();
      } else if (action === 'clear-day') {
        state.selectedDayKey = null;
        render();
      } else if (action === 'quick-mins') {
        const mins = Number(target.dataset.mins || '60');
        const end = Date.now();
        state.customStartInput = toDatetimeLocalValue(end - mins * 60 * 1000);
        state.customEndInput = toDatetimeLocalValue(end);
        render();
      } else if (action === 'apply-custom') {
        const sEl = document.getElementById('custom-start') as HTMLInputElement | null;
        const eEl = document.getElementById('custom-end') as HTMLInputElement | null;
        if (sEl) state.customStartInput = sEl.value;
        if (eEl) state.customEndInput = eEl.value;
        void applyCustomRange();
      } else if (action === 'sync-modeldial') {
        void runRequest(() => transport.syncModelDial(rangeArgs()));
      } else if (action === 'check-update') {
        void runRequest(() => transport.checkUpdate(rangeArgs()));
      } else if (action === 'apply-update') {
        void runRequest(() => transport.applyUpdate(rangeArgs()));
      }
    });

    document.addEventListener('change', (event) => {
      const target = event.target as HTMLSelectElement | null;
      if (!target) return;
      if (target.id === 'ui-plan-select') {
        const planKey = target.value === 'auto' ? null : (target.value as AntigravityPlanKey);
        void runRequest(() => transport.setPreferences({ planKey, ...rangeArgs() }));
      } else if (target.id === 'ui-win-select') {
        const windowKind = target.value as QuotaWindowKind;
        void runRequest(() => transport.setPreferences({ windowKind, ...rangeArgs() }));
      } else if (target.id === 'ui-inline-mode-select') {
        const inlineDisplayMode = target.value as InlineDisplayMode;
        void runRequest(() => transport.setPreferences({ inlineDisplayMode, ...rangeArgs() }));
      }
    });

    document.addEventListener('input', (event) => {
      const target = event.target as HTMLInputElement | null;
      if (!target) return;
      if (target.id === 'custom-start') state.customStartInput = target.value;
      if (target.id === 'custom-end') state.customEndInput = target.value;
    });

    document.addEventListener('keydown', (event) => {
      const active = document.activeElement as HTMLElement | null;
      const inInput = active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA' || active?.tagName === 'SELECT';

      if (event.key === 'Escape') {
        if (state.expandedGroups.size || state.expandedSegments.size || state.selectedDayKey) {
          state.expandedGroups.clear();
          state.expandedSegments.clear();
          state.selectedDayKey = null;
          render();
        }
        return;
      }

      if (!inInput && (event.key === 'r' || event.key === 'R')) {
        event.preventDefault();
        void triggerRefresh(true);
        return;
      }

      if (active?.classList.contains('nav-pill') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        const order: DashboardTab[] = ['overview', 'details', 'settings'];
        const idx = order.indexOf(state.activeTab);
        const nextIdx =
          event.key === 'ArrowRight'
            ? (idx + 1) % order.length
            : (idx - 1 + order.length) % order.length;
        state.activeTab = order[nextIdx];
        render();
        const nextBtn = document.querySelector<HTMLElement>(`.nav-pill[data-tab="${order[nextIdx]}"]`);
        nextBtn?.focus();
      }

      if (active?.classList.contains('pill-btn') && active.closest('[aria-label="统计周期"]') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault();
        const order: RangePreset[] = ['10m', 'today', 'week', '30d', 'custom'];
        const idx = order.indexOf(state.preset);
        const nextIdx =
          event.key === 'ArrowRight'
            ? (idx + 1) % order.length
            : (idx - 1 + order.length) % order.length;
        void selectPreset(order[nextIdx]);
      }

      if (active?.classList.contains('day-col') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const buckets = state.payload?.localUsage.dailyBuckets ?? [];
        if (buckets.length > 1) {
          event.preventDefault();
          const curDay = active.dataset.day || '';
          const idx = buckets.findIndex((b) => b.dateKey === curDay);
          if (idx >= 0) {
            const nextIdx =
              event.key === 'ArrowRight'
                ? (idx + 1) % buckets.length
                : (idx - 1 + buckets.length) % buckets.length;
            state.selectedDayKey = buckets[nextIdx].dateKey;
            render();
            const nextBtn = document.querySelector<HTMLElement>(`.day-col[data-day="${buckets[nextIdx].dateKey}"]`);
            nextBtn?.focus();
          }
        }
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        scheduleAutoRefresh();
        const lastAt = state.payload?.generatedAtMs ?? 0;
        if (Date.now() - lastAt >= AUTO_REFRESH_MS) {
          void triggerRefresh(false);
        }
      } else if (autoRefreshTimer) {
        clearTimeout(autoRefreshTimer);
        autoRefreshTimer = null;
      }
    });
  }

  return {
    getState: () => state,
    applyPayload,
    triggerRefresh,
    setLoading: (loading: boolean) => {
      state.loading = loading;
      render();
    },
    setError: (message: string) => {
      state.loading = false;
      state.localError = message;
      render();
    },
    mount: () => {
      bindEvents();
      render();
    },
  };
}
