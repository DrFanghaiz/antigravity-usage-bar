import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeGroupDelta, QuotaHistoryStore } from '../.test-dist/server/quotaHistory.js';
import { hashAccountEmail } from '../.test-dist/server/quotaClient.js';

function makeOkSnapshot(email, remainingPercent, fetchedAtMs, resetTimeMs = fetchedAtMs + 3600_000) {
  return {
    status: 'ok',
    fetchedAtMs,
    lastSuccessAtMs: fetchedAtMs,
    source: 'test',
    errorMessage: null,
    guidance: null,
    accountChanged: false,
    account: {
      accountHash: hashAccountEmail(email),
      email,
      name: email,
      planName: 'Pro',
      tierName: 'Google AI Pro',
      availablePromptCredits: 500,
      availableFlowCredits: 100,
    },
    groups: [
      {
        key: 'pool:gemini:test',
        label: 'Gemini 4',
        remainingFraction: remainingPercent / 100,
        remainingPercent,
        resetTimeIso: new Date(resetTimeMs).toISOString(),
        resetTimeMs,
        models: [
          {
            label: 'Gemini 4 Neon (High)',
            modelId: 'gemini-4-neon-high',
            remainingFraction: remainingPercent / 100,
            remainingPercent,
            resetTimeIso: new Date(resetTimeMs).toISOString(),
            resetTimeMs,
          },
        ],
      },
    ],
  };
}

test('QuotaHistoryStore isolates accounts, preserves same-account stale snapshot, and stores numeric samples only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'antibar-hist-'));
  try {
    const store = new QuotaHistoryStore(dir, 1);
    const t0 = Date.UTC(2026, 11, 2, 8, 0, 0);

    // Account A succeeds
    const a1 = store.reconcileFetch(makeOkSnapshot('alice@example.com', 75, t0));
    assert.equal(a1.status, 'ok');
    assert.equal(a1.accountChanged, false);

    // Failure on same account preserves Account A as stale
    const aFail = store.reconcileFetch({
      status: 'unavailable',
      fetchedAtMs: t0 + 60_000,
      lastSuccessAtMs: null,
      source: 'test',
      errorMessage: 'network timeout',
      guidance: 'go to Settings -> Models',
      accountChanged: false,
      account: null,
      groups: [],
    });
    assert.equal(aFail.status, 'stale');
    assert.equal(aFail.lastSuccessAtMs, t0);
    assert.equal(aFail.groups[0].remainingPercent, 75);

    // Switch to Account B clears stale Account A state
    const b1 = store.reconcileFetch(makeOkSnapshot('bob@example.com', 90, t0 + 120_000));
    assert.equal(b1.status, 'ok');
    assert.equal(b1.accountChanged, true);
    assert.equal(b1.account?.email, 'bob@example.com');
    assert.equal(b1.groups[0].remainingPercent, 90);

    // Explicit sign-out (unauthenticated: true) clears active account & stale fallback
    const signedOut = store.reconcileFetch({
      status: 'unavailable',
      fetchedAtMs: t0 + 150_000,
      lastSuccessAtMs: null,
      source: 'test',
      errorMessage: 'not signed in',
      guidance: 'go to Settings -> Models',
      accountChanged: false,
      unauthenticated: true,
      account: null,
      groups: [],
    });
    assert.equal(signedOut.status, 'unavailable');
    assert.equal(signedOut.accountChanged, true);
    const failAfterSignOut = store.reconcileFetch({
      status: 'unavailable',
      fetchedAtMs: t0 + 160_000,
      lastSuccessAtMs: null,
      source: 'test',
      errorMessage: 'timeout',
      guidance: 'go to Settings -> Models',
      accountChanged: false,
      account: null,
      groups: [],
    });
    assert.equal(failAfterSignOut.status, 'unavailable');

    // Verify JSONL contains no raw email/credentials
    const aliceFile = readdirSync(join(dir, 'quota-history', hashAccountEmail('alice@example.com')))[0];
    const content = readFileSync(
      join(dir, 'quota-history', hashAccountEmail('alice@example.com'), aliceFile),
      'utf8',
    );
    assert.equal(content.includes('alice@example.com'), false);
    assert.match(content, /"remainingPercent":75/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('QuotaHistoryStore reuses parsed days and refreshes them on append and external changes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'antibar-hist-cache-'));
  try {
    const store = new QuotaHistoryStore(dir, 1);
    const day = Date.UTC(2026, 11, 2, 8);
    const email = 'cached@example.com';
    const first = makeOkSnapshot(email, 75, day);
    const { accountHash } = first.account;
    store.reconcileFetch(first);
    const parse = t.mock.method(JSON, 'parse');

    const initial = store.loadSamples(accountHash, day - 1000, day + 120_000);
    assert.deepEqual(initial.samples.map((sample) => sample.remainingPercent), [75]);
    store.computeRangeDeltas(accountHash, first.groups, day - 1000, day + 120_000);
    store.computeBurnEstimates(accountHash, first.groups, day + 120_000, 20);
    store.buildTimeline(accountHash, first.groups, day - 1000, day + 120_000);
    assert.equal(parse.mock.callCount(), 1);

    store.reconcileFetch(makeOkSnapshot(email, 64, day + 60_000));
    const refreshed = store.loadSamples(accountHash, day - 1000, day + 120_000);
    assert.deepEqual(refreshed.samples.map((sample) => sample.remainingPercent), [75, 64]);
    assert.equal(parse.mock.callCount(), 3);

    appendFileSync(join(dir, 'quota-history', accountHash, '2026-12-02.jsonl'), 'broken\n');
    assert.equal(store.loadSamples(accountHash, day, day + 120_000).corruptLines, 1);
    assert.equal(parse.mock.callCount(), 6);
    parse.mock.restore();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('computeGroupDelta splits across reset boundaries, flags partial gaps, and ignores idle 100% drift', () => {
  const startMs = Date.UTC(2026, 11, 2, 0, 0, 0);
  const endMs = Date.UTC(2026, 11, 2, 6, 0, 0);
  const reset1 = Date.UTC(2026, 11, 2, 3, 0, 0);
  const reset2 = Date.UTC(2026, 11, 2, 8, 0, 0);

  // Cross-reset consumption: 80% -> 50% (30 pp), then reset to 100% -> 85% (15 pp) => 45 pp across 2 segments
  const delta = computeGroupDelta(
    'pool:gemini:test',
    'Gemini 4',
    [
      { tsMs: startMs + 60_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 80, resetTimeMs: reset1, sessionSeq: 1 },
      { tsMs: startMs + 10 * 60_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 50, resetTimeMs: reset1, sessionSeq: 1 },
      { tsMs: startMs + 4 * 3600_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 100, resetTimeMs: reset2, sessionSeq: 1 },
      { tsMs: endMs - 60_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 85, resetTimeMs: reset2, sessionSeq: 1 },
    ],
    startMs,
    endMs,
  );
  assert.equal(delta.segments.length, 2);
  assert.equal(delta.deltaPp, 45);
  assert.equal(delta.isPartial, true);

  // Idle 100% rolling window drift must stay in 1 segment with 0 pp delta
  const idleDelta = computeGroupDelta(
    'pool:claude:test',
    'Claude 5.5',
    [
      { tsMs: startMs + 60_000, groupKey: 'pool:claude:test', groupLabel: 'Claude 5.5', remainingPercent: 100, resetTimeMs: reset1, sessionSeq: 1 },
      { tsMs: endMs - 60_000, groupKey: 'pool:claude:test', groupLabel: 'Claude 5.5', remainingPercent: 100, resetTimeMs: reset1 + 5 * 60_000, sessionSeq: 1 },
    ],
    startMs,
    endMs,
  );
  assert.equal(idleDelta.segments.length, 1);
  assert.equal(idleDelta.deltaPp, 0);

  // Minor server jitter (+1.2%) + Sidecar restart (sessionSeq change) with unchanged resetTime stays in 1 segment
  const jitterDelta = computeGroupDelta(
    'pool:gemini:test',
    'Gemini 4',
    [
      { tsMs: startMs + 60_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 80, resetTimeMs: reset1, sessionSeq: 1 },
      { tsMs: startMs + 5 * 60_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 81.2, resetTimeMs: reset1, sessionSeq: 2 },
      { tsMs: startMs + 10 * 60_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 60, resetTimeMs: reset1, sessionSeq: 2 },
    ],
    startMs,
    endMs,
  );
  assert.equal(jitterDelta.segments.length, 1);
  assert.equal(jitterDelta.deltaPp, 20);

  // Starting consumption from idle 100% locks resetTime (>1m shift) without dropping the initial 100% -> 79.6% burn
  const burnStartMs = Date.UTC(2026, 11, 3, 15, 0, 0);
  const startFromFullDelta = computeGroupDelta(
    'pool:gemini:test',
    'Gemini 4',
    [
      { tsMs: burnStartMs, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 100, resetTimeMs: burnStartMs + 5 * 3600_000, sessionSeq: 1 },
      { tsMs: burnStartMs + 12 * 60_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 100, resetTimeMs: burnStartMs + 5 * 3600_000 + 12 * 60_000, sessionSeq: 1 },
      { tsMs: burnStartMs + 17 * 60_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 79.6, resetTimeMs: burnStartMs + 5 * 3600_000 + 15 * 60_000, sessionSeq: 1 },
      { tsMs: burnStartMs + 22 * 60_000, groupKey: 'pool:gemini:test', groupLabel: 'Gemini 4', remainingPercent: 47.3, resetTimeMs: burnStartMs + 5 * 3600_000 + 15 * 60_000, sessionSeq: 1 },
    ],
    burnStartMs - 60_000,
    burnStartMs + 30 * 60_000,
  );
  assert.equal(startFromFullDelta.segments.length, 1);
  assert.equal(startFromFullDelta.segments[0].startMs, burnStartMs + 12 * 60_000);
  assert.equal(startFromFullDelta.segments[0].startPercent, 100);
  assert.equal(startFromFullDelta.segments[0].endPercent, 47.3);
  assert.equal(startFromFullDelta.deltaPp, 52.7);
});

test('QuotaHistoryStore.buildTimeline preserves chronological points, flags resets, and bounds density', () => {
  const dir = mkdtempSync(join(tmpdir(), 'antibar-tl-'));
  try {
    const store = new QuotaHistoryStore(dir, 1);
    const base = Date.UTC(2026, 11, 5, 10, 0, 0);
    const email = 'timeline@example.com';
    const hash = hashAccountEmail(email);

    // Record 120 samples spaced 1 minute apart with a mid-stream reset jump (+40%)
    for (let i = 0; i < 120; i++) {
      const rem = i < 60 ? Math.max(20, 80 - i) : Math.max(40, 100 - (i - 60) * 0.5);
      store.reconcileFetch(makeOkSnapshot(email, rem, base + i * 60_000, base + 6 * 3600_000));
    }

    const series = store.buildTimeline(
      hash,
      [
        {
          key: 'pool:gemini:test',
          label: 'Gemini 4',
          remainingFraction: 0.7,
          remainingPercent: 70,
          resetTimeIso: null,
          resetTimeMs: null,
          models: [],
        },
      ],
      base - 1000,
      base + 130 * 60_000,
      20,
    );

    assert.equal(series.length, 1);
    const pts = series[0].points;
    assert.ok(pts.length >= 18 && pts.length <= 24, `expected bounded point count near 20, got ${pts.length}`);
    assert.equal(pts[0].tsMs, base);
    assert.equal(pts[pts.length - 1].tsMs, base + 119 * 60_000);
    assert.ok(pts.some((p) => p.isReset === true), 'reset jump should retain isReset marker');
    for (let i = 1; i < pts.length; i++) {
      assert.ok(pts[i].tsMs > pts[i - 1].tsMs);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('QuotaHistoryStore.computeBurnEstimates computes rate, ETA, and low-quota alert flag', () => {
  const dir = mkdtempSync(join(tmpdir(), 'antibar-burn-'));
  try {
    const store = new QuotaHistoryStore(dir, 1);
    const t0 = Date.UTC(2026, 11, 6, 9, 0, 0);
    const nowMs = t0 + 30 * 60_000;
    const resetMs = nowMs + 5 * 3600_000;
    const email = 'burn@example.com';
    const hash = hashAccountEmail(email);

    // 50% -> 40% over 30m => 20 pp/h burn rate, 40% left => ~120 min ETA (before 5h reset)
    store.reconcileFetch(makeOkSnapshot(email, 50, t0, resetMs));
    store.reconcileFetch(makeOkSnapshot(email, 40, nowMs, resetMs));

    const groups = [
      {
        key: 'pool:gemini:test',
        label: 'Gemini 4',
        remainingFraction: 0.4,
        remainingPercent: 40,
        resetTimeIso: new Date(resetMs).toISOString(),
        resetTimeMs: resetMs,
        models: [],
      },
    ];

    const warnAt45 = store.computeBurnEstimates(hash, groups, nowMs, 45);
    const burn45 = warnAt45['pool:gemini:test'];
    assert.ok(burn45);
    assert.equal(burn45.burnRatePpPerHour, 20);
    assert.equal(burn45.etaMinutes, 120);
    assert.equal(burn45.isLow, true);

    const warnAt20 = store.computeBurnEstimates(hash, groups, nowMs, 20);
    assert.equal(warnAt20['pool:gemini:test'].isLow, false);

    const warnOff = store.computeBurnEstimates(hash, groups, nowMs, 0);
    assert.equal(warnOff['pool:gemini:test'].isLow, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('QuotaHistoryStore.pruneOldSamples deletes files older than retention window and keeps recent files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'antibar-prune-'));
  try {
    const store = new QuotaHistoryStore(dir, 1);
    const acctDir = join(dir, 'quota-history', 'acct-123');
    mkdirSync(acctDir, { recursive: true });
    writeFileSync(join(acctDir, '2026-10-01.jsonl'), '{}\n', 'utf8');
    writeFileSync(join(acctDir, '2026-11-25.jsonl'), '{}\n', 'utf8');
    writeFileSync(join(acctDir, '2026-12-10.jsonl'), '{}\n', 'utf8');

    const nowMs = Date.UTC(2026, 11, 15, 12, 0, 0);
    const pruned = store.pruneOldSamples(30, nowMs);
    assert.equal(pruned, 1);
    assert.equal(existsSync(join(acctDir, '2026-10-01.jsonl')), false);
    assert.equal(existsSync(join(acctDir, '2026-11-25.jsonl')), true);
    assert.equal(existsSync(join(acctDir, '2026-12-10.jsonl')), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
