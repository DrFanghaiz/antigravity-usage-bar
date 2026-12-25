import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  compareVersions,
  normalizeVersion,
  parseChecksumText,
  parseGitHubReleasePayload,
  resolveExtractedPluginRoot,
  UpdateManager,
  verifyBufferSha256,
} from '../.test-dist/server/updater.js';
import { PLUGIN_VERSION, UsageCore } from '../.test-dist/server/usageCore.js';
import { UsageBarService } from '../.test-dist/server/index.js';
import { isHubPage, readDevToolsPortFile, resolveDevToolsPortFileCandidates } from '../.test-dist/sidecar/cdpHost.js';
import {
  extractConversationIdFromLocation,
  isNavigableConversationId,
  isRunningStatusHeading,
  isValidConversationId,
} from '../.test-dist/shared/conversationId.js';

test('normalizeVersion strips leading v and whitespace', () => {
  assert.equal(normalizeVersion('v2.1.0'), '2.1.0');
  assert.equal(normalizeVersion(' V2.0.1 '), '2.0.1');
  assert.equal(normalizeVersion(''), '');
});

test('compareVersions compares semantic and 4-segment versions accurately', () => {
  assert.equal(compareVersions('2.1.0', '2.0.0'), 1);
  assert.equal(compareVersions('v2.1.0', '2.1.0'), 0);
  assert.equal(compareVersions('2.0.9', '2.1.0'), -1);
  assert.equal(compareVersions('2.10.0', '2.2.0'), 1);
  assert.equal(compareVersions('2.42.0', '2.4.1'), 1);
  assert.equal(compareVersions('2.42.0.1', '2.42.0'), 1);
  assert.equal(compareVersions('2.42.0.2', '2.42.0.1'), 1);
  assert.equal(compareVersions('2.42.1', '2.42.0.9'), 1);
});

test('parseGitHubReleasePayload detects update and picks trusted zip asset', () => {
  const parsed = parseGitHubReleasePayload(
    {
      tag_name: 'v2.1.0',
      html_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/tag/v2.1.0',
      assets: [
        {
          name: 'checksums.txt',
          browser_download_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.1.0/checksums.txt',
        },
        {
          name: 'antigravity-usage-bar-v2.1.0.zip',
          browser_download_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.1.0/antigravity-usage-bar-v2.1.0.zip',
        },
      ],
    },
    '2.0.0',
  );
  assert.equal(parsed.latestVersion, '2.1.0');
  assert.equal(parsed.hasUpdate, true);
  assert.equal(parsed.assetName, 'antigravity-usage-bar-v2.1.0.zip');
  assert.equal(parsed.assetUrl, 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.1.0/antigravity-usage-bar-v2.1.0.zip');
  assert.equal(
    parsed.checksumUrl,
    'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.1.0/checksums.txt',
  );
  assert.equal(parsed.expectedSha256, null);
});

test('parseGitHubReleasePayload marks up-to-date and rejects untrusted hosts', () => {
  const upToDate = parseGitHubReleasePayload(
    {
      tag_name: 'v2.1.0',
      html_url: 'https://evil.example.com/fake',
      assets: [
        {
          name: 'antigravity-usage-bar-v2.1.0.zip',
          browser_download_url: 'https://evil.example.com/payload.zip',
        },
      ],
    },
    '2.1.0',
  );
  assert.equal(upToDate.hasUpdate, false);
  assert.equal(upToDate.releaseUrl, 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/tag/v2.1.0');
  assert.equal(upToDate.assetUrl, null);
  assert.equal(upToDate.checksumUrl, null);
  assert.throws(() => parseGitHubReleasePayload({}, '2.1.0'));
});

test('parseChecksumText, verifyBufferSha256, and UpdateManager SHA-256 verification protect updates', async () => {
  const payload = Buffer.from('antibar-v2.2.0-zip-bytes');
  const digest = createHash('sha256').update(payload).digest('hex');
  const checksumText = [
    '# SHA-256 checksums',
    `${'f'.repeat(64)} *other-file.zip`,
    `${digest.toUpperCase()}  ./antigravity-usage-bar-v2.2.0.zip`,
  ].join('\n');

  assert.equal(parseChecksumText(checksumText, 'antigravity-usage-bar-v2.2.0.zip'), digest);
  assert.equal(parseChecksumText(checksumText, 'missing.zip'), null);
  assert.equal(verifyBufferSha256(payload, digest.toUpperCase()), true);
  assert.equal(verifyBufferSha256(payload, '0'.repeat(64)), false);
  assert.equal(verifyBufferSha256(payload, 'not-a-hash'), false);

  const parsedWithBodyHash = parseGitHubReleasePayload(
    {
      tag_name: 'v2.2.0',
      body: `Changes\nSHA-256: \`${digest}\``,
      assets: [
        {
          name: 'checksums.txt',
          browser_download_url: 'https://evil.example.com/checksums.txt',
        },
        {
          name: 'antigravity-usage-bar-v2.2.0.zip',
          browser_download_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.2.0/antigravity-usage-bar-v2.2.0.zip',
        },
      ],
    },
    '2.1.0',
  );
  assert.equal(parsedWithBodyHash.checksumUrl, null);
  assert.equal(parsedWithBodyHash.expectedSha256, digest);

  const dir = mkdtempSync(join(tmpdir(), 'antibar-upd-'));
  try {
    const dataDir = join(dir, 'data');
    const installDir = join(dir, 'install');
    mkdirSync(installDir, { recursive: true });
    writeFileSync(join(installDir, 'marker.txt'), 'v2.1.0-intact', 'utf8');

    const mgr = new UpdateManager(dataDir, '2.1.0');
    const releaseJson = {
      tag_name: 'v2.2.0',
      html_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/tag/v2.2.0',
      assets: [
        {
          name: 'antigravity-usage-bar-v2.2.0.zip',
          browser_download_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.2.0/antigravity-usage-bar-v2.2.0.zip',
        },
        {
          name: 'checksums.txt',
          browser_download_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.2.0/checksums.txt',
        },
      ],
    };

    const mockFetch = async (url) => {
      if (url.endsWith('/releases/latest')) {
        return new Response(JSON.stringify(releaseJson), { status: 200 });
      }
      if (url.endsWith('.zip')) {
        return new Response(Buffer.from('corrupted-zip-content'), { status: 200 });
      }
      if (url.endsWith('checksums.txt')) {
        return new Response(`${digest}  antigravity-usage-bar-v2.2.0.zip\n`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const res = await mgr.applyUpdate(installDir, mockFetch);
    assert.equal(res.status, 'error');
    assert.ok(res.message?.includes('SHA-256'), `expected SHA-256 error message, got: ${res.message}`);
    assert.equal(existsSync(join(installDir, 'marker.txt')), true);
    assert.equal(readFileSync(join(installDir, 'marker.txt'), 'utf8'), 'v2.1.0-intact');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isHubPage accepts both http and https localhost targets and rejects non-hub targets', () => {
  assert.equal(isHubPage({ id: '1', type: 'page', url: 'http://127.0.0.1:64449/c/abc', webSocketDebuggerUrl: 'ws://127.0.0.1:64446/devtools/page/1' }), true);
  assert.equal(isHubPage({ id: '2', type: 'page', url: 'https://127.0.0.1:60042/c/abc', webSocketDebuggerUrl: 'ws://127.0.0.1:64446/devtools/page/2' }), true);
  assert.equal(isHubPage({ id: '3', type: 'page', url: 'http://localhost:8080/', webSocketDebuggerUrl: 'ws://127.0.0.1:64446/devtools/page/3' }), true);
  assert.equal(isHubPage({ id: '4', type: 'page', url: 'data:text/html,<h1>Hi</h1>', webSocketDebuggerUrl: 'ws://127.0.0.1:64446/devtools/page/4' }), false);
  assert.equal(isHubPage({ id: '5', type: 'page', url: 'devtools://devtools/bundled/inspector.html', webSocketDebuggerUrl: 'ws://127.0.0.1:64446/devtools/page/5' }), false);
  assert.equal(isHubPage({ id: '6', type: 'iframe', url: 'http://127.0.0.1:64449/', webSocketDebuggerUrl: 'ws://127.0.0.1:64446/devtools/page/6' }), false);
  assert.equal(isHubPage({ id: '7', type: 'page', url: 'https://example.com/', webSocketDebuggerUrl: 'ws://127.0.0.1:64446/devtools/page/7' }), false);
});

test('UsageCore.getSidebarStatus exposes cached update availability and clears when up to date', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'antibar-sidebar-upd-'));
  try {
    const dataHasUpd = join(dir, 'has-upd');
    const dataUpToDate = join(dir, 'up-to-date');
    const appDir = join(dir, 'app');
    mkdirSync(dataHasUpd, { recursive: true });
    mkdirSync(dataUpToDate, { recursive: true });
    mkdirSync(appDir, { recursive: true });

    const nowIso = new Date().toISOString();
    writeFileSync(
      join(dataHasUpd, 'update-state.json'),
      JSON.stringify({
        status: 'update_available',
        currentVersion: PLUGIN_VERSION,
        latestVersion: '9.9.9',
        hasUpdate: true,
        checkedAtIso: nowIso,
      }),
      'utf8',
    );
    writeFileSync(
      join(dataUpToDate, 'update-state.json'),
      JSON.stringify({
        status: 'up_to_date',
        currentVersion: PLUGIN_VERSION,
        latestVersion: PLUGIN_VERSION,
        hasUpdate: false,
        checkedAtIso: nowIso,
      }),
      'utf8',
    );

    const coreWithUpd = new UsageCore(dataHasUpd, appDir);
    const s1 = await coreWithUpd.getSidebarStatus();
    assert.deepEqual(s1.update, { hasUpdate: true, latestVersion: '9.9.9' });

    const coreUpToDate = new UsageCore(dataUpToDate, appDir);
    const s2 = await coreUpToDate.getSidebarStatus();
    assert.deepEqual(s2.update, { hasUpdate: false, latestVersion: PLUGIN_VERSION });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveExtractedPluginRoot handles flat, nested plugin dir, single wrapper dir, and missing manifest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'antibar-extract-root-'));
  try {
    const flatDir = join(dir, 'flat');
    mkdirSync(flatDir, { recursive: true });
    writeFileSync(join(flatDir, 'plugin.json'), '{"name":"antigravity-usage-bar"}', 'utf8');
    assert.equal(resolveExtractedPluginRoot(flatDir), flatDir);

    const nestedDir = join(dir, 'nested');
    const nestedInner = join(nestedDir, 'antigravity-usage-bar');
    mkdirSync(nestedInner, { recursive: true });
    writeFileSync(join(nestedInner, 'plugin.json'), '{"name":"antigravity-usage-bar"}', 'utf8');
    assert.equal(resolveExtractedPluginRoot(nestedDir), nestedInner);

    const wrappedDir = join(dir, 'wrapped');
    const wrappedInner = join(wrappedDir, 'release-v2.2.2');
    mkdirSync(wrappedInner, { recursive: true });
    mkdirSync(join(wrappedDir, '__MACOSX'), { recursive: true });
    writeFileSync(join(wrappedInner, 'plugin.json'), '{"name":"antigravity-usage-bar"}', 'utf8');
    assert.equal(resolveExtractedPluginRoot(wrappedDir), wrappedInner);

    const emptyDir = join(dir, 'empty');
    mkdirSync(emptyDir, { recursive: true });
    assert.equal(resolveExtractedPluginRoot(emptyDir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('UpdateManager.applyUpdate installs both flat and legacy nested release ZIPs cleanly', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Expand-Archive integration test requires Windows PowerShell');
    return;
  }

  const dir = mkdtempSync(join(tmpdir(), 'antibar-apply-zip-'));
  try {
    const runCase = async (name, nested) => {
      const caseDir = join(dir, name);
      const srcRoot = join(caseDir, 'src');
      const payloadDir = nested ? join(srcRoot, 'antigravity-usage-bar') : srcRoot;
      const zipPath = join(caseDir, 'antigravity-usage-bar-v2.2.2.zip');
      const dataDir = join(caseDir, 'data');
      const installDir = join(caseDir, 'install');

      mkdirSync(join(payloadDir, 'bin'), { recursive: true });
      mkdirSync(installDir, { recursive: true });
      writeFileSync(join(installDir, 'plugin.json'), JSON.stringify({ name: 'antigravity-usage-bar', version: '2.2.1' }), 'utf8');
      writeFileSync(join(payloadDir, 'plugin.json'), JSON.stringify({ name: 'antigravity-usage-bar', version: '2.2.2' }), 'utf8');
      writeFileSync(join(payloadDir, 'bin', 'server.mjs'), '// v2.2.2\n', 'utf8');

      const zipRoot = nested ? srcRoot : payloadDir;
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `$ErrorActionPreference = 'Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${zipRoot.replace(/'/g, "''")}', '${zipPath.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
        ],
        { stdio: 'ignore' },
      );

      const zipBuf = readFileSync(zipPath);
      const digest = createHash('sha256').update(zipBuf).digest('hex');
      const releaseJson = {
        tag_name: 'v2.2.2',
        html_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/tag/v2.2.2',
        assets: [
          {
            name: 'antigravity-usage-bar-v2.2.2.zip',
            browser_download_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.2.2/antigravity-usage-bar-v2.2.2.zip',
          },
          {
            name: 'checksums.txt',
            browser_download_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.2.2/checksums.txt',
          },
        ],
      };

      const mockFetch = async (url) => {
        if (url.endsWith('/releases/latest')) {
          return new Response(JSON.stringify(releaseJson), { status: 200 });
        }
        if (url.endsWith('.zip')) {
          return new Response(zipBuf, { status: 200 });
        }
        if (url.endsWith('checksums.txt')) {
          return new Response(`${digest}  antigravity-usage-bar-v2.2.2.zip\n`, { status: 200 });
        }
        return new Response('not found', { status: 404 });
      };

      const mgr = new UpdateManager(dataDir, '2.2.1');
      let apiHits = 0;
      const countingFetch = async (url) => {
        if (url.endsWith('/releases/latest')) apiHits++;
        return mockFetch(url);
      };
      const res = await mgr.applyUpdate(installDir, countingFetch);
      assert.equal(res.status, 'updated', `case=${name}, message=${res.message}`);
      assert.equal(apiHits, 1, 'applyUpdate must reuse release metadata instead of calling GitHub API twice');
      assert.equal(res.currentVersion, '2.2.2');
      assert.equal(existsSync(join(installDir, 'plugin.json')), true);
      assert.equal(existsSync(join(installDir, 'bin', 'server.mjs')), true);
      assert.equal(existsSync(join(installDir, 'antigravity-usage-bar', 'plugin.json')), false);
      const installedManifest = JSON.parse(readFileSync(join(installDir, 'plugin.json'), 'utf8'));
      assert.equal(installedManifest.version, '2.2.2');
    };

    await runCase('flat', false);
    await runCase('nested', true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('UpdateManager.applyUpdate fails closed when checksums.txt cannot be fetched and UsageBarService persists customModelRates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'antibar-upd-failclosed-'));
  try {
    const dataDir = join(dir, 'data');
    const installDir = join(dir, 'install');
    const appDir = join(dir, 'app');
    mkdirSync(installDir, { recursive: true });
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(installDir, 'marker.txt'), 'intact', 'utf8');

    const releaseJson = {
      tag_name: 'v9.9.9',
      html_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/tag/v9.9.9',
      assets: [
        {
          name: 'antigravity-usage-bar-v9.9.9.zip',
          browser_download_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v9.9.9/antigravity-usage-bar-v9.9.9.zip',
        },
        {
          name: 'checksums.txt',
          browser_download_url: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v9.9.9/checksums.txt',
        },
      ],
    };

    const mgr = new UpdateManager(dataDir, '2.4.1');
    let releaseCalls = 0;
    const mockFetch = async (url) => {
      if (url.endsWith('/releases/latest')) {
        releaseCalls++;
        return new Response(JSON.stringify(releaseJson), { status: 200 });
      }
      if (url.endsWith('.zip')) {
        return new Response(Buffer.from('fake-zip-bytes'), { status: 200 });
      }
      if (url.endsWith('checksums.txt')) {
        return new Response('server error', { status: 500 });
      }
      return new Response('not found', { status: 404 });
    };

    const res = await mgr.applyUpdate(installDir, mockFetch);
    assert.equal(releaseCalls, 1);
    assert.equal(res.status, 'error');
    assert.ok(res.message?.includes('SHA-256'), `expected fail-closed SHA-256 error, got: ${res.message}`);
    assert.equal(readFileSync(join(installDir, 'marker.txt'), 'utf8'), 'intact');

    // UsageBarService.setPreferences forwards customModelRates
    const svc = new UsageBarService(dataDir, appDir);
    const saved = await svc.setPreferences({
      customModelRates: {
        'partner-test-1': { inputPerMillionUsd: 2.5, cacheReadPerMillionUsd: 0.25, outputPerMillionUsd: 12.5 },
      },
    });
    assert.deepEqual(saved.customModelRates?.['partner-test-1'], {
      inputPerMillionUsd: 2.5,
      cacheReadPerMillionUsd: 0.25,
      outputPerMillionUsd: 12.5,
    });

    // HTML redirect fallback preserves 4-segment hotfix versions like v2.42.0.1
    const htmlMgr = new UpdateManager(join(dir, 'html-data'), '2.42.0');
    const htmlSnap = await htmlMgr.checkIfNeeded(true, async (url) => {
      if (url.includes('api.github.com')) {
        return new Response('rate limited', { status: 403 });
      }
      const res = new Response('', { status: 200 });
      Object.defineProperty(res, 'url', {
        value: 'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/tag/v2.42.0.1',
      });
      return res;
    });
    assert.equal(htmlSnap.status, 'update_available');
    assert.equal(htmlSnap.latestVersion, '2.42.0.1');
    assert.equal(htmlSnap.hasUpdate, true);
    assert.equal(htmlSnap.assetName, 'antigravity-usage-bar-v2.42.0.1.zip');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('conversationId helpers handle Remote Control (~), composite /c/<id1>+<id2>, and reject unsafe paths', () => {
  assert.equal(isValidConversationId('b34436f8-5c09-4cf3-9bf7-b1146601d1ea'), true);
  assert.equal(isValidConversationId('rc~devbox~session_1'), true);
  assert.equal(isValidConversationId('..'), false);
  assert.equal(isValidConversationId('a/b'), false);
  assert.equal(isNavigableConversationId('new'), false);
  assert.equal(isNavigableConversationId('rc~a'), true);

  assert.equal(
    extractConversationIdFromLocation('/c/b34436f8-5c09-4cf3-9bf7-b1146601d1ea'),
    'b34436f8-5c09-4cf3-9bf7-b1146601d1ea',
  );
  assert.equal(extractConversationIdFromLocation('/c/rc~devbox~sess01'), 'rc~devbox~sess01');
  assert.equal(extractConversationIdFromLocation('/c/rc%7Edevbox%7Esess02'), 'rc~devbox~sess02');
  assert.equal(
    extractConversationIdFromLocation('/c/b34436f8-5c09-4cf3-9bf7-b1146601d1ea+rc~devbox~sess01'),
    'b34436f8-5c09-4cf3-9bf7-b1146601d1ea',
  );
  assert.equal(extractConversationIdFromLocation('/c/b34436f8-5c09-4cf3-9bf7-b1146601d1ea+'), '');
  assert.equal(extractConversationIdFromLocation('/c/new'), '');
  assert.equal(extractConversationIdFromLocation('/c/..%2Fsecret'), '');
  assert.equal(extractConversationIdFromLocation('/', '#/swarm/swarm-9876'), 'swarm-9876');
  assert.equal(extractConversationIdFromLocation('/', '', '?cid=rc~host~4321'), 'rc~host~4321');
});

test('isRunningStatusHeading distinguishes active English/Chinese headings from completed states', () => {
  for (const active of [
    'Working',
    'Agent working',
    'Generating...',
    'Thinking...',
    'Analyzing',
    'Exploring',
    'Reading page',
    'Editing files',
    'Running command',
    'Compacting',
    '正在执行',
    '正在思考…',
    '正在分析',
    '正在探索',
    '正在读取',
    '正在编辑文件',
    '正在运行命令',
    '正在压缩上下文',
    '执行中',
    '等待中',
  ]) {
    assert.equal(isRunningStatusHeading(active), true, `expected active heading: ${active}`);
  }
  for (const idle of [
    '',
    'Worked for 12s',
    'Completed',
    'Explored',
    'Read',
    'Edited',
    '用时 12秒',
    '已完成',
    '已编辑',
    'Working on a very long normal markdown heading that exceeds eighty characters in total length and should never match',
  ]) {
    assert.equal(isRunningStatusHeading(idle), false, `expected non-running heading: ${idle}`);
  }
});

test('readDevToolsPortFile prioritizes AGY_BROWSER_ACTIVE_PORT_FILE and falls back across platform paths', () => {
  const winCandidates = resolveDevToolsPortFileCandidates({
    platform: 'win32',
    home: 'C:\\Users\\Alice',
    env: {
      ANTIGRAVITY_CDP_PORT_FILE: 'D:\\custom\\port.txt',
      AGY_BROWSER_ACTIVE_PORT_FILE: 'C:\\Users\\Alice\\AppData\\Roaming\\Antigravity\\DevToolsActivePort',
      ANTIGRAVITY_USER_DATA_DIR: 'D:\\agy-data',
      APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
    },
  });
  assert.deepEqual(winCandidates, [
    'D:\\custom\\port.txt',
    'C:\\Users\\Alice\\AppData\\Roaming\\Antigravity\\DevToolsActivePort',
    'D:\\agy-data\\DevToolsActivePort',
  ]);

  const macCandidates = resolveDevToolsPortFileCandidates({
    platform: 'darwin',
    home: '/Users/alice',
    env: {},
  });
  assert.deepEqual(macCandidates, ['/Users/alice/Library/Application Support/Antigravity/DevToolsActivePort']);

  const linuxCandidates = resolveDevToolsPortFileCandidates({
    platform: 'linux',
    home: '/home/alice',
    env: { XDG_CONFIG_HOME: '/home/alice/.xdg' },
  });
  assert.deepEqual(linuxCandidates, ['/home/alice/.xdg/Antigravity/DevToolsActivePort']);

  const dir = mkdtempSync(join(tmpdir(), 'antibar-cdp-port-'));
  try {
    const activePortFile = join(dir, 'active-port');
    const fallbackDataDir = join(dir, 'user-data');
    mkdirSync(fallbackDataDir, { recursive: true });
    writeFileSync(activePortFile, '61234\n/devtools/browser/abc\n', 'utf8');
    writeFileSync(join(fallbackDataDir, 'DevToolsActivePort'), '62222\n/devtools/browser/def\n', 'utf8');

    assert.equal(
      readDevToolsPortFile({
        platform: process.platform,
        env: {
          AGY_BROWSER_ACTIVE_PORT_FILE: activePortFile,
          ANTIGRAVITY_USER_DATA_DIR: fallbackDataDir,
        },
      }),
      61234,
    );

    // Falls back to ANTIGRAVITY_USER_DATA_DIR when explicit env file does not exist
    assert.equal(
      readDevToolsPortFile({
        platform: process.platform,
        env: {
          AGY_BROWSER_ACTIVE_PORT_FILE: join(dir, 'missing-port'),
          ANTIGRAVITY_USER_DATA_DIR: fallbackDataDir,
        },
      }),
      62222,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
