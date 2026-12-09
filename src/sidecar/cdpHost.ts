import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AntigravityPlanKey, InlineDisplayMode, QuotaWindowKind, RangePreset, UiLocale } from '../shared/types.js';
import type { UsageCore } from '../server/usageCore.js';

interface CdpTarget {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

interface CdpSession {
  ws: WebSocket;
  targetId: string;
  close: () => void;
}

function readDevToolsPortFile(): number | null {
  const appData = process.env.APPDATA;
  if (!appData) return null;
  const portFile = join(appData, 'Antigravity', 'DevToolsActivePort');
  if (!existsSync(portFile)) return null;
  try {
    const firstLine = readFileSync(portFile, 'utf8').split(/\r?\n/)[0]?.trim();
    const port = Number(firstLine);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

function isHubPage(target: CdpTarget): boolean {
  if (target.type !== 'page' || !target.webSocketDebuggerUrl || !target.url) return false;
  try {
    const u = new URL(target.url);
    return u.protocol === 'https:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

export function startCdpHost(
  core: UsageCore,
  injectScriptPath: string,
  getWebUiUrl: () => string = () => '',
): {
  stop: () => void;
  isAttached: () => boolean;
  notifyRefresh: () => void;
  navigateConversation: (conversationId: string) => boolean;
} {
  let stopped = false;
  let scriptCache = '';
  let scriptHash = '';
  const sessions = new Map<string, CdpSession>();

  const loadScript = (): { code: string; hash: string } | null => {
    if (!existsSync(injectScriptPath)) return null;
    try {
      const code = readFileSync(injectScriptPath, 'utf8');
      const hash = createHash('sha256').update(code).digest('hex').slice(0, 12);
      scriptCache = code;
      scriptHash = hash;
      return { code: scriptCache, hash: scriptHash };
    } catch {
      return null;
    }
  };

  async function handleRpc(
    sendEval: (expr: string) => void,
    rawPayload: string,
  ): Promise<void> {
    let req: { id?: string; method?: string; params?: Record<string, unknown> };
    try {
      req = JSON.parse(rawPayload) as { id?: string; method?: string; params?: Record<string, unknown> };
    } catch {
      return;
    }
    const id = typeof req.id === 'string' ? req.id : '';
    const method = typeof req.method === 'string' ? req.method : '';
    const params = req.params ?? {};
    if (!id || !method) return;

    try {
      let result: unknown = null;
      if (method === 'dashboard') {
        result = await core.buildDashboard({
          preset: (params.preset as RangePreset) ?? 'today',
          startMs: typeof params.startMs === 'number' ? params.startMs : undefined,
          endMs: typeof params.endMs === 'number' ? params.endMs : undefined,
          refreshQuota: Boolean(params.refreshQuota),
        });
      } else if (method === 'setPreferences') {
        result = core.setPreferences({
          planKey:
            params.planKey === null ||
            params.planKey === 'pro' ||
            params.planKey === 'ultra5x' ||
            params.planKey === 'ultra20x'
              ? (params.planKey as AntigravityPlanKey | null)
              : undefined,
          windowKind:
            params.windowKind === '5h' || params.windowKind === 'weekly'
              ? (params.windowKind as QuotaWindowKind)
              : undefined,
          inlineDisplayMode:
            params.inlineDisplayMode === '5h' ||
            params.inlineDisplayMode === 'weekly' ||
            params.inlineDisplayMode === 'both'
              ? (params.inlineDisplayMode as InlineDisplayMode)
              : undefined,
          lowQuotaThreshold:
            typeof params.lowQuotaThreshold === 'number' &&
            (params.lowQuotaThreshold === 0 ||
              params.lowQuotaThreshold === 10 ||
              params.lowQuotaThreshold === 20 ||
              params.lowQuotaThreshold === 30)
              ? params.lowQuotaThreshold
              : undefined,
          locale:
            params.locale === 'zh' || params.locale === 'en' || params.locale === 'auto'
              ? (params.locale as UiLocale)
              : undefined,
        });
      } else if (method === 'resetCalibration') {
        result = core.resetCalibration();
      } else if (method === 'sidebarStatus') {
        result = await core.getSidebarStatus();
      } else if (method === 'syncModelDial') {
        result = await core.syncModelDial(Boolean(params.force));
      } else if (method === 'conversation') {
        const cid = typeof params.conversationId === 'string' ? params.conversationId : '';
        result = core.getConversationSummary(cid);
      } else if (method === 'turns' || method === 'conversationBundle') {
        const cid = typeof params.conversationId === 'string' ? params.conversationId : '';
        const indices = Array.isArray(params.turnIndices)
          ? params.turnIndices.filter((n): n is number => typeof n === 'number' && Number.isInteger(n))
          : [];
        result = method === 'conversationBundle'
          ? core.getConversationBundle(cid, indices, params.includeAllTurns === true)
          : core.getTurnSummaries(cid, indices);
      } else if (method === 'webUiUrl') {
        result = { url: getWebUiUrl() };
      } else {
        throw new Error(`Unknown method: ${method}`);
      }
      sendEval(`globalThis.__antibarResolve?.(${JSON.stringify(id)}, ${JSON.stringify(result)})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendEval(`globalThis.__antibarResolve?.(${JSON.stringify(id)}, ${JSON.stringify({ __error: msg })})`);
    }
  }

  function attachTarget(target: CdpTarget): void {
    if (sessions.has(target.id) || !target.webSocketDebuggerUrl) return;
    const loaded = loadScript();
    if (!loaded) return;

    let ws: WebSocket;
    try {
      ws = new WebSocket(target.webSocketDebuggerUrl);
    } catch {
      return;
    }

    let seq = 0;
    const send = (method: string, params: Record<string, unknown> = {}) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ id: ++seq, method, params }));
    };

    const sendEval = (expression: string) => {
      send('Runtime.evaluate', { expression });
    };

    const injectNow = () => {
      const cur = loadScript();
      if (!cur) return;
      sendEval(cur.code);
    };

    const session: CdpSession = {
      ws,
      targetId: target.id,
      close: () => {
        try {
          ws.close();
        } catch {
          // Ignore close error
        }
      },
    };
    sessions.set(target.id, session);

    ws.addEventListener('open', () => {
      if (stopped) {
        session.close();
        return;
      }
      send('Runtime.enable');
      send('Page.enable');
      send('Runtime.addBinding', { name: '__antibarRpc' });
      injectNow();
    });

    ws.addEventListener('message', (event) => {
      let msg: { method?: string; params?: { name?: string; payload?: string } };
      try {
        msg = JSON.parse(String(event.data)) as typeof msg;
      } catch {
        return;
      }
      if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__antibarRpc') {
        void handleRpc(sendEval, String(msg.params.payload || ''));
      } else if (msg.method === 'Page.frameNavigated' || msg.method === 'Runtime.executionContextsCleared') {
        setTimeout(() => {
          if (!stopped && ws.readyState === WebSocket.OPEN) {
            send('Runtime.addBinding', { name: '__antibarRpc' });
            injectNow();
          }
        }, 250);
      }
    });

    const cleanup = () => {
      if (sessions.get(target.id) === session) {
        sessions.delete(target.id);
      }
    };
    ws.addEventListener('close', cleanup);
    ws.addEventListener('error', cleanup);
  }

  async function pollTargets(): Promise<void> {
    if (stopped) return;
    const port = readDevToolsPortFile();
    if (!port) return;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      let list: CdpTarget[];
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: controller.signal });
        if (!res.ok) return;
        list = (await res.json()) as CdpTarget[];
      } finally {
        clearTimeout(timer);
      }

      const liveIds = new Set<string>();
      for (const target of list) {
        if (!isHubPage(target)) continue;
        liveIds.add(target.id);
        if (!sessions.has(target.id)) {
          attachTarget(target);
        }
      }
      for (const [id, sess] of sessions.entries()) {
        if (!liveIds.has(id)) {
          sess.close();
          sessions.delete(id);
        }
      }
    } catch {
      // Antigravity debug port unavailable or restarting
    }
  }

  void pollTargets();
  const pollTimer = setInterval(() => {
    void pollTargets();
  }, 5000);
  pollTimer.unref();

  return {
    isAttached: () => sessions.size > 0,
    notifyRefresh: () => {
      for (const sess of sessions.values()) {
        try {
          if (sess.ws.readyState === WebSocket.OPEN) {
            sess.ws.send(
              JSON.stringify({
                id: 999998,
                method: 'Runtime.evaluate',
                params: { expression: 'globalThis.__antibarRefresh?.()' },
              }),
            );
          }
        } catch {
          // Ignore send failure
        }
      }
    },
    navigateConversation: (conversationId: string): boolean => {
      if (!/^[a-zA-Z0-9_-]{4,128}$/.test(conversationId)) return false;
      let sent = false;
      for (const sess of sessions.values()) {
        try {
          if (sess.ws.readyState === WebSocket.OPEN) {
            sess.ws.send(
              JSON.stringify({
                id: 999997,
                method: 'Runtime.evaluate',
                params: { expression: `globalThis.__antibarNavigate?.(${JSON.stringify(conversationId)})` },
              }),
            );
            sent = true;
          }
        } catch {
          // Ignore send failure
        }
      }
      return sent;
    },
    stop: () => {
      stopped = true;
      clearInterval(pollTimer);
      for (const sess of sessions.values()) {
        try {
          if (sess.ws.readyState === WebSocket.OPEN) {
            sess.ws.send(JSON.stringify({ id: 999999, method: 'Runtime.evaluate', params: { expression: 'globalThis.__antibarCleanup?.()' } }));
          }
        } catch {
          // Ignore
        }
        sess.close();
      }
      sessions.clear();
    },
  };
}
