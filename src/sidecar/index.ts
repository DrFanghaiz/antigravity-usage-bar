import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AntigravityPlanKey, InlineDisplayMode, QuotaWindowKind, RangePreset, UiLocale } from '../shared/types.js';
import { PLUGIN_VERSION, UsageCore } from '../server/usageCore.js';
import { startCdpHost } from './cdpHost.js';

const BACKGROUND_SAMPLE_MS = 5 * 60 * 1000;
const __dirname = dirname(fileURLToPath(import.meta.url));

function resolveDataDir(): string {
  const fromEnv = (process.env.PLUGIN_DATA || process.env.ANTIGRAVITY_USAGE_BAR_DATA_DIR || '').trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'antigravity-usage-bar');
}

function resolveAppDataDir(): string {
  const fromEnv = (process.env.ANTIGRAVITY_APP_DATA_DIR || '').trim();
  if (fromEnv) return fromEnv;
  return join(homedir(), '.gemini', 'antigravity');
}

function findPreloadJs(): string {
  const candidates = [
    process.env.ANTIGRAVITY_APP_DATA_DIR &&
      join(process.env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
  ].filter((p): p is string => Boolean(p));
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        return readFileSync(p, 'utf8');
      } catch {
        // Ignore
      }
    }
  }
  return '';
}

function findBinFile(name: string): string {
  const candidates = [join(__dirname, '..', '..', 'bin', name), join(__dirname, name)];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0];
}

function safeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function readJsonBody(req: import('node:http').IncomingMessage, maxBytes = 8192): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
      if (raw.length > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

async function startSidecar(): Promise<void> {
  const dataDir = resolveDataDir();
  const appDataDir = resolveAppDataDir();
  mkdirSync(dataDir, { recursive: true });

  const core = new UsageCore(dataDir, appDataDir);
  const initialSnap = await core.getQuota(true);
  void core.syncModelDial(false);

  const webPort = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0);
  const uiToken = (process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '').trim();
  const getWebUiUrl = () => {
    if (!Number.isInteger(webPort) || webPort <= 0 || webPort > 65535) return '';
    return uiToken
      ? `http://127.0.0.1:${webPort}/?token=${encodeURIComponent(uiToken)}`
      : `http://127.0.0.1:${webPort}/`;
  };

  const cdpHost = startCdpHost(core, findBinFile('native-inject.js'), getWebUiUrl);
  core.setCdpStatusProvider(() => cdpHost.isAttached());
  core.setCdpDiagnosticsProvider(() => cdpHost.getDiagnostics());
  void core
    .checkUpdate(false)
    .then((u) => {
      if (u.hasUpdate) cdpHost.notifyRefresh();
    })
    .catch(() => {});

  writeFileSync(
    join(dataDir, 'sidecar-check.json'),
    JSON.stringify(
      {
        version: PLUGIN_VERSION,
        checkedAtMs: Date.now(),
        hasLsAddress: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS),
        hasCsrfToken: Boolean(process.env.ANTIGRAVITY_CSRF_TOKEN),
        hasSidecarWebPort: Boolean(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT),
        hasSidecarUiToken: Boolean(process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN),
        quotaStatus: initialSnap.status,
        groupCount: initialSnap.groups.length,
        cdpAttached: cdpHost.isAttached(),
        errorMessage: initialSnap.errorMessage,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  const sampleTimer = setInterval(() => {
    void core.getQuota(true);
    void core.syncModelDial(false);
    void core
      .checkUpdate(false)
      .then((u) => {
        if (u.hasUpdate) cdpHost.notifyRefresh();
      })
      .catch(() => {});
  }, BACKGROUND_SAMPLE_MS);
  sampleTimer.unref();

  const bridgeToken = randomBytes(24).toString('hex');
  const preloadJs = findPreloadJs();
  const htmlPath = findBinFile('sidecar.html');
  const html = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : '<!doctype html><html><body>Usage Bar UI missing</body></html>';

  const handleApiRequest = async (
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
    url: URL,
    prefix: string,
  ): Promise<boolean> => {
    const path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname;
    if (req.method === 'GET' && path === '/dashboard') {
      const preset = (url.searchParams.get('preset') || 'today') as RangePreset;
      const startMs = url.searchParams.get('startMs') ? Number(url.searchParams.get('startMs')) : undefined;
      const endMs = url.searchParams.get('endMs') ? Number(url.searchParams.get('endMs')) : undefined;
      const refresh = url.searchParams.get('refresh') !== '0';
      const payload = await core.buildDashboard({ preset, startMs, endMs, refreshQuota: refresh });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
      return true;
    }
    if (req.method === 'POST' && path === '/preferences') {
      const body = await readJsonBody(req);
      const prefs = core.setPreferences({
        planKey:
          body.planKey === null || body.planKey === 'pro' || body.planKey === 'ultra5x' || body.planKey === 'ultra20x'
            ? (body.planKey as AntigravityPlanKey | null)
            : undefined,
        windowKind:
          body.windowKind === '5h' || body.windowKind === 'weekly'
            ? (body.windowKind as QuotaWindowKind)
            : undefined,
        inlineDisplayMode:
          body.inlineDisplayMode === '5h' || body.inlineDisplayMode === 'weekly' || body.inlineDisplayMode === 'both'
            ? (body.inlineDisplayMode as InlineDisplayMode)
            : undefined,
        lowQuotaThreshold:
          typeof body.lowQuotaThreshold === 'number' &&
          (body.lowQuotaThreshold === 0 ||
            body.lowQuotaThreshold === 10 ||
            body.lowQuotaThreshold === 20 ||
            body.lowQuotaThreshold === 30)
            ? body.lowQuotaThreshold
            : undefined,
        locale:
          body.locale === 'zh' || body.locale === 'en' || body.locale === 'auto'
            ? (body.locale as UiLocale)
            : undefined,
        customModelRates:
          body.customModelRates && typeof body.customModelRates === 'object'
            ? (body.customModelRates as Record<string, { inputPerMillionUsd: number; cacheReadPerMillionUsd: number; outputPerMillionUsd: number }>)
            : undefined,
      });
      cdpHost.notifyRefresh();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(prefs));
      return true;
    }
    if (req.method === 'POST' && path === '/calibration/reset') {
      const prefs = core.resetCalibration();
      cdpHost.notifyRefresh();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(prefs));
      return true;
    }
    if (req.method === 'POST' && path === '/navigate') {
      const body = await readJsonBody(req);
      const cid = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
      const ok = cdpHost.navigateConversation(cid);
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok }));
      return true;
    }
    if (req.method === 'POST' && path === '/modeldial/sync') {
      const md = await core.syncModelDial(true);
      cdpHost.notifyRefresh();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(md));
      return true;
    }
    if (req.method === 'POST' && path === '/update/check') {
      const upd = await core.checkUpdate(true);
      cdpHost.notifyRefresh();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(upd));
      return true;
    }
    if (req.method === 'POST' && path === '/update/apply') {
      const candidateRoot = join(__dirname, '..', '..');
      const installDir = existsSync(join(candidateRoot, 'plugin.json')) ? candidateRoot : undefined;
      const upd = await core.applyUpdate(installDir);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(upd));
      if (upd.status === 'updated') {
        setTimeout(() => {
          clearInterval(sampleTimer);
          cdpHost.stop();
          bridgeServer.close();
          webServer?.close();
          process.exit(0);
        }, 500);
      }
      return true;
    }
    if (req.method === 'GET' && path === '/conversation') {
      const cid = url.searchParams.get('conversationId') || '';
      const conv = core.getConversationSummary(cid);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(conv));
      return true;
    }
    return false;
  };

  // Loopback bridge server for MCP App in same user session
  const bridgeServer = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const provided = String(req.headers['x-bridge-token'] || '');
    if (!safeEqual(provided, bridgeToken)) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    try {
      if (await handleApiRequest(req, res, url, '')) return;
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'not found' }));
  });

  await new Promise<void>((resolve, reject) => {
    bridgeServer.once('error', reject);
    bridgeServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = bridgeServer.address();
  if (addr && typeof addr === 'object') {
    const bridgeHash = createHash('sha256').update(bridgeToken).digest('hex').slice(0, 8);
    writeFileSync(
      join(dataDir, 'bridge.json'),
      JSON.stringify({ port: addr.port, token: bridgeToken, pid: process.pid, id: bridgeHash }) + '\n',
      { encoding: 'utf8', mode: 0o600 },
    );
  }

  let webServer: ReturnType<typeof createServer> | null = null;
  if (Number.isInteger(webPort) && webPort > 0 && webPort <= 65535) {
    webServer = createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://127.0.0.1:${webPort}`);
      if (req.method === 'GET' && url.pathname === '/preload.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(preloadJs);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        const provided = String(req.headers['x-sidecar-token'] || url.searchParams.get('token') || '');
        if (uiToken && !safeEqual(provided, uiToken)) {
          res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        try {
          if (await handleApiRequest(req, res, url, '/api')) return;
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
          return;
        }
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    });

    await new Promise<void>((resolve, reject) => {
      webServer!.once('error', reject);
      webServer!.listen(webPort, '127.0.0.1', () => resolve());
    });
  }

  const shutdown = () => {
    clearInterval(sampleTimer);
    cdpHost.stop();
    bridgeServer.close();
    webServer?.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startSidecar().catch((err) => {
  console.error('[antigravity-usage-bar-sidecar] fatal:', err);
  process.exit(1);
});
