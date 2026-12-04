import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareVersions,
  normalizeVersion,
  parseGitHubReleasePayload,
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
  assert.equal(
    parsed.assetUrl,
    'https://github.com/DrFanghaiz/antigravity-usage-bar/releases/download/v2.1.0/antigravity-usage-bar-v2.1.0.zip',
  );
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
  assert.throws(() => parseGitHubReleasePayload({}, '2.1.0'));
});
