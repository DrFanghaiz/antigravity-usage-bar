import assert from 'node:assert/strict';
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
  UpdateManager,
  verifyBufferSha256,
} from '../.test-dist/server/updater.js';

test('normalizeVersion strips leading v and whitespace', () => {
  assert.equal(normalizeVersion('v2.1.0'), '2.1.0');
  assert.equal(normalizeVersion(' V2.0.1 '), '2.0.1');
  assert.equal(normalizeVersion(''), '');
});

test('compareVersions compares semantic versions accurately', () => {
  assert.equal(compareVersions('2.1.0', '2.0.0'), 1);
  assert.equal(compareVersions('v2.1.0', '2.1.0'), 0);
  assert.equal(compareVersions('2.0.9', '2.1.0'), -1);
  assert.equal(compareVersions('2.10.0', '2.2.0'), 1);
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
