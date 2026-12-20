import type { UsageDashboardPayload } from '../shared/types.js';
import { createDashboardController } from './dashboard.js';

function getToken(): string {
  try {
    return new URLSearchParams(window.location.search).get('token') || '';
  } catch {
    return '';
  }
}

let hostTheme: 'dark' | 'light' | null = null;

function applySidecarTheme(): void {
  const root = document.documentElement;
  let resolved: 'dark' | 'light';
  if (hostTheme) {
    resolved = hostTheme;
  } else if (root.classList.contains('dark')) {
    resolved = 'dark';
  } else if (root.classList.contains('light')) {
    resolved = 'light';
  } else {
    resolved = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  root.setAttribute('data-theme', resolved);
}

function syncSidecarTheme(): void {
  applySidecarTheme();
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', applySidecarTheme);
  if (typeof MutationObserver !== 'undefined') {
    const obs = new MutationObserver(applySidecarTheme);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  }
}

async function fetchDashboard(params: Record<string, string | number | boolean | undefined>): Promise<UsageDashboardPayload> {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) search.set(k, String(v));
  }
  const token = getToken();
  const headers: Record<string, string> = {};
  if (token) headers['x-sidecar-token'] = token;

  const res = await fetch(`/api/dashboard?${search.toString()}`, { headers });
  if (!res.ok) {
    throw new Error(`Sidecar HTTP ${res.status}`);
  }
  return (await res.json()) as UsageDashboardPayload;
}

async function postApi(path: string, body: Record<string, unknown>): Promise<void> {
  const token = getToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['x-sidecar-token'] = token;
  const res = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Sidecar HTTP ${res.status}`);
}

const controller = createDashboardController({
  refresh(args) {
    return fetchDashboard({
      preset: args.preset,
      startMs: args.startMs,
      endMs: args.endMs,
      refresh: args.force ? '1' : '0',
    });
  },
  queryRange(args) {
    return fetchDashboard({
      preset: args.preset,
      startMs: args.startMs,
      endMs: args.endMs,
      refresh: '0',
    });
  },
  async setPreferences(args) {
    await postApi('/api/preferences', args);
    return fetchDashboard({ preset: args.preset, startMs: args.startMs, endMs: args.endMs, refresh: '0' });
  },
  async syncModelDial(args) {
    await postApi('/api/modeldial/sync', {});
    return fetchDashboard({ preset: args.preset, startMs: args.startMs, endMs: args.endMs, refresh: '0' });
  },
  async checkUpdate(args) {
    await postApi('/api/update/check', { force: true });
    return fetchDashboard({ preset: args.preset, startMs: args.startMs, endMs: args.endMs, refresh: '0' });
  },
  async applyUpdate(args) {
    await postApi('/api/update/apply', {});
    try {
      return await fetchDashboard({ preset: args.preset, startMs: args.startMs, endMs: args.endMs, refresh: '0' });
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      return fetchDashboard({ preset: args.preset, startMs: args.startMs, endMs: args.endMs, refresh: '0' });
    }
  },
  async resetCalibration(args) {
    await postApi('/api/calibration/reset', {});
    return fetchDashboard({ preset: args.preset, startMs: args.startMs, endMs: args.endMs, refresh: '0' });
  },
  async navigateConversation(conversationId) {
    await postApi('/api/navigate', { conversationId });
  },
});

syncSidecarTheme();
controller.mount();
window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return;
  const data = event.data as { type?: unknown; tab?: unknown; theme?: unknown } | null;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'antibar:set-tab') {
    if (data.tab === 'overview' || data.tab === 'details' || data.tab === 'settings') {
      controller.setTab(data.tab);
    }
  } else if (data.type === 'antibar:set-theme') {
    if (data.theme === 'dark' || data.theme === 'light') {
      hostTheme = data.theme;
      applySidecarTheme();
    }
  }
});
void controller.triggerRefresh(true);
