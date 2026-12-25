import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { isNavigableConversationId } from '../shared/conversationId.js';
import type {
  AntigravityPlanKey,
  CdpDiagnostics,
  InlineDisplayMode,
  QuotaWindowKind,
  RangePreset,
  UiLocale,
} from '../shared/types.js';
import type { UsageCore } from '../server/usageCore.js';

export interface CdpTarget {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

interface CdpSession {
  ws: WebSocket;
  targetId: string;
  checkHealth: () => void;
  close: () => void;
}

export interface DevToolsPortEnvOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

export function resolveDevToolsPortFileCandidates(options: DevToolsPortEnvOptions = {}): string[] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const pathMod = platform === 'win32' ? win32 : posix;
  const out: string[] = [];
  const pushUnique = (candidate: string | null | undefined) => {
    const trimmed = candidate?.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };

  pushUnique(env.ANTIGRAVITY_CDP_PORT_FILE);
  pushUnique(env.AGY_BROWSER_ACTIVE_PORT_FILE);

  const customUserData = env.ANTIGRAVITY_USER_DATA_DIR?.trim();
  if (customUserData) {
    pushUnique(pathMod.join(customUserData, 'DevToolsActivePort'));
  }

  if (platform === 'win32') {
    const appData = env.APPDATA?.trim() || (home ? win32.join(home, 'AppData', 'Roaming') : '');
    if (appData) pushUnique(win32.join(appData, 'Antigravity', 'DevToolsActivePort'));
  } else if (platform === 'darwin') {
    if (home) pushUnique(posix.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'));
  } else {
    const xdg = env.XDG_CONFIG_HOME?.trim() || (home ? posix.join(home, '.config') : '');
    if (xdg) pushUnique(posix.join(xdg, 'Antigravity', 'DevToolsActivePort'));
  }

  return out;
}

export function readDevToolsPortFile(options: DevToolsPortEnvOptions = {}): number | null {
  for (const portFile of resolveDevToolsPortFileCandidates(options)) {
    if (!existsSync(portFile)) continue;
    try {
      const firstLine = readFileSync(portFile, 'utf8').split(/\r?\n/)[0]?.trim();
      const port = Number(firstLine);
      if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export function isHubPage(target: CdpTarget): boolean {
  if (target.type !== 'page' || !target.webSocketDebuggerUrl || !target.url) return false;
  try {
    const u = new URL(target.url);
    return (
      (u.protocol === 'https:' || u.protocol === 'http:') &&
      (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
    );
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
  getDiagnostics: () => CdpDiagnostics;
  notifyRefresh: () => void;
  navigateConversation: (conversationId: string) => boolean;
} {
  let stopped = false;
  let scriptCache = '';
  let scriptHash = '';
  let pollSeq = 0;
  let lastDiag: CdpDiagnostics = { status: 'no_port', port: null, targetUrl: null, detail: null };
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
          customModelRates:
            params.customModelRates && typeof params.customModelRates === 'object' && !Array.isArray(params.customModelRates)
              ? (params.customModelRates as Record<string, { inputPerMillionUsd: number; cacheReadPerMillionUsd: number; outputPerMillionUsd: number }>)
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
      checkHealth: () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.send(
            JSON.stringify({
              id: 999990,
              method: 'Runtime.evaluate',
              params: {
                expression: 'Boolean(window.__antibarVersion && document.getElementById("antibar-sidebar-nav"))',
                returnByValue: true,
              },
            }),
          );
        } catch {
          // Ignore send failure
        }
      },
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
      let msg: {
        id?: number;
        method?: string;
        params?: { name?: string; payload?: string };
        result?: { result?: { value?: unknown } };
      };
      try {
        msg = JSON.parse(String(event.data)) as typeof msg;
      } catch {
        return;
      }
      if (msg.id === 999990 && msg.result?.result?.value === false) {
        send('Runtime.addBinding', { name: '__antibarRpc' });
        injectNow();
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
    pollSeq++;
    const port = readDevToolsPortFile();
    if (!port) {
      lastDiag = { status: 'no_port', port: null, targetUrl: null, detail: null };
      return;
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      let list: CdpTarget[];
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: controller.signal });
        if (!res.ok) {
          lastDiag = { status: 'port_unreachable', port, targetUrl: null, detail: `HTTP ${res.status}` };
          return;
        }
        list = (await res.json()) as CdpTarget[];
      } finally {
        clearTimeout(timer);
      }

      const liveIds = new Set<string>();
      let firstTargetUrl: string | null = null;
      for (const target of list) {
        if (!isHubPage(target)) continue;
        if (!firstTargetUrl && target.url) firstTargetUrl = target.url;
        liveIds.add(target.id);
        if (!sessions.has(target.id)) {
          attachTarget(target);
        } else if (pollSeq % 3 === 0) {
          sessions.get(target.id)?.checkHealth();
        }
      }
      for (const [id, sess] of sessions.entries()) {
        if (!liveIds.has(id)) {
          sess.close();
          sessions.delete(id);
        }
      }
      lastDiag =
        liveIds.size > 0
          ? { status: 'connected', port, targetUrl: firstTargetUrl, detail: null }
          : { status: 'no_target', port, targetUrl: null, detail: null };
    } catch (err) {
      lastDiag = {
        status: 'port_unreachable',
        port,
        targetUrl: null,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  void pollTargets();
  const pollTimer = setInterval(() => {
    void pollTargets();
  }, 5000);
  pollTimer.unref();

  return {
    isAttached: () => sessions.size > 0,
    getDiagnostics: () => ({ ...lastDiag }),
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
      if (!isNavigableConversationId(conversationId)) return false;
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
