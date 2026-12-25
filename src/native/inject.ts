import type {
  ConversationUsageSummary,
  InlineDisplayMode,
  QuotaEstimateResult,
  SidebarQuotaSummary,
  TurnUsageSummary,
} from '../shared/types.js';
import { resolveLocale, t, type ResolvedLocale } from '../shared/i18n.js';
import {
  extractConversationIdFromLocation,
  isNavigableConversationId,
  isRunningStatusHeading,
} from '../shared/conversationId.js';

declare global {
  interface Window {
    __antibarRpc?: (payload: string) => void;
    __antibarResolve?: (id: string, data: unknown) => void;
    __antibarRefresh?: () => void;
    __antibarNavigate?: (conversationId: string) => void;
    __antibarCleanup?: () => void;
    __antibarVersion?: string;
    __antibarHash?: string;
  }
}

const STYLE_ID = 'antibar-native-style';
const CONV_WRAP_ID = 'antibar-conv-badge-wrap';
const CONV_POP_ID = 'antibar-conv-popover';
const TURN_POP_ID = 'antibar-turn-popover';
const SIDEBAR_NAV_ID = 'antibar-sidebar-nav';
const PAGE_HOST_ID = 'antibar-page-host';
const TURN_CLASS = 'ab-turn-est';
const TURN_FOOTER_CLASS = 'ab-turn-est-footer';
const RESPONSE_SELECTOR = '[data-testid="agent-response"]';
const USER_MSG_SELECTOR = '[data-testid="user-input-step"],[data-testid="user-message"]';
const SIDE_CONV_TAB_SELECTOR = '[data-testid="subagent-tab-conversation"],[data-testid="side-question-tab-conversation"]';
const HOST_SELECTOR = `${RESPONSE_SELECTOR},${USER_MSG_SELECTOR},[data-testid="cascade-system-message-toolbar"],[data-testid="conversation-header"],[data-testid="sidebar-navigation-items"],[data-testid="titlebar-more-actions"],[data-testid="toggle-overview-panel"],[data-testid="toggle-aux-sidebar"],nav[aria-label="Breadcrumb"],nav[aria-label*="breadcrumb" i],[class*="bg-sidebar"]`;
const INJECTED_SELECTOR = '[data-antibar-root]';
const STREAM_REFRESH_MS = 3500;

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtCompactTokens(n: number, loc: ResolvedLocale = 'zh'): string {
  if (!Number.isFinite(n)) return loc === 'zh' ? '不可用' : 'N/A';
  if (n === 0) return '0';
  if (loc === 'en') {
    if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return n.toLocaleString('en-US');
  }
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return n.toLocaleString('en-US');
}

function fmtUsd(usd: number | null, status: string, loc: ResolvedLocale = 'zh'): string {
  if (status === 'zero') return '$0.00';
  if (usd === null || status === 'unavailable') return loc === 'zh' ? '不可用' : 'N/A';
  const str = usd < 0.01 && usd > 0 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
  return status === 'partial' ? `≈ ${str} (${t(loc, 'partialTag')})` : `≈ ${str}`;
}

function fmtEstimate(est: QuotaEstimateResult | null | undefined, compact = false, loc: ResolvedLocale = 'zh'): string {
  if (!est || est.status === 'unavailable' || est.minPercent === null || est.maxPercent === null) {
    return loc === 'zh' ? '不可用' : 'N/A';
  }
  if (est.status === 'zero') return '0%';
  const fmtNum = (v: number) => (v < 0.01 && v > 0 ? '<0.01' : v.toFixed(2));
  const rangeStr =
    Math.abs(est.maxPercent - est.minPercent) < 0.05
      ? `${fmtNum((est.minPercent + est.maxPercent) / 2)}%`
      : `${fmtNum(est.minPercent)}–${fmtNum(est.maxPercent)}%`;
  if (compact) return `${est.isIndirect ? '≈ ' : ''}${rangeStr}`;
  return rangeStr;
}

function planLabel(planKey: string): string {
  if (planKey === 'ultra20x') return 'AI Ultra 20×';
  if (planKey === 'ultra5x') return 'AI Ultra 5×';
  return 'AI Pro';
}

function fmtEtaMinutes(minutes: number | null, loc: ResolvedLocale): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) return '';
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = Math.round(minutes % 60);
    if (loc === 'zh') return m > 0 ? `${h}小时${m}分` : `${h}小时`;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return loc === 'zh' ? `${Math.max(1, Math.round(minutes))}分钟` : `${Math.max(1, Math.round(minutes))}m`;
}

function formatInlineEstimate(
  mode: InlineDisplayMode,
  est5h: QuotaEstimateResult,
  estWeekly: QuotaEstimateResult,
  loc: ResolvedLocale = 'zh',
  fallbackTokens?: number,
  fallbackUsd?: number | null,
): string {
  const wkLabel = loc === 'zh' ? '周' : 'Wk';
  const naLabel = loc === 'zh' ? '不可用' : 'N/A';
  const bothUnavailable = est5h.status === 'unavailable' && estWeekly.status === 'unavailable';
  const activeUnavailable =
    (mode === '5h' && est5h.status === 'unavailable') ||
    (mode === 'weekly' && estWeekly.status === 'unavailable') ||
    bothUnavailable;
  if (activeUnavailable && typeof fallbackTokens === 'number' && fallbackTokens > 0) {
    const tokStr = `${fmtCompactTokens(fallbackTokens, loc)} tok`;
    if (typeof fallbackUsd === 'number' && Number.isFinite(fallbackUsd) && fallbackUsd > 0) {
      const usdStr = fallbackUsd < 0.01 ? `$${fallbackUsd.toFixed(4)}` : `$${fallbackUsd.toFixed(2)}`;
      return `${tokStr} · ${usdStr}`;
    }
    return tokStr;
  }
  const fmtOne = (label: string, est: QuotaEstimateResult): string => {
    if (est.status === 'zero') return `${label} 0%`;
    if (est.status === 'unavailable') return `${label} ${naLabel}`;
    return `${label} ${fmtEstimate(est, true, loc)}`;
  };
  if (mode === '5h') return fmtOne('5h', est5h);
  if (mode === 'weekly') return fmtOne(wkLabel, estWeekly);
  return `${fmtOne('5h', est5h)} · ${fmtOne(wkLabel, estWeekly)}`;
}

function activeConversationId(): string {
  return extractConversationIdFromLocation(location.pathname, location.hash, location.search);
}

function findHeaderHost(): HTMLElement | null {
  const breadcrumb =
    document.querySelector<HTMLElement>('nav[aria-label="Breadcrumb"]') ??
    document.querySelector<HTMLElement>('nav[aria-label*="breadcrumb" i]');
  if (breadcrumb?.parentElement) return breadcrumb.parentElement;
  const convHeader = document.querySelector<HTMLElement>('[data-testid="conversation-header"]');
  if (convHeader) return convHeader;
  const titlebarAnchor =
    document.querySelector<HTMLElement>('[data-testid="titlebar-more-actions"]') ??
    document.querySelector<HTMLElement>('[data-testid="toggle-overview-panel"]') ??
    document.querySelector<HTMLElement>('[data-testid="toggle-aux-sidebar"]');
  if (titlebarAnchor) {
    let headerBar: HTMLElement | null = titlebarAnchor.closest<HTMLElement>('header');
    if (!headerBar) {
      for (let p = titlebarAnchor.parentElement; p && p !== document.body; p = p.parentElement) {
        const r = p.getBoundingClientRect();
        if (r.width > 200 && r.height > 20 && r.height <= 88) {
          headerBar = p;
          if (p.children.length >= 2) break;
        }
      }
    }
    if (headerBar) {
      const leftGroup = [...headerBar.children].find(
        (el): el is HTMLElement =>
          el instanceof HTMLElement &&
          !el.contains(titlebarAnchor) &&
          !el.matches(INJECTED_SELECTOR) &&
          Boolean(el.querySelector('nav') || (el.textContent?.trim().length ?? 0) > 0),
      );
      if (leftGroup) return leftGroup;
    }
  }
  const mainHeader = document.querySelector<HTMLElement>('main header');
  if (mainHeader) {
    const r = mainHeader.getBoundingClientRect();
    if (r.width > 200 && r.height > 20 && r.height <= 88) return mainHeader;
  }
  return null;
}

const CSS_TEXT = `
[data-antibar-root]{box-sizing:border-box;font-family:var(--font-sans,-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter","PingFang SC","Segoe UI",sans-serif);-webkit-font-smoothing:antialiased}
#${CONV_WRAP_ID}{position:relative;display:inline-flex;align-items:center;margin-left:8px;flex:none}
.ab-conv-pill{
  display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 10px;
  border-radius:999px;
  border:0.5px solid var(--border,rgba(0,0,0,.085));
  --ab-conv-bg:color-mix(in srgb,var(--card,var(--background,#FFFFFF)) 82%,var(--muted,rgba(0,0,0,.04)));
  background:var(--ab-conv-bg);
  box-shadow:0 1px 2px rgba(0,0,0,.035);
  color:var(--muted-foreground,#6E6E73);
  font-size:11.5px;font-weight:500;letter-spacing:-0.01em;line-height:1;
  font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap;
  transition:background 150ms cubic-bezier(.22,1,.36,1),color 150ms cubic-bezier(.22,1,.36,1),border-color 150ms cubic-bezier(.22,1,.36,1),box-shadow 150ms cubic-bezier(.22,1,.36,1),transform 100ms ease;
}
.ab-conv-pill:hover,.ab-conv-pill[aria-expanded="true"]{
  --ab-conv-bg:var(--card,var(--background,#FFFFFF));
  color:var(--foreground,#1D1D1F);
  border-color:color-mix(in srgb,var(--foreground,#1D1D1F) 16%,transparent);
  box-shadow:0 2px 6px rgba(0,0,0,.06);
}
.ab-conv-pill:active{transform:scale(.98)}
.ab-conv-dot{
  width:5.5px;height:5.5px;border-radius:50%;
  background:var(--primary,#0071E3);flex:none;opacity:.9;
}
.ab-conv-pill.is-low .ab-conv-dot{background:#D97706}
.ab-conv-pill.is-critical .ab-conv-dot{background:#DC2626}
.ab-side-badges{
  margin-left:auto;display:inline-flex;align-items:center;gap:4px;
  flex:none;min-width:0;
}
.ab-side-update{
  display:inline-flex;align-items:center;gap:3px;
  font-size:10.5px;font-weight:600;line-height:1;
  padding:2px 6px;border-radius:999px;flex:none;
  color:var(--primary,#0071E3);
  background:color-mix(in srgb,var(--primary,#0071E3) 12%,transparent);
  border:0.5px solid color-mix(in srgb,var(--primary,#0071E3) 26%,transparent);
  cursor:pointer;white-space:nowrap;
  transition:background 120ms ease,border-color 120ms ease;
}
.ab-side-update:hover{
  background:color-mix(in srgb,var(--primary,#0071E3) 20%,transparent);
  border-color:color-mix(in srgb,var(--primary,#0071E3) 40%,transparent);
}
.ab-side-update[hidden]{display:none}
.ab-side-quota{
  display:inline-flex;align-items:center;gap:4px;
  font-size:11px;font-weight:600;line-height:1;
  font-variant-numeric:tabular-nums;
  color:var(--muted-foreground,#6E6E73);
  padding:2px 7px;border-radius:999px;
  background:var(--muted,rgba(0,0,0,.045));
  flex:none;
}
.ab-side-quota[hidden]{display:none}
.ab-side-dot{
  width:5.5px;height:5.5px;border-radius:50%;
  background:#248A3D;flex:none;
}
.ab-side-quota.is-low .ab-side-dot{background:#D97706}
.ab-side-quota.is-critical .ab-side-dot{background:#DC2626}
:is(.ab-conv-pill,.ab-side-quota,.ab-pop-alert){color-scheme:light}
@media (prefers-color-scheme:dark){
  :is(.ab-conv-pill,.ab-side-quota,.ab-pop-alert):not(:is(.light,[data-theme="light"]) *){color-scheme:dark}
}
:is(.dark,[data-theme="dark"]) :is(.ab-conv-pill,.ab-side-quota,.ab-pop-alert){color-scheme:dark}
:is(.ab-conv-pill,.ab-side-quota).is-low{
  color:light-dark(#B25000,#FF9F0A);
  background-color:light-dark(var(--ab-low-bg,var(--ab-conv-bg)),rgba(255,159,10,.15));
  border-color:light-dark(rgba(217,119,6,.34),rgba(255,159,10,.4));
}
:is(.ab-conv-pill,.ab-side-quota).is-critical{
  color:light-dark(#C9252D,#FF453A);
  background-color:light-dark(var(--ab-critical-bg,var(--ab-conv-bg)),rgba(255,69,58,.15));
  border-color:light-dark(rgba(220,38,38,.4),rgba(255,69,58,.44));
}
.ab-side-quota{
  --ab-low-bg:rgba(255,159,10,.13);
  --ab-critical-bg:rgba(255,59,48,.11);
}
.ab-side-quota.is-low{box-shadow:inset 0 0 0 0.5px light-dark(transparent,rgba(255,159,10,.4))}
.ab-side-quota.is-critical{box-shadow:inset 0 0 0 0.5px light-dark(transparent,rgba(255,69,58,.44))}
#${CONV_POP_ID},#${TURN_POP_ID}{
  position:fixed;z-index:99999;width:282px;padding:14px 16px;
  border-radius:14px;
  background:color-mix(in srgb,var(--popover,var(--card,var(--background,#FFFFFF))) 92%,transparent);
  backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
  color:var(--popover-foreground,var(--foreground,#1D1D1F));
  border:0.5px solid var(--border,rgba(0,0,0,.10));
  box-shadow:0 14px 38px rgba(0,0,0,.13),0 1px 4px rgba(0,0,0,.06);
  display:none;flex-direction:column;gap:11px;font-size:12px;line-height:1.45;
  font-family:var(--font-sans,-apple-system,BlinkMacSystemFont,"SF Pro Text","Inter","PingFang SC","Segoe UI",sans-serif);
}
#${CONV_POP_ID}[data-open="1"],#${TURN_POP_ID}[data-open="1"]{display:flex}
.ab-pop-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.ab-pop-title{font-size:12px;font-weight:600;letter-spacing:-0.01em;color:var(--foreground,#1D1D1F);display:inline-flex;align-items:center;gap:5px}
.ab-pop-seg{
  display:inline-flex;align-items:center;gap:2px;padding:2px;
  border-radius:8px;background:var(--muted,rgba(0,0,0,.05));
}
.ab-pop-seg-btn{
  border:none;background:transparent;color:var(--muted-foreground,#6E6E73);
  font-size:10.5px;font-weight:500;line-height:1;padding:4px 7px;border-radius:6px;
  cursor:pointer;font-family:inherit;white-space:nowrap;
  transition:background 130ms ease,color 130ms ease,box-shadow 130ms ease;
}
.ab-pop-seg-btn:hover{color:var(--foreground,#1D1D1F)}
.ab-pop-seg-btn[aria-pressed="true"]{
  background:var(--background,#FFFFFF);color:var(--foreground,#1D1D1F);font-weight:600;
  box-shadow:0 1px 3px rgba(0,0,0,.09);
}
.ab-pop-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ab-pop-metric{
  padding:9px 11px;border-radius:10px;
  background:var(--muted,rgba(0,0,0,.035));
  border:0.5px solid transparent;
  display:flex;flex-direction:column;gap:3px;min-width:0;
}
.ab-pop-metric[data-active="1"]{
  border-color:color-mix(in srgb,var(--primary,#0071E3) 26%,transparent);
  background:color-mix(in srgb,var(--primary,#0071E3) 5%,var(--background,#FFFFFF));
}
.ab-pop-mlabel{font-size:10.5px;color:var(--muted-foreground,#6E6E73)}
.ab-pop-mval{font-size:16px;font-weight:600;line-height:1.15;letter-spacing:-.025em;font-variant-numeric:tabular-nums;color:var(--foreground,#1D1D1F);white-space:nowrap}
.ab-pop-sep{border-top:0.5px solid var(--border,rgba(0,0,0,.08));padding-top:9px;display:flex;flex-direction:column;gap:5px}
.ab-pop-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px}
.ab-pop-k{color:var(--muted-foreground,#6E6E73)}
.ab-pop-v{font-weight:600;font-variant-numeric:tabular-nums}
.ab-pop-models{border-top:0.5px solid var(--border,rgba(0,0,0,.08));padding-top:8px;display:flex;flex-direction:column;gap:4px}
.ab-pop-mrow{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--muted-foreground,#6E6E73)}
.ab-pop-mname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:146px;color:var(--foreground,#1D1D1F)}
.ab-pop-mval{font-variant-numeric:tabular-nums;white-space:nowrap}
.ab-pop-tag{font-size:10px;padding:1.5px 6px;border-radius:6px;background:color-mix(in srgb,var(--primary,#0071E3) 11%,transparent);color:var(--primary,#0071E3);font-weight:600}
.ab-pop-foot{font-size:10.5px;color:var(--muted-foreground,#6E6E73);line-height:1.4}
.ab-pop-alert{
  padding:7px 9px;border-radius:8px;font-size:11px;line-height:1.38;
  background:rgba(255,159,10,.12);border:0.5px solid rgba(255,159,10,.28);color:light-dark(#B25000,#FF9F0A);
}
.${TURN_CLASS}{
  display:inline-flex;align-items:center;gap:5px;
  white-space:nowrap;font-variant-numeric:tabular-nums;
  color:var(--muted-foreground,#6E6E73)!important;
  font-size:11.5px;font-weight:500;letter-spacing:-0.01em;line-height:16px;
  flex-shrink:0;pointer-events:auto;
}
.ab-turn-btn{
  border:none;background:transparent;
  font-family:inherit;border-radius:6px;padding:2.5px 7px;cursor:pointer;
  transition:background 140ms cubic-bezier(.22,1,.36,1),color 140ms cubic-bezier(.22,1,.36,1),transform 100ms ease;
}
.ab-turn-btn:hover,.ab-turn-btn[aria-expanded="true"]{
  background:var(--secondary,rgba(0,0,0,.055));
  color:var(--foreground,#1D1D1F)!important;
}
.ab-turn-btn:active{transform:scale(.98)}
.ab-turn-live-dot{
  width:5px;height:5px;border-radius:50%;background:var(--primary,#0071E3);
  display:inline-block;flex:none;animation:ab-pulse 1.6s ease-in-out infinite;
}
.ab-ctx-alert-badge{
  display:inline-flex;align-items:center;justify-content:center;flex:none;
  width:13px;height:13px;border-radius:50%;font-size:9.5px;font-weight:700;line-height:1;
  background:rgba(255,159,10,.18);color:light-dark(#B25000,#FF9F0A);
  border:0.5px solid rgba(217,119,6,.38);
}
.ab-ctx-alert-badge[hidden]{display:none}
@keyframes ab-pulse{0%,100%{opacity:.9;transform:scale(1)}50%{opacity:.35;transform:scale(.82)}}
.${TURN_CLASS}-toolbar{
  padding:2.5px 7px;margin-left:2px;user-select:none;
}
.${TURN_FOOTER_CLASS}{
  display:flex;align-items:center;justify-content:flex-start;
  margin-top:6px;padding:0 8px;line-height:16px;
}
#${PAGE_HOST_ID}{
  position:fixed;z-index:45;display:none;flex-direction:column;
  background:transparent;
  pointer-events:none;
}
#${PAGE_HOST_ID}[data-open="1"]{display:flex}
.ab-page-titlebar{
  display:none;flex:none;
  height:var(--ab-titlebar-h,48px);
  width:calc(100% - 148px);
  background:var(--sidebar,var(--muted,var(--background,#F3F4F6)));
  pointer-events:none;
  user-select:none;
}
#${PAGE_HOST_ID}[data-has-titlebar="1"] .ab-page-titlebar{display:block}
.ab-page-body{
  flex:1 1 auto;min-height:0;display:flex;
  padding:8px 8px 8px 4px;
  background:var(--sidebar,var(--muted,var(--background,#F3F4F6)));
  pointer-events:auto;
}
#${PAGE_HOST_ID}[data-has-titlebar="1"] .ab-page-body{
  padding-top:0;
}
.ab-page-frame-wrap{
  flex:1 1 auto;min-height:0;display:flex;overflow:hidden;
  border-radius:12px;
  border:1px solid var(--border,rgba(10,10,12,.08));
  background:var(--background,#F8F9FB);
  box-shadow:0 1px 2px rgba(10,10,12,.03);
}
#${PAGE_HOST_ID} iframe{width:100%;height:100%;border:0;border-radius:inherit;display:block;flex:1 1 auto;background:transparent}
`;

export function bootInjectedUi(bundleVersion: string, bundleHash: string): void {
  if (window.__antibarVersion === bundleVersion && window.__antibarHash === bundleHash) {
    window.__antibarRefresh?.();
    return;
  }
  window.__antibarCleanup?.();
  window.__antibarVersion = bundleVersion;
  window.__antibarHash = bundleHash;

  let disposed = false;
  let selfMutating = false;
  let rpcSeq = 0;

  function withSelfMutation(fn: () => void): void {
    selfMutating = true;
    try {
      fn();
    } finally {
      queueMicrotask(() => {
        selfMutating = false;
      });
    }
  }
  const pendingRpc = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();

  window.__antibarResolve = (id: string, data: unknown) => {
    const entry = pendingRpc.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingRpc.delete(id);
    if (data && typeof data === 'object' && '__error' in data) {
      entry.reject(new Error(String((data as { __error: unknown }).__error)));
    } else {
      entry.resolve(data);
    }
  };

  function rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!window.__antibarRpc) {
      return Promise.reject(new Error('Antibar RPC bridge unavailable'));
    }
    const id = `ab_${++rpcSeq}_${Date.now()}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRpc.delete(id);
        reject(new Error(`${method} timeout`));
      }, 15_000);
      pendingRpc.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      window.__antibarRpc!(JSON.stringify({ id, method, params }));
    });
  }

  let styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    document.head.append(styleEl);
  }
  styleEl.textContent = CSS_TEXT;

  const state = {
    convId: activeConversationId(),
    lastPath: location.pathname,
    convSummary: null as ConversationUsageSummary | null,
    sidebarStatus: null as SidebarQuotaSummary | null,
    convOpen: false,
    turnPopIdx: null as number | null,
    pageOpen: false,
    webUiUrl: '',
    turnMap: new Map<number, TurnUsageSummary>(),
  };
  const loc = (): ResolvedLocale => resolveLocale(state.sidebarStatus?.locale);

  let pageHostEl = document.getElementById(PAGE_HOST_ID) as HTMLDivElement | null;
  if (!pageHostEl) {
    pageHostEl = document.createElement('div');
    pageHostEl.id = PAGE_HOST_ID;
    pageHostEl.setAttribute('data-antibar-root', 'page-host');
    document.body.append(pageHostEl);
  }

  function layoutPageHost(): void {
    if (!pageHostEl) return;
    if (!state.pageOpen) {
      pageHostEl.removeAttribute('data-open');
      return;
    }
    const sidePane = document.getElementById(SIDEBAR_NAV_ID)?.closest<HTMLElement>('[class*="bg-sidebar"]');
    const sr = sidePane?.getBoundingClientRect();
    const sidebarRight = sr && sr.width > 80 && sr.right < window.innerWidth - 150 ? Math.round(sr.right) : 256;

    // Locate the right-hand main workspace container next to the sidebar so we never cover the sidebar
    let paneRect: DOMRect | null = null;
    const prevVis = pageHostEl.style.visibility;
    pageHostEl.style.visibility = 'hidden';
    const elAtCenter = document.elementFromPoint(sidebarRight + 80, Math.min(window.innerHeight - 40, 140)) as HTMLElement | null;
    pageHostEl.style.visibility = prevVis;
    let cur: HTMLElement | null = elAtCenter;
    while (cur && cur !== document.body) {
      const r = cur.getBoundingClientRect();
      if (r.left >= sidebarRight - 2 && r.width > 300 && r.height > 200 && r.top >= 0 && r.top <= 60) {
        paneRect = r;
      }
      cur = cur.parentElement;
    }

    let resolvedTop = 0;
    if (paneRect) {
      resolvedTop = Math.round(paneRect.top);
      pageHostEl.style.left = `${Math.round(paneRect.left)}px`;
      pageHostEl.style.top = `${resolvedTop}px`;
      pageHostEl.style.width = `${Math.round(paneRect.width)}px`;
      pageHostEl.style.height = `${Math.round(paneRect.height)}px`;
      pageHostEl.style.right = 'auto';
      pageHostEl.style.bottom = 'auto';
    } else {
      resolvedTop = sr && sr.top > 0 && sr.top < 60 ? Math.round(sr.top) : 0;
      pageHostEl.style.left = `${sidebarRight}px`;
      pageHostEl.style.top = `${resolvedTop}px`;
      pageHostEl.style.right = '0px';
      pageHostEl.style.bottom = '0px';
      pageHostEl.style.width = 'auto';
      pageHostEl.style.height = 'auto';
    }
    // When host starts inside the frameless Windows titleBarOverlay zone (~48px), reserve exact top drag clearance
    const wco = (navigator as Navigator & {
      windowControlsOverlay?: { visible?: boolean; getTitlebarAreaRect?: () => DOMRect };
    }).windowControlsOverlay;
    const wcoHeight = wco?.visible ? Math.ceil(wco.getTitlebarAreaRect?.().height ?? 0) : 0;
    const targetTitlebarH = Math.max(48, wcoHeight);
    const neededTitlebarH = Math.max(0, targetTitlebarH - resolvedTop);
    pageHostEl.style.setProperty('--ab-titlebar-h', `${neededTitlebarH}px`);
    pageHostEl.setAttribute('data-has-titlebar', neededTitlebarH > 0 ? '1' : '0');
    pageHostEl.setAttribute('data-open', '1');
  }

  function detectHostTheme(): 'dark' | 'light' {
    const html = document.documentElement;
    const body = document.body;
    const attr = html.getAttribute('data-theme') || body?.getAttribute('data-theme');
    if (attr === 'dark' || html.classList.contains('dark') || body?.classList.contains('dark')) return 'dark';
    if (attr === 'light' || html.classList.contains('light') || body?.classList.contains('light')) return 'light';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  function syncIframeTheme(): void {
    const frame = pageHostEl?.querySelector<HTMLIFrameElement>('iframe');
    if (!frame?.contentWindow) return;
    frame.contentWindow.postMessage({ type: 'antibar:set-theme', theme: detectHostTheme() }, '*');
  }

  async function toggleUsagePage(
    forceState?: boolean,
    targetTab?: 'overview' | 'details' | 'settings',
  ): Promise<void> {
    const next = forceState !== undefined ? forceState : targetTab ? true : !state.pageOpen;
    state.pageOpen = next;
    renderSidebarNav();
    if (!next) {
      layoutPageHost();
      return;
    }
    try {
      const res = await rpc<{ url?: string }>('webUiUrl');
      if (res?.url) state.webUiUrl = res.url;
    } catch {
      // Fall back to last known URL if RPC momentarily unavailable
    }
    if (disposed || !state.pageOpen) return;
    if (pageHostEl && state.webUiUrl) {
      const existingFrame = pageHostEl.querySelector<HTMLIFrameElement>('iframe');
      if (!existingFrame || existingFrame.getAttribute('data-ab-base-url') !== state.webUiUrl) {
        let frameUrl = state.webUiUrl;
        if (targetTab) {
          try {
            const u = new URL(frameUrl);
            u.searchParams.set('tab', targetTab);
            frameUrl = u.toString();
          } catch {
            // Keep base URL if URL parsing fails
          }
        }
        pageHostEl.innerHTML = `<div class="ab-page-titlebar" aria-hidden="true"></div><div class="ab-page-body"><div class="ab-page-frame-wrap"><iframe title="Usage Bar" data-ab-base-url="${esc(state.webUiUrl)}" src="${esc(frameUrl)}"></iframe></div></div>`;
        const newFrame = pageHostEl.querySelector<HTMLIFrameElement>('iframe');
        newFrame?.addEventListener('load', syncIframeTheme);
      } else {
        if (targetTab) {
          existingFrame.contentWindow?.postMessage({ type: 'antibar:set-tab', tab: targetTab }, '*');
        }
        syncIframeTheme();
      }
    }
    layoutPageHost();
  }

  function findSidebarColumnAnchor(): { anchor: HTMLElement | null; container: HTMLElement | null } {
    const ptRoot = document.querySelector<HTMLElement>('[data-agy-powertools-root="management"]');
    if (ptRoot) {
      let anchor: HTMLElement = ptRoot;
      while (anchor.parentElement) {
        const pStyle = getComputedStyle(anchor.parentElement);
        if (pStyle.display.includes('flex') && pStyle.flexDirection === 'row') {
          anchor = anchor.parentElement;
        } else {
          break;
        }
      }
      return { anchor, container: anchor.parentElement };
    }
    const navItems = document.querySelector<HTMLElement>('[data-testid="sidebar-navigation-items"]');
    if (navItems) return { anchor: null, container: navItems };
    const sidebar = document.querySelector<HTMLElement>('[class*="bg-sidebar"]');
    const col = sidebar?.querySelector<HTMLElement>('.flex.flex-col.gap-1, .flex.flex-col.gap-1\\.5') ?? null;
    if (col) return { anchor: null, container: col };
    const navLink = document.querySelector<HTMLElement>('aside a[href="/settings"], aside a[href="/inbox"], aside a[href="/"]');
    return { anchor: null, container: navLink?.parentElement ?? null };
  }

  function renderSidebarNav(): void {
    const { anchor, container } = findSidebarColumnAnchor();
    if (!container) return;

    let navWrap = document.getElementById(SIDEBAR_NAV_ID) as HTMLDivElement | null;
    if (!navWrap) {
      navWrap = document.createElement('div');
      navWrap.id = SIDEBAR_NAV_ID;
      navWrap.setAttribute('data-antibar-root', 'sidebar-nav');
      navWrap.className = 'block w-full';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'flex w-full items-center justify-start h-8 min-w-0 gap-2 px-2.5 py-1.5 rounded-lg text-foreground hover:bg-sidebar-muted transition-colors duration-150';
      btn.style.cursor = 'pointer';
      btn.style.background = 'transparent';
      btn.style.border = 'none';
      btn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 -960 960 960" fill="currentColor" style="flex:none" aria-hidden="true"><path d="M170-170v-300h60v300h-60Zm280 0v-620h60v620h-60Zm280 0v-440h60v440h-60Z"/></svg>
        <span class="truncate">Usage Bar</span>
        <span class="ab-side-badges">
          <span class="ab-side-update" hidden></span>
          <span class="ab-side-quota" hidden></span>
        </span>
      `;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        void toggleUsagePage();
      });
      navWrap.append(btn);
    }

    if (anchor) {
      // Place Usage Bar directly before Powertools so agy-powertools' end-of-list
      // fallback (before: null) and resolveBeforeAfterAnchor() both stay stable.
      if (navWrap.nextElementSibling !== anchor) {
        anchor.before(navWrap);
      }
    } else if (navWrap.parentElement !== container) {
      container.append(navWrap);
    }

    const btn = navWrap.querySelector<HTMLButtonElement>('button');
    if (btn) {
      btn.setAttribute('aria-pressed', String(state.pageOpen));
      if (state.pageOpen) {
        btn.classList.add('bg-sidebar-muted');
        btn.style.background = '';
      } else {
        btn.classList.remove('bg-sidebar-muted');
        btn.style.background = 'transparent';
      }
      let badgesWrap = btn.querySelector<HTMLElement>('.ab-side-badges');
      if (!badgesWrap) {
        badgesWrap = document.createElement('span');
        badgesWrap.className = 'ab-side-badges';
        const oldQuota = btn.querySelector<HTMLElement>('.ab-side-quota');
        if (oldQuota) badgesWrap.append(oldQuota);
        btn.append(badgesWrap);
      }
      let updateSpan = badgesWrap.querySelector<HTMLElement>('.ab-side-update');
      if (!updateSpan) {
        updateSpan = document.createElement('span');
        updateSpan.className = 'ab-side-update';
        updateSpan.hidden = true;
        badgesWrap.prepend(updateSpan);
      }
      if (!updateSpan.dataset.abBound) {
        updateSpan.dataset.abBound = '1';
        updateSpan.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          void toggleUsagePage(true, 'settings');
        });
      }
      let quotaSpan = badgesWrap.querySelector<HTMLElement>('.ab-side-quota');
      if (!quotaSpan) {
        quotaSpan = document.createElement('span');
        quotaSpan.className = 'ab-side-quota';
        quotaSpan.hidden = true;
        badgesWrap.append(quotaSpan);
      }
      const ss = state.sidebarStatus;
      const l = loc();
      const upd = ss?.update;
      const hasUpdate = Boolean(upd?.hasUpdate && upd.latestVersion);
      const updTitleLine =
        hasUpdate && upd?.latestVersion
          ? `${t(l, 'sideUpdateTipPrefix')} v${upd.latestVersion} (${t(l, 'sideUpdateTipAction')})`
          : '';
      if (hasUpdate && upd?.latestVersion) {
        updateSpan.hidden = false;
        updateSpan.title = updTitleLine;
        updateSpan.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3"/><path d="M4 7l4-4 4 4"/></svg><span>${esc(t(l, 'sideUpdateBadge'))}</span>`;
      } else {
        updateSpan.hidden = true;
        updateSpan.title = '';
      }
      if (ss && ss.status === 'ok' && ss.minRemainingPercent !== null) {
        const minPct = Math.max(0, Math.min(100, Math.round(ss.minRemainingPercent)));
        const isCritical = ss.isLow && minPct <= Math.max(5, Math.floor(ss.lowQuotaThreshold / 2));
        quotaSpan.hidden = false;
        quotaSpan.className = `ab-side-quota${ss.isLow ? (isCritical ? ' is-critical' : ' is-low') : ''}`;
        quotaSpan.innerHTML = `<span class="ab-side-dot" aria-hidden="true"></span><span>${minPct}%</span>`;
        const poolLines = ss.groups.map((g) => {
          const rem = g.remainingPercent === null ? '--' : `${Math.round(g.remainingPercent)}%`;
          const eta = fmtEtaMinutes(g.etaMinutes, l);
          return eta ? `${g.label}: ${rem} (${t(l, 'etaPrefix')} ${eta} ${t(l, 'etaSuffix')})` : `${g.label}: ${rem}`;
        });
        const headLine = [updTitleLine, ss.isLow ? t(l, 'lowQuotaAlert') : ''].filter(Boolean).join(' | ');
        btn.title = headLine ? `Usage Bar | ${headLine}\n${poolLines.join('\n')}` : `Usage Bar\n${poolLines.join('\n')}`;
      } else {
        quotaSpan.hidden = true;
        btn.title = updTitleLine ? `Usage Bar | ${updTitleLine}` : 'Usage Bar';
      }
    }
  }

  let convPopEl = document.getElementById(CONV_POP_ID) as HTMLDivElement | null;
  if (!convPopEl) {
    convPopEl = document.createElement('div');
    convPopEl.id = CONV_POP_ID;
    convPopEl.setAttribute('data-antibar-root', 'conv-popover');
    convPopEl.setAttribute('role', 'dialog');
    convPopEl.setAttribute('aria-label', t(loc(), 'convEstTitle'));
    document.body.append(convPopEl);
  }

  let turnPopEl = document.getElementById(TURN_POP_ID) as HTMLDivElement | null;
  if (!turnPopEl) {
    turnPopEl = document.createElement('div');
    turnPopEl.id = TURN_POP_ID;
    turnPopEl.setAttribute('data-antibar-root', 'turn-popover');
    turnPopEl.setAttribute('role', 'dialog');
    turnPopEl.setAttribute('aria-label', t(loc(), 'turnEstTitle'));
    document.body.append(turnPopEl);
  }

  function queryMainElements(selector: string): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>(selector)].filter(
      (el) => !el.closest(SIDE_CONV_TAB_SELECTOR) && !el.closest(INJECTED_SELECTOR),
    );
  }

  function resolveTurnFromStepIndex(stepIndex: number, starts?: number[]): number {
    if (!starts || starts.length === 0 || !Number.isInteger(stepIndex) || stepIndex < 0) return -1;
    for (let i = starts.length - 1; i >= 0; i--) {
      if (stepIndex >= starts[i]) return i;
    }
    return -1;
  }

  function extractStepIndexForResp(resp: HTMLElement): number | null {
    const stepEls = resp.querySelectorAll<HTMLElement>('[data-step-index]');
    for (let i = stepEls.length - 1; i >= 0; i--) {
      const n = Number(stepEls[i].getAttribute('data-step-index'));
      if (Number.isInteger(n) && n >= 0) return n;
    }
    const ownAttr = resp.getAttribute('data-step-index') ?? resp.closest<HTMLElement>('[data-step-index]')?.getAttribute('data-step-index');
    if (ownAttr !== null && ownAttr !== undefined) {
      const own = Number(ownAttr);
      if (Number.isInteger(own) && own >= 0) return own;
    }
    const prevUser = resp.previousElementSibling;
    if (prevUser instanceof HTMLElement && prevUser.matches(USER_MSG_SELECTOR)) {
      const uAttr = prevUser.getAttribute('data-step-index') ?? prevUser.querySelector<HTMLElement>('[data-step-index]')?.getAttribute('data-step-index');
      if (uAttr !== null && uAttr !== undefined) {
        const u = Number(uAttr);
        if (Number.isInteger(u) && u >= 0) return u;
      }
    }
    return null;
  }

  function mapResponsesToTurnIndices(
    totalTurns?: number,
    turnStartStepIndices?: number[],
  ): Array<{ resp: HTMLElement; turnIndex: number }> {
    const userMsgs = queryMainElements(USER_MSG_SELECTOR);
    const responses = queryMainElements(RESPONSE_SELECTOR);
    const starts = turnStartStepIndices && turnStartStepIndices.length > 0 ? turnStartStepIndices : undefined;

    const findUiMatch = (resp: HTMLElement): number => {
      for (let ui = userMsgs.length - 1; ui >= 0; ui--) {
        if (userMsgs[ui].compareDocumentPosition(resp) & Node.DOCUMENT_POSITION_FOLLOWING) {
          return ui;
        }
      }
      return -1;
    };

    const resolved: Array<{ resp: HTMLElement; uiMatch: number; turnIndex: number }> = responses.map((resp) => {
      const uiMatch = findUiMatch(resp);
      const stepIdx = starts ? extractStepIndexForResp(resp) : null;
      const turnIndex = stepIdx !== null ? resolveTurnFromStepIndex(stepIdx, starts) : -1;
      return { resp, uiMatch, turnIndex };
    });

    const knownTurnByUi = new Map<number, number>();
    for (const item of resolved) {
      if (item.turnIndex >= 0 && item.uiMatch >= 0 && !knownTurnByUi.has(item.uiMatch)) {
        knownTurnByUi.set(item.uiMatch, item.turnIndex);
      }
    }

    const offset = totalTurns && totalTurns >= userMsgs.length ? totalTurns - userMsgs.length : 0;
    return resolved.map((item, idx) => {
      if (item.turnIndex >= 0) {
        return { resp: item.resp, turnIndex: item.turnIndex };
      }
      if (userMsgs.length === 0) {
        const base = totalTurns && totalTurns >= responses.length ? totalTurns - responses.length : 0;
        return { resp: item.resp, turnIndex: base + idx };
      }
      if (item.uiMatch >= 0) {
        let anchorUi = -1;
        let anchorTurn = -1;
        for (const [ui, ti] of knownTurnByUi.entries()) {
          if (Math.abs(ui - item.uiMatch) < Math.abs(anchorUi - item.uiMatch) || anchorUi < 0) {
            anchorUi = ui;
            anchorTurn = ti;
          }
        }
        if (anchorUi >= 0) {
          return { resp: item.resp, turnIndex: Math.max(0, anchorTurn + (item.uiMatch - anchorUi)) };
        }
        return { resp: item.resp, turnIndex: offset + item.uiMatch };
      }
      return { resp: item.resp, turnIndex: offset > 0 ? offset - 1 : idx };
    });
  }

  function isTurnRunning(resp: HTMLElement): boolean {
    for (const h6 of resp.querySelectorAll<HTMLElement>('h6')) {
      if (h6.closest('[data-markdown-root],[data-testid="planner-response-text"]')) continue;
      if (isRunningStatusHeading(h6.textContent ?? '')) return true;
    }
    return false;
  }

  function findResponseToolbarRow(resp: HTMLElement): HTMLElement | null {
    let toolbar: HTMLElement | null = null;
    let scope: HTMLElement | null = resp.closest<HTMLElement>('[data-turn-content]');
    if (scope && scope.closest(SIDE_CONV_TAB_SELECTOR)) scope = null;
    if (!scope || !scope.querySelector('[data-testid="cascade-system-message-toolbar"]')) {
      scope = null;
      for (
        let parent = resp.parentElement, depth = 0;
        parent && depth < 6 && parent !== document.body && !parent.closest(SIDE_CONV_TAB_SELECTOR);
        parent = parent.parentElement, depth++
      ) {
        if (parent.querySelectorAll(RESPONSE_SELECTOR).length !== 1) break;
        if (parent.querySelector('[data-testid="cascade-system-message-toolbar"]')) {
          scope = parent;
          break;
        }
      }
    }
    if (scope) {
      const toolbars = [...scope.querySelectorAll<HTMLElement>('[data-testid="cascade-system-message-toolbar"]')].filter(
        (tb) => !tb.closest(SIDE_CONV_TAB_SELECTOR) && !tb.closest(USER_MSG_SELECTOR),
      );
      toolbar = toolbars[toolbars.length - 1] ?? null;
    } else {
      toolbar = resp.querySelector<HTMLElement>('[data-testid="cascade-system-message-toolbar"]');
      if (!toolbar) {
        for (let sib = resp.nextElementSibling; sib instanceof HTMLElement; sib = sib.nextElementSibling) {
          if (sib.matches(USER_MSG_SELECTOR) || sib.matches(RESPONSE_SELECTOR)) break;
          if (sib.matches('[data-testid="cascade-system-message-toolbar"]')) {
            toolbar = sib;
            break;
          }
          const nested = sib.querySelector<HTMLElement>('[data-testid="cascade-system-message-toolbar"]');
          if (nested) {
            toolbar = nested;
            break;
          }
        }
      }
    }
    if (!toolbar) return null;
    const row =
      [...toolbar.children].find(
        (el): el is HTMLElement => el instanceof HTMLElement && Boolean(el.querySelector('button')),
      ) ?? null;
    if (!row) return null;
    const r = row.getBoundingClientRect();
    return r.width > 0 && r.height > 0 ? row : null;
  }

  async function refreshSidebarStatus(): Promise<void> {
    try {
      const s = await rpc<SidebarQuotaSummary>('sidebarStatus');
      if (disposed || !s) return;
      state.sidebarStatus = s;
      withSelfMutation(() => {
        renderSidebarNav();
        renderConvBadge();
        renderTurns();
        renderTurnPopover();
      });
    } catch {
      // Ignore transient RPC error
    }
  }

  let refreshInFlight = false;
  let queuedRefresh: 'normal' | 'force' | undefined;
  let lastRefreshAt = -Infinity;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let runningResponses = new Set<HTMLElement>();
  let supportsConversationBundle = true;

  async function refreshConversationAndTurns(force = false): Promise<void> {
    if (disposed) return;
    const cid = activeConversationId();
    if (cid !== state.convId) {
      state.convId = cid;
      state.convSummary = null;
      state.convOpen = false;
      state.turnPopIdx = null;
      state.turnMap.clear();
      runningResponses.clear();
      lastRefreshAt = -Infinity;
      withSelfMutation(() => {
        renderConvBadge();
        renderTurns();
        renderTurnPopover();
      });
      force = true;
    }

    clearTimeout(refreshTimer);
    if (!cid) {
      queuedRefresh = undefined;
      return;
    }

    const nextRunning = new Set(queryMainElements(RESPONSE_SELECTOR).filter(isTurnRunning));
    force ||= [...runningResponses].some((resp) => !nextRunning.has(resp));
    runningResponses = nextRunning;

    if (refreshInFlight) {
      if (force) queuedRefresh = 'force';
      else if (!queuedRefresh && runningResponses.size === 0) queuedRefresh = 'normal';
      return;
    }

    const delay = lastRefreshAt + STREAM_REFRESH_MS - performance.now();
    if (!force && runningResponses.size > 0 && delay > 0) {
      refreshTimer = setTimeout(() => void refreshConversationAndTurns(), delay);
      return;
    }

    refreshInFlight = true;
    lastRefreshAt = performance.now();
    try {
      let bundle: { conversation: ConversationUsageSummary; turns: TurnUsageSummary[] } | undefined;
      if (supportsConversationBundle) {
        try {
          bundle = await rpc('conversationBundle', { conversationId: cid, includeAllTurns: true });
        } catch (err) {
          if (!(err instanceof Error) || !/^Unknown method\b/i.test(err.message)) throw err;
          supportsConversationBundle = false;
        }
      }
      if (!supportsConversationBundle) {
        if (disposed || activeConversationId() !== cid) return;
        const conversation = await rpc<ConversationUsageSummary>('conversation', { conversationId: cid });
        if (disposed || activeConversationId() !== cid) return;
        const mapped = mapResponsesToTurnIndices(conversation.totalTurns, conversation.turnStartStepIndices);
        const turnIndices = [...new Set(mapped.map((m) => m.turnIndex).filter((n) => n >= 0))];
        const turns = turnIndices.length
          ? await rpc<TurnUsageSummary[]>('turns', { conversationId: cid, turnIndices })
          : [];
        bundle = { conversation, turns };
      }
      if (!bundle || disposed || activeConversationId() !== cid || state.convId !== cid) return;
      state.convSummary = bundle.conversation;
      if (supportsConversationBundle) state.turnMap.clear();
      for (const turn of bundle.turns) state.turnMap.set(turn.turnIndex, turn);
      withSelfMutation(() => {
        renderConvBadge();
        renderTurns();
      });
    } catch {
      // Ignore transient RPC error during navigation
    } finally {
      refreshInFlight = false;
      if (!disposed && queuedRefresh) {
        const forceNext = queuedRefresh === 'force';
        queuedRefresh = undefined;
        void refreshConversationAndTurns(forceNext);
      } else if (!disposed && document.visibilityState === 'visible' && activeConversationId() && runningResponses.size > 0) {
        refreshTimer = setTimeout(() => void refreshConversationAndTurns(), Math.max(0, lastRefreshAt + STREAM_REFRESH_MS - performance.now()));
      }
    }
  }

  function renderConvBadge(): void {
    const existing = document.getElementById(CONV_WRAP_ID);
    const cid = activeConversationId();
    if (!cid) {
      existing?.remove();
      convPopEl?.removeAttribute('data-open');
      return;
    }
    const host = findHeaderHost();
    if (!host) return;

    let wrap = existing;
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = CONV_WRAP_ID;
      wrap.setAttribute('data-antibar-root', 'conv-badge');
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'ab-conv-pill';
      pill.setAttribute('aria-haspopup', 'dialog');
      pill.setAttribute('aria-controls', CONV_POP_ID);
      pill.innerHTML = `<span class="ab-conv-dot" aria-hidden="true"></span><span class="ab-conv-val">…</span><span class="ab-ctx-alert-badge" hidden aria-hidden="true">!</span>`;
      pill.addEventListener('click', (e) => {
        e.stopPropagation();
        state.convOpen = !state.convOpen;
        if (state.convOpen) {
          state.turnPopIdx = null;
          renderTurnPopover();
          void refreshConversationAndTurns(true);
        }
        renderConvBadge();
      });
      wrap.append(pill);
      host.append(wrap);
    } else if (wrap.parentElement !== host) {
      host.append(wrap);
    }

    const pill = wrap.querySelector<HTMLButtonElement>('.ab-conv-pill')!;
    const valSpan = pill.querySelector<HTMLElement>('.ab-conv-val')!;
    let alertBadge = pill.querySelector<HTMLElement>('.ab-ctx-alert-badge');
    if (!alertBadge) {
      alertBadge = document.createElement('span');
      alertBadge.className = 'ab-ctx-alert-badge';
      alertBadge.setAttribute('aria-hidden', 'true');
      alertBadge.textContent = '!';
      alertBadge.hidden = true;
      pill.append(alertBadge);
    }
    const cs = state.convSummary;
    const l = loc();
    pill.setAttribute('aria-expanded', String(state.convOpen));
    const ss = state.sidebarStatus;
    const minPct = ss?.minRemainingPercent ?? null;
    const isLow = Boolean(ss?.isLow);
    const isCritical = Boolean(isLow && minPct !== null && ss && minPct <= Math.max(5, Math.floor(ss.lowQuotaThreshold / 2)));
    pill.classList.toggle('is-low', isLow && !isCritical);
    pill.classList.toggle('is-critical', isCritical);

    if (cs) {
      const mode: InlineDisplayMode = cs.displayMode ?? 'both';
      const est5h = cs.estimate5h ?? cs.estimate;
      const estWeekly = cs.estimateWeekly ?? cs.estimate;
      valSpan.textContent = formatInlineEstimate(mode, est5h, estWeekly, l, cs.totalTokens, cs.apiEquivalentUsd);
      const alertTip =
        cs.contextAlert === 'high_turn_burn' || cs.contextAlert === 'low_cache_hit'
          ? t(l, cs.contextAlert === 'high_turn_burn' ? 'ctxHighBurnTip' : 'ctxLowCacheTip')
          : '';
      alertBadge.hidden = !alertTip;
      alertBadge.title = alertTip;
      pill.title = `${t(l, 'convEstTitle')} | ${t(l, 'win5h')}: ${fmtEstimate(est5h, true, l)} | ${t(l, 'winWeekly')}: ${fmtEstimate(estWeekly, true, l)} | Token: ${fmtCompactTokens(cs.totalTokens, l)}${alertTip ? `\n⚠ ${alertTip}` : ''}`;
    } else {
      valSpan.textContent = '…';
      alertBadge.hidden = true;
      pill.title = t(l, 'convEstTitle');
    }

    if (convPopEl && state.convOpen && cs) {
      convPopEl.setAttribute('aria-label', t(l, 'convEstTitle'));
      const mode: InlineDisplayMode = cs.displayMode ?? 'both';
      const est5h = cs.estimate5h ?? cs.estimate;
      const estWeekly = cs.estimateWeekly ?? cs.estimate;
      const r = pill.getBoundingClientRect();
      convPopEl.setAttribute('data-open', '1');
      convPopEl.style.top = `${r.bottom + 6}px`;
      convPopEl.style.left = `${Math.max(12, Math.min(window.innerWidth - 288, r.left))}px`;
      const isIncomplete = est5h.isIncomplete || estWeekly.isIncomplete;
      const isIndirect = est5h.isIndirect || estWeekly.isIndirect;
      const unbenchList = Array.from(new Set([...(est5h.unbenchmarkedModels ?? []), ...(estWeekly.unbenchmarkedModels ?? [])]));
      const modelsHtml =
        cs.models.length > 0
          ? `<div class="ab-pop-models">${cs.models
              .slice(0, 4)
              .map((m) => {
                const usdPart =
                  m.pricingStatus === 'priced' && m.apiEquivalentUsd !== null
                    ? ` / ${fmtUsd(m.apiEquivalentUsd, 'ok', l).replace(/^≈\s*/, '')}`
                    : '';
                return `<div class="ab-pop-mrow"><span class="ab-pop-mname" title="${esc(m.model)}">${esc(m.model)}</span><span class="ab-pop-mval">${esc(fmtCompactTokens(m.totalTokens, l))}${esc(usdPart)}</span></div>`;
              })
              .join('')}${cs.models.length > 4 ? `<div class="ab-pop-mrow"><span>+${cs.models.length - 4} ${esc(t(l, 'modelsCountUnit'))}</span><span>${esc(t(l, 'pricedPrefix'))}</span></div>` : ''}</div>`
          : '';
      const unbenchNote = unbenchList.length > 0 ? ` / ${unbenchList.join(', ')}` : '';
      const wkBtn = l === 'zh' ? '周' : 'Wk';
      const convAlertHtml =
        cs.contextAlert === 'high_turn_burn' || cs.contextAlert === 'low_cache_hit'
          ? `<div class="ab-pop-alert">${esc(t(l, cs.contextAlert === 'high_turn_burn' ? 'ctxHighBurnTip' : 'ctxLowCacheTip'))}</div>`
          : '';
      const convThink = cs.thinkingTokens ?? 0;
      const convThinkPct = convThink > 0 && cs.outputTokens > 0 ? Math.min(100, Math.round((convThink / cs.outputTokens) * 100)) : null;
      const convThinkRow =
        convThink > 0
          ? `<div class="ab-pop-row"><span class="ab-pop-k">${esc(t(l, 'thinkingLabel'))}</span><span class="ab-pop-v">${esc(fmtCompactTokens(convThink, l))}${convThinkPct !== null ? ` (${convThinkPct}%)` : ''}</span></div>`
          : '';
      convPopEl.innerHTML = `
        <div class="ab-pop-head">
          <span class="ab-pop-title">${esc(t(l, 'convEstTitle'))}${isIncomplete ? `<span class="ab-pop-tag">${esc(t(l, 'partialTag'))}</span>` : ''}</span>
          <div class="ab-pop-seg" role="group" aria-label="${esc(t(l, 'prefInlineMode'))}">
            <button type="button" class="ab-pop-seg-btn" data-ab-mode="5h" aria-pressed="${mode === '5h'}">5h</button>
            <button type="button" class="ab-pop-seg-btn" data-ab-mode="weekly" aria-pressed="${mode === 'weekly'}">${wkBtn}</button>
            <button type="button" class="ab-pop-seg-btn" data-ab-mode="both" aria-pressed="${mode === 'both'}">${esc(t(l, 'bothMode'))}</button>
          </div>
        </div>
        <div class="ab-pop-grid">
          <div class="ab-pop-metric" data-active="${mode === '5h' || mode === 'both' ? '1' : '0'}">
            <span class="ab-pop-mlabel">${esc(t(l, 'win5h'))}</span>
            <span class="ab-pop-mval">${esc(fmtEstimate(est5h, true, l))}</span>
          </div>
          <div class="ab-pop-metric" data-active="${mode === 'weekly' || mode === 'both' ? '1' : '0'}">
            <span class="ab-pop-mlabel">${esc(t(l, 'winWeekly'))}</span>
            <span class="ab-pop-mval">${esc(fmtEstimate(estWeekly, true, l))}</span>
          </div>
        </div>
        <div class="ab-pop-sep">
          <div class="ab-pop-row"><span class="ab-pop-k">Token</span><span class="ab-pop-v">${esc(fmtCompactTokens(cs.totalTokens, l))}</span></div>
          ${convThinkRow}
          <div class="ab-pop-row"><span class="ab-pop-k">${esc(t(l, 'colApi'))}</span><span class="ab-pop-v">${esc(fmtUsd(cs.apiEquivalentUsd, cs.apiEquivalentStatus, l))}</span></div>
          <div class="ab-pop-row"><span class="ab-pop-k">${esc(t(l, 'colReq'))}</span><span class="ab-pop-v">${cs.requestCount}</span></div>
        </div>
        ${modelsHtml}
        ${convAlertHtml}
        <div class="ab-pop-foot">${esc(planLabel(est5h.planKey))} / ${esc(isIndirect ? t(l, 'indirectTag') : 'ModelDial')}${esc(unbenchNote)}</div>
      `;
    } else {
      convPopEl?.removeAttribute('data-open');
    }
  }

  function renderTurnPopover(): void {
    const buttons = document.querySelectorAll<HTMLButtonElement>(`.${TURN_CLASS}[data-ab-turn]`);
    for (const b of buttons) {
      const idx = Number(b.getAttribute('data-ab-turn'));
      b.setAttribute('aria-expanded', String(state.turnPopIdx !== null && idx === state.turnPopIdx));
    }
    if (!turnPopEl || state.turnPopIdx === null) {
      turnPopEl?.removeAttribute('data-open');
      return;
    }
    const tu = state.turnMap.get(state.turnPopIdx);
    const anchor = document.querySelector<HTMLButtonElement>(`.${TURN_CLASS}[data-ab-turn="${state.turnPopIdx}"]`);
    if (!tu || !anchor) {
      state.turnPopIdx = null;
      turnPopEl.removeAttribute('data-open');
      return;
    }
    const l = loc();
    const mode: InlineDisplayMode = tu.displayMode ?? state.convSummary?.displayMode ?? 'both';
    const est5h = tu.estimate5h ?? tu.estimate;
    const estWeekly = tu.estimateWeekly ?? tu.estimate;
    const isIncomplete = est5h.isIncomplete || estWeekly.isIncomplete;
    const isIndirect = est5h.isIndirect || estWeekly.isIndirect;
    const wkBtn = l === 'zh' ? '周' : 'Wk';
    const models = tu.models ?? [];
    const modelsHtml =
      models.length > 0
        ? `<div class="ab-pop-models">${models
            .slice(0, 4)
            .map((m) => {
              const usdPart =
                m.pricingStatus === 'priced' && m.apiEquivalentUsd !== null
                  ? ` / ${fmtUsd(m.apiEquivalentUsd, 'ok', l).replace(/^≈\s*/, '')}`
                  : '';
              return `<div class="ab-pop-mrow"><span class="ab-pop-mname" title="${esc(m.model)}">${esc(m.model)}</span><span class="ab-pop-mval">${esc(fmtCompactTokens(m.totalTokens, l))}${esc(usdPart)}</span></div>`;
            })
            .join('')}</div>`
        : '';
    const cacheRow =
      tu.cacheHitPercent !== null && tu.cacheHitPercent !== undefined
        ? `<div class="ab-pop-row"><span class="ab-pop-k">${esc(t(l, 'cacheHitLabel'))}</span><span class="ab-pop-v">${tu.cacheHitPercent.toFixed(1)}%</span></div>`
        : '';
    const subToks = tu.subagentTokens ?? 0;
    const subRow =
      subToks > 0 && tu.totalTokens > 0
        ? `<div class="ab-pop-row"><span class="ab-pop-k">${esc(t(l, 'subagentShareLabel'))}</span><span class="ab-pop-v">${Math.min(100, (subToks / tu.totalTokens) * 100).toFixed(0)}% (${esc(fmtCompactTokens(subToks, l))} / ${tu.subagentRequests ?? 0})</span></div>`
        : '';

    const turnThink = tu.thinkingTokens ?? 0;
    const turnThinkPct = turnThink > 0 && tu.outputTokens > 0 ? Math.min(100, Math.round((turnThink / tu.outputTokens) * 100)) : null;
    const turnThinkRow =
      turnThink > 0
        ? `<div class="ab-pop-row"><span class="ab-pop-k">${esc(t(l, 'thinkingLabel'))}</span><span class="ab-pop-v">${esc(fmtCompactTokens(turnThink, l))}${turnThinkPct !== null ? ` (${turnThinkPct}%)` : ''}</span></div>`
        : '';

    const turnAlertHtml =
      tu.contextAlert === 'high_turn_burn' || tu.contextAlert === 'low_cache_hit'
        ? `<div class="ab-pop-alert">${esc(t(l, tu.contextAlert === 'high_turn_burn' ? 'ctxHighBurnTip' : 'ctxLowCacheTip'))}</div>`
        : '';

    turnPopEl.setAttribute('aria-label', t(l, 'turnEstTitle'));
    turnPopEl.innerHTML = `
      <div class="ab-pop-head">
        <span class="ab-pop-title">${esc(t(l, 'turnEstTitle'))}${isIncomplete ? `<span class="ab-pop-tag">${esc(t(l, 'partialTag'))}</span>` : ''}</span>
        <div class="ab-pop-seg" role="group" aria-label="${esc(t(l, 'prefInlineMode'))}">
          <button type="button" class="ab-pop-seg-btn" data-ab-mode="5h" aria-pressed="${mode === '5h'}">5h</button>
          <button type="button" class="ab-pop-seg-btn" data-ab-mode="weekly" aria-pressed="${mode === 'weekly'}">${wkBtn}</button>
          <button type="button" class="ab-pop-seg-btn" data-ab-mode="both" aria-pressed="${mode === 'both'}">${esc(t(l, 'bothMode'))}</button>
        </div>
      </div>
      <div class="ab-pop-grid">
        <div class="ab-pop-metric" data-active="${mode === '5h' || mode === 'both' ? '1' : '0'}">
          <span class="ab-pop-mlabel">${esc(t(l, 'win5h'))}</span>
          <span class="ab-pop-mval">${esc(fmtEstimate(est5h, true, l))}</span>
        </div>
        <div class="ab-pop-metric" data-active="${mode === 'weekly' || mode === 'both' ? '1' : '0'}">
          <span class="ab-pop-mlabel">${esc(t(l, 'winWeekly'))}</span>
          <span class="ab-pop-mval">${esc(fmtEstimate(estWeekly, true, l))}</span>
        </div>
      </div>
      <div class="ab-pop-sep">
        <div class="ab-pop-row"><span class="ab-pop-k">Token</span><span class="ab-pop-v">${esc(fmtCompactTokens(tu.totalTokens, l))}</span></div>
        ${turnThinkRow}
        ${cacheRow}
        <div class="ab-pop-row"><span class="ab-pop-k">${esc(t(l, 'colApi'))}</span><span class="ab-pop-v">${esc(fmtUsd(tu.apiEquivalentUsd, tu.apiEquivalentStatus, l))}</span></div>
        <div class="ab-pop-row"><span class="ab-pop-k">${esc(t(l, 'colReq'))}</span><span class="ab-pop-v">${tu.requestCount}</span></div>
        ${subRow}
      </div>
      ${modelsHtml}
      ${turnAlertHtml}
      <div class="ab-pop-foot">${esc(planLabel(est5h.planKey))} / ${esc(isIndirect ? t(l, 'indirectTag') : 'ModelDial')}</div>
    `;
    turnPopEl.setAttribute('data-open', '1');
    const r = anchor.getBoundingClientRect();
    const popH = turnPopEl.offsetHeight || 220;
    const placeBelow = r.bottom + 6 + popH <= window.innerHeight - 12;
    const topPos = placeBelow ? r.bottom + 6 : Math.max(12, r.top - popH - 6);
    turnPopEl.style.top = `${Math.round(topPos)}px`;
    turnPopEl.style.left = `${Math.round(Math.max(12, Math.min(window.innerWidth - 292, r.left)))}px`;
  }

  function renderTurns(): void {
    const mapped = mapResponsesToTurnIndices(state.convSummary?.totalTurns, state.convSummary?.turnStartStepIndices);

    type TurnCandidate = {
      resp: HTMLElement;
      turnIndex: number;
      toolbarRow: HTMLElement | null;
      running: boolean;
    };

    const byTurn = new Map<number, TurnCandidate[]>();
    const ordered: TurnCandidate[] = mapped.map(({ resp, turnIndex }) => {
      const cand: TurnCandidate = {
        resp,
        turnIndex,
        toolbarRow: findResponseToolbarRow(resp),
        running: isTurnRunning(resp),
      };
      const arr = byTurn.get(turnIndex);
      if (arr) arr.push(cand);
      else byTurn.set(turnIndex, [cand]);
      return cand;
    });

    // Pick exactly ONE canonical anchor per turnIndex, preferring Antigravity's native bottom response toolbar
    const canonicalRespByTurn = new Map<number, HTMLElement>();
    for (const [ti, group] of byTurn.entries()) {
      const withToolbar = group.filter((c) => c.toolbarRow);
      if (withToolbar.length > 0) {
        canonicalRespByTurn.set(ti, withToolbar[withToolbar.length - 1].resp);
        continue;
      }
      canonicalRespByTurn.set(ti, group[group.length - 1].resp);
    }

    const activeToolbars = new Set<HTMLElement>();

    for (const { resp, turnIndex, toolbarRow, running } of ordered) {
      // Remove any legacy inline/collapsible nodes inside agent-response
      resp.querySelectorAll<HTMLElement>(`.${TURN_CLASS}`).forEach((el) => {
        if (!el.closest(`.${TURN_FOOTER_CLASS}`)) el.remove();
      });
      const existingFooter = resp.querySelector<HTMLElement>(`.${TURN_FOOTER_CLASS}`);

      if (canonicalRespByTurn.get(turnIndex) !== resp) {
        existingFooter?.remove();
        continue;
      }

      const tu = state.turnMap.get(turnIndex);
      if (!tu || tu.status === 'unavailable' || tu.requestCount === 0) {
        existingFooter?.remove();
        continue;
      }

      const mode: InlineDisplayMode = tu.displayMode ?? state.convSummary?.displayMode ?? 'both';
      const est5h = tu.estimate5h ?? tu.estimate;
      const estWeekly = tu.estimateWeekly ?? tu.estimate;
      if (tu.status !== 'zero' && tu.totalTokens === 0 && est5h.status === 'unavailable' && estWeekly.status === 'unavailable') {
        existingFooter?.remove();
        continue;
      }

      const l = loc();
      let text: string;
      let title: string;
      const estUnavailable = est5h.status === 'unavailable' && estWeekly.status === 'unavailable';
      if (tu.status === 'zero') {
        text = formatInlineEstimate(mode, est5h, estWeekly, l);
        title = l === 'zh' ? '该轮无 Token 消耗' : 'No token usage in this turn';
      } else {
        const partial =
          !estUnavailable &&
          (mode === '5h' ? est5h.isIncomplete : mode === 'weekly' ? estWeekly.isIncomplete : est5h.isIncomplete || estWeekly.isIncomplete)
            ? ` (${t(l, 'partialTag')})`
            : '';
        text = `${formatInlineEstimate(mode, est5h, estWeekly, l, tu.totalTokens, tu.apiEquivalentUsd)}${partial}`;
        title = `${t(l, 'turnEstTitle')} | ${t(l, 'win5h')} ${fmtEstimate(est5h, true, l)} | ${t(l, 'winWeekly')} ${fmtEstimate(estWeekly, true, l)} | ${fmtCompactTokens(tu.totalTokens, l)} | ${fmtUsd(tu.apiEquivalentUsd, tu.apiEquivalentStatus, l)} (${planLabel(est5h.planKey)})`;
      }

      const ensureTurnBtn = (existing: HTMLElement | undefined): HTMLButtonElement => {
        if (existing && existing.tagName === 'BUTTON') {
          return existing as HTMLButtonElement;
        }
        existing?.remove();
        const btn = document.createElement('button');
        btn.type = 'button';
        return btn;
      };

      let label: HTMLButtonElement;
      if (toolbarRow) {
        existingFooter?.remove();
        activeToolbars.add(toolbarRow);
        const existingToolbarLabels = [...toolbarRow.querySelectorAll<HTMLElement>(`.${TURN_CLASS}`)];
        label = ensureTurnBtn(existingToolbarLabels[0]);
        for (let i = 1; i < existingToolbarLabels.length; i++) existingToolbarLabels[i].remove();
        const className = `${TURN_CLASS} ${TURN_CLASS}-toolbar ab-turn-btn`;
        if (label.className !== className) label.className = className;
        if (label.parentElement !== toolbarRow || toolbarRow.lastElementChild !== label) {
          toolbarRow.append(label);
        }
      } else {
        if (running && tu.totalTokens === 0) {
          existingFooter?.remove();
          continue;
        }
        let footer = existingFooter;
        if (!footer) {
          footer = document.createElement('div');
          footer.className = TURN_FOOTER_CLASS;
          footer.setAttribute('data-antibar-root', 'turn-est-footer');
          resp.append(footer);
        } else if (footer.parentElement !== resp || resp.lastElementChild !== footer) {
          resp.append(footer);
        }
        const existingFooterLabels = [...footer.querySelectorAll<HTMLElement>(`.${TURN_CLASS}`)];
        label = ensureTurnBtn(existingFooterLabels[0]);
        for (let i = 1; i < existingFooterLabels.length; i++) existingFooterLabels[i].remove();
        const className = `${TURN_CLASS} ab-turn-btn`;
        if (label.className !== className) label.className = className;
        if (!label.dataset.abBound) {
          label.style.marginLeft = '0';
          label.style.marginRight = '0';
        }
        if (label.parentElement !== footer) {
          footer.append(label);
        }
      }

      if (!label.dataset.abBound) {
        label.dataset.abBound = '1';
        label.setAttribute('data-antibar-root', 'turn-est');
        label.setAttribute('aria-haspopup', 'dialog');
        label.setAttribute('aria-controls', TURN_POP_ID);
        label.addEventListener('click', (e) => {
          e.stopPropagation();
          const idx = Number(label.getAttribute('data-ab-turn'));
          if (!Number.isInteger(idx) || idx < 0) return;
          state.convOpen = false;
          renderConvBadge();
          state.turnPopIdx = state.turnPopIdx === idx ? null : idx;
          renderTurnPopover();
          if (state.turnPopIdx !== null) void refreshConversationAndTurns(true);
        });
      }
      const expanded = String(state.turnPopIdx === turnIndex);
      if (label.dataset.abTurn !== String(turnIndex)) label.dataset.abTurn = String(turnIndex);
      if (label.getAttribute('aria-expanded') !== expanded) label.setAttribute('aria-expanded', expanded);
      const turnAlertTip =
        tu.contextAlert === 'high_turn_burn' || tu.contextAlert === 'low_cache_hit'
          ? t(l, tu.contextAlert === 'high_turn_burn' ? 'ctxHighBurnTip' : 'ctxLowCacheTip')
          : '';
      if (turnAlertTip) {
        title = `${title}\n⚠ ${turnAlertTip}`;
      }
      const wantLiveDot = Boolean(running && !toolbarRow);
      const wantAlertBadge = Boolean(turnAlertTip);
      const sig = `${wantLiveDot ? '1' : '0'}|${wantAlertBadge ? '1' : '0'}|${text}`;
      if (label.dataset.abText !== sig) {
        label.dataset.abText = sig;
        if (wantLiveDot || wantAlertBadge) {
          label.innerHTML = `${wantLiveDot ? '<span class="ab-turn-live-dot" aria-hidden="true"></span>' : ''}<span>${esc(text)}</span>${wantAlertBadge ? '<span class="ab-ctx-alert-badge" aria-hidden="true">!</span>' : ''}`;
        } else {
          label.textContent = text;
        }
      }
      if (label.title !== title) label.title = title;
    }

    // Sweep stale labels on any response toolbars no longer paired with an active turn
    for (const tb of document.querySelectorAll<HTMLElement>('[data-testid="cascade-system-message-toolbar"]')) {
      for (const el of tb.querySelectorAll<HTMLElement>(`.${TURN_CLASS}`)) {
        if (!el.parentElement || !activeToolbars.has(el.parentElement)) {
          el.remove();
        }
      }
    }
    if (state.turnPopIdx !== null) {
      renderTurnPopover();
    }
  }

  const onPopModeClick = (e: Event) => {
    e.stopPropagation();
    const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-ab-mode]');
    const nextMode = target?.getAttribute('data-ab-mode') as InlineDisplayMode | null;
    if (!nextMode || (nextMode !== '5h' && nextMode !== 'weekly' && nextMode !== 'both')) return;
    if (state.convSummary) {
      state.convSummary = { ...state.convSummary, displayMode: nextMode };
    }
    for (const [k, v] of state.turnMap.entries()) {
      state.turnMap.set(k, { ...v, displayMode: nextMode });
    }
    renderConvBadge();
    renderTurns();
    renderTurnPopover();
    void rpc('setPreferences', { inlineDisplayMode: nextMode }).then(() => refreshConversationAndTurns(true));
  };

  const onDocClick = (e: MouseEvent) => {
    const tNode = e.target as Node | null;
    if (
      state.convOpen &&
      convPopEl &&
      !convPopEl.contains(tNode) &&
      !document.getElementById(CONV_WRAP_ID)?.contains(tNode)
    ) {
      state.convOpen = false;
      renderConvBadge();
    }
    if (state.turnPopIdx !== null && turnPopEl && !turnPopEl.contains(tNode)) {
      const clickedTurnBtn = (tNode instanceof Element ? tNode : null)?.closest(`.${TURN_CLASS}[data-ab-turn]`);
      if (!clickedTurnBtn) {
        state.turnPopIdx = null;
        renderTurnPopover();
      }
    }
    const el = tNode instanceof Element ? tNode : null;
    if (state.pageOpen && el) {
      const clickedNav = el.closest('aside, nav, [class*="bg-sidebar"]');
      const clickedOwn = el.closest(`#${SIDEBAR_NAV_ID}, #${PAGE_HOST_ID}`);
      if (clickedNav && !clickedOwn && el.closest('a, button, [role="button"]')) {
        void toggleUsagePage(false);
      }
    }
  };

  const onDocKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (state.convOpen) {
        state.convOpen = false;
        renderConvBadge();
      }
      if (state.turnPopIdx !== null) {
        state.turnPopIdx = null;
        renderTurnPopover();
      }
      if (state.pageOpen) {
        void toggleUsagePage(false);
      }
    }
  };

  const onResize = () => {
    if (state.pageOpen) layoutPageHost();
    if (state.turnPopIdx !== null) renderTurnPopover();
  };

  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      void refreshSidebarStatus();
      void refreshConversationAndTurns();
    }
  };

  convPopEl.addEventListener('click', onPopModeClick);
  turnPopEl.addEventListener('click', onPopModeClick);
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeyDown);
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVisibility);

  let scanTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleScan = () => {
    if (disposed || scanTimer !== undefined) return;
    scanTimer = setTimeout(() => {
      scanTimer = undefined;
      const routeChanged = location.pathname !== state.lastPath;
      if (routeChanged) {
        state.lastPath = location.pathname;
        if (state.pageOpen) void toggleUsagePage(false);
      }
      void refreshConversationAndTurns(routeChanged);
      withSelfMutation(() => {
        for (const root of [pageHostEl, convPopEl, turnPopEl]) {
          if (root && !root.isConnected) document.body.append(root);
        }
        renderSidebarNav();
        renderConvBadge();
        renderTurns();
        if (state.pageOpen) layoutPageHost();
      });
    }, 350);
  };

  const observer = new MutationObserver((records) => {
    if (location.pathname !== state.lastPath) {
      scheduleScan();
      return;
    }
    if (selfMutating) return;
    for (const r of records) {
      if (!(r.target instanceof Element)) continue;
      const detachedRoot = [...r.removedNodes].some((node) => node instanceof Element && !node.isConnected &&
        (node.matches(INJECTED_SELECTOR) || node.querySelector(INJECTED_SELECTOR)));
      if (detachedRoot) {
        scheduleScan();
        break;
      }
      if (r.target.closest(INJECTED_SELECTOR) || r.target.closest(SIDE_CONV_TAB_SELECTOR)) continue;
      const host = r.target.closest(HOST_SELECTOR);
      const response = r.target.closest<HTMLElement>(RESPONSE_SELECTOR);
      const changedRunning = response && runningResponses.has(response) !== isTurnRunning(response);
      const changedHost = [...r.addedNodes, ...r.removedNodes].some((node) => {
        if (!(node instanceof Element) || node.matches(INJECTED_SELECTOR)) return false;
        return node.matches(HOST_SELECTOR) || node.querySelector(HOST_SELECTOR) ||
          (response ? node.matches('[data-step-index]') || node.querySelector('[data-step-index]') : host !== null);
      });
      if (changedRunning || changedHost) {
        scheduleScan();
        break;
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const themeObserver = new MutationObserver(() => {
    if (state.pageOpen) syncIframeTheme();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  const darkMediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
  const onMediaThemeChange = () => {
    if (state.pageOpen) syncIframeTheme();
  };
  darkMediaQuery?.addEventListener?.('change', onMediaThemeChange);
  window.addEventListener('popstate', scheduleScan);
  window.addEventListener('hashchange', scheduleScan);

  const origPushState = history.pushState.bind(history);
  const origReplaceState = history.replaceState.bind(history);
  let patchedHistory = false;
  try {
    history.pushState = function (...args: Parameters<History['pushState']>) {
      const ret = origPushState(...args);
      scheduleScan();
      return ret;
    };
    history.replaceState = function (...args: Parameters<History['replaceState']>) {
      const ret = origReplaceState(...args);
      scheduleScan();
      return ret;
    };
    patchedHistory = true;
  } catch {
    // Ignore read-only History prototype environments
  }

  const sidebarTimer = setInterval(() => {
    if (document.visibilityState === 'visible') void refreshSidebarStatus();
  }, 45_000);

  const conversationTimer = setInterval(() => {
    if (document.visibilityState === 'visible') void refreshConversationAndTurns();
  }, 45_000);

  window.__antibarRefresh = () => {
    void refreshSidebarStatus();
    void refreshConversationAndTurns(true);
    if (state.pageOpen) {
      void toggleUsagePage(true);
    }
  };

  window.__antibarNavigate = (conversationId: string) => {
    const cid = String(conversationId ?? '').trim();
    if (!isNavigableConversationId(cid)) return;
    state.convOpen = false;
    state.turnPopIdx = null;
    renderConvBadge();
    renderTurnPopover();
    void toggleUsagePage(false);
    const encodedCid = encodeURIComponent(cid);
    const links = [...document.querySelectorAll<HTMLAnchorElement>('aside a[href], nav a[href], [class*="bg-sidebar"] a[href]')];
    const match = links.find((a) => {
      const href = a.getAttribute('href') ?? '';
      return (
        href === `/c/${cid}` ||
        href.startsWith(`/c/${cid}?`) ||
        href.startsWith(`/c/${cid}/`) ||
        href.startsWith(`/c/${cid}+`) ||
        href === `/c/${encodedCid}` ||
        href.startsWith(`/c/${encodedCid}?`) ||
        href.startsWith(`/c/${encodedCid}/`) ||
        href.startsWith(`/c/${encodedCid}+`)
      );
    });
    if (match) {
      match.click();
      return;
    }
    try {
      const nextUrl = `/c/${encodeURIComponent(cid)}`;
      if (location.pathname !== nextUrl) {
        location.assign(nextUrl);
      }
    } catch {
      // Ignore navigation error
    }
  };

  window.__antibarCleanup = () => {
    disposed = true;
    observer.disconnect();
    themeObserver.disconnect();
    darkMediaQuery?.removeEventListener?.('change', onMediaThemeChange);
    clearInterval(sidebarTimer);
    clearInterval(conversationTimer);
    clearTimeout(scanTimer);
    clearTimeout(refreshTimer);
    window.removeEventListener('popstate', scheduleScan);
    window.removeEventListener('hashchange', scheduleScan);
    if (patchedHistory) {
      try {
        history.pushState = origPushState;
        history.replaceState = origReplaceState;
      } catch {
        // Ignore restore error
      }
    }
    convPopEl?.removeEventListener('click', onPopModeClick);
    turnPopEl?.removeEventListener('click', onPopModeClick);
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKeyDown);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVisibility);
    document.getElementById(CONV_WRAP_ID)?.remove();
    document.getElementById(CONV_POP_ID)?.remove();
    document.getElementById(TURN_POP_ID)?.remove();
    document.getElementById(SIDEBAR_NAV_ID)?.remove();
    document.getElementById(PAGE_HOST_ID)?.remove();
    document.querySelectorAll(`.${TURN_CLASS}, .${TURN_FOOTER_CLASS}`).forEach((n) => n.remove());
    document.getElementById(STYLE_ID)?.remove();
    delete window.__antibarResolve;
    delete window.__antibarRefresh;
    delete window.__antibarNavigate;
  };

  renderSidebarNav();
  renderConvBadge();
  void refreshSidebarStatus();
  void refreshConversationAndTurns();
}
