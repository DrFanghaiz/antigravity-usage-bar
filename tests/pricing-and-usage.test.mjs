import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { CalibrationEngine } from '../.test-dist/server/calibration.js';
import { hashAccountEmail } from '../.test-dist/server/quotaClient.js';
import { QuotaHistoryStore } from '../.test-dist/server/quotaHistory.js';
import { calculateApiEquivalentUsd, normalizeModelKey, resolveCanonicalModelKey } from '../.test-dist/server/pricing.js';
import { LocalUsageReader, aggregateRecords } from '../.test-dist/server/localUsage.js';
import {
  estimateQuotaUsage,
  FALLBACK_MODELDIAL_ENTRIES,
  parseModelDialChunk,
} from '../.test-dist/server/modelDial.js';

function encodeVarint(num) {
  let n = BigInt(num);
  const bytes = [];
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

function fieldVarint(field, val) {
  return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(val)]);
}

function fieldBytes(field, buf) {
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(buf.length), buf]);
}

function buildStepMetadata(ms, stepUsage = null) {
  const sec = Math.floor(ms / 1000);
  const nano = Math.round((ms % 1000) * 1e6);
  const ts = Buffer.concat([fieldVarint(1, sec), fieldVarint(2, nano)]);
  const parts = [fieldBytes(1, ts)];
  if (stepUsage) {
    const u = Buffer.concat([
      fieldVarint(1, stepUsage.modelEnum),
      fieldVarint(2, stepUsage.input),
      fieldVarint(3, stepUsage.output),
      fieldVarint(5, stepUsage.cache),
      fieldBytes(7, Buffer.from(stepUsage.responseId)),
    ]);
    parts.push(fieldBytes(9, u));
  }
  return Buffer.concat(parts);
}

function buildGenMetadata({ stepIdx, modelName, modelSlug = '', input, cache, output, thinking = 0, requestId }) {
  const usageParts = [
    fieldVarint(2, input),
    fieldVarint(3, output),
    fieldVarint(5, cache),
  ];
  if (thinking > 0) usageParts.push(fieldVarint(9, thinking));
  const usage = Buffer.concat(usageParts);
  const reqEntry = Buffer.concat([
    fieldBytes(1, Buffer.from('request_id')),
    fieldBytes(2, Buffer.from(requestId)),
  ]);
  const chatParts = [
    fieldBytes(4, usage),
    fieldBytes(20, reqEntry),
    fieldBytes(21, Buffer.from(modelName)),
  ];
  if (modelSlug) chatParts.push(fieldBytes(19, Buffer.from(modelSlug)));
  const chat = Buffer.concat(chatParts);
  return Buffer.concat([fieldBytes(1, chat), fieldVarint(2, stepIdx)]);
}

test('calculateApiEquivalentUsd prices verified Gemini models and maps Orchestrator aliases', () => {
  const g4h = calculateApiEquivalentUsd('Gemini 4 Hydrogen (High)', 1_000_000, 2_000_000, 100_000);
  assert.ok(g4h);
  // 1M * 1.5 + 2M * 0.075 + 0.1M * 7.5 = 1.5 + 0.15 + 0.75 = 2.40
  assert.equal(Number(g4h.usd.toFixed(4)), 2.4);

  const orchNeon = calculateApiEquivalentUsd('Orchestrator (Neon)', 1_000_000, 0, 100_000);
  assert.ok(orchNeon);
  assert.equal(Number(orchNeon.usd.toFixed(4)), 4.5);

  const claudeOpus55 = calculateApiEquivalentUsd('Claude Opus 5.5 (High)', 1_000_000, 500_000, 100_000);
  assert.ok(claudeOpus55);
  // 1M * 4 + 0.5M * 0.2 + 0.1M * 20 = 4 + 0.1 + 2 = 6.10
  assert.equal(Number(claudeOpus55.usd.toFixed(4)), 6.1);

  const claudeSonnet55 = calculateApiEquivalentUsd('Claude Sonnet 5.5 (Medium)', 1_000_000, 1_000_000, 100_000);
  assert.ok(claudeSonnet55);
  // 1M * 2 + 1M * 0.1 + 0.1M * 10 = 2 + 0.1 + 1 = 3.10
  assert.equal(Number(claudeSonnet55.usd.toFixed(4)), 3.1);

  const unknownPartner = calculateApiEquivalentUsd('Partner Mystery 9 (High)', 100_000, 0, 10_000);
  assert.equal(unknownPartner, null);
});

test('parseModelDialChunk extracts current Antigravity entries and skips archived/conflict rows', () => {
  const mockChunk = `
    var x = [
      {"id":"google-pro-neon-20261119","provider":"google-antigravity","plan":"AI Pro · Antigravity","model_en":"Gemini 4 Neon","record_status":"current","archive":false,"conflict":false,"weekly_tokens":192500000,"weekly_api_equivalent_usd":105.12,"five_hour_tokens":55000000,"five_hour_api_equivalent_usd":30.03,"source_url":"https://modeldial.com"},
      {"id":"google-pro-old","provider":"google-antigravity","plan":"AI Pro","model_en":"Gemini 4 Neon","record_status":"historical","archive":false,"conflict":false,"weekly_tokens":100,"five_hour_tokens":20},
      {"id":"openai-plus","provider":"openai","plan":"Plus","model_en":"GPT-6","record_status":"current","weekly_tokens":100}
    ];
  `;
  const entries = parseModelDialChunk(mockChunk);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].planKey, 'pro');
  assert.equal(entries[0].modelKey, 'gemini-4-neon');
  assert.equal(entries[0].fiveHourTokens, 55_000_000);
});

test('estimateQuotaUsage computes direct dual-scale, indirect Google pool, and marks unbenchmarked incomplete', () => {
  // 1) Direct Gemini 4 Neon on Pro 5h: 5.5M tokens (10% of 55M) & $3.0037 API USD (~10% of $30.0369)
  const direct = estimateQuotaUsage(
    [
      {
        model: 'Gemini 4 Neon (High)',
        requestCount: 1,
        inputTokens: 1_000_000,
        cacheReadTokens: 4_500_000,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 5_500_000,
        cacheHitPercent: 81.8,
        apiEquivalentUsd: 3.0037,
        pricingStatus: 'priced',
        pricingSource: 'test',
      },
    ],
    FALLBACK_MODELDIAL_ENTRIES,
    'pro',
    '5h',
    true,
  );
  assert.equal(direct.status, 'ok');
  assert.equal(direct.isIndirect, false);
  assert.equal(direct.minPercent, 10);
  assert.equal(direct.maxPercent, 10);

  // 2) Indirect Gemini 3.1 Pro on Pro 5h (no direct row on ModelDial, uses standard Google pool API USD ~$30)
  const indirect = estimateQuotaUsage(
    [
      {
        model: 'Gemini 3.1 Pro (High)',
        requestCount: 1,
        inputTokens: 500_000,
        cacheReadTokens: 0,
        outputTokens: 50_000,
        thinkingTokens: 0,
        totalTokens: 550_000,
        cacheHitPercent: 0,
        apiEquivalentUsd: 3.0,
        pricingStatus: 'priced',
        pricingSource: 'test',
      },
    ],
    FALLBACK_MODELDIAL_ENTRIES,
    'pro',
    '5h',
    true,
  );
  assert.equal(indirect.status, 'ok');
  assert.equal(indirect.isIndirect, true);
  assert.ok((indirect.minPercent ?? 0) >= 9.9 && (indirect.maxPercent ?? 0) <= 10.1);

  // 2b) Gemini 4 Carbon on Pro 5h derives 3x heavy-tier rate from Ultra ratio (~$10/5h => $3 ~ 25-30%)
  const heavyCarbon = estimateQuotaUsage(
    [
      {
        model: 'Gemini 4 Carbon (Medium)',
        requestCount: 1,
        inputTokens: 500_000,
        cacheReadTokens: 0,
        outputTokens: 50_000,
        thinkingTokens: 0,
        totalTokens: 550_000,
        cacheHitPercent: 0,
        apiEquivalentUsd: 3.0,
        pricingStatus: 'priced',
        pricingSource: 'test',
      },
    ],
    FALLBACK_MODELDIAL_ENTRIES,
    'pro',
    '5h',
    true,
  );
  assert.equal(heavyCarbon.status, 'ok');
  assert.equal(heavyCarbon.isIndirect, false);
  assert.ok((heavyCarbon.maxPercent ?? 0) >= 29 && (heavyCarbon.maxPercent ?? 0) <= 31);

  // 2c) High-cache-hit Neon session (97.7% cache) uses compute cost (API USD) instead of raw token count
  const highCacheNeon = estimateQuotaUsage(
    [
      {
        model: 'Gemini 4 Neon (High)',
        requestCount: 53,
        inputTokens: 432_000,
        cacheReadTokens: 10_775_000,
        outputTokens: 61_000,
        thinkingTokens: 19_000,
        totalTokens: 11_268_000, // 20.49% of 55M tokens, but only $3.8245 (12.73% of $30.04)
        cacheHitPercent: 96.1,
        apiEquivalentUsd: 3.8245,
        pricingStatus: 'priced',
        pricingSource: 'test',
      },
    ],
    FALLBACK_MODELDIAL_ENTRIES,
    'pro',
    '5h',
    true,
  );
  assert.equal(highCacheNeon.status, 'ok');
  assert.ok((highCacheNeon.minPercent ?? 0) >= 12.5 && (highCacheNeon.maxPercent ?? 0) <= 13.0);
  assert.ok((highCacheNeon.tokenPercent ?? 0) > 20);

  // 3) Mixed with unbenchmarked Claude Opus 5.5 => partial + isIncomplete
  const mixed = estimateQuotaUsage(
    [
      {
        model: 'Gemini 4 Hydrogen (High)',
        requestCount: 1,
        inputTokens: 1_100_000,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 1_100_000,
        cacheHitPercent: 0,
        apiEquivalentUsd: 1.65,
        pricingStatus: 'priced',
        pricingSource: 'test',
      },
      {
        model: 'Claude Opus 5.5 (High)',
        requestCount: 1,
        inputTokens: 100_000,
        cacheReadTokens: 0,
        outputTokens: 10_000,
        thinkingTokens: 0,
        totalTokens: 110_000,
        cacheHitPercent: 0,
        apiEquivalentUsd: null,
        pricingStatus: 'unpriced',
        pricingSource: null,
      },
    ],
    FALLBACK_MODELDIAL_ENTRIES,
    'pro',
    '5h',
    true,
  );
  assert.equal(mixed.status, 'partial');
  assert.equal(mixed.isIncomplete, true);
  assert.deepEqual(mixed.unbenchmarkedModels, ['Claude Opus 5.5 (High)']);

  // 4) Mixed: model with ONLY direct token benchmark (Hydrogen) + dual benchmark (Neon) must sum per-model bounds accurately
  const tokenOnlyPlusDual = estimateQuotaUsage(
    [
      {
        model: 'Gemini 4 Neon (High)',
        requestCount: 1,
        inputTokens: 1_000_000,
        cacheReadTokens: 4_500_000,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 5_500_000, // 10% of 55M
        cacheHitPercent: 81.8,
        apiEquivalentUsd: 3.0037, // 10% of $30.0369
        pricingStatus: 'priced',
        pricingSource: 'test',
      },
      {
        model: 'Gemini 4 Hydrogen (High)',
        requestCount: 1,
        inputTokens: 11_000_000,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 11_000_000, // 10% of 110M
        cacheHitPercent: 0,
        apiEquivalentUsd: null, // simulate missing API pricing so only token dim exists
        pricingStatus: 'unpriced',
        pricingSource: null,
      },
    ],
    FALLBACK_MODELDIAL_ENTRIES,
    'pro',
    '5h',
    true,
  );
  assert.equal(tokenOnlyPlusDual.minPercent, 20);
  assert.equal(tokenOnlyPlusDual.maxPercent, 20);
});

test('quota estimates apply the correct 5h and weekly factors to each pool', () => {
  const catalog = [
    { planKey: 'pro', modelKey: 'gemini-4-neon', fiveHourTokens: 1000, weeklyTokens: 2000 },
    { planKey: 'pro', modelKey: 'claude-5-sonnet', fiveHourTokens: 1000, weeklyTokens: 2000 },
  ];
  const models = [
    { model: 'Gemini 4 Neon (High)', totalTokens: 100, apiEquivalentUsd: null },
    { model: 'Claude 5 Sonnet', totalTokens: 200, apiEquivalentUsd: null },
  ];
  const byPool = {
    'pool:gemini:uncalibrated': { factor5h: 1, factorWeekly: 1 },
    'pool:gemini:test': { factor5h: 1.5, factorWeekly: 1.4 },
    'pool:third-party': { factor5h: 0.75, factorWeekly: 0.6 },
  };
  assert.equal(estimateQuotaUsage(models, catalog, 'pro', 'weekly', true, 1.2).minPercent, 18);
  assert.equal(estimateQuotaUsage(models, catalog, 'pro', '5h', true, 1.2, byPool).minPercent, 30);
  assert.equal(estimateQuotaUsage(models, catalog, 'pro', 'weekly', true, 1.2, byPool).minPercent, 13);
  byPool['pool:third-party'].factorWeekly = 1;
  assert.equal(estimateQuotaUsage(models, catalog, 'pro', 'weekly', true, 1.2, byPool).minPercent, 19);
});

test('LocalUsageReader summarizes range, conversation, and per-turn estimates with child subagent DBs', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'antibar-usage-'));
  try {
    const missingReader = new LocalUsageReader(join(root, 'missing'));
    const missingRes = missingReader.summarizeRange('today', 0, Date.now());
    assert.equal(missingRes.status, 'unavailable');

    const appDir = join(root, 'antigravity');
    const convDir = join(appDir, 'conversations');
    mkdirSync(convDir, { recursive: true });

    const t1 = Date.UTC(2026, 11, 2, 2, 0, 0);
    const t2 = Date.UTC(2026, 11, 2, 4, 0, 0);
    const db = new DatabaseSync(join(convDir, 'conv-1.db'));
    db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('conv-1', 'conv-1');

    const insStep = db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)');
    const insGen = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');

    // Turn 0 starts at step 0 (step_type 14)
    insStep.run(0, 14, buildStepMetadata(t1));
    insStep.run(1, 15, buildStepMetadata(t1 + 1000));
    // Turn 1 starts at step 5 (step_type 14), plus a compaction step (step_type 23) logged only in steps.metadata.f9
    insStep.run(5, 14, buildStepMetadata(t2));
    insStep.run(6, 15, buildStepMetadata(t2 + 1000));
    insStep.run(
      7,
      23,
      buildStepMetadata(t2 + 1500, {
        modelEnum: 1525, // Gemini 4 Hydrogen (High)
        input: 5_000,
        cache: 495_000,
        output: 5_000,
        responseId: 'compact-resp-1',
      }),
    );

    insGen.run(1, buildGenMetadata({ stepIdx: 1, modelName: 'Gemini 4 Hydrogen (High)', input: 1_000_000, cache: 0, output: 100_000, requestId: 'req-1' }));
    // Duplicate requestId should deduplicate
    insGen.run(2, buildGenMetadata({ stepIdx: 1, modelName: 'Gemini 4 Hydrogen (High)', input: 1_000_000, cache: 0, output: 100_000, requestId: 'req-1' }));
    // Turn 1 generation
    insGen.run(3, buildGenMetadata({ stepIdx: 6, modelName: 'Gemini 4 Neon (High)', input: 500_000, cache: 0, output: 50_000, requestId: 'req-2' }));
    db.close();

    // Child subagent DB linked by cascade_id = 'conv-1' during Turn 1
    const subPath = join(convDir, 'sub-1.db');
    const subDb = new DatabaseSync(subPath);
    subDb.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    subDb.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    subDb.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    subDb.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('sub-1', 'conv-1');
    subDb.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(0, 15, buildStepMetadata(t2 + 2000));
    subDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      1,
      buildGenMetadata({ stepIdx: 0, modelName: 'Gemini 4 Neon (High)', input: 500_000, cache: 0, output: 50_000, requestId: 'req-sub-1' }),
    );
    subDb.close();
    const oldMtime = new Date(t1 - 86_400_000);
    utimesSync(subPath, oldMtime, oldMtime);

    const sumDb = new DatabaseSync(join(appDir, 'conversation_summaries.db'));
    sumDb.exec('CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT);');
    sumDb
      .prepare('INSERT INTO conversation_summaries (conversation_id, title, preview) VALUES (?, ?, ?)')
      .run('conv-1', '', '  Refactor\nAuth  Flow  ');
    sumDb.close();

    const reader = new LocalUsageReader(appDir);
    const rangeRes = reader.summarizeRange('custom', t1 - 1000, t2 + 10_000, FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h');
    assert.equal(rangeRes.status, 'ok');
    assert.equal(rangeRes.totalRequests, 4); // 2 primary gen + 1 compaction step + 1 subagent gen
    assert.equal(rangeRes.totalTokens, 2_705_000);
    assert.equal(rangeRes.estimate.status, 'ok');
    assert.ok((rangeRes.estimate.minPercent ?? 0) > 0);
    assert.equal(rangeRes.estimate5h.windowKind, '5h');
    assert.equal(rangeRes.estimateWeekly.windowKind, 'weekly');
    assert.equal(rangeRes.topConversations.length, 1);
    assert.equal(rangeRes.topConversations[0].conversationId, 'conv-1');
    assert.equal(rangeRes.topConversations[0].title, 'Refactor Auth Flow');
    assert.equal(rangeRes.topConversations[0].requestCount, 4);
    assert.equal(rangeRes.sparkline.length, 16);
    assert.equal(rangeRes.sparkline.reduce((s, p) => s + p.totalTokens, 0), 2_705_000);
    assert.ok(rangeRes.heatmapBuckets.length >= 218);
    assert.ok(rangeRes.heatmapBuckets.some((b) => b.totalTokens >= 2_705_000));
    const read = t.mock.method(reader, 'readConversationDb');
    const narrow = reader.summarizeRange('10m', t2 + 5000, t2 + 10_000);
    assert.strictEqual(narrow.heatmapBuckets, rangeRes.heatmapBuckets);
    assert.equal(narrow.totalRequests, 0);
    assert.ok(read.mock.calls.every(({ arguments: [, file] }) => file.conversationId !== 'sub-1'));
    read.mock.restore();

    const poolCalibration = { 'pool:gemini:test': { factor5h: 1, factorWeekly: 1.5 } };
    const calibrated = reader.summarizeRange(
      'custom', t1 - 1000, t2 + 10_000, FALLBACK_MODELDIAL_ENTRIES, 'pro', 'weekly', 1, false, 1, poolCalibration,
    );
    assert.ok(calibrated.estimateWeekly.minPercent > rangeRes.estimateWeekly.minPercent);
    assert.deepEqual(calibrated.topConversations[0].estimateWeekly, calibrated.estimateWeekly);

    // Multi-day custom range populates per-day dual-window estimates
    const multiDayRes = reader.summarizeRange('custom', t1 - 24 * 3600_000, t2 + 10_000, FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h');
    assert.ok(multiDayRes.dailyBuckets.length >= 2);
    const activeDay = multiDayRes.dailyBuckets.find((b) => b.totalTokens > 0);
    assert.ok(activeDay?.estimate5h && (activeDay.estimate5h.minPercent ?? 0) > 0);
    assert.ok(activeDay?.estimateWeekly && (activeDay.estimateWeekly.minPercent ?? 0) > 0);

    const convRes = reader.summarizeConversation('conv-1', FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both');
    assert.equal(convRes.status, 'ok');
    assert.equal(convRes.totalTurns, 2);
    assert.deepEqual(convRes.turnStartStepIndices, [0, 5]);
    assert.equal(convRes.requestCount, 4);
    assert.equal(convRes.totalTokens, 2_705_000);
    assert.equal(convRes.displayMode, 'both');
    assert.equal(convRes.estimate5h.windowKind, '5h');
    assert.equal(convRes.estimateWeekly.windowKind, 'weekly');
    assert.ok((convRes.estimate5h.minPercent ?? 0) > (convRes.estimateWeekly.minPercent ?? 0));

    const turnsRes = reader.summarizeTurns('conv-1', [0, 1], FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both');
    assert.equal(turnsRes.length, 2);
    assert.equal(turnsRes[0].requestCount, 1);
    assert.equal(turnsRes[0].totalTokens, 1_100_000);
    assert.equal(turnsRes[0].displayMode, 'both');
    assert.equal(turnsRes[0].estimate5h.windowKind, '5h');
    assert.equal(turnsRes[0].estimateWeekly.windowKind, 'weekly');
    assert.ok((turnsRes[0].estimate5h.minPercent ?? 0) > (turnsRes[0].estimateWeekly.minPercent ?? 0));
    assert.equal(turnsRes[1].requestCount, 3); // primary + compaction step + child subagent!
    assert.equal(turnsRes[1].totalTokens, 1_605_000);
    assert.equal(turnsRes[0].cacheHitPercent, 0);
    assert.equal(turnsRes[0].subagentTokens, 0);
    assert.equal(turnsRes[0].subagentRequests, 0);
    assert.equal(turnsRes[0].models?.length, 1);
    assert.equal(turnsRes[1].subagentTokens, 550_000);
    assert.equal(turnsRes[1].subagentRequests, 1);
    assert.ok((turnsRes[1].cacheHitPercent ?? 0) > 30);
    assert.equal(turnsRes[1].models?.length, 2);

    const scan = t.mock.method(reader, 'listConversationFiles');
    const prepare = t.mock.method(DatabaseSync.prototype, 'prepare');
    const bundle = reader.summarizeConversationBundle(
      'conv-1', undefined, FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both', 1, 1, true,
    );
    assert.deepEqual(bundle, { conversation: convRes, turns: turnsRes });
    assert.equal(scan.mock.callCount(), 1);
    assert.equal(prepare.mock.callCount(), 0);
    assert.deepEqual(reader.summarizeConversationBundle('conv-1', [1]).turns.map((turn) => turn.turnIndex), [1]);
    prepare.mock.restore();

    const movedChild = new DatabaseSync(subPath);
    movedChild.exec("UPDATE trajectory_meta SET cascade_id = 'conv-2'; DELETE FROM gen_metadata;");
    movedChild.close();
    const updated = reader.summarizeConversationBundle('conv-1', [1]);
    assert.equal(updated.conversation.requestCount, 3);
    assert.equal(updated.turns[0].subagentRequests, 0);
    const updatedRange = reader.summarizeRange('today', t1 - 1000, t2 + 10_000);
    assert.notStrictEqual(updatedRange.heatmapBuckets, rangeRes.heatmapBuckets);
    assert.equal(updatedRange.heatmapBuckets.reduce((sum, bucket) => sum + bucket.totalTokens, 0), 2_155_000);

    // Empty window with readable DB => zero
    const zeroRes = reader.summarizeRange('custom', t2 + 20_000, t2 + 30_000, FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h');
    assert.equal(zeroRes.status, 'zero');
    assert.equal(zeroRes.estimate.status, 'zero');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LocalUsageReader decodes appended WAL rows and rebuilds when an earlier row changes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'antibar-wal-'));
  const convDir = join(root, 'conversations');
  mkdirSync(convDir);
  const db = new DatabaseSync(join(convDir, 'active.db'));
  try {
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);`);
    const insStep = db.prepare('INSERT INTO steps VALUES (?, ?, ?)');
    const insGen = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
    const now = Date.now();
    const generation = (stepIdx, input, requestId) => buildGenMetadata({
      stepIdx, modelName: 'Gemini 4 Neon (High)', input, cache: 0, output: 0, requestId,
    });
    insStep.run(0, 14, buildStepMetadata(now - 1000, {
      modelEnum: 1532, input: 100, output: 0, cache: 0, responseId: 'promoted',
    }));
    insStep.run(1, 15, buildStepMetadata(now - 900));
    insGen.run(0, generation(1, 1000, 'first'));

    const reader = new LocalUsageReader(root);
    assert.equal(reader.summarizeConversation('active').totalTokens, 1100);
    insStep.run(2, 14, buildStepMetadata(now - 800));
    insGen.run(1, generation(2, 500, 'promoted'));

    const prepare = t.mock.method(DatabaseSync.prototype, 'prepare');
    const bundle = reader.summarizeConversationBundle('active', [0, 1]);
    assert.equal(bundle.conversation.totalTokens, 1500);
    assert.deepEqual(bundle.turns.map((turn) => turn.totalTokens), [1000, 500]);
    const queries = prepare.mock.calls.map(({ arguments: [sql] }) => sql);
    assert.ok(queries.includes('SELECT idx, step_type, metadata FROM steps WHERE idx > ? ORDER BY idx'));
    assert.ok(queries.includes('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx'));
    assert.ok(!queries.includes('SELECT idx, data FROM gen_metadata ORDER BY idx'));
    prepare.mock.restore();

    db.prepare('UPDATE gen_metadata SET data = ? WHERE idx = 0').run(generation(1, 2000, 'first'));
    insGen.run(2, generation(2, 250, 'last'));
    assert.equal(reader.summarizeConversation('active').totalTokens, 2750);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('CalibrationEngine calibrates multi-pool 5h and weekly segments and honors resetAtMs', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'antibar-cal-'));
  try {
    const appDir = join(root, 'antigravity');
    const convDir = join(appDir, 'conversations');
    const histDir = join(root, 'history');
    mkdirSync(convDir, { recursive: true });
    mkdirSync(histDir, { recursive: true });

    const tSeg1Start = Date.UTC(2026, 11, 5, 10, 0, 0);
    const tSeg1End = tSeg1Start + 20 * 60_000;
    const tSeg2Start = Date.UTC(2026, 11, 5, 17, 0, 0);
    const tSeg2End = tSeg2Start + 20 * 60_000;
    const nowMs = tSeg2End + 15 * 60_000;

    // Populate two Gemini 5h sessions (each ~12.7% predicted vs 20pp observed) + Claude weekly activity (~15% predicted vs 18pp observed)
    const db = new DatabaseSync(join(convDir, 'conv-cal.db'));
    db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('conv-cal', 'conv-cal');
    const insStep = db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)');
    const insGen = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');

    insStep.run(0, 14, buildStepMetadata(tSeg1Start + 60_000));
    insStep.run(1, 15, buildStepMetadata(tSeg1Start + 5 * 60_000));
    insGen.run(1, buildGenMetadata({ stepIdx: 1, modelName: 'Gemini 4 Hydrogen (High)', input: 1_500_000, cache: 6_500_000, output: 0, requestId: 'cal-g1' }));

    insStep.run(2, 14, buildStepMetadata(tSeg2Start + 60_000));
    insStep.run(3, 15, buildStepMetadata(tSeg2Start + 5 * 60_000));
    insGen.run(2, buildGenMetadata({ stepIdx: 3, modelName: 'Gemini 4 Hydrogen (High)', input: 1_500_000, cache: 6_500_000, output: 0, requestId: 'cal-g2' }));
    insStep.run(4, 15, buildStepMetadata(tSeg2Start + 10 * 60_000));
    insGen.run(3, buildGenMetadata({ stepIdx: 4, modelName: 'Claude 5 Sonnet', input: 15_000_000, cache: 0, output: 0, requestId: 'cal-c1' }));
    db.close();

    const history = new QuotaHistoryStore(histDir, 1);
    const email = 'cal@example.com';
    const hash = hashAccountEmail(email);
    const snap = (tsMs, gemRem, gemReset, claudeRem, claudeReset) => ({
      status: 'ok',
      fetchedAtMs: tsMs,
      lastSuccessAtMs: tsMs,
      source: 'test',
      errorMessage: null,
      guidance: null,
      accountChanged: false,
      account: {
        accountHash: hash,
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
          remainingFraction: gemRem / 100,
          remainingPercent: gemRem,
          resetTimeIso: new Date(gemReset).toISOString(),
          resetTimeMs: gemReset,
          models: [],
        },
        {
          key: 'pool:claude:test',
          label: 'Claude 5',
          remainingFraction: claudeRem / 100,
          remainingPercent: claudeRem,
          resetTimeIso: new Date(claudeReset).toISOString(),
          resetTimeMs: claudeReset,
          models: [],
        },
      ],
    });

    const reset5h1 = tSeg1Start + 5 * 3600_000;
    const reset5h2 = tSeg2Start + 5 * 3600_000;
    const resetWeekly = tSeg1Start + 7 * 86_400_000;
    history.reconcileFetch(snap(tSeg1Start, 100, reset5h1, 100, resetWeekly));
    history.reconcileFetch(snap(tSeg1End, 80, reset5h1, 100, resetWeekly));
    history.reconcileFetch(snap(tSeg2Start, 100, reset5h2, 100, resetWeekly));
    history.reconcileFetch(snap(tSeg2End, 80, reset5h2, 82, resetWeekly));

    const benchmarks = [
      ...FALLBACK_MODELDIAL_ENTRIES,
      {
        id: 'test-claude-weekly',
        planKey: 'pro',
        planLabel: 'AI Pro',
        modelKey: 'claude-5-sonnet',
        modelName: 'Claude 5 Sonnet',
        weeklyTokens: 100_000_000,
        weeklyApiUsd: null,
        fiveHourTokens: 30_000_000,
        fiveHourApiUsd: null,
        sourceUrl: 'https://modeldial.com',
      },
    ];

    const reader = new LocalUsageReader(appDir);
    const scan = t.mock.method(reader, 'collectRecordsInRange');
    const cal = new CalibrationEngine();
    const res = cal.computeForAccount(hash, 'pro', history, reader, benchmarks, nowMs, 0);

    assert.equal(res.segmentCount, 2);
    assert.equal(res.observedPp, 40);
    assert.ok(res.factor5h > 1.05, `expected factor5h > 1.05, got ${res.factor5h}`);
    assert.equal(res.weeklySegmentCount, 1);
    assert.equal(res.observedWeeklyPp, 18);
    assert.ok(res.factorWeekly > 1.0, `expected factorWeekly > 1.0, got ${res.factorWeekly}`);
    assert.ok(res.byPool['pool:gemini:test']);
    assert.ok(res.byPool['pool:claude:test']);
    assert.ok(res.records.length === 3);
    assert.equal(scan.mock.callCount(), 1);

    cal.invalidateAccount(hash);
    const resetRes = cal.computeForAccount(hash, 'pro', history, reader, benchmarks, nowMs, nowMs);
    assert.equal(resetRes.segmentCount, 0);
    assert.equal(resetRes.weeklySegmentCount, 0);
    assert.equal(resetRes.factor5h, 1);
    assert.equal(resetRes.factorWeekly, 1);
    assert.equal(resetRes.records.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('calculateApiEquivalentUsd prices Claude 4.6 models and supports custom rate overrides', () => {
  const claudeSonnet = calculateApiEquivalentUsd('Claude Sonnet 4.6 (Thinking)', 1_000_000, 1_000_000, 100_000);
  assert.ok(claudeSonnet);
  // 1M * 3 + 1M * 0.3 + 0.1M * 15 = 3 + 0.3 + 1.5 = 4.80
  assert.equal(Number(claudeSonnet.usd.toFixed(4)), 4.8);

  const claudeOpus = calculateApiEquivalentUsd('Claude Opus 4.6 (Thinking)', 1_000_000, 0, 100_000);
  assert.ok(claudeOpus);
  // 1M * 5 + 0.1M * 25 = 5 + 2.5 = 7.50
  assert.equal(Number(claudeOpus.usd.toFixed(4)), 7.5);

  // Unpriced codename returns null by default, and uses customRates when provided
  assert.equal(calculateApiEquivalentUsd('Partner Mystery 9 (High)', 1_000_000, 0, 100_000), null);
  const overridden = calculateApiEquivalentUsd('Partner Mystery 9 (High)', 1_000_000, 500_000, 100_000, {
    'Partner Mystery 9 (High)': {
      inputPerMillionUsd: 6,
      cacheReadPerMillionUsd: 0.6,
      outputPerMillionUsd: 30,
    },
  });
  assert.ok(overridden);
  // 1M * 6 + 0.5M * 0.6 + 0.1M * 30 = 6 + 0.3 + 3 = 9.30
  assert.equal(Number(overridden.usd.toFixed(4)), 9.3);
});

test('LocalUsageReader flags context alerts for low cache hit or heavy turn burn', () => {
  const root = mkdtempSync(join(tmpdir(), 'antibar-ctx-alert-'));
  try {
    const appDir = join(root, 'antigravity');
    const convDir = join(appDir, 'conversations');
    mkdirSync(convDir, { recursive: true });

    const t0 = Date.UTC(2026, 11, 10, 10, 0, 0);
    const db = new DatabaseSync(join(convDir, 'conv-ctx.db'));
    db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('conv-ctx', 'conv-ctx');
    const insStep = db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)');
    const insGen = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');

    // Turn 0: 800K uncached input, 50K cache read (< 25% cache hit, >= 500K totalIn) => low_cache_hit
    insStep.run(0, 14, buildStepMetadata(t0));
    insStep.run(1, 15, buildStepMetadata(t0 + 1000));
    insGen.run(1, buildGenMetadata({ stepIdx: 1, modelName: 'Gemini 4 Neon (High)', input: 800_000, cache: 50_000, output: 10_000, requestId: 'ctx-1' }));

    // Turn 1: 9M tokens => high_turn_burn
    insStep.run(2, 14, buildStepMetadata(t0 + 5000));
    insStep.run(3, 15, buildStepMetadata(t0 + 6000));
    insGen.run(2, buildGenMetadata({ stepIdx: 3, modelName: 'Gemini 4 Hydrogen (High)', input: 1_000_000, cache: 8_000_000, output: 50_000, requestId: 'ctx-2' }));
    db.close();

    const reader = new LocalUsageReader(appDir);
    const turns = reader.summarizeTurns('conv-ctx', [0, 1], FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both');
    assert.equal(turns[0].contextAlert, 'low_cache_hit');
    assert.equal(turns[1].contextAlert, 'high_turn_burn');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LocalUsageReader synthesizes turn 0 for special conversations without USER_INPUT steps and preserves pre-user steps', () => {
  const root = mkdtempSync(join(tmpdir(), 'antibar-special-conv-'));
  try {
    const appDir = join(root, 'antigravity');
    const convDir = join(appDir, 'conversations');
    mkdirSync(convDir, { recursive: true });

    const t0 = Date.UTC(2026, 11, 17, 14, 0, 0);

    // 1) Automated / subagent conversation with NO step_type=14
    const dbAuto = new DatabaseSync(join(convDir, 'conv-auto.db'));
    dbAuto.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    dbAuto.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    dbAuto.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    dbAuto.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('conv-auto', 'conv-auto');
    dbAuto.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(0, 15, buildStepMetadata(t0));
    dbAuto.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      1,
      buildGenMetadata({ stepIdx: 0, modelName: 'Gemini 4 Neon (Medium)', input: 120_000, cache: 80_000, output: 10_000, requestId: 'auto-1' }),
    );
    dbAuto.close();

    // 2) Conversation with a system step BEFORE the first step_type=14
    const dbPre = new DatabaseSync(join(convDir, 'conv-pre.db'));
    dbPre.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    dbPre.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    dbPre.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    dbPre.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('conv-pre', 'conv-pre');
    dbPre.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(1, 15, buildStepMetadata(t0));
    dbPre.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(3, 14, buildStepMetadata(t0 + 2000));
    dbPre.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(4, 15, buildStepMetadata(t0 + 3000));
    dbPre.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      1,
      buildGenMetadata({ stepIdx: 1, modelName: 'Gemini 4 Neon (Medium)', input: 50_000, cache: 0, output: 5_000, requestId: 'pre-1' }),
    );
    dbPre.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      2,
      buildGenMetadata({ stepIdx: 4, modelName: 'Gemini 4 Neon (Medium)', input: 60_000, cache: 0, output: 5_000, requestId: 'pre-2' }),
    );
    dbPre.close();

    const reader = new LocalUsageReader(appDir);
    const autoBundle = reader.summarizeConversationBundle('conv-auto', [], FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both', 1, 1, true);
    assert.equal(autoBundle.conversation.totalTurns, 1);
    assert.deepEqual(autoBundle.conversation.turnStartStepIndices, [0]);
    assert.equal(autoBundle.turns.length, 1);
    assert.equal(autoBundle.turns[0].status, 'complete');
    assert.equal(autoBundle.turns[0].totalTokens, 210_000);

    const preBundle = reader.summarizeConversationBundle('conv-pre', [], FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both', 1, 1, true);
    assert.equal(preBundle.turns.length, 1);
    assert.equal(preBundle.turns[0].totalTokens, 120_000);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CalibrationEngine trims trailing quantization plateaus and converges per-model Ridge factors within 3%', () => {
  const root = mkdtempSync(join(tmpdir(), 'antibar-cal-precision-'));
  try {
    const appDir = join(root, 'antigravity');
    const convDir = join(appDir, 'conversations');
    const histDir = join(root, 'history');
    mkdirSync(convDir, { recursive: true });
    mkdirSync(histDir, { recursive: true });

    const db = new DatabaseSync(join(convDir, 'conv-prec.db'));
    db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('conv-prec', 'conv-prec');
    const insStep = db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)');
    const insGen = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');

    const history = new QuotaHistoryStore(histDir, 1);
    const email = 'precision@example.com';
    const hash = hashAccountEmail(email);
    const makeSnap = (tsMs, remPct, resetMs) => ({
      status: 'ok',
      fetchedAtMs: tsMs,
      lastSuccessAtMs: tsMs,
      source: 'test',
      errorMessage: null,
      guidance: null,
      accountChanged: false,
      account: {
        accountHash: hash,
        email,
        name: email,
        planName: 'Pro',
        tierName: 'Google AI Pro',
        availablePromptCredits: 500,
        availableFlowCredits: 100,
      },
      groups: [
        {
          key: 'pool:gemini:std',
          label: 'Gemini 4',
          remainingFraction: remPct / 100,
          remainingPercent: remPct,
          resetTimeIso: new Date(resetMs).toISOString(),
          resetTimeMs: resetMs,
          models: [],
        },
      ],
    });

    // Ground truth: Neon truly burns 1.22x ModelDial prior; Hydrogen truly burns 0.84x ModelDial prior.
    // On Pro 5h:
    //   Neon: $30.03689/5h => 1M input ($3.00) = ~9.988% base => true drop = 12.185 pp
    //   Hydrogen: $30.03689/5h (direct 2026-12-08 ModelDial cap) => 2M input ($3.00) = ~9.988% base
    const baseStart = Date.UTC(2026, 11, 10, 8, 0, 0);
    let stepSeq = 0;
    let genSeq = 0;
    const mixes = [
      { neonM: 2.0, hydroM: 0.0 },
      { neonM: 0.0, hydroM: 4.0 },
      { neonM: 1.5, hydroM: 1.3 },
      { neonM: 2.5, hydroM: 0.7 },
      { neonM: 0.5, hydroM: 3.3 },
      { neonM: 2.0, hydroM: 1.3 },
      { neonM: 1.0, hydroM: 2.6 },
      { neonM: 2.2, hydroM: 0.0 },
      { neonM: 0.0, hydroM: 3.6 },
      { neonM: 1.8, hydroM: 1.6 },
    ];

    for (let i = 0; i < mixes.length; i++) {
      const t0 = baseStart + i * 7 * 3600_000;
      const tDrop = t0 + 15 * 60_000;
      const tPlateau = t0 + 45 * 60_000;
      const resetMs = t0 + 5 * 3600_000;
      const { neonM, hydroM } = mixes[i];

      const neonBase = ((neonM * 3.0) / 30.036890951276103) * 100;
      const hydroBase = ((hydroM * 1.5) / 30.036890951276103) * 100;
      const trueDrop = Number((neonBase * 1.22 + hydroBase * 0.84).toFixed(1));
      const remAfter = Math.max(5, Number((100 - trueDrop).toFixed(1)));

      insStep.run(stepSeq, 14, buildStepMetadata(t0 + 60_000));
      stepSeq++;
      if (neonM > 0) {
        insStep.run(stepSeq, 15, buildStepMetadata(t0 + 5 * 60_000));
        insGen.run(
          ++genSeq,
          buildGenMetadata({
            stepIdx: stepSeq,
            modelName: 'Gemini 4 Neon (High)',
            input: Math.round(neonM * 1_000_000),
            cache: 0,
            output: 0,
            requestId: `p-neon-${i}`,
          }),
        );
        stepSeq++;
      }
      if (hydroM > 0) {
        insStep.run(stepSeq, 15, buildStepMetadata(t0 + 8 * 60_000));
        insGen.run(
          ++genSeq,
          buildGenMetadata({
            stepIdx: stepSeq,
            modelName: 'Gemini 4 Hydrogen (High)',
            input: Math.round(hydroM * 1_000_000),
            cache: 0,
            output: 0,
            requestId: `p-hydro-${i}`,
          }),
        );
        stepSeq++;
      }

      // Add extra local burn DURING the trailing flat plateau (after tDrop, before tPlateau) — must be trimmed!
      if (i === 0) {
        insStep.run(stepSeq, 15, buildStepMetadata(t0 + 30 * 60_000));
        insGen.run(
          ++genSeq,
          buildGenMetadata({
            stepIdx: stepSeq,
            modelName: 'Gemini 4 Neon (High)',
            input: 2_000_000,
            cache: 0,
            output: 0,
            requestId: 'plateau-extra-burn',
          }),
        );
        stepSeq++;
      }

      history.reconcileFetch(makeSnap(t0, 100, resetMs));
      history.reconcileFetch(makeSnap(tDrop, remAfter, resetMs));
      // Trailing flat plateau sample at identical remainingPercent (simulating quantization wait)
      history.reconcileFetch(makeSnap(tPlateau, remAfter, resetMs));
    }
    db.close();

    const nowMs = baseStart + mixes.length * 7 * 3600_000 + 30 * 60_000;
    const reader = new LocalUsageReader(appDir);
    const cal = new CalibrationEngine();
    const res = cal.computeForAccount(hash, 'pro', history, reader, FALLBACK_MODELDIAL_ENTRIES, nowMs, 0);

    assert.equal(res.segmentCount, mixes.length);
    const neonCal = res.byModel['gemini-4-neon']?.factor5h;
    const hydroCal = res.byModel['gemini-4-hydrogen']?.factor5h;
    assert.ok(neonCal !== undefined, 'expected per-model calibration for gemini-4-neon');
    assert.ok(hydroCal !== undefined, 'expected per-model calibration for gemini-4-hydrogen');
    const neonRelErr = Math.abs(neonCal - 1.22) / 1.22;
    const hydroRelErr = Math.abs(hydroCal - 0.84) / 0.84;
    assert.ok(neonRelErr <= 0.03, `expected neon error <= 3%, got ${(neonRelErr * 100).toFixed(2)}% (factor=${neonCal})`);
    assert.ok(hydroRelErr <= 0.03, `expected hydrogen error <= 3%, got ${(hydroRelErr * 100).toFixed(2)}% (factor=${hydroCal})`);
    assert.ok(res.medianRelErrorPct !== null && res.medianRelErrorPct <= 3.0, `expected medianRelErrorPct <= 3%, got ${res.medianRelErrorPct}%`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('normalizeModelKey, pricing, ModelDial, and LocalUsageReader handle versionless Gemini 4 labels, variant slugs, and Helium', () => {
  assert.equal(normalizeModelKey('Gemini Neon (High)'), 'gemini-4-neon');
  assert.equal(normalizeModelKey('Gemini Carbon (Medium)'), 'gemini-4-carbon');
  assert.equal(normalizeModelKey('Gemini Argon (Low)'), 'gemini-4-argon');
  assert.equal(normalizeModelKey('Gemini Hydrogen (High)'), 'gemini-4-hydrogen');
  assert.equal(normalizeModelKey('Gemini Helium (XHigh)'), 'gemini-4-helium');
  assert.equal(normalizeModelKey('Orchestrator (Helium)'), 'gemini-4-helium');
  assert.equal(normalizeModelKey('gemini-4-hydrogen-a'), 'gemini-4-hydrogen');

  const neonUsd = calculateApiEquivalentUsd('Gemini Neon (High)', 1_000_000, 0, 100_000);
  assert.ok(neonUsd);
  assert.equal(Number(neonUsd.usd.toFixed(4)), 4.5);

  const heliumUsd = calculateApiEquivalentUsd('Gemini Helium (XHigh)', 1_000_000, 2_000_000, 100_000);
  assert.ok(heliumUsd);
  assert.equal(Number(heliumUsd.usd.toFixed(4)), 2.4);

  const hydroVarUsd = calculateApiEquivalentUsd('gemini-4-hydrogen-a', 1_000_000, 0, 0);
  assert.ok(hydroVarUsd);
  assert.equal(Number(hydroVarUsd.usd.toFixed(4)), 1.5);

  const neonEst = estimateQuotaUsage(
    [{
      model: 'Gemini Neon (High)',
      requestCount: 1,
      inputTokens: 1_000_000,
      cacheReadTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      totalTokens: 1_000_000,
      cacheHitPercent: 0,
      apiEquivalentUsd: 3.003689,
      pricingStatus: 'priced',
      pricingSource: 'test',
    }],
    FALLBACK_MODELDIAL_ENTRIES,
    'pro',
    '5h',
    true,
  );
  assert.equal(neonEst.status, 'ok');
  assert.equal(neonEst.isIndirect, false);
  assert.equal(neonEst.minPercent, 10);

  const heliumEst = estimateQuotaUsage(
    [{
      model: 'Gemini Helium (XHigh)',
      requestCount: 1,
      inputTokens: 1_000_000,
      cacheReadTokens: 0,
      outputTokens: 100_000,
      thinkingTokens: 0,
      totalTokens: 1_100_000,
      cacheHitPercent: 0,
      apiEquivalentUsd: heliumUsd.usd,
      pricingStatus: 'priced',
      pricingSource: 'test',
    }],
    FALLBACK_MODELDIAL_ENTRIES,
    'pro',
    '5h',
    true,
  );
  assert.equal(heliumEst.status, 'ok');
  assert.equal(heliumEst.isIndirect, true);
  assert.ok((heliumEst.minPercent ?? 0) > 0);

  const chunk = `
    var y = [
      {"id":"google-pro-helium-20261219","provider":"google-antigravity","plan":"AI Pro · Antigravity","model_en":"Gemini Helium","record_status":"current","archive":false,"conflict":false,"weekly_tokens":385000000,"weekly_api_equivalent_usd":105.12,"five_hour_tokens":110000000,"five_hour_api_equivalent_usd":30.03,"source_url":"https://modeldial.com"}
    ];
  `;
  const parsed = parseModelDialChunk(chunk);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].modelKey, 'gemini-4-helium');

  const root = mkdtempSync(join(tmpdir(), 'antibar-alias-'));
  try {
    const convDir = join(root, 'conversations');
    mkdirSync(convDir, { recursive: true });
    const t0 = Date.UTC(2026, 11, 19, 14, 0, 0);
    const db = new DatabaseSync(join(convDir, 'conv-alias.db'));
    db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('conv-alias', 'conv-alias');
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(0, 14, buildStepMetadata(t0));
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(1, 15, buildStepMetadata(t0 + 1000));
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      2,
      23,
      buildStepMetadata(t0 + 2000, {
        modelEnum: 1559,
        input: 100_000,
        cache: 0,
        output: 10_000,
        responseId: 'helium-compact-1',
      }),
    );
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      1,
      buildGenMetadata({ stepIdx: 1, modelName: 'Gemini Neon (High)', input: 1_000_000, cache: 0, output: 0, requestId: 'neon-alias-1' }),
    );
    db.close();

    const reader = new LocalUsageReader(root);
    const conv = reader.summarizeConversation('conv-alias', FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both');
    assert.equal(conv.status, 'ok');
    assert.equal(conv.apiEquivalentStatus, 'ok');
    assert.ok(conv.apiEquivalentUsd !== null && conv.apiEquivalentUsd > 3);
    assert.equal(conv.estimate5h.status, 'ok');
    assert.equal(conv.estimateWeekly.status, 'ok');
    assert.ok(conv.models.some((m) => m.model === 'Gemini Helium (XHigh)'));
    assert.ok(conv.models.some((m) => m.model === 'Gemini Neon (High)'));

    // Verify aggregateRecords merges versioned and versionless Gemini 4 display names, keeping newest label
    const mergedAgg = aggregateRecords([
      {
        id: 'm-old',
        conversationId: 'c1',
        stepIndex: 1,
        timestampMs: t0,
        model: 'Gemini 4 Neon (High)',
        inputTokens: 100_000,
        cacheReadTokens: 0,
        outputTokens: 10_000,
        thinkingTokens: 0,
        totalTokens: 110_000,
      },
      {
        id: 'm-new',
        conversationId: 'c2',
        stepIndex: 1,
        timestampMs: t0 + 86_400_000,
        model: 'Gemini Neon (High)',
        inputTokens: 200_000,
        cacheReadTokens: 0,
        outputTokens: 20_000,
        thinkingTokens: 0,
        totalTokens: 220_000,
      },
    ]);
    assert.equal(mergedAgg.models.length, 1);
    assert.equal(mergedAgg.models[0].model, 'Gemini Neon (High)');
    assert.equal(mergedAgg.models[0].totalTokens, 330_000);
    assert.equal(mergedAgg.models[0].requestCount, 2);

    // Verify newly observed enums 1404, 1438, 1534 decode to named models
    const dbEnum = new DatabaseSync(join(convDir, 'conv-enums.db'));
    dbEnum.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    dbEnum.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    dbEnum.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    dbEnum.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('conv-enums', 'conv-enums');
    dbEnum.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(0, 14, buildStepMetadata(t0));
    dbEnum.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      1, 23, buildStepMetadata(t0 + 1000, { modelEnum: 1404, input: 10_000, cache: 0, output: 1_000, responseId: 'e-1404' }),
    );
    dbEnum.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      2, 23, buildStepMetadata(t0 + 2000, { modelEnum: 1438, input: 10_000, cache: 0, output: 1_000, responseId: 'e-1438' }),
    );
    dbEnum.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      3, 23, buildStepMetadata(t0 + 3000, { modelEnum: 1534, input: 10_000, cache: 0, output: 1_000, responseId: 'e-1534' }),
    );
    dbEnum.close();
    const enumConv = reader.summarizeConversation('conv-enums', FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both');
    const enumNames = new Set(enumConv.models.map((m) => m.model));
    assert.ok(enumNames.has('Claude Sonnet 5.5 (Medium)'));
    assert.ok(enumNames.has('Gemini 4 Carbon (Low)'));
    assert.ok(enumNames.has('Gemini 4 Neon (Low)'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('modelSlug fallback, thinkingTokens propagation, per-day models, and multi-account calibration overlap guard work end-to-end', () => {
  // 1) resolveCanonicalModelKey uses field 19 slug when display name is renamed / unknown
  assert.equal(resolveCanonicalModelKey('Gemini Next Codename (XHigh)', 'gemini-4-neon'), 'gemini-4-neon');
  assert.equal(resolveCanonicalModelKey('Gemini 3.8 Flash (High)', 'gemini-3.8-flash-n'), 'gemini-3-8-flash');
  const slugPriced = calculateApiEquivalentUsd('Gemini Next Codename (XHigh)', 1_000_000, 0, 100_000, undefined, 'gemini-4-neon');
  assert.ok(slugPriced);
  assert.equal(Number(slugPriced.usd.toFixed(4)), 4.5);

  const root = mkdtempSync(join(tmpdir(), 'antibar-sec12-'));
  try {
    const appDir = join(root, 'antigravity');
    const convDir = join(appDir, 'conversations');
    const histDir = join(root, 'history');
    mkdirSync(convDir, { recursive: true });
    mkdirSync(histDir, { recursive: true });

    const day1 = Date.UTC(2026, 11, 18, 10, 0, 0);
    const day2 = Date.UTC(2026, 11, 19, 10, 0, 0);
    const db = new DatabaseSync(join(convDir, 'conv-slug.db'));
    db.exec('CREATE TABLE trajectory_meta (trajectory_id TEXT PRIMARY KEY, cascade_id TEXT);');
    db.exec('CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL DEFAULT 0, metadata BLOB);');
    db.exec('CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);');
    db.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id) VALUES (?, ?)').run('conv-slug', 'conv-slug');

    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(0, 14, buildStepMetadata(day1));
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(1, 15, buildStepMetadata(day1 + 5 * 60_000));
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      1,
      buildGenMetadata({
        stepIdx: 1,
        modelName: 'Gemini Renamed Beta (XHigh)',
        modelSlug: 'gemini-4-neon',
        input: 1_500_000,
        cache: 0,
        output: 100_000,
        thinking: 70_000,
        requestId: 'slug-day1',
      }),
    );

    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(2, 14, buildStepMetadata(day2));
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(3, 15, buildStepMetadata(day2 + 5 * 60_000));
    db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      2,
      buildGenMetadata({
        stepIdx: 3,
        modelName: 'Gemini Helium (XHigh)',
        modelSlug: 'gemini-4-helium',
        input: 1_000_000,
        cache: 0,
        output: 50_000,
        thinking: 30_000,
        requestId: 'slug-day2',
      }),
    );
    db.close();

    const reader = new LocalUsageReader(appDir);
    const bundle = reader.summarizeConversationBundle('conv-slug', [], FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both', 1, 1, true);
    assert.equal(bundle.conversation.thinkingTokens, 100_000);
    assert.equal(bundle.turns[0].thinkingTokens, 70_000);
    assert.equal(bundle.turns[1].thinkingTokens, 30_000);
    // Renamed display label priced & benchmarked via modelSlug ('gemini-4-neon')!
    assert.equal(bundle.turns[0].apiEquivalentStatus, 'ok');
    assert.equal(bundle.turns[0].estimate5h.status, 'ok');
    assert.equal(bundle.turns[0].estimate5h.isIndirect, false);

    // Per-day models & thinkingTokens populated on multi-day range
    const range = reader.summarizeRange('custom', day1 - 3600_000, day2 + 3600_000, FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h');
    const activeDays = range.dailyBuckets.filter((b) => b.totalTokens > 0);
    assert.equal(activeDays.length, 2);
    assert.equal(activeDays[0].models?.length, 1);
    assert.equal(activeDays[0].models?.[0].model, 'Gemini Renamed Beta (XHigh)');
    assert.equal(activeDays[0].thinkingTokens, 70_000);
    assert.equal(activeDays[1].models?.length, 1);
    assert.equal(activeDays[1].models?.[0].model, 'Gemini Helium (XHigh)');
    assert.equal(activeDays[1].thinkingTokens, 30_000);

    // Multi-account calibration overlap guard excludes segments overlapping another account
    const history = new QuotaHistoryStore(histDir, 1);
    const hashA = hashAccountEmail('acctA@example.com');
    const hashB = hashAccountEmail('acctB@example.com');
    const mkSnap = (email, hash, tsMs, rem, resetMs) => ({
      status: 'ok',
      fetchedAtMs: tsMs,
      lastSuccessAtMs: tsMs,
      source: 'test',
      errorMessage: null,
      guidance: null,
      accountChanged: false,
      account: { accountHash: hash, email, name: email, planName: 'Pro', tierName: 'Pro', availablePromptCredits: 100, availableFlowCredits: 100 },
      groups: [{ key: 'pool:gemini:test', label: 'Gemini 4', remainingFraction: rem / 100, remainingPercent: rem, resetTimeIso: new Date(resetMs).toISOString(), resetTimeMs: resetMs, models: [] }],
    });
    const reset1 = day1 + 5 * 3600_000;
    history.reconcileFetch(mkSnap('acctA@example.com', hashA, day1, 100, reset1));
    // Account B overlaps right in the middle of Account A's segment!
    history.reconcileFetch(mkSnap('acctB@example.com', hashB, day1 + 6 * 60_000, 95, reset1));
    history.reconcileFetch(mkSnap('acctA@example.com', hashA, day1 + 15 * 60_000, 80, reset1));
    assert.equal(history.listAccountHashes().length, 2);
    assert.equal(history.hasOtherAccountOverlap(hashA, day1, day1 + 15 * 60_000), true);

    const cal = new CalibrationEngine();
    const calRes = cal.computeForAccount(hashA, 'pro', history, reader, FALLBACK_MODELDIAL_ENTRIES, day1 + 30 * 60_000, 0);
    assert.equal(calRes.segmentCount, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LocalUsageReader scans Remote Control (rc~...) DBs and resolves newly added 2.43 model enums', () => {
  const root = mkdtempSync(join(tmpdir(), 'antibar-rc-enum-'));
  try {
    const appDir = join(root, 'antigravity');
    const convDir = join(appDir, 'conversations');
    mkdirSync(convDir, { recursive: true });

    const remoteCid = 'rc~devbox~sess2431';
    const db = new DatabaseSync(join(convDir, `${remoteCid}.db`));
    db.exec(`
      CREATE TABLE trajectory_meta (key TEXT PRIMARY KEY, value BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);
    db.prepare('INSERT INTO trajectory_meta (key, value) VALUES (?, ?)').run(
      'cascade_id',
      Buffer.from(remoteCid),
    );
    const t0 = Date.UTC(2026, 11, 24, 10, 0, 0);
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(0, 14, buildStepMetadata(t0));
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      1,
      15,
      buildStepMetadata(t0 + 10_000, { modelEnum: 1527, input: 100_000, output: 10_000, cache: 50_000, responseId: 'rc-resp-1' }),
    );
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      2,
      15,
      buildStepMetadata(t0 + 20_000, { modelEnum: 1531, input: 200_000, output: 20_000, cache: 0, responseId: 'rc-resp-2' }),
    );
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      3,
      15,
      buildStepMetadata(t0 + 30_000, { modelEnum: 1667, input: 50_000, output: 5_000, cache: 0, responseId: 'rc-resp-3' }),
    );
    db.close();

    const reader = new LocalUsageReader(appDir);
    const bundle = reader.summarizeConversationBundle(remoteCid, [], FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h', 'both', 1, 1, true);
    assert.equal(bundle.conversation.conversationId, remoteCid);
    assert.equal(bundle.conversation.requestCount, 3);
    const modelNames = bundle.conversation.models.map((m) => m.model).sort();
    assert.deepEqual(modelNames, [
      'Gemini 4 Hydrogen (Low)',
      'Gemini 4 Hydrogen (XHigh)',
      'Orchestrator (Carbon)',
    ]);
    assert.equal(bundle.conversation.apiEquivalentStatus, 'ok');
    assert.equal(bundle.conversation.estimate5h.status, 'ok');

    const range = reader.summarizeRange('custom', t0 - 60_000, t0 + 120_000, FALLBACK_MODELDIAL_ENTRIES, 'pro', '5h');
    assert.equal(range.topConversations.length, 1);
    assert.equal(range.topConversations[0].conversationId, remoteCid);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
