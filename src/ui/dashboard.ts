import { resolveLocale, t, type ResolvedLocale } from '../shared/i18n.js';
import type {
  AntigravityPlanKey,
  ConversationRankItem,
  CustomModelRate,
  DailyUsageBucket,
  GroupRangeDelta,
  HeatmapBucket,
  InlineDisplayMode,
  QuotaBurnEstimate,
  QuotaEstimateResult,
  QuotaGroup,
  QuotaTimelineSeries,
  QuotaWindowKind,
  RangePreset,
  SparklinePoint,
  UiLocale,
  UsageDashboardPayload,
} from '../shared/types.js';

const AUTO_REFRESH_MS = 5 * 60 * 1000;

export type DashboardTab = 'overview' | 'details' | 'settings';
export type HeatmapMetric = 'tokens' | 'requests' | 'usd';
export type ConvSortKey = 'tokens' | 'usd' | 'recent' | 'reqs';

export interface DashboardTransport {
  refresh(args: { preset: RangePreset; startMs?: number; endMs?: number; force: boolean }): Promise<UsageDashboardPayload>;
  queryRange(args: { preset: RangePreset; startMs?: number; endMs?: number }): Promise<UsageDashboardPayload>;
  setPreferences(args: {
    planKey?: AntigravityPlanKey | null;
    windowKind?: QuotaWindowKind;
    inlineDisplayMode?: InlineDisplayMode;
    lowQuotaThreshold?: number;
    locale?: UiLocale;
    customModelRates?: Record<string, CustomModelRate>;
    preset: RangePreset;
    startMs?: number;
    endMs?: number;
  }): Promise<UsageDashboardPayload>;
  syncModelDial(args: { preset: RangePreset; startMs?: number; endMs?: number }): Promise<UsageDashboardPayload>;
  checkUpdate(args: { preset: RangePreset; startMs?: number; endMs?: number }): Promise<UsageDashboardPayload>;
  applyUpdate(args: { preset: RangePreset; startMs?: number; endMs?: number }): Promise<UsageDashboardPayload>;
  resetCalibration?: (args: { preset: RangePreset; startMs?: number; endMs?: number }) => Promise<UsageDashboardPayload>;
  navigateConversation?: (conversationId: string) => Promise<void>;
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
  exportOpen: boolean;
  calDetailsOpen: boolean;
  copiedCdpFlag: boolean;
  convSearch: string;
  convSort: ConvSortKey;
  convExpanded: boolean;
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
  const millis = d.getMilliseconds();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${millis ? `.${String(millis).padStart(3, '0')}` : ''}`;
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

function fmtCountdown(resetTimeMs: number | null, nowMs: number, loc: ResolvedLocale): string {
  if (!resetTimeMs || !Number.isFinite(resetTimeMs)) return t(loc, 'resetUnknown');
  const diff = resetTimeMs - nowMs;
  const clock = new Date(resetTimeMs).toLocaleTimeString(loc === 'zh' ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  if (diff <= 0) return t(loc, 'resetReached', { clock });
  const mins = Math.floor(diff / 60_000);
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  const duration = hours >= 24
    ? `${Math.floor(hours / 24)}d ${hours % 24}h`
    : hours > 0
      ? `${hours}h ${String(remMins).padStart(2, '0')}m`
      : `${Math.max(1, remMins)}m`;
  return t(loc, 'resetIn', { duration, clock });
}

function fmtTokens(n: number, loc: ResolvedLocale): string {
  if (!Number.isFinite(n)) return t(loc, 'unavailable');
  if (loc === 'en') {
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}${t(loc, 'tokenLarge')}`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}${t(loc, 'tokenMedium')}`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}${t(loc, 'tokenSmall')}`;
  } else {
    if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}${t(loc, 'tokenLarge')}`;
    if (n >= 10_000) return `${(n / 10_000).toFixed(1)}${t(loc, 'tokenMedium')}`;
  }
  return n.toLocaleString('en-US');
}

function fmtUsd(usd: number | null, status: string, loc: ResolvedLocale): string {
  if (status === 'zero') return '$0.00';
  if (usd === null || status === 'unavailable') return t(loc, 'unavailable');
  const formatted = usd < 0.01 && usd > 0 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
  return status === 'partial' ? `≈ ${formatted} (${t(loc, 'partialTag')})` : `≈ ${formatted}`;
}

function fmtEstimatePct(est: QuotaEstimateResult | null | undefined, loc: ResolvedLocale): string {
  if (!est || est.status === 'unavailable' || est.minPercent === null || est.maxPercent === null) {
    return t(loc, 'unavailable');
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

function windowShortName(windowKind: QuotaWindowKind, loc: ResolvedLocale = 'zh'): string {
  return windowKind === 'weekly' ? t(loc, 'winWeekly') : t(loc, 'win5h');
}

function fmtEtaMinutes(mins: number, loc: ResolvedLocale): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const dur = h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${Math.max(1, m)}m`;
  return loc === 'en' ? `${t(loc, 'etaPrefix')}${dur} ${t(loc, 'etaSuffix')}` : `${t(loc, 'etaPrefix')} ${dur} ${t(loc, 'etaSuffix')}`;
}

function csvCell(val: unknown): string {
  const s = String(val ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildExportData(payload: UsageDashboardPayload, fmt: 'md' | 'csv' | 'json'): { filename: string; content: string; mime: string } {
  const dateTag = new Date(payload.generatedAtMs).toISOString().slice(0, 10);
  const baseName = `antigravity-usage-${payload.range.preset}-${dateTag}`;
  if (fmt === 'json') {
    return {
      filename: `${baseName}.json`,
      content: JSON.stringify(payload, null, 2),
      mime: 'application/json;charset=utf-8',
    };
  }
  if (fmt === 'csv') {
    const lines: string[] = [
      ['Section', 'Name', 'Requests', 'InputTokens', 'CacheReadTokens', 'OutputTokens', 'ThinkingTokens', 'TotalTokens', 'ApiUsd', 'Est5h', 'EstWeekly', 'LastActive'].join(','),
    ];
    for (const m of payload.localUsage.models) {
      lines.push(
        [
          'model',
          m.model,
          m.requestCount,
          m.inputTokens,
          m.cacheReadTokens,
          m.outputTokens,
          m.thinkingTokens,
          m.totalTokens,
          m.apiEquivalentUsd ?? '',
          '',
          '',
          '',
        ]
          .map(csvCell)
          .join(','),
      );
    }
    for (const c of payload.localUsage.topConversations ?? []) {
      lines.push(
        [
          'conversation',
          c.title ? `${c.title} (${c.conversationId.slice(0, 8)})` : c.conversationId,
          c.requestCount,
          '',
          '',
          '',
          '',
          c.totalTokens,
          c.apiEquivalentUsd ?? '',
          fmtEstimatePct(c.estimate5h, 'en'),
          fmtEstimatePct(c.estimateWeekly, 'en'),
          new Date(c.lastActivityMs).toISOString(),
        ]
          .map(csvCell)
          .join(','),
      );
    }
    return {
      filename: `${baseName}.csv`,
      content: '\ufeff' + lines.join('\r\n') + '\r\n',
      mime: 'text/csv;charset=utf-8',
    };
  }

  const acct = payload.quota.account ? `${payload.quota.account.email} (${payload.quota.account.planName})` : 'Signed out';
  const md: string[] = [
    `# Antigravity Usage Report (${payload.range.preset})`,
    '',
    `- Account: ${acct}`,
    `- Window: ${fmtShortDateTime(payload.range.startMs)} -> ${fmtShortDateTime(payload.range.endMs)}`,
    `- Total Tokens: ${payload.localUsage.totalTokens.toLocaleString('en-US')} (Requests: ${payload.localUsage.totalRequests})`,
    `- API Equivalent: ${fmtUsd(payload.localUsage.apiEquivalentUsd, payload.localUsage.apiEquivalentStatus, 'en')}`,
    `- 5h Est: ${fmtEstimatePct(payload.localUsage.estimate5h, 'en')} / Weekly Est: ${fmtEstimatePct(payload.localUsage.estimateWeekly, 'en')}`,
    '',
    '## Models',
    '',
    '| Model | Requests | Input | Cache Read | Output | Thinking | Total | API USD |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...payload.localUsage.models.map(
      (m) =>
        `| ${m.model} | ${m.requestCount} | ${m.inputTokens} | ${m.cacheReadTokens} | ${m.outputTokens} | ${m.thinkingTokens} | ${m.totalTokens} | ${m.apiEquivalentUsd !== null ? `$${m.apiEquivalentUsd.toFixed(2)}` : '—'} |`,
    ),
    '',
    '## Top Conversations',
    '',
    '| Conversation | Last Active | Requests | Tokens | 5h Est | Weekly Est | API USD |',
    '| :--- | :--- | ---: | ---: | ---: | ---: | ---: |',
    ...(payload.localUsage.topConversations ?? []).map(
      (c) =>
        `| ${(c.title || c.conversationId.slice(0, 10)).replace(/\|/g, '/')} | ${fmtShortDateTime(c.lastActivityMs)} | ${c.requestCount} | ${c.totalTokens} | ${fmtEstimatePct(c.estimate5h, 'en')} | ${fmtEstimatePct(c.estimateWeekly, 'en')} | ${fmtUsd(c.apiEquivalentUsd, c.apiEquivalentStatus, 'en')} |`,
    ),
  ];
  return {
    filename: `${baseName}.md`,
    content: md.join('\n') + '\n',
    mime: 'text/markdown;charset=utf-8',
  };
}

function triggerDownload(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.append(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 500);
}

function toneClass(pct: number | null): string {
  if (pct === null) return '';
  if (pct <= 10) return 'critical';
  if (pct <= 25) return 'warn';
  return '';
}

function renderHeroMetric(raw: string): string {
  const s = raw.trim();
  const m = s.match(/^(≈\s*\$?|[$])?([<>]?\d[\d.,–-]*)\s*(%|亿|万|[BMK])?(?:\s*(\(.+\)))?$/);
  if (!m) {
    return `<span class="kpi-hero-val">${esc(s)}</span>`;
  }
  const [, prefix, num, unit, note] = m;
  return [
    prefix ? `<span class="kpi-hero-prefix">${esc(prefix.trim())}</span>` : '',
    `<span class="kpi-hero-val">${esc(num)}</span>`,
    unit ? `<span class="kpi-hero-unit">${esc(unit)}</span>` : '',
    note ? `<span class="kpi-hero-note">${esc(note)}</span>` : '',
  ].join('');
}

function renderSparkline(points: SparklinePoint[], accessor: (p: SparklinePoint) => number, uid: string): string {
  const vals = points.length >= 2 ? points.map(accessor) : [0, 0];
  const maxVal = Math.max(...vals);
  const w = 220;
  const h = 30;
  const padY = 4;
  let lastX = w;
  let lastY = h - padY;
  const coords = vals.map((v, i) => {
    const x = (i / Math.max(1, vals.length - 1)) * w;
    const ratio = maxVal > 0 ? v / maxVal : 0;
    const y = h - padY - ratio * (h - padY * 2);
    if (i === vals.length - 1) {
      lastX = x;
      lastY = y;
    }
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const lineD = `M ${coords.join(' L ')}`;
  const areaD = `${lineD} L ${w},${h} L 0,${h} Z`;
  const endDot =
    maxVal > 0
      ? `<circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="2.6" fill="var(--accent-line)" stroke="var(--bg-card)" stroke-width="1.2"/>`
      : '';

  return `
    <div class="spark-wrap" aria-hidden="true">
      <svg class="spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="sp-${esc(uid)}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent-line)" stop-opacity="0.18"/>
            <stop offset="100%" stop-color="var(--accent-line)" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        <line x1="0" y1="${(h - padY).toFixed(1)}" x2="${w}" y2="${(h - padY).toFixed(1)}" stroke="var(--border-subtle)" stroke-width="1" vector-effect="non-scaling-stroke"/>
        <path d="${areaD}" fill="url(#sp-${esc(uid)})"/>
        <path d="${lineD}" fill="none" stroke="var(--accent-line)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
        ${endDot}
      </svg>
    </div>
  `;
}

export function createDashboardController(transport: DashboardTransport) {
  const nowInitial = Date.now();
  let initialTab: DashboardTab = 'overview';
  try {
    const tabParam = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('tab') : null;
    if (tabParam === 'overview' || tabParam === 'details' || tabParam === 'settings') {
      initialTab = tabParam;
    }
  } catch {
    // Ignore invalid query string
  }
  const state: UiState = {
    payload: null,
    activeTab: initialTab,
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
    exportOpen: false,
    calDetailsOpen: false,
    copiedCdpFlag: false,
    convSearch: '',
    convSort: 'tokens',
    convExpanded: false,
  };

  let requestSeq = 0;
  let autoRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let countdownTimer: ReturnType<typeof setInterval> | null = null;
  let timelineMeta: {
    minT: number;
    maxT: number;
    padL: number;
    plotW: number;
    W: number;
    series: QuotaTimelineSeries[];
    colors: string[];
  } | null = null;

  function tickCountdowns(): void {
    if (document.visibilityState !== 'visible' || !state.payload) return;
    const loc = resolveLocale(state.payload.preferences.locale);
    const now = Date.now();
    document.querySelectorAll<HTMLElement>('[data-reset-ms]').forEach((el) => {
      const raw = el.getAttribute('data-reset-ms');
      if (!raw) return;
      const ms = Number(raw);
      if (Number.isFinite(ms) && ms > 0) {
        const nextText = fmtCountdown(ms, now, loc);
        if (el.textContent !== nextText) el.textContent = nextText;
      }
    });
  }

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
        state.localError = t(resolveLocale(state.payload?.preferences.locale), 'invalidQuotaPayload');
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
      state.localError = t(resolveLocale(state.payload?.preferences.locale), 'invalidCustomRange');
      render();
      return;
    }
    await queryCustomRange(startMs, endMs);
  }

  async function queryCustomRange(startMs: number, endMs: number): Promise<void> {
    state.preset = 'custom';
    state.customAppliedStartMs = startMs;
    state.customAppliedEndMs = endMs;
    state.selectedDayKey = null;
    await runRequest(() => transport.queryRange({ preset: 'custom', startMs, endMs }));
  }

  function renderQuotaCard(group: QuotaGroup, nowMs: number, loc: ResolvedLocale, burn?: QuotaBurnEstimate): string {
    const pct = group.remainingPercent;
    const tone = toneClass(pct);
    const pctText = pct !== null ? `${pct}%` : '—';
    const fillWidth = pct !== null ? Math.max(0, Math.min(100, pct)) : 0;
    const resetText = fmtCountdown(group.resetTimeMs, nowMs, loc);
    const isWeeklyCapped =
      group.resetTimeMs !== null &&
      group.resetTimeMs - nowMs > 6 * 3_600_000 &&
      pct !== null &&
      pct < 100;
    const weeklyBadge = isWeeklyCapped
      ? `<span class="badge-soft badge-warn" title="${t(loc, 'weeklyCapHint')}">${esc(t(loc, 'weeklyCapped'))}</span>`
      : `<span class="badge-soft badge-neutral">${esc(t(loc, 'quotaWindow5hBadge'))}</span>`;
    const etaBadge =
      burn?.etaMinutes !== null && burn?.etaMinutes !== undefined
        ? `<span class="badge-soft ${burn.isLow ? 'badge-warn' : 'badge-neutral'}" title="${burn.burnRatePpPerHour !== null ? `${burn.burnRatePpPerHour} pp/h` : ''}">${esc(fmtEtaMinutes(burn.etaMinutes, loc))}</span>`
        : burn?.isLow
          ? `<span class="badge-soft badge-danger">${esc(t(loc, 'lowQuotaAlert'))}</span>`
          : '';
    const lowCardCls = burn?.isLow ? (tone === 'critical' ? ' is-low-critical' : ' is-low-warn') : '';
    const isExpanded = state.expandedGroups.has(group.key);
    const chips = isExpanded
      ? `<div class="model-chips">${group.models
          .map((m) => `<span class="model-chip">${esc(m.label)}</span>`)
          .join('')}</div>`
      : '';

    return `
      <article class="quota-row-card${lowCardCls}" aria-label="${esc(group.label)}">
        <div class="quota-card-top">
          <div class="quota-group-name" title="${esc(group.label)}">${esc(group.label)} ${weeklyBadge} ${etaBadge}</div>
          <div class="quota-pct-display ${tone}">
            <span class="quota-pct-num">${pct !== null ? esc(pct) : '—'}</span>${pct !== null ? '<span class="quota-pct-unit">%</span>' : ''}
          </div>
        </div>
        <div class="quota-bar-track" role="progressbar" aria-label="${esc(group.label)} ${esc(pctText)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct ?? 0}">
          <div class="quota-bar-fill ${tone || 'ok'}" style="width:${fillWidth.toFixed(1)}%"></div>
        </div>
        <div class="quota-card-meta">
          <span${group.resetTimeMs ? ` data-reset-ms="${group.resetTimeMs}"` : ''}>${esc(resetText)}</span>
          <button type="button" class="btn btn-ghost" data-action="toggle-group" data-group="${esc(group.key)}" aria-expanded="${isExpanded}">
            ${group.models.length} ${esc(t(loc, 'modelsCountUnit'))} ${isExpanded ? '▴' : '▾'}
          </button>
        </div>
        ${chips}
      </article>
    `;
  }

  function renderQuotaTimeline(seriesList: QuotaTimelineSeries[], loc: ResolvedLocale): string {
    const valid = seriesList.filter((s) => s.points.length >= 2);
    if (valid.length === 0) {
      timelineMeta = null;
      return '';
    }
    let minT = Infinity;
    let maxT = -Infinity;
    for (const s of valid) {
      for (const p of s.points) {
        if (p.tsMs < minT) minT = p.tsMs;
        if (p.tsMs > maxT) maxT = p.tsMs;
      }
    }
    if (!Number.isFinite(minT) || !Number.isFinite(maxT) || maxT <= minT) {
      timelineMeta = null;
      return '';
    }

    const W = 680;
    const H = 112;
    const padL = 2;
    const padR = 2;
    const padT = 6;
    const padB = 6;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const xOf = (ts: number) => padL + ((ts - minT) / (maxT - minT)) * plotW;
    const yOf = (pct: number) => padT + (1 - Math.max(0, Math.min(100, pct)) / 100) * plotH;

    const colors = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];
    timelineMeta = { minT, maxT, padL, plotW, W, series: valid, colors };
    const resetXs = new Set<number>();
    const pathsHtml = valid
      .map((s, idx) => {
        const col = colors[idx % colors.length];
        const coords: string[] = [];
        for (let i = 0; i < s.points.length; i++) {
          const p = s.points[i];
          const x = xOf(p.tsMs);
          const y = yOf(p.remainingPercent);
          if (i === 0) {
            coords.push(`M ${x.toFixed(1)},${y.toFixed(1)}`);
          } else {
            const prevY = yOf(s.points[i - 1].remainingPercent);
            coords.push(`H ${x.toFixed(1)} V ${y.toFixed(1)}`);
            if (p.isReset && prevY !== y) resetXs.add(Math.round(x));
          }
        }
        return `<path d="${coords.join(' ')}" fill="none" stroke="${col}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
      })
      .join('');

    const resetLines = Array.from(resetXs)
      .map(
        (rx) =>
          `<line x1="${rx}" y1="${padT}" x2="${rx}" y2="${padT + plotH}" stroke="var(--success-color)" stroke-width="1" stroke-dasharray="3 3" opacity="0.65" vector-effect="non-scaling-stroke"/>`,
      )
      .join('');

    const legendItems = valid
      .map((s, idx) => {
        const col = colors[idx % colors.length];
        return `<span class="timeline-legend-item"><i class="dot" style="background:${col}"></i><span>${esc(s.groupLabel)}</span></span>`;
      })
      .join('');

    return `
      <div class="timeline-box" aria-label="${t(loc, 'quotaHistoryLabel')}">
        <div class="timeline-plot-row">
          <div class="timeline-yaxis" aria-hidden="true">
            <span>100%</span>
            <span>50%</span>
            <span>0%</span>
          </div>
          <div class="timeline-svg-wrap">
            <svg class="timeline-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
              <line x1="${padL}" y1="${yOf(100).toFixed(1)}" x2="${W - padR}" y2="${yOf(100).toFixed(1)}" stroke="var(--border-subtle)" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/>
              <line x1="${padL}" y1="${yOf(50).toFixed(1)}" x2="${W - padR}" y2="${yOf(50).toFixed(1)}" stroke="var(--border-subtle)" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/>
              <line x1="${padL}" y1="${yOf(0).toFixed(1)}" x2="${W - padR}" y2="${yOf(0).toFixed(1)}" stroke="var(--border-subtle)" vector-effect="non-scaling-stroke"/>
              ${resetLines}
              ${pathsHtml}
              <line class="timeline-crosshair" x1="0" y1="${padT}" x2="0" y2="${padT + plotH}" stroke="var(--text-muted)" stroke-width="1" stroke-dasharray="2 2" opacity="0" vector-effect="non-scaling-stroke"/>
            </svg>
            <div class="timeline-tooltip" hidden></div>
          </div>
        </div>
        <div class="timeline-legend">
          <div class="timeline-legend-left">${legendItems}</div>
          <span>${fmtShortDateTime(minT)} → ${fmtShortDateTime(maxT)}</span>
        </div>
      </div>
    `;
  }

  function renderDeltaRow(delta: GroupRangeDelta, loc: ResolvedLocale): string {
    const isExpanded = state.expandedSegments.has(delta.groupKey);
    const deltaText = delta.deltaPp === null
      ? t(loc, 'unavailable')
      : `${delta.deltaPp > 0 ? '−' : delta.deltaPp < 0 ? '+' : ''}${Math.abs(delta.deltaPp).toFixed(1)} ${t(loc, 'percentagePoints')}`;

    const partialBadge = delta.isPartial ? `<span class="badge-soft badge-warn">${t(loc, 'partialTag')}</span>` : '';
    const segBtn =
      delta.segments.length > 0
        ? `<button type="button" class="btn btn-ghost" data-action="toggle-segments" data-group="${esc(delta.groupKey)}" aria-expanded="${isExpanded}">${t(loc, 'sampledSegments', { count: delta.segments.length })} ${isExpanded ? '▴' : '▾'}</button>`
        : '';

    const segList =
      isExpanded && delta.segments.length > 0
        ? `<div class="segments-list">
            ${delta.partialReasons.length ? `<div>${esc(t(loc, 'segmentHint', { reason: delta.partialReasons.join(loc === 'zh' ? '；' : '; ') }))}</div>` : ''}
            ${delta.segments
              .map(
                (seg) => {
                  const winTag =
                    seg.resetTimeMs !== null && seg.resetTimeMs - seg.endMs > 6 * 3_600_000
                      ? ` ${t(loc, 'weeklySegmentTag')}`
                      : '';
                  return `<div class="segment-item"><span>${t(loc, 'segmentNumber', { index: seg.index })}${winTag} / ${fmtShortDateTime(seg.startMs)} → ${fmtShortDateTime(seg.endMs)} (${t(loc, 'samplePoints', { count: seg.sampleCount })})</span><span>${seg.startPercent}% → ${seg.endPercent}% (${seg.deltaPp >= 0 ? `−${seg.deltaPp}` : `+${Math.abs(seg.deltaPp)}`} ${t(loc, 'percentagePoints')})</span></div>`;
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
          <span class="delta-label">${esc(delta.groupLabel)}</span>
          <span class="delta-value">${esc(deltaText)} ${partialBadge} ${segBtn}</span>
        </div>
        ${segList}
      </div>
    `;
  }

  function renderDailyChart(buckets: DailyUsageBucket[], loc: ResolvedLocale): string {
    if (buckets.length <= 1) return '';
    const maxTokens = Math.max(1, ...buckets.map((b) => b.totalTokens));
    const isCompact = buckets.length > 10;
    const step = isCompact ? Math.ceil(buckets.length / 6) : 1;
    const minTailGap = Math.ceil(step / 2);
    return `
      <div class="daily-chart${isCompact ? ' compact' : ''}" role="group" aria-label="${t(loc, 'dailyChartLabel')}">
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
              <button type="button" class="day-col" data-action="select-day" data-day="${esc(b.dateKey)}" aria-pressed="${pressed}" title="${esc(b.dateKey)} / ${fmtTokens(b.totalTokens, loc)} ${t(loc, 'metricTokens')}">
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

  function renderHeatmap(buckets: HeatmapBucket[], inRangeKeys: Set<string>, loc: ResolvedLocale): string {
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

    const dateLocale = loc === 'zh' ? 'zh-CN' : 'en-US';
    const weekday = new Intl.DateTimeFormat(dateLocale, { weekday: loc === 'zh' ? 'narrow' : 'short' });
    const month = new Intl.DateTimeFormat(dateLocale, { month: 'short' });
    const weekdayLabels = [0, 2, 4].map((i) => {
      const day = new Date(`${buckets[0].dateKey}T00:00:00`);
      day.setDate(day.getDate() + i);
      return `<span class="heatmap-weekday" style="grid-row:${i + 2}">${esc(weekday.format(day))}</span>`;
    });

    const monthTicks = buckets.flatMap((b, i) => b.dateKey.endsWith('-01') ? [i] : []);
    if (monthTicks[0] !== 0 && (monthTicks[0] ?? buckets.length) >= 21) monthTicks.unshift(0);
    const totalCols = Math.ceil(buckets.length / 7);
    const monthLabels = monthTicks.map((i) => {
      const col = Math.floor(i / 7);
      const end = totalCols - col < 3 ? ' heatmap-month-end' : '';
      return `<span class="heatmap-month${end}" style="grid-column:${col + 2}">${esc(month.format(new Date(`${buckets[i].dateKey}T00:00:00`)))}</span>`;
    });

    const cellsHtml = buckets.map((b, i) => {
      const level = levelFor(metricVal(b));
      const inRange = inRangeKeys.has(b.dateKey);
      const selected = state.selectedDayKey === b.dateKey;
      const action = inRange ? 'select-day' : 'drilldown-day';
      const enabled = inRange || b.requestCount > 0;
      const tip = `${b.dateKey} | Token: ${fmtTokens(b.totalTokens, loc)} | ${t(loc, 'colReq')}: ${b.requestCount} | API: $${b.apiEquivalentUsd.toFixed(2)}`;
      return `<button type="button" class="heat-cell" style="grid-area:${i % 7 + 2}/${Math.floor(i / 7) + 2}" data-level="${level}" data-selected="${selected ? '1' : '0'}" ${enabled ? `data-action="${action}" data-day="${esc(b.dateKey)}"` : 'disabled'} ${inRange ? `aria-pressed="${selected}"` : ''} title="${esc(tip)}" aria-label="${esc(tip)}"></button>`;
    });

    const activeDays = buckets.filter((b) => b.requestCount > 0).length;

    return `
      <section class="section-card" aria-label="${esc(t(loc, 'heatmapTitle'))}">
        <div class="card-head">
          <div class="card-title">
            <span>${esc(t(loc, 'heatmapTitle'))}</span>
            <span class="card-sub">${esc(t(loc, 'heatmapSubPrefix'))} ${activeDays} ${esc(t(loc, 'dayUnit'))}</span>
          </div>
          <div class="pill-group" role="tablist" aria-label="${esc(t(loc, 'heatmapTitle'))}">
            <button type="button" class="pill-btn" role="tab" data-action="heat-metric" data-metric="tokens" aria-selected="${state.heatmapMetric === 'tokens'}">${esc(t(loc, 'metricTokens'))}</button>
            <button type="button" class="pill-btn" role="tab" data-action="heat-metric" data-metric="requests" aria-selected="${state.heatmapMetric === 'requests'}">${esc(t(loc, 'metricRequests'))}</button>
            <button type="button" class="pill-btn" role="tab" data-action="heat-metric" data-metric="usd" aria-selected="${state.heatmapMetric === 'usd'}">${esc(t(loc, 'metricUsd'))}</button>
          </div>
        </div>
        <div class="heatmap-scroll">
          <div class="heatmap-grid" style="--heatmap-weeks:${totalCols}">
            ${monthLabels.join('')}${weekdayLabels.join('')}${cellsHtml.join('')}
          </div>
        </div>
        <div class="heatmap-axis">
          <div class="heatmap-legend">
            <span>${esc(t(loc, 'less'))}</span>
            <i class="legend-sq" style="background:var(--heat-0)"></i>
            <i class="legend-sq" style="background:var(--heat-1)"></i>
            <i class="legend-sq" style="background:var(--heat-2)"></i>
            <i class="legend-sq" style="background:var(--heat-3)"></i>
            <i class="legend-sq" style="background:var(--heat-4)"></i>
            <span>${esc(t(loc, 'more'))}</span>
          </div>
        </div>
      </section>
    `;
  }

  function renderConvTableHtml(items: ConversationRankItem[], loc: ResolvedLocale, canJump: boolean): string {
    if (items.length === 0) {
      return `<div class="empty-note">${t(loc, 'noConversations')}</div>`;
    }
    const q = state.convSearch.trim().toLowerCase();
    const filtered = q
      ? items.filter((c) => (c.title || '').toLowerCase().includes(q) || c.conversationId.toLowerCase().includes(q))
      : items.slice();
    if (filtered.length === 0) {
      return `<div class="empty-note">${esc(t(loc, 'convNoMatch'))}</div>`;
    }
    filtered.sort((a, b) => {
      if (state.convSort === 'usd') {
        const diff = (b.apiEquivalentUsd ?? -1) - (a.apiEquivalentUsd ?? -1);
        return diff !== 0 ? diff : b.totalTokens - a.totalTokens;
      }
      if (state.convSort === 'recent') {
        return b.lastActivityMs - a.lastActivityMs || b.totalTokens - a.totalTokens;
      }
      if (state.convSort === 'reqs') {
        return b.requestCount - a.requestCount || b.totalTokens - a.totalTokens;
      }
      return b.totalTokens - a.totalTokens || b.lastActivityMs - a.lastActivityMs;
    });
    const limit = state.convExpanded ? filtered.length : 10;
    const shown = filtered.slice(0, limit);
    const moreBtn =
      filtered.length > 10
        ? `<div class="conv-more-row"><button type="button" class="btn btn-ghost" data-action="toggle-conv-expand">${esc(state.convExpanded ? t(loc, 'convShowLess') : t(loc, 'convShowMore', { count: filtered.length }))}</button></div>`
        : '';
    return `<div class="table-wrap"><table class="model-table">
        <thead>
          <tr>
            <th>${esc(t(loc, 'colConv'))}</th>
            <th>${esc(t(loc, 'colLastActive'))}</th>
            <th>${esc(t(loc, 'colReq'))}</th>
            <th>Token</th>
            <th>${esc(t(loc, 'colEst5h'))}</th>
            <th>${esc(t(loc, 'colEstWeekly'))}</th>
            <th>${esc(t(loc, 'colApi'))}</th>
          </tr>
        </thead>
        <tbody>
          ${shown
            .map((c) => {
              const label = c.title || c.conversationId.slice(0, 10);
              const tip = c.title ? `${c.title}\n${c.conversationId}` : c.conversationId;
              const titleCell = canJump
                ? `<button type="button" class="conv-link-btn" data-action="open-conv" data-conv="${esc(c.conversationId)}" title="${esc(`${t(loc, 'openInChatTitle')} | ${tip}`)}">${esc(label)}</button>`
                : `<span class="conv-title-text" title="${esc(tip)}">${esc(label)}</span>`;
              return `<tr>
                <td>${titleCell}</td>
                <td class="cell-muted">${fmtShortDateTime(c.lastActivityMs)}</td>
                <td>${c.requestCount}</td>
                <td>${fmtTokens(c.totalTokens, loc)}</td>
                <td>${esc(fmtEstimatePct(c.estimate5h, loc))}</td>
                <td>${esc(fmtEstimatePct(c.estimateWeekly, loc))}</td>
                <td>${esc(fmtUsd(c.apiEquivalentUsd, c.apiEquivalentStatus, loc))}</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table></div>${moreBtn}`;
  }

  function render(): void {
    const root = document.getElementById('app');
    if (!root) return;

    const payload = state.payload;
    const loc = resolveLocale(payload?.preferences.locale);
    if (!payload) {
      root.innerHTML = `
        <div class="section-card">
          <div class="empty-note">${state.localError ? esc(state.localError) : esc(t(loc, 'loadingBanner'))}</div>
          ${state.localError ? `<button type="button" class="btn" data-action="refresh">${esc(t(loc, 'retry'))}</button>` : ''}
        </div>
      `;
      return;
    }

    const { quota, quotaDeltas, localUsage, generatedAtMs } = payload;
    const acctHtml = quota.account
      ? `<span class="plan-badge">${esc(quota.account.planName || quota.account.tierName || 'Pro')}</span><span class="account-email" title="${esc(quota.account.email)}">${esc(quota.account.email)}</span>`
      : `<span class="plan-badge">${esc(t(loc, 'notSignedIn'))}</span>`;

    let statusChipClass = 'status-chip';
    let statusChipText = `${fmtClock(quota.lastSuccessAtMs ?? quota.fetchedAtMs)} ${t(loc, 'updatedSuffix')}`;
    if (quota.status === 'stale') {
      statusChipClass = 'status-chip stale';
      statusChipText = `${t(loc, 'stalePrefix')} / ${fmtClock(quota.lastSuccessAtMs)}`;
    } else if (quota.status === 'unavailable') {
      statusChipClass = 'status-chip error';
      statusChipText = t(loc, 'quotaUnavailable');
    }

    const banners: string[] = [];
    if (quota.status === 'stale') {
      banners.push(
        `<div class="banner stale" role="status"><strong>${esc(t(loc, 'stalePrefix'))}</strong><span>${esc(quota.errorMessage ?? '')} (${fmtClock(quota.lastSuccessAtMs)})</span></div>`,
      );
    } else if (quota.status === 'unavailable') {
      banners.push(
        `<div class="banner error" role="alert"><strong>${esc(t(loc, 'quotaUnavailable'))}</strong><span>${esc(quota.errorMessage ?? '')}</span><span>${esc(quota.guidance ?? 'Settings → Models')}</span></div>`,
      );
    }
    if (state.localError) {
      banners.push(`<div class="banner error" role="alert">${esc(state.localError)}</div>`);
    }

    const tabsHtml = ([
      ['overview', t(loc, 'tabOverview')],
      ['details', t(loc, 'tabDetails')],
      ['settings', t(loc, 'tabSettings')],
    ] as Array<[DashboardTab, string]>)
      .map(
        ([tabId, label]) =>
          `<button type="button" class="nav-pill" role="tab" data-action="tab" data-tab="${tabId}" aria-selected="${state.activeTab === tabId}">${esc(label)}</button>`,
      )
      .join('');

    const presetPillsHtml = ([
      ['10m', t(loc, 'preset10m')],
      ['today', t(loc, 'presetToday')],
      ['week', t(loc, 'presetWeek')],
      ['30d', t(loc, 'preset30d')],
      ['custom', t(loc, 'presetCustom')],
    ] as Array<[RangePreset, string]>)
      .map(
        ([p, label]) =>
          `<button type="button" class="pill-btn" role="tab" data-action="preset" data-preset="${p}" aria-selected="${state.preset === p}">${esc(label)}</button>`,
      )
      .join('');

    const customRangeHtml =
      state.preset === 'custom'
        ? `<div class="custom-range-box">
            <div class="custom-inputs">
              <label class="field-label">${t(loc, 'rangeStart')}
                <input id="custom-start" class="field-input" type="datetime-local" step="0.001" value="${esc(state.customStartInput)}" />
              </label>
              <label class="field-label">${t(loc, 'rangeEnd')}
                <input id="custom-end" class="field-input" type="datetime-local" step="0.001" value="${esc(state.customEndInput)}" />
              </label>
            </div>
            <div class="custom-actions">
              <div class="quick-chips" role="group" aria-label="${t(loc, 'quickDuration')}">
                <button type="button" class="btn" data-action="quick-mins" data-mins="30">30m</button>
                <button type="button" class="btn" data-action="quick-mins" data-mins="60">1h</button>
                <button type="button" class="btn" data-action="quick-mins" data-mins="180">3h</button>
                <button type="button" class="btn" data-action="quick-mins" data-mins="300">5h</button>
              </div>
              <button type="button" class="btn btn-primary" data-action="apply-custom">${t(loc, 'rangeApply')}</button>
            </div>
          </div>`
        : '';

    const selectedDay = state.selectedDayKey
      ? localUsage.dailyBuckets.find((b) => b.dateKey === state.selectedDayKey) ?? null
      : null;

    const activeInput = selectedDay ? selectedDay.inputTokens : localUsage.inputTokens;
    const activeCache = selectedDay ? selectedDay.cacheReadTokens : localUsage.cacheReadTokens;
    const activeOutput = selectedDay ? selectedDay.outputTokens : localUsage.outputTokens;
    const activeThinking = selectedDay ? (selectedDay.thinkingTokens ?? 0) : localUsage.thinkingTokens;
    const activeTotal = selectedDay ? selectedDay.totalTokens : localUsage.totalTokens;
    const activeUsd = selectedDay ? selectedDay.apiEquivalentUsd : localUsage.apiEquivalentUsd;
    const activeRequests = selectedDay ? (selectedDay.requestCount ?? 0) : localUsage.totalRequests;
    const activeModels = selectedDay?.models ?? localUsage.models;
    const activeUsdStatus = selectedDay
      ? selectedDay.totalTokens === 0
        ? 'zero'
        : selectedDay.isPartialPricing
          ? localUsage.apiEquivalentStatus === 'unavailable'
            ? 'unavailable'
            : 'partial'
          : 'ok'
      : localUsage.apiEquivalentStatus;

    const totalTokensLabel = localUsage.status === 'unavailable' ? t(loc, 'unavailable') : fmtTokens(activeTotal, loc);
    const totalInSum = activeInput + activeCache;
    const cacheRate = totalInSum > 0 ? ((activeCache / totalInSum) * 100).toFixed(1) : null;

    const primaryWin = payload.preferences.windowKind ?? '5h';
    const est5h = selectedDay?.estimate5h ?? localUsage.estimate5h ?? localUsage.estimate;
    const estWeekly = selectedDay?.estimateWeekly ?? localUsage.estimateWeekly ?? localUsage.estimate;
    const est = primaryWin === 'weekly' ? estWeekly : est5h;
    const secondaryEst = primaryWin === 'weekly' ? est5h : estWeekly;

    const estValueLabel = fmtEstimatePct(est, loc);
    const estTag = est.isIncomplete
      ? `<span class="badge-soft badge-warn" title="${esc(est.unbenchmarkedModels.join(', '))}">${esc(t(loc, 'partialTag'))}</span>`
      : est.isIndirect
        ? `<span class="badge-soft badge-neutral">${esc(t(loc, 'indirectTag'))}</span>`
        : '';
    const winTag = selectedDay ? `${windowShortName(est.windowKind, loc)} / ${selectedDay.dateKey.slice(5)}` : windowShortName(est.windowKind, loc);
    const unbenchTip = est.unbenchmarkedModels.length > 0 ? ` / ${est.unbenchmarkedModels.join(', ')}` : '';
    const secondaryLabel = primaryWin === 'weekly' ? t(loc, 'win5h') : t(loc, 'winWeekly');
    const secondaryVal = fmtEstimatePct(secondaryEst, loc);
    const activeCalFactor = est.windowKind === 'weekly' ? (payload.calibration?.factorWeekly ?? 1) : (payload.calibration?.factor5h ?? 1);
    const calSuffix =
      payload.calibration && Math.abs(activeCalFactor - 1) >= 0.02
        ? ` · ${t(loc, 'calibrationShort')} ×${activeCalFactor.toFixed(2)}`
        : '';
    const estSub2 =
      est.unbenchmarkedModels.length > 0
        ? `${t(loc, 'unbenchmarked')}: ${est.unbenchmarkedModels.join(', ')}`
        : `${est.isIndirect ? (t(loc, 'indirectApiEstimate')) : (t(loc, 'apiBenchmark'))}${calSuffix}`;

    const avgUsdPerReq =
      activeUsd !== null && activeRequests > 0
        ? activeUsd / activeRequests
        : null;
    const pricedReqCount = selectedDay
      ? (selectedDay.pricedRequestCount ?? 0)
      : localUsage.models.reduce((sum, m) => (m.pricingStatus === 'priced' ? sum + m.requestCount : sum), 0);

    const wow = !selectedDay ? payload.weekComparison : undefined;
    const wowLine =
      wow && wow.deltaPercent !== null
        ? `<span class="kpi-sub-line">${esc(t(loc, 'wowLabel'))} <span class="wow-badge ${wow.deltaPercent > 5 ? 'up' : wow.deltaPercent < -5 ? 'down' : 'flat'}">${wow.deltaPercent > 0 ? `↑ +${wow.deltaPercent}%` : wow.deltaPercent < 0 ? `↓ ${wow.deltaPercent}%` : '0%'}</span> (${fmtTokens(wow.prevTokens, loc)})</span>`
        : '';

    const activeThinkingPct =
      activeThinking > 0 && activeOutput > 0
        ? Math.min(100, Math.round((activeThinking / activeOutput) * 100))
        : null;
    const thinkingSubLine =
      activeThinking > 0 && activeThinkingPct !== null
        ? `<span class="kpi-sub-line">${esc(t(loc, 'thinkingOfOutput', { tokens: fmtTokens(activeThinking, loc), pct: activeThinkingPct }))}</span>`
        : '';

    const spark = localUsage.sparkline ?? [];
    const kpiGridHtml = `
      <section class="kpi-grid" aria-label="${esc(t(loc, 'kpiLocalEst'))}">
        <article class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-title"><span>${esc(t(loc, 'kpiLocalEst'))} · ${esc(winTag)}</span>${estTag}</span>
          </div>
          <div class="kpi-hero">${renderHeroMetric(estValueLabel)}</div>
          <div class="kpi-sub-stack">
            <span class="kpi-dual-pill">${esc(secondaryLabel)} <strong>${esc(secondaryVal)}</strong> · ${esc(planDisplayName(est.planKey))}</span>
            <span class="kpi-sub-line" title="${esc(est.basisNote + unbenchTip)}">${esc(estSub2)}</span>
          </div>
          ${renderSparkline(spark, (p) => p.estPercent, 'est')}
        </article>

        <article class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-title">${esc(t(loc, 'kpiTotalTokens'))}${selectedDay ? ` (${esc(selectedDay.dateKey.slice(5))})` : ''}</span>
          </div>
          <div class="kpi-hero">${renderHeroMetric(totalTokensLabel)}</div>
          <div class="kpi-sub-stack">
            <span class="kpi-sub-line">${fmtTokens(activeInput, loc)} ${t(loc, 'nonCachedInput')} · ${fmtTokens(activeOutput, loc)} ${t(loc, 'outputShort')}</span>
            <span class="kpi-sub-line">${cacheRate ? `${t(loc, 'cacheHit')} <span class="kpi-highlight">${cacheRate}%</span> (${fmtTokens(activeCache, loc)})` : `${activeRequests} ${t(loc, 'requestsUnit')}`}</span>
            ${thinkingSubLine}
            ${wowLine}
          </div>
          ${renderSparkline(spark, (p) => p.totalTokens, 'tok')}
        </article>

        <article class="kpi-card">
          <div class="kpi-top">
            <span class="kpi-title">${esc(t(loc, 'kpiApiUsd'))}</span>
          </div>
          <div class="kpi-hero">${renderHeroMetric(fmtUsd(activeUsd, activeUsdStatus, loc))}</div>
          <div class="kpi-sub-stack">
            <span class="kpi-sub-line">${avgUsdPerReq !== null ? `${t(loc, 'avgPerReq')} $${avgUsdPerReq.toFixed(3)}` : `${activeRequests} ${t(loc, 'requestsUnit')}`}</span>
            <span class="kpi-sub-line">${t(loc, 'pricedPrefix')} ${pricedReqCount} / ${activeRequests} ${t(loc, 'requestsUnit')}</span>
          </div>
          ${renderSparkline(spark, (p) => p.apiEquivalentUsd, 'usd')}
        </article>
      </section>
    `;

    const inRangeDayKeys = new Set(localUsage.dailyBuckets.map((b) => b.dateKey));
    const heatmapHtml = renderHeatmap(localUsage.heatmapBuckets ?? [], inRangeDayKeys, loc);

    const inPct = activeTotal > 0 ? Math.round((activeInput / activeTotal) * 100) : 0;
    const cachePct = activeTotal > 0 ? Math.round((activeCache / activeTotal) * 100) : 0;
    const outPct = activeTotal > 0 ? Math.max(0, 100 - inPct - cachePct) : 0;
    const compBarHtml =
      localUsage.status === 'ok' && activeTotal > 0
        ? `<div class="comp-block">
            <div class="comp-bar" aria-label="${t(loc, 'tokenComposition')}">
              <div class="comp-seg-input" style="width:${((activeInput / activeTotal) * 100).toFixed(1)}%"></div>
              <div class="comp-seg-cache" style="width:${((activeCache / activeTotal) * 100).toFixed(1)}%"></div>
              <div class="comp-seg-output" style="width:${((activeOutput / activeTotal) * 100).toFixed(1)}%"></div>
            </div>
            <div class="legend-row">
              <span class="legend-item"><i class="dot" style="background:var(--bar-input)"></i>${t(loc, 'tokenInput')} ${fmtTokens(activeInput, loc)} (${inPct}%)</span>
              <span class="legend-item"><i class="dot" style="background:var(--bar-cache)"></i>${t(loc, 'tokenCache')} ${fmtTokens(activeCache, loc)} (${cachePct}%)</span>
              <span class="legend-item"><i class="dot" style="background:var(--bar-output)"></i>${t(loc, 'tokenOutput')} ${fmtTokens(activeOutput, loc)} (${outPct}%)</span>
            </div>
          </div>`
        : `<div class="empty-note">${t(loc, 'noLocalTokens')}</div>`;

    const totalActiveTok = Math.max(1, activeTotal);
    const fmtSharePct = (tok: number): string => {
      if (activeTotal <= 0 || tok <= 0) return '0%';
      const p = (tok / totalActiveTok) * 100;
      return p >= 1 ? `${Math.round(p)}%` : '<1%';
    };

    const topModelsBarsHtml =
      activeModels.length > 0
        ? `<div class="model-bars">
            ${activeModels
              .slice(0, 5)
              .map((m) => {
                const maxTok = Math.max(1, activeModels[0].totalTokens);
                const pctW = Math.max(3, Math.round((m.totalTokens / maxTok) * 100));
                const usdText =
                  m.pricingStatus === 'priced' && m.apiEquivalentUsd !== null
                    ? fmtUsd(m.apiEquivalentUsd, 'ok', loc).replace(/^≈\s*/, '')
                    : t(loc, 'unpriced');
                return `
                  <div class="model-bar-item">
                    <div class="model-bar-top" title="${esc(m.model)} · ${esc(t(loc, 'requestCount', { count: m.requestCount }))}">
                      <span class="model-bar-name">${esc(m.model)}</span>
                      <span class="model-bar-tok">${fmtTokens(m.totalTokens, loc)}</span>
                      <span class="model-bar-share">${fmtSharePct(m.totalTokens)}</span>
                      <span class="model-bar-usd">${esc(usdText)}</span>
                    </div>
                    <div class="model-bar-track"><div class="model-bar-fill" style="width:${pctW}%"></div></div>
                  </div>
                `;
              })
              .join('')}
          </div>`
        : '';

    const fullModelTableHtml =
      activeModels.length > 0
        ? `<div class="table-wrap"><table class="model-table">
            <thead>
              <tr>
                <th>${esc(t(loc, 'colModel'))}</th>
                <th>${esc(t(loc, 'colReq'))}</th>
                <th>${esc(t(loc, 'colInCache'))}</th>
                <th>${esc(t(loc, 'colOut'))}</th>
                <th>${esc(t(loc, 'colTotal'))}</th>
                <th>${esc(t(loc, 'colApi'))}</th>
              </tr>
            </thead>
            <tbody>
              ${activeModels
                .map((m) => {
                  const shareW = activeTotal > 0 ? Math.max(2, Math.round((m.totalTokens / totalActiveTok) * 100)) : 0;
                  const thinkPct =
                    m.thinkingTokens > 0 && m.outputTokens > 0
                      ? Math.min(100, Math.round((m.thinkingTokens / m.outputTokens) * 100))
                      : null;
                  const outCell =
                    m.thinkingTokens > 0
                      ? `<span title="${esc(`${t(loc, 'thinkingLabel')}: ${fmtTokens(m.thinkingTokens, loc)}`)}">${fmtTokens(m.outputTokens, loc)} <span class="think-sub">(${esc(t(loc, 'thinkingShort'))} ${thinkPct !== null ? `${thinkPct}%` : fmtTokens(m.thinkingTokens, loc)})</span></span>`
                      : fmtTokens(m.outputTokens, loc);
                  return `<tr>
                    <td>${esc(m.model)}</td>
                    <td>${m.requestCount}</td>
                    <td>${fmtTokens(m.inputTokens, loc)} / ${fmtTokens(m.cacheReadTokens, loc)}${m.cacheHitPercent !== null ? ` (${m.cacheHitPercent}%)` : ''}</td>
                    <td>${outCell}</td>
                    <td><div class="tbl-share-cell"><span>${fmtTokens(m.totalTokens, loc)}</span><span class="tbl-mini-bar" aria-hidden="true"><span class="tbl-mini-fill" style="width:${shareW}%"></span></span></div></td>
                    <td>${m.pricingStatus === 'priced' && m.apiEquivalentUsd !== null ? fmtUsd(m.apiEquivalentUsd, 'ok', loc) : t(loc, 'unpriced')}</td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table></div>`
        : `<div class="empty-note">${t(loc, 'noModelUsage')}</div>`;

    const topConversations = localUsage.topConversations ?? [];
    const canJump = Boolean(transport.navigateConversation);
    const fullConvTableHtml = renderConvTableHtml(topConversations, loc, canJump);

    const burns = payload.quotaBurns ?? {};
    const rollingWeekly = payload.weekComparison?.estimateWeekly ?? localUsage.estimateWeekly;
    const renderWeeklyEstimateCard = (): string => {
      if (!rollingWeekly || rollingWeekly.status === 'unavailable' || rollingWeekly.minPercent === null || rollingWeekly.maxPercent === null) {
        return '';
      }
      const usedMid = Math.max(0, (rollingWeekly.minPercent + rollingWeekly.maxPercent) / 2);
      const remPct = Math.max(0, Math.min(100, Number((100 - usedMid).toFixed(1))));
      const remTone = toneClass(remPct);
      const barTone = remTone || 'accent';
      const usedText = fmtEstimatePct(rollingWeekly, loc);
      const planLabel = planDisplayName(rollingWeekly.planKey);
      const partialWeeklyBadge = rollingWeekly.isIncomplete
        ? `<span class="badge-soft badge-warn" title="${esc(rollingWeekly.unbenchmarkedModels.join(', '))}">${esc(t(loc, 'partialTag'))}</span>`
        : '';
      const weeklyNoteText = payload.hasMultipleAccounts
        ? `${t(loc, 'quotaWeeklyNote')} · ${t(loc, 'multiAccountWeeklyNote')}`
        : t(loc, 'quotaWeeklyNote');
      return `
        <article class="quota-row-card is-weekly-card" aria-label="${esc(t(loc, 'quotaWeeklyCardTitle'))}">
          <div class="quota-card-top">
            <div class="quota-group-name">
              <span>${esc(t(loc, 'quotaWeeklyCardTitle'))}</span>
              <span class="badge-soft badge-accent">${esc(t(loc, 'quotaWeeklyRollingTag'))}</span>
              <span class="badge-soft badge-neutral">${esc(t(loc, 'quotaWeeklyGeminiTag'))}</span>
              ${partialWeeklyBadge}
            </div>
            <div class="quota-pct-display ${remTone}">
              <span class="quota-pct-prefix">≈</span><span class="quota-pct-num">${esc(remPct.toFixed(1))}</span><span class="quota-pct-unit">%</span>
            </div>
          </div>
          <div class="quota-bar-track" role="progressbar" aria-label="${esc(t(loc, 'quotaWeeklyCardTitle'))} ${remPct.toFixed(1)}%" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(remPct)}">
            <div class="quota-bar-fill ${barTone}" style="width:${remPct.toFixed(1)}%"></div>
          </div>
          <div class="quota-card-meta">
            <span>${esc(t(loc, 'quotaWeeklyUsedPrefix'))} ${esc(usedText)} · ${esc(planLabel)}</span>
            <span>${esc(t(loc, 'quotaWeeklyLeftSuffix'))}</span>
          </div>
          <div class="quota-weekly-note">${esc(weeklyNoteText)}</div>
        </article>
      `;
    };
    const weeklyCardHtml = renderWeeklyEstimateCard();
    const quotaCardsHtml =
      quota.groups.length > 0 || weeklyCardHtml
        ? `<div class="quota-list">${quota.groups.map((g) => renderQuotaCard(g, generatedAtMs, loc, burns[g.key])).join('')}${weeklyCardHtml}</div>`
        : `<div class="empty-note">${t(loc, 'noLiveQuota')}</div>`;

    const timelineHtml = renderQuotaTimeline(payload.quotaTimeline ?? [], loc);

    const activePlanKey = payload.preferences.planKey ?? payload.detectedPlanKey;
    const activeBenchmarks = payload.modelDial.entries.filter((e) => e.planKey === activePlanKey);
    const benchmarkTableHtml =
      activeBenchmarks.length > 0
        ? `<div class="table-wrap"><table class="model-table">
            <thead>
              <tr>
                <th>${esc(t(loc, 'colModel'))} (${esc(planDisplayName(activePlanKey))})</th>
                <th>5h Token</th>
                <th>5h API</th>
                <th>${t(loc, 'weeklyTokenBenchmark')}</th>
                <th>${t(loc, 'weeklyApiBenchmark')}</th>
              </tr>
            </thead>
            <tbody>
              ${activeBenchmarks
                .map(
                  (b) => `<tr>
                    <td>${esc(b.modelName)}</td>
                    <td>${b.fiveHourTokens ? fmtTokens(b.fiveHourTokens, loc) : '<span class="cell-muted">—</span>'}</td>
                    <td>${b.fiveHourApiUsd ? `$${b.fiveHourApiUsd.toFixed(2)}` : '<span class="cell-muted">—</span>'}</td>
                    <td>${b.weeklyTokens ? fmtTokens(b.weeklyTokens, loc) : '<span class="cell-muted">—</span>'}</td>
                    <td>${b.weeklyApiUsd ? `$${b.weeklyApiUsd.toFixed(2)}` : '<span class="cell-muted">—</span>'}</td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table></div>`
        : `<div class="empty-note">${t(loc, 'noPlanBenchmarks')}</div>`;

    const cal = payload.calibration;
    const cal5hReady = Boolean(cal && cal.segmentCount >= 2 && cal.observedPp >= 30);
    const calWeeklyReady = Boolean(cal && (cal.weeklySegmentCount ?? 0) >= 1 && (cal.observedWeeklyPp ?? 0) >= 15);
    const calReady = cal5hReady || calWeeklyReady;
    const calAccSuffix =
      calReady && cal && cal.medianRelErrorPct !== null && cal.medianRelErrorPct !== undefined
        ? ` · ${t(loc, 'calAccuracyPrefix')} ±${cal.medianRelErrorPct}%`
        : '';
    const calModelEntries = Object.entries(cal?.byModel ?? {}).sort(([, a], [, b]) => b.observedPp - a.observedPp);
    const calModelSuffix =
      calReady && calModelEntries.length > 0
        ? ` · ${t(loc, 'calByModelCount', { count: calModelEntries.length })}`
        : '';
    const calText = calReady && cal
      ? `5h ×${cal.factor5h.toFixed(3)} (${cal.segmentCount}/${cal.observedPp}pp)${calWeeklyReady ? ` · ${t(loc, 'weeklyShort')} ×${(cal.factorWeekly ?? 1).toFixed(3)}` : ''}${calAccSuffix}${calModelSuffix}`
      : t(loc, 'collectingCalibration', { segments: cal?.segmentCount ?? 0, points: cal?.observedPp ?? 0 });
    const calRecords = cal?.records ?? [];
    const calByModelHtml =
      calModelEntries.length > 0
        ? `<div class="cal-model-section">
            <h3 class="cal-sub-heading">${esc(t(loc, 'calByModelTitle'))}</h3>
            <div class="table-wrap"><table class="model-table">
              <thead>
                <tr>
                  <th>${esc(t(loc, 'colModel'))}</th>
                  <th>${esc(t(loc, 'calFactor5hCol'))}</th>
                  <th>${esc(t(loc, 'calFactorWeeklyCol'))}</th>
                  <th>${esc(t(loc, 'calMassCol'))}</th>
                </tr>
              </thead>
              <tbody>
                ${calModelEntries
                  .map(
                    ([mk, mf]) => `<tr>
                      <td>${esc(mk)}</td>
                      <td>×${mf.factor5h.toFixed(3)}</td>
                      <td>×${mf.factorWeekly.toFixed(3)}</td>
                      <td>${mf.observedPp.toFixed(1)} pp</td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table></div>
          </div>`
        : '';
    const calDetailsTableHtml =
      state.calDetailsOpen
        ? `<div class="cal-log-wrap">
            ${calByModelHtml}
            ${
              calRecords.length > 0
                ? `<div class="table-wrap"><table class="model-table">
                    <thead>
                      <tr>
                        <th>${esc(t(loc, 'liveQuotaTitle'))}</th>
                        <th>${esc(t(loc, 'colWindow'))}</th>
                        <th>${esc(t(loc, 'colPredicted'))}</th>
                        <th>${esc(t(loc, 'colCalibrated'))}</th>
                        <th>${esc(t(loc, 'colObserved'))}</th>
                        <th>${esc(t(loc, 'colRatio'))}</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${calRecords
                        .map(
                          (r) => `<tr>
                            <td>${esc(r.groupLabel)}</td>
                            <td>${r.windowKind === 'weekly' ? t(loc, 'winWeekly') : '5h'}</td>
                            <td>${r.predictedPp.toFixed(1)} pp</td>
                            <td>${r.calibratedPp !== undefined ? `${r.calibratedPp.toFixed(1)} pp` : '—'}</td>
                            <td>${r.observedPp.toFixed(1)} pp</td>
                            <td>×${r.ratio.toFixed(2)}</td>
                          </tr>`,
                        )
                        .join('')}
                    </tbody>
                  </table></div>`
                : `<div class="empty-note">${t(loc, 'noCalibrationSegments')}</div>`
            }</div>`
        : '';

    const mdStateLabel =
      payload.modelDial.status === 'live'
        ? t(loc, 'syncLive')
        : payload.modelDial.status === 'snapshot'
          ? t(loc, 'syncBuiltin')
          : payload.modelDial.status;
    const upd = payload.update;
    const updBadge = upd?.hasUpdate && upd.latestVersion
      ? `<span class="badge-soft badge-warn">${esc(t(loc, 'updAvailable'))} v${esc(upd.latestVersion)}</span>`
      : upd?.status === 'error'
        ? `<span class="badge-soft badge-danger">${esc(t(loc, 'updError'))}</span>`
        : upd?.status === 'up_to_date'
          ? `<span class="badge-soft badge-success">${esc(t(loc, 'updUpToDate'))}</span>`
          : `<span class="badge-soft badge-neutral">${esc(t(loc, 'updIdle'))}</span>`;
    const showUpdMsg = Boolean(
      upd?.message && (upd.status === 'error' || upd.hasUpdate || upd.status === 'updated'),
    );

    let bodyHtml = '';
    if (state.activeTab === 'overview') {
      bodyHtml = `
        ${kpiGridHtml}
        <div class="split-grid">
          <section class="section-card" aria-label="${esc(t(loc, 'liveQuotaTitle'))}">
            <div class="card-head">
              <h2 class="card-title">${esc(t(loc, 'liveQuotaTitle'))}</h2>
              <button type="button" class="btn btn-ghost" data-action="tab" data-tab="details">${esc(t(loc, 'samplingChangeLink'))}</button>
            </div>
            ${quotaCardsHtml}
          </section>
          <section class="section-card" aria-label="${esc(t(loc, 'modelDistTitle'))}">
            <div class="card-head">
              <h2 class="card-title">${esc(t(loc, 'modelDistTitle'))}${selectedDay ? ` (${esc(selectedDay.dateKey.slice(5))})` : ''}</h2>
              <button type="button" class="btn btn-ghost" data-action="tab" data-tab="details">${esc(t(loc, 'modelsDetailsLink'))}</button>
            </div>
            ${compBarHtml}
            ${topModelsBarsHtml}
            ${renderDailyChart(localUsage.dailyBuckets, loc)}
          </section>
        </div>
        ${heatmapHtml}
      `;
    } else if (state.activeTab === 'details') {
      bodyHtml = `
        <section class="section-card" aria-label="${esc(t(loc, 'modelDetailsTitle'))}">
          <div class="card-head">
            <h2 class="card-title">${esc(t(loc, 'modelDetailsTitle'))}${selectedDay ? ` (${esc(selectedDay.dateKey.slice(5))})` : ''}</h2>
            <span class="card-sub">${activeModels.length} ${esc(t(loc, 'modelsCountUnit'))} / ${activeRequests} ${esc(t(loc, 'requestsUnit'))}</span>
          </div>
          ${fullModelTableHtml}
        </section>
        <section class="section-card" aria-label="${esc(t(loc, 'convRankingTitle'))}">
          <div class="card-head">
            <div class="card-title-group">
              <h2 class="card-title">${esc(t(loc, 'convRankingTitle'))}</h2>
              <span class="card-sub">${esc(t(loc, 'subagentsMerged'))}</span>
            </div>
            ${
              topConversations.length > 0
                ? `<div class="conv-controls">
                    <input id="conv-search-input" type="search" class="field-input conv-search-input" placeholder="${esc(t(loc, 'convSearchPlaceholder'))}" value="${esc(state.convSearch)}" aria-label="${esc(t(loc, 'convSearchPlaceholder'))}" />
                    <select id="conv-sort-select" class="field-input conv-sort-select" aria-label="${esc(t(loc, 'convRankingTitle'))}">
                      <option value="tokens" ${state.convSort === 'tokens' ? 'selected' : ''}>${esc(t(loc, 'convSortTokens'))}</option>
                      <option value="usd" ${state.convSort === 'usd' ? 'selected' : ''}>${esc(t(loc, 'convSortUsd'))}</option>
                      <option value="recent" ${state.convSort === 'recent' ? 'selected' : ''}>${esc(t(loc, 'convSortRecent'))}</option>
                      <option value="reqs" ${state.convSort === 'reqs' ? 'selected' : ''}>${esc(t(loc, 'convSortReqs'))}</option>
                    </select>
                  </div>`
                : ''
            }
          </div>
          <div id="conv-table-slot">${fullConvTableHtml}</div>
        </section>
        <section class="section-card" aria-label="${esc(t(loc, 'accountSamplesTitle'))}">
          <div class="card-head">
            <div class="card-title-group">
              <h2 class="card-title">${esc(t(loc, 'accountSamplesTitle'))}</h2>
              <span class="card-sub">${esc(t(loc, 'autoSegmented'))}</span>
            </div>
            <button type="button" class="btn btn-ghost" data-action="tab" data-tab="settings">${esc(t(loc, 'benchmarksLink'))}</button>
          </div>
          ${timelineHtml}
          ${quotaDeltas.length > 0 ? `<div class="delta-list">${quotaDeltas.map((delta) => renderDeltaRow(delta, loc)).join('')}</div>` : `<div class="empty-note">${t(loc, 'noQuotaDeltas')}</div>`}
        </section>
      `;
    } else {
      const curLowThresh = payload.preferences.lowQuotaThreshold ?? 20;
      const curLocale = payload.preferences.locale ?? 'auto';
      const customRates = payload.preferences.customModelRates ?? {};
      const rateModelNames = Array.from(new Set([...localUsage.unpricedModels, ...Object.keys(customRates)])).slice(0, 8);
      const customRatesHtml =
        rateModelNames.length > 0
          ? `<div class="custom-rates-box">
              <div class="custom-rates-head">
                <strong>${esc(t(loc, 'customRatesTitle'))}</strong>
                <span class="setting-desc">${esc(t(loc, 'customRatesDesc'))}</span>
              </div>
              ${rateModelNames
                .map((mName, idx) => {
                  const cur = customRates[mName];
                  return `<div class="custom-rate-row" data-rate-idx="${idx}" data-rate-model="${esc(mName)}">
                    <span class="custom-rate-name" title="${esc(mName)}">${esc(mName)}</span>
                    <div class="custom-rate-inputs">
                      <input type="number" step="0.01" min="0" class="field-input rate-inp" data-rate-field="in" placeholder="${esc(t(loc, 'rateInput'))}" value="${cur ? esc(cur.inputPerMillionUsd) : ''}" />
                      <input type="number" step="0.01" min="0" class="field-input rate-inp" data-rate-field="cache" placeholder="${esc(t(loc, 'rateCache'))}" value="${cur ? esc(cur.cacheReadPerMillionUsd) : ''}" />
                      <input type="number" step="0.01" min="0" class="field-input rate-inp" data-rate-field="out" placeholder="${esc(t(loc, 'rateOutput'))}" value="${cur ? esc(cur.outputPerMillionUsd) : ''}" />
                      <button type="button" class="btn" data-action="save-custom-rate" data-rate-idx="${idx}" ${state.loading ? 'disabled' : ''}>${esc(t(loc, 'rateSave'))}</button>
                      ${cur ? `<button type="button" class="btn btn-ghost" data-action="clear-custom-rate" data-rate-model="${esc(mName)}" ${state.loading ? 'disabled' : ''}>${esc(t(loc, 'rateClear'))}</button>` : ''}
                    </div>
                  </div>`;
                })
                .join('')}
            </div>`
          : '';

      const diag = payload.cdpDiagnostics;
      const cdpLabelText = diag
        ? diag.status === 'connected'
          ? t(loc, 'cdpConnected')
          : diag.status === 'port_unreachable'
            ? t(loc, 'cdpPortUnreachable')
            : diag.status === 'no_target'
              ? t(loc, 'cdpNoTarget')
              : t(loc, 'cdpDisconnected')
        : payload.cdpAttached
          ? t(loc, 'cdpConnected')
          : t(loc, 'cdpDisconnected');
      const showCdpGuide = diag ? (diag.status === 'no_port' || diag.status === 'port_unreachable') : payload.cdpAttached === false;
      bodyHtml = `
        <div class="settings-grid">
          <section class="section-card" aria-label="${esc(t(loc, 'settingsPrefsTitle'))}">
            <div class="card-head">
              <h2 class="card-title">${esc(t(loc, 'settingsPrefsTitle'))}</h2>
              <span class="card-sub">${esc(t(loc, 'settingsImmediate'))}</span>
            </div>
            <div class="setting-list">
              <div class="setting-row">
                <div class="setting-info">
                  <label class="setting-label" for="ui-plan-select">${esc(t(loc, 'prefPlan'))}</label>
                  <span class="setting-desc">${esc(t(loc, 'prefPlanDesc'))}</span>
                </div>
                <select id="ui-plan-select" class="field-input setting-control">
                  <option value="auto" ${payload.preferences.planKey === null ? 'selected' : ''}>${t(loc, 'autoDetect')} (${esc(planDisplayName(payload.detectedPlanKey))})</option>
                  <option value="pro" ${payload.preferences.planKey === 'pro' ? 'selected' : ''}>AI Pro ($19.99)</option>
                  <option value="ultra5x" ${payload.preferences.planKey === 'ultra5x' ? 'selected' : ''}>AI Ultra 5× ($99.99)</option>
                  <option value="ultra20x" ${payload.preferences.planKey === 'ultra20x' ? 'selected' : ''}>AI Ultra 20× ($199.99)</option>
                </select>
              </div>
              <div class="setting-row">
                <div class="setting-info">
                  <label class="setting-label" for="ui-win-select">${esc(t(loc, 'prefWindow'))}</label>
                  <span class="setting-desc">${esc(t(loc, 'prefWindowDesc'))}</span>
                </div>
                <select id="ui-win-select" class="field-input setting-control">
                  <option value="5h" ${payload.preferences.windowKind === '5h' ? 'selected' : ''}>${esc(t(loc, 'win5h'))}</option>
                  <option value="weekly" ${payload.preferences.windowKind === 'weekly' ? 'selected' : ''}>${esc(t(loc, 'winWeekly'))}</option>
                </select>
              </div>
              <div class="setting-row">
                <div class="setting-info">
                  <label class="setting-label" for="ui-inline-mode-select">${esc(t(loc, 'prefInlineMode'))}</label>
                  <span class="setting-desc">${esc(t(loc, 'prefInlineModeDesc'))}</span>
                </div>
                <select id="ui-inline-mode-select" class="field-input setting-control">
                  <option value="both" ${(payload.preferences.inlineDisplayMode ?? 'both') === 'both' ? 'selected' : ''}>${esc(t(loc, 'bothMode'))} (5h / ${t(loc, 'weeklyShort')})</option>
                  <option value="5h" ${payload.preferences.inlineDisplayMode === '5h' ? 'selected' : ''}>5h</option>
                  <option value="weekly" ${payload.preferences.inlineDisplayMode === 'weekly' ? 'selected' : ''}>${esc(t(loc, 'winWeekly'))}</option>
                </select>
              </div>
              <div class="setting-row">
                <div class="setting-info">
                  <label class="setting-label" for="ui-low-threshold-select">${esc(t(loc, 'prefLowThreshold'))}</label>
                  <span class="setting-desc">${esc(t(loc, 'prefLowThresholdDesc'))}</span>
                </div>
                <select id="ui-low-threshold-select" class="field-input setting-control">
                  <option value="0" ${curLowThresh === 0 ? 'selected' : ''}>${esc(t(loc, 'thresholdOff'))}</option>
                  <option value="10" ${curLowThresh === 10 ? 'selected' : ''}>≤ 10%</option>
                  <option value="20" ${curLowThresh === 20 ? 'selected' : ''}>≤ 20%</option>
                  <option value="30" ${curLowThresh === 30 ? 'selected' : ''}>≤ 30%</option>
                </select>
              </div>
              <div class="setting-row">
                <div class="setting-info">
                  <label class="setting-label" for="ui-locale-select">${esc(t(loc, 'prefLocale'))}</label>
                  <span class="setting-desc">${esc(t(loc, 'prefLocaleDesc'))}</span>
                </div>
                <select id="ui-locale-select" class="field-input setting-control">
                  <option value="auto" ${curLocale === 'auto' ? 'selected' : ''}>${esc(t(loc, 'localeAuto'))}</option>
                  <option value="zh" ${curLocale === 'zh' ? 'selected' : ''}>${t(loc, 'localeChinese')}</option>
                  <option value="en" ${curLocale === 'en' ? 'selected' : ''}>English</option>
                </select>
              </div>
            </div>
            ${customRatesHtml}
            <div class="privacy-note">${esc(t(loc, 'privacyNote'))}</div>
          </section>

          <div class="settings-side">
            <section class="section-card" aria-label="${esc(t(loc, 'updaterTitle'))}">
              <div class="card-head">
                <h2 class="card-title">${esc(t(loc, 'updaterTitle'))}</h2>
                ${updBadge}
              </div>
              <div class="status-kv-list">
                <div class="status-kv-row">
                  <span class="status-kv-key">${esc(t(loc, 'versionLabel'))}</span>
                  <span class="status-kv-val">v${esc(payload.pluginVersion)}${upd?.latestVersion ? ` / ${t(loc, 'latestPrefix')} v${esc(upd.latestVersion)}` : ''}</span>
                </div>
                <div class="status-kv-row">
                  <span class="status-kv-key">${esc(t(loc, 'lastCheckLabel'))}</span>
                  <span class="status-kv-val">${esc(fmtIsoLocal(upd?.checkedAtIso))}</span>
                </div>
              </div>
              ${showUpdMsg && upd?.message ? `<div class="card-sub">${esc(upd.message)}</div>` : ''}
              <div class="update-actions">
                <button type="button" class="btn" data-action="check-update" ${state.loading ? 'disabled' : ''}>${esc(t(loc, 'checkUpdate'))}</button>
                ${upd?.hasUpdate && upd.latestVersion ? `<button type="button" class="btn btn-primary" data-action="apply-update" ${state.loading ? 'disabled' : ''}>${esc(t(loc, 'applyUpdatePrefix'))} v${esc(upd.latestVersion)}</button>` : ''}
                <a class="btn btn-ghost" href="${esc(upd?.releaseUrl ?? 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases')}" target="_blank" rel="noreferrer">${esc(t(loc, 'releasePage'))}</a>
              </div>
            </section>

            <section class="section-card" aria-label="${esc(t(loc, 'runtimeTitle'))}">
              <div class="card-head">
                <h2 class="card-title">${esc(t(loc, 'runtimeTitle'))}</h2>
              </div>
              <div class="status-kv-list">
                <div class="status-kv-row">
                  <span class="status-kv-key">${esc(t(loc, 'calEngineLabel'))}</span>
                  <span class="status-kv-val"><i class="status-dot ${calReady ? 'ok' : 'neutral'}"></i><span>${esc(calText)}</span></span>
                </div>
                <div class="status-kv-row">
                  <span class="status-kv-key">${esc(t(loc, 'modelDialLabel'))}</span>
                  <span class="status-kv-val"><i class="status-dot ${payload.modelDial.status === 'live' ? 'ok' : 'neutral'}"></i><span>${esc(mdStateLabel)}</span></span>
                </div>
                ${
                  payload.cdpAttached !== undefined
                    ? `<div class="status-kv-row">
                        <span class="status-kv-key">${esc(t(loc, 'cdpLabel'))}</span>
                        <span class="status-kv-val" title="${esc(diag?.targetUrl ?? diag?.detail ?? '')}"><i class="status-dot ${payload.cdpAttached ? 'ok' : 'warn'}"></i><span>${esc(cdpLabelText)}${diag?.port ? ` (:${diag.port})` : ''}</span></span>
                      </div>`
                    : ''
                }
              </div>
              ${
                showCdpGuide
                  ? `<div class="cdp-guide-box">
                      <span>${esc(t(loc, 'cdpGuideTip'))}</span>
                      <div class="cdp-code-row">
                        <code>--remote-debugging-port=0</code>
                        <button type="button" class="btn" data-action="copy-cdp-flag">${esc(t(loc, state.copiedCdpFlag ? 'copiedArg' : 'copyArg'))}</button>
                      </div>
                    </div>`
                  : ''
              }
              <div class="cal-actions">
                <button type="button" class="btn" data-action="toggle-cal-details" aria-expanded="${state.calDetailsOpen}">${esc(t(loc, 'calDetailsToggle'))} ${state.calDetailsOpen ? '▴' : '▾'}</button>
                ${transport.resetCalibration ? `<button type="button" class="btn" data-action="reset-cal" ${state.loading ? 'disabled' : ''}>${esc(t(loc, 'calResetBtn'))}</button>` : ''}
              </div>
              ${calDetailsTableHtml}
            </section>
          </div>
        </div>

        <section class="section-card" aria-label="${esc(t(loc, 'benchmarksTitle'))}">
          <div class="card-head">
            <div class="card-title-group">
              <h2 class="card-title">${esc(t(loc, 'benchmarksTitle'))}</h2>
              <span class="plan-badge">${esc(planDisplayName(activePlanKey))}</span>
            </div>
            <div class="card-head-actions">
              <span class="card-sub">${esc(t(loc, 'updatedAtPrefix'))} ${esc(fmtIsoLocal(payload.modelDial.lastSuccessAtIso))}</span>
              <button type="button" class="btn" data-action="sync-modeldial" ${state.loading ? 'disabled' : ''}>${esc(t(loc, 'syncBenchmarks'))}</button>
            </div>
          </div>
          ${benchmarkTableHtml}
        </section>
      `;
    }

    const clearDayPillHtml = selectedDay
      ? `<span class="day-filter-group">
          <button type="button" class="day-filter-chip" data-action="clear-day" title="${esc(t(loc, 'clearDayTitle'))}">${esc(t(loc, 'filteredDayPrefix'))} ${esc(selectedDay.dateKey.slice(5))} ×</button>
          <button type="button" class="btn btn-ghost" data-action="drilldown-day" data-day="${esc(selectedDay.dateKey)}">${esc(t(loc, 'drilldownDayBtn'))}</button>
        </span>`
      : '';

    const filterSectionHtml =
      state.activeTab !== 'settings'
        ? `<div class="filter-bar">
            <div class="filter-left">
              <div class="pill-group" role="tablist" data-role="preset-tabs" aria-label="Range presets">${presetPillsHtml}</div>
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

    const exportMenuHtml = state.exportOpen
      ? `<div class="export-menu" role="menu">
          <button type="button" class="export-item" role="menuitem" data-action="export-fmt" data-fmt="md">${esc(t(loc, 'exportMd'))}</button>
          <button type="button" class="export-item" role="menuitem" data-action="export-fmt" data-fmt="csv">${esc(t(loc, 'exportCsv'))}</button>
          <button type="button" class="export-item" role="menuitem" data-action="export-fmt" data-fmt="json">${esc(t(loc, 'exportJson'))}</button>
        </div>`
      : '';

    root.innerHTML = `
      <header class="pt-header">
        <div class="pt-brand">
          <span class="pt-brand-icon" aria-hidden="true">
            <svg xmlns="http://www.w3.org/2000/svg" width="17" height="17" viewBox="0 -960 960 960" fill="currentColor"><path d="M170-170v-300h60v300h-60Zm280 0v-620h60v620h-60Zm280 0v-440h60v440h-60Z"/></svg>
          </span>
          <h1 class="pt-brand-title">Usage Bar</h1>
          ${payload.update?.hasUpdate && payload.update.latestVersion ? `<button type="button" class="badge-soft badge-warn" style="cursor:pointer;border:none" data-action="tab" data-tab="settings" title="${esc(t(loc, 'checkUpdate'))}">v${esc(payload.update.latestVersion)}</button>` : ''}
        </div>
        <div class="pt-header-right">
          <nav class="nav-pills" role="tablist" aria-label="Navigation">${tabsHtml}</nav>
          <div class="export-wrap">
            <button type="button" class="btn" data-action="toggle-export" aria-expanded="${state.exportOpen}">${esc(t(loc, 'exportBtn'))} ▾</button>
            ${exportMenuHtml}
          </div>
          <button type="button" class="icon-btn" data-action="refresh" ${state.loading ? 'disabled' : ''} title="${esc(t(loc, 'refreshTitle'))}" aria-label="${esc(t(loc, 'refreshTitle'))}">
            <svg class="${state.loading ? 'spinning' : ''}" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65"/><path d="M13.5 2.5v2.75h-2.75"/></svg>
          </button>
        </div>
      </header>

      ${filterSectionHtml}
      ${banners.join('')}
      ${bodyHtml}

      <footer class="sources-footer">
        <span>${esc(t(loc, 'footerSource'))}</span>
        <span>v${esc(payload.pluginVersion)}</span>
      </footer>
    `;
  }

  function bindEvents(): void {
    document.addEventListener('click', (event) => {
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action]');
      if (!target) {
        if (state.exportOpen && !(event.target as HTMLElement | null)?.closest('.export-wrap')) {
          state.exportOpen = false;
          render();
        }
        return;
      }
      const action = target.dataset.action;

      if (action !== 'toggle-export' && state.exportOpen) {
        state.exportOpen = false;
      }

      if (action === 'refresh') {
        void triggerRefresh(true);
      } else if (action === 'toggle-export') {
        state.exportOpen = !state.exportOpen;
        render();
      } else if (action === 'export-fmt') {
        const fmt = target.dataset.fmt as 'md' | 'csv' | 'json';
        if (fmt && state.payload) {
          const file = buildExportData(state.payload, fmt);
          triggerDownload(file.filename, file.content, file.mime);
        }
        render();
      } else if (action === 'open-conv') {
        const cid = target.dataset.conv || '';
        if (cid && transport.navigateConversation) {
          void transport.navigateConversation(cid);
        }
      } else if (action === 'toggle-cal-details') {
        state.calDetailsOpen = !state.calDetailsOpen;
        render();
      } else if (action === 'reset-cal') {
        if (transport.resetCalibration) {
          void runRequest(() => transport.resetCalibration!(rangeArgs()));
        }
      } else if (action === 'copy-cdp-flag') {
        try {
          void navigator.clipboard?.writeText('--remote-debugging-port=0');
        } catch {
          // Ignore clipboard unavailable
        }
        state.copiedCdpFlag = true;
        render();
        setTimeout(() => {
          state.copiedCdpFlag = false;
          render();
        }, 1800);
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
      } else if (action === 'drilldown-day') {
        const dayKey = target.dataset.day || '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return;
        const day = new Date(`${dayKey}T00:00:00`);
        const startMs = day.getTime();
        const endMs = day.setHours(24, 0, 0, 0) - 1;
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs >= endMs) return;
        state.customStartInput = toDatetimeLocalValue(startMs);
        state.customEndInput = toDatetimeLocalValue(endMs);
        void queryCustomRange(startMs, endMs);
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
      } else if (action === 'save-custom-rate') {
        const idx = target.dataset.rateIdx;
        const row = idx ? document.querySelector<HTMLElement>(`.custom-rate-row[data-rate-idx="${idx}"]`) : null;
        const modelName = row?.dataset.rateModel || '';
        if (!row || !modelName) return;
        const rawIn = (row.querySelector<HTMLInputElement>('[data-rate-field="in"]')?.value ?? '').trim();
        const rawCache = (row.querySelector<HTMLInputElement>('[data-rate-field="cache"]')?.value ?? '').trim();
        const rawOut = (row.querySelector<HTMLInputElement>('[data-rate-field="out"]')?.value ?? '').trim();
        const inVal = rawIn === '' ? Number.NaN : Number(rawIn);
        const cacheVal = rawCache === '' ? 0 : Number(rawCache);
        const outVal = rawOut === '' ? Number.NaN : Number(rawOut);
        if (
          !Number.isFinite(inVal) || inVal < 0 || inVal > 10_000 ||
          !Number.isFinite(cacheVal) || cacheVal < 0 || cacheVal > 10_000 ||
          !Number.isFinite(outVal) || outVal < 0 || outVal > 10_000
        ) {
          state.localError = t(resolveLocale(state.payload?.preferences.locale), 'invalidCustomRate');
          render();
          return;
        }
        const nextRates = {
          ...(state.payload?.preferences.customModelRates ?? {}),
          [modelName]: { inputPerMillionUsd: inVal, cacheReadPerMillionUsd: cacheVal, outputPerMillionUsd: outVal },
        };
        void runRequest(() => transport.setPreferences({ customModelRates: nextRates, ...rangeArgs() }));
      } else if (action === 'clear-custom-rate') {
        const modelName = target.dataset.rateModel || '';
        if (!modelName) return;
        const nextRates = { ...(state.payload?.preferences.customModelRates ?? {}) };
        delete nextRates[modelName];
        void runRequest(() => transport.setPreferences({ customModelRates: nextRates, ...rangeArgs() }));
      } else if (action === 'toggle-conv-expand') {
        state.convExpanded = !state.convExpanded;
        const slot = document.getElementById('conv-table-slot');
        if (slot && state.payload) {
          const loc = resolveLocale(state.payload.preferences.locale);
          slot.innerHTML = renderConvTableHtml(state.payload.localUsage.topConversations ?? [], loc, Boolean(transport.navigateConversation));
        } else {
          render();
        }
      }
    });

    document.addEventListener('change', (event) => {
      const target = event.target as HTMLSelectElement | null;
      if (!target) return;
      if (target.id === 'conv-sort-select') {
        const v = target.value as ConvSortKey;
        if (v === 'tokens' || v === 'usd' || v === 'recent' || v === 'reqs') {
          state.convSort = v;
          const slot = document.getElementById('conv-table-slot');
          if (slot && state.payload) {
            const loc = resolveLocale(state.payload.preferences.locale);
            slot.innerHTML = renderConvTableHtml(state.payload.localUsage.topConversations ?? [], loc, Boolean(transport.navigateConversation));
          } else {
            render();
          }
        }
        return;
      }
      if (target.id === 'ui-plan-select') {
        const planKey = target.value === 'auto' ? null : (target.value as AntigravityPlanKey);
        void runRequest(() => transport.setPreferences({ planKey, ...rangeArgs() }));
      } else if (target.id === 'ui-win-select') {
        const windowKind = target.value as QuotaWindowKind;
        void runRequest(() => transport.setPreferences({ windowKind, ...rangeArgs() }));
      } else if (target.id === 'ui-inline-mode-select') {
        const inlineDisplayMode = target.value as InlineDisplayMode;
        void runRequest(() => transport.setPreferences({ inlineDisplayMode, ...rangeArgs() }));
      } else if (target.id === 'ui-low-threshold-select') {
        const lowQuotaThreshold = Number(target.value);
        void runRequest(() => transport.setPreferences({ lowQuotaThreshold, ...rangeArgs() }));
      } else if (target.id === 'ui-locale-select') {
        const locale = target.value as UiLocale;
        void runRequest(() => transport.setPreferences({ locale, ...rangeArgs() }));
      }
    });

    document.addEventListener('input', (event) => {
      const target = event.target as HTMLInputElement | null;
      if (!target) return;
      if (target.id === 'custom-start') state.customStartInput = target.value;
      if (target.id === 'custom-end') state.customEndInput = target.value;
      if (target.id === 'conv-search-input') {
        state.convSearch = target.value;
        state.convExpanded = false;
        const slot = document.getElementById('conv-table-slot');
        if (slot && state.payload) {
          const loc = resolveLocale(state.payload.preferences.locale);
          slot.innerHTML = renderConvTableHtml(state.payload.localUsage.topConversations ?? [], loc, Boolean(transport.navigateConversation));
        }
      }
    });

    document.addEventListener('pointermove', (event) => {
      if (!timelineMeta) return;
      const svg = (event.target as Element | null)?.closest<SVGSVGElement>('.timeline-svg');
      if (!svg) return;
      const wrap = svg.parentElement;
      const tip = wrap?.querySelector<HTMLElement>('.timeline-tooltip');
      const crosshair = svg.querySelector<SVGLineElement>('.timeline-crosshair');
      if (!wrap || !tip || !crosshair) return;

      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0) return;
      const frac = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      const { minT, maxT, padL, plotW, series, colors } = timelineMeta;
      const hoverTs = minT + frac * (maxT - minT);
      const svgX = padL + frac * plotW;

      crosshair.setAttribute('x1', svgX.toFixed(1));
      crosshair.setAttribute('x2', svgX.toFixed(1));
      crosshair.setAttribute('opacity', '0.8');

      const loc = resolveLocale(state.payload?.preferences.locale);
      const rows = series
        .map((s, idx) => {
          // Step-line value: find last sample <= hoverTs, else nearest point
          let picked = s.points[0];
          for (let i = 0; i < s.points.length; i++) {
            if (s.points[i].tsMs <= hoverTs) picked = s.points[i];
            else break;
          }
          const col = colors[idx % colors.length];
          const resetMark = picked.isReset ? ` [${t(loc, 'timelineResetTag')}]` : '';
          return `<div class="timeline-tip-row"><span class="timeline-tip-name"><i class="dot" style="background:${col}"></i><span>${esc(s.groupLabel)}</span></span><span class="timeline-tip-val">${picked.remainingPercent.toFixed(1)}%${esc(resetMark)}</span></div>`;
        })
        .join('');

      tip.innerHTML = `<div class="timeline-tip-time">${esc(fmtShortDateTime(Math.round(hoverTs)))}</div>${rows}`;
      tip.hidden = false;
      const tipW = tip.offsetWidth || 168;
      const relX = event.clientX - rect.left;
      const leftPx = relX + 12 + tipW <= rect.width ? relX + 12 : Math.max(4, relX - tipW - 12);
      tip.style.left = `${Math.round(leftPx)}px`;
    });

    document.addEventListener('pointerout', (event) => {
      const svg = (event.target as Element | null)?.closest<SVGSVGElement>('.timeline-svg');
      if (!svg) return;
      const related = event.relatedTarget as Node | null;
      if (related && svg.contains(related)) return;
      const wrap = svg.parentElement;
      const tip = wrap?.querySelector<HTMLElement>('.timeline-tooltip');
      const crosshair = svg.querySelector<SVGLineElement>('.timeline-crosshair');
      if (tip) tip.hidden = true;
      if (crosshair) crosshair.setAttribute('opacity', '0');
    });

    document.addEventListener('keydown', (event) => {
      const active = document.activeElement as HTMLElement | null;
      const inInput = active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA' || active?.tagName === 'SELECT';

      if (event.key === 'Escape') {
        if (state.exportOpen || state.expandedGroups.size || state.expandedSegments.size || state.selectedDayKey) {
          state.exportOpen = false;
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

      if (active?.classList.contains('pill-btn') && active.closest('[data-role="preset-tabs"]') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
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
        tickCountdowns();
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
    setTab: (tab: DashboardTab) => {
      if (state.activeTab !== tab) {
        state.activeTab = tab;
        render();
      }
    },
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
      if (!countdownTimer) {
        countdownTimer = setInterval(tickCountdowns, 30_000);
      }
    },
  };
}
