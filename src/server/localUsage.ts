import { createRequire } from 'node:module';
import { createHash, type Hash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type {
  AntigravityPlanKey,
  ContextAlertKind,
  ConversationRankItem,
  ConversationUsageSummary,
  CustomModelRate,
  DailyUsageBucket,
  HeatmapBucket,
  InlineDisplayMode,
  ModelDialBenchmarkEntry,
  ModelUsageSummary,
  QuotaEstimateResult,
  QuotaWindowKind,
  RangePreset,
  RangeUsageSummary,
  SparklinePoint,
  TurnUsageSummary,
  UsageRecord,
} from '../shared/types.js';
import { estimateQuotaUsage, type ModelCalibration, type PoolCalibration } from './modelDial.js';
import {
  calculateApiEquivalentUsd,
  GOOGLE_AI_STUDIO_PRICING_SOURCE,
  PRICING_VERIFIED_AT,
} from './pricing.js';
import {
  isValidConversationId,
  VALID_CONVERSATION_DB_FILE_RE,
} from '../shared/conversationId.js';
import {
  decodeProtoFields,
  protoFirstNumber,
  protoMilliseconds,
  protoNested,
  protoString,
} from './protobuf.js';

const KNOWN_MODEL_ENUMS = new Map<number, string>([
  [342, 'GPT-OSS 120B (Medium)'],
  [1016, 'Gemini 3.1 Pro (High)'],
  [1026, 'Claude Opus 4.6 (Thinking)'],
  [1035, 'Claude Sonnet 4.6 (Thinking)'],
  [1071, 'Gemini 3.6 Flash (High)'],
  [1132, 'Gemini 3.5 Flash (High)'],
  [1298, 'Gemini 3.7 Flash'],
  [1318, 'Gemini 3.8 Flash (High)'],
  [1319, 'Gemini 3.8 Flash (Medium)'],
  [1320, 'Gemini 3.8 Flash'],
  [1401, 'Claude Opus 5.5 (Medium)'],
  [1402, 'Claude Opus 5.5 (High)'],
  [1404, 'Claude Sonnet 5.5 (Medium)'],
  [1417, 'Gemini 4 Argon (High)'],
  [1418, 'Gemini 4 Argon (Medium)'],
  [1419, 'Gemini 4 Argon (Low)'],
  [1427, 'Gemini 4 Carbon (High)'],
  [1437, 'Gemini 4 Carbon (Medium)'],
  [1438, 'Gemini 4 Carbon (Low)'],
  [1525, 'Gemini 4 Hydrogen (High)'],
  [1526, 'Gemini 4 Hydrogen (Medium)'],
  [1527, 'Gemini 4 Hydrogen (Low)'],
  [1528, 'Gemini 4 Hydrogen (XHigh)'],
  [1530, 'Gemini 4 Hydrogen (High)'],
  [1531, 'Gemini 4 Hydrogen (XHigh)'],
  [1532, 'Gemini 4 Neon (High)'],
  [1533, 'Gemini 4 Neon (Medium)'],
  [1534, 'Gemini 4 Neon (Low)'],
  [1535, 'Gemini 4 Neon (XHigh)'],
  [1537, 'Orchestrator (Neon)'],
  [1559, 'Gemini Helium (XHigh)'],
  [1667, 'Orchestrator (Carbon)'],
  [1668, 'Orchestrator (Argon)'],
  [1669, 'Gemini 4 Hydrogen (Orchestrator)'],
]);

export const LOCAL_USAGE_SOURCE = 'Antigravity 本机对话数值记录 (~/.gemini/antigravity/conversations/*.db)';
const USER_INPUT_STEP_TYPE = 14;
const MAX_FILE_CACHE_ENTRIES = 600;

interface SqliteStatement {
  all: (...args: unknown[]) => Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  function: (name: string, options: { varargs: boolean }, fn: (...values: unknown[]) => number) => void;
  close: () => void;
}

type DatabaseSyncConstructor = new (path: string, options: { readOnly: boolean }) => SqliteDatabase;

let cachedDbCtor: DatabaseSyncConstructor | null | undefined;

function getDatabaseSync(): DatabaseSyncConstructor | null {
  if (cachedDbCtor !== undefined) return cachedDbCtor;
  try {
    const req = createRequire(import.meta.url);
    const mod = (process.getBuiltinModule?.('node:sqlite') ?? req('node:sqlite')) as {
      DatabaseSync?: DatabaseSyncConstructor;
    };
    cachedDbCtor = mod?.DatabaseSync ?? null;
  } catch {
    cachedDbCtor = null;
  }
  return cachedDbCtor;
}

function decodeStepIndices(rawValues: Array<number | Uint8Array> | undefined): number[] {
  if (!rawValues) return [];
  const out: number[] = [];
  for (const val of rawValues) {
    if (typeof val === 'number') {
      out.push(val);
      continue;
    }
    let acc = 0;
    let shift = 0;
    for (const byte of val) {
      acc |= (byte & 127) << shift;
      if ((byte & 128) === 0) {
        out.push(acc);
        acc = 0;
        shift = 0;
      } else {
        shift += 7;
      }
    }
  }
  return out;
}

function extractRequestId(chatMap: ReturnType<typeof decodeProtoFields>): string {
  for (const rawEntry of chatMap.get(20) ?? []) {
    if (!(rawEntry instanceof Uint8Array)) continue;
    const entry = decodeProtoFields(rawEntry);
    if (protoString(entry, 1) === 'request_id') {
      return protoString(entry, 2);
    }
  }
  return '';
}

function localDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function listLocalDatesInRange(startMs: number, endMs: number): string[] {
  if (endMs < startMs) return [];
  const start = new Date(startMs);
  start.setHours(0, 0, 0, 0);
  const end = new Date(endMs);
  end.setHours(0, 0, 0, 0);
  const out: string[] = [];
  const cursor = new Date(start.getTime());
  while (cursor.getTime() <= end.getTime()) {
    out.push(localDateKey(cursor.getTime()));
    cursor.setDate(cursor.getDate() + 1);
  }
  return out;
}

interface DbFile {
  path: string;
  conversationId: string;
  stamp: string;
  maxMtimeMs: number;
}

interface ParsedDbData {
  stamp: string;
  cascadeId: string;
  userStepIndices: number[];
  stepTimes: Map<number, number>;
  records: UsageRecord[];
  missingTimestampCount: number;
  lastStepIdx: number | null;
  lastGenIdx: number | null;
  stepHash: Hash;
  genHash: Hash;
  genUsageIds: Set<string>;
  genRecords: UsageRecord[];
  stepUsageCandidates: UsageRecord[];
  hasUnresolvedSteps: boolean;
}

interface ConversationFiles {
  primary: ParsedDbData | null;
  children: ParsedDbData[];
}

interface AggregatedUsage {
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  cacheHitPercent: number | null;
  apiEquivalentUsd: number | null;
  apiEquivalentStatus: 'ok' | 'partial' | 'zero' | 'unavailable';
  unpricedModels: string[];
  models: ModelUsageSummary[];
  dailyBuckets: DailyUsageBucket[];
}

export function collectRangeRecords(
  records: Iterable<UsageRecord>,
  startMs: number,
  endMs: number,
): UsageRecord[] {
  const dedup = new Map<string, UsageRecord>();
  for (const rec of records) {
    if (rec.timestampMs <= startMs || rec.timestampMs > endMs) continue;
    const previous = dedup.get(rec.id);
    if (!previous || rec.totalTokens > previous.totalTokens) dedup.set(rec.id, rec);
  }
  return [...dedup.values()];
}

function canonicalModelDisplayKey(label: string): string {
  return String(label || '')
    .trim()
    .replace(/^Gemini\s+4\s+(Carbon|Argon|Neon|Hydrogen|Helium)\b/i, 'Gemini $1')
    .toLowerCase();
}

export function aggregateRecords(
  records: UsageRecord[],
  dateKeys: string[] = [],
  customRates?: Record<string, CustomModelRate>,
): AggregatedUsage {
  const modelMap = new Map<string, ModelUsageSummary>();
  const modelLatestTs = new Map<string, number>();
  const dayMap = new Map<string, DailyUsageBucket>();
  for (const dateKey of dateKeys) {
    dayMap.set(dateKey, {
      dateKey,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      totalTokens: 0,
      requestCount: 0,
      pricedRequestCount: 0,
      apiEquivalentUsd: 0,
      isPartialPricing: false,
    });
  }

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let thinkingTokens = 0;
  let totalTokens = 0;
  let pricedUsdSum = 0;
  let hasPriced = false;
  const unpricedSet = new Set<string>();

  for (const rec of records) {
    inputTokens += rec.inputTokens;
    cacheReadTokens += rec.cacheReadTokens;
    outputTokens += rec.outputTokens;
    thinkingTokens += rec.thinkingTokens;
    totalTokens += rec.totalTokens;

    const eq = calculateApiEquivalentUsd(
      rec.model,
      rec.inputTokens,
      rec.cacheReadTokens,
      rec.outputTokens,
      customRates,
      rec.modelSlug,
    );

    const modelKey = canonicalModelDisplayKey(rec.model);
    let mEntry = modelMap.get(modelKey);
    if (!mEntry) {
      mEntry = {
        model: rec.model,
        ...(rec.modelSlug ? { modelSlug: rec.modelSlug } : {}),
        requestCount: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        cacheHitPercent: null,
        apiEquivalentUsd: eq ? 0 : null,
        pricingStatus: eq ? 'priced' : 'unpriced',
        pricingSource: eq ? eq.source : null,
      };
      modelMap.set(modelKey, mEntry);
      modelLatestTs.set(modelKey, rec.timestampMs);
    } else if (rec.timestampMs > (modelLatestTs.get(modelKey) ?? -Infinity)) {
      mEntry.model = rec.model;
      if (rec.modelSlug) mEntry.modelSlug = rec.modelSlug;
      modelLatestTs.set(modelKey, rec.timestampMs);
    } else if (!mEntry.modelSlug && rec.modelSlug) {
      mEntry.modelSlug = rec.modelSlug;
    }

    mEntry.requestCount += 1;
    mEntry.inputTokens += rec.inputTokens;
    mEntry.cacheReadTokens += rec.cacheReadTokens;
    mEntry.outputTokens += rec.outputTokens;
    mEntry.thinkingTokens += rec.thinkingTokens;
    mEntry.totalTokens += rec.totalTokens;

    if (eq) {
      hasPriced = true;
      pricedUsdSum += eq.usd;
      mEntry.apiEquivalentUsd = (mEntry.apiEquivalentUsd ?? 0) + eq.usd;
    } else {
      unpricedSet.add(rec.model);
    }

    if (dayMap.size > 0) {
      const dk = localDateKey(rec.timestampMs);
      const dayBucket = dayMap.get(dk);
      if (dayBucket) {
        dayBucket.inputTokens += rec.inputTokens;
        dayBucket.cacheReadTokens += rec.cacheReadTokens;
        dayBucket.outputTokens += rec.outputTokens;
        dayBucket.thinkingTokens = (dayBucket.thinkingTokens ?? 0) + rec.thinkingTokens;
        dayBucket.totalTokens += rec.totalTokens;
        dayBucket.requestCount = (dayBucket.requestCount ?? 0) + 1;
        if (eq) {
          dayBucket.pricedRequestCount = (dayBucket.pricedRequestCount ?? 0) + 1;
          dayBucket.apiEquivalentUsd = (dayBucket.apiEquivalentUsd ?? 0) + eq.usd;
        } else {
          dayBucket.isPartialPricing = true;
        }
      }
    }
  }

  const models = Array.from(modelMap.values())
    .map((m) => {
      const totalIn = m.inputTokens + m.cacheReadTokens;
      return {
        ...m,
        cacheHitPercent: totalIn > 0 ? Number(((m.cacheReadTokens / totalIn) * 100).toFixed(1)) : null,
        apiEquivalentUsd: m.apiEquivalentUsd !== null ? Number(m.apiEquivalentUsd.toFixed(4)) : null,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const dailyBuckets = Array.from(dayMap.values()).map((d) => ({
    ...d,
    apiEquivalentUsd:
      d.totalTokens === 0
        ? 0
        : d.apiEquivalentUsd !== null
          ? Number(d.apiEquivalentUsd.toFixed(4))
          : null,
  }));

  const totalIn = inputTokens + cacheReadTokens;
  const cacheHitPercent = totalIn > 0 ? Number(((cacheReadTokens / totalIn) * 100).toFixed(1)) : null;

  let apiEquivalentStatus: AggregatedUsage['apiEquivalentStatus'] = 'unavailable';
  let apiEquivalentUsd: number | null = null;
  if (records.length === 0) {
    apiEquivalentStatus = 'zero';
    apiEquivalentUsd = 0;
  } else if (hasPriced && unpricedSet.size === 0) {
    apiEquivalentStatus = 'ok';
    apiEquivalentUsd = Number(pricedUsdSum.toFixed(4));
  } else if (hasPriced && unpricedSet.size > 0) {
    apiEquivalentStatus = 'partial';
    apiEquivalentUsd = Number(pricedUsdSum.toFixed(4));
  } else {
    apiEquivalentStatus = 'unavailable';
    apiEquivalentUsd = null;
  }

  return {
    inputTokens,
    cacheReadTokens,
    outputTokens,
    thinkingTokens,
    totalTokens,
    cacheHitPercent,
    apiEquivalentUsd,
    apiEquivalentStatus,
    unpricedModels: Array.from(unpricedSet),
    models,
    dailyBuckets,
  };
}

export class LocalUsageReader {
  private readonly appDataDir: string;
  private readonly conversationsDir: string;
  private readonly fileCache = new Map<string, ParsedDbData>();
  private readonly indexedFiles = new Map<string, DbFile & { cascadeId: string; lastActivityMs?: number }>();
  private readonly childrenByCascadeId = new Map<string, Set<string>>();
  private heatmapCache: {
    startMs: number;
    fingerprint: string;
    computedThroughMs: number;
    validUntilMs: number;
    buckets: HeatmapBucket[];
  } | null = null;
  private lastCustomRatesKey = '';
  private titleCache: { stamp: string; titles: Map<string, string> } | null = null;

  constructor(appDataDir = join(homedir(), '.gemini', 'antigravity')) {
    this.appDataDir = appDataDir;
    this.conversationsDir = join(appDataDir, 'conversations');
  }

  private loadConversationTitles(DatabaseSync: DatabaseSyncConstructor): Map<string, string> {
    const dbPath = join(this.appDataDir, 'conversation_summaries.db');
    if (!existsSync(dbPath)) return new Map();
    const stamp = this.fileStamp(dbPath);
    if (this.titleCache && this.titleCache.stamp === stamp) {
      return this.titleCache.titles;
    }
    const titles = new Map<string, string>();
    let db: SqliteDatabase | undefined;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=500;');
      const rows = db.prepare('SELECT conversation_id, title, preview FROM conversation_summaries').all() as Array<{
        conversation_id?: unknown;
        title?: unknown;
        preview?: unknown;
      }>;
      for (const row of rows) {
        const cid = typeof row.conversation_id === 'string' ? row.conversation_id.trim() : '';
        if (!cid) continue;
        const raw =
          (typeof row.title === 'string' && row.title.trim()) ||
          (typeof row.preview === 'string' && row.preview.trim()) ||
          '';
        const clean = raw.replace(/\s+/g, ' ').trim();
        if (clean) {
          titles.set(cid, clean.length > 80 ? `${clean.slice(0, 77)}...` : clean);
        }
      }
      this.titleCache = { stamp, titles };
    } catch {
      // Summary DB may be unavailable or differ in schema; ignore gracefully
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close error
      }
    }
    return titles;
  }

  private fileStamp(dbPath: string): string {
    const parts: string[] = [];
    for (const target of [dbPath, `${dbPath}-wal`]) {
      try {
        const s = statSync(target);
        parts.push(`${s.mtimeMs}:${s.size}`);
      } catch {
        parts.push('');
      }
    }
    return parts.join('|');
  }

  private listConversationFiles(): { files: DbFile[]; unreadableFiles: number } {
    const names = new Set(readdirSync(this.conversationsDir));
    const files: DbFile[] = [];
    const livePaths = new Set<string>();
    let unreadableFiles = 0;
    for (const name of names) {
      if (!VALID_CONVERSATION_DB_FILE_RE.test(name)) continue;
      const path = join(this.conversationsDir, name);
      livePaths.add(path);
      try {
        const db = statSync(path);
        const wal = names.has(`${name}-wal`) ? statSync(`${path}-wal`, { throwIfNoEntry: false }) : undefined;
        files.push({
          path,
          conversationId: name.slice(0, -3),
          stamp: `${db.mtimeMs}:${db.size}|${wal ? `${wal.mtimeMs}:${wal.size}` : ''}`,
          maxMtimeMs: Math.max(db.mtimeMs, wal?.mtimeMs ?? 0),
        });
      } catch {
        unreadableFiles++;
      }
    }
    for (const path of this.indexedFiles.keys()) {
      if (!livePaths.has(path)) this.unindexFile(path);
    }
    for (const path of this.fileCache.keys()) {
      if (!livePaths.has(path)) this.fileCache.delete(path);
    }
    return { files, unreadableFiles };
  }

  private unindexFile(path: string): void {
    const previous = this.indexedFiles.get(path);
    if (!previous) return;
    const children = this.childrenByCascadeId.get(previous.cascadeId);
    children?.delete(path);
    if (children?.size === 0) this.childrenByCascadeId.delete(previous.cascadeId);
    this.indexedFiles.delete(path);
  }

  private indexFile(file: DbFile, cascadeId: string, lastActivityMs?: number): void {
    this.unindexFile(file.path);
    this.indexedFiles.set(file.path, { ...file, cascadeId, lastActivityMs });
    if (cascadeId === file.conversationId) return;
    const children = this.childrenByCascadeId.get(cascadeId) ?? new Set<string>();
    children.add(file.path);
    this.childrenByCascadeId.set(cascadeId, children);
  }

  private setCacheEntry(dbPath: string, data: ParsedDbData): void {
    this.fileCache.delete(dbPath);
    this.fileCache.set(dbPath, data);
    while (this.fileCache.size > MAX_FILE_CACHE_ENTRIES) {
      const oldestKey = this.fileCache.keys().next().value;
      if (!oldestKey) break;
      this.fileCache.delete(oldestKey);
    }
  }

  private readCascadeId(db: SqliteDatabase, conversationId: string): string {
    try {
      const meta = db.prepare('SELECT cascade_id FROM trajectory_meta LIMIT 1').all()[0];
      if (typeof meta?.cascade_id === 'string' && meta.cascade_id.trim()) return meta.cascade_id.trim();
    } catch (error) {
      if (!(error instanceof Error) || !/no such (table: trajectory_meta|column: cascade_id)/.test(error.message)) throw error;
    }
    return conversationId;
  }

  private readConversationDb(
    DatabaseSync: DatabaseSyncConstructor,
    file: DbFile,
  ): ParsedDbData {
    const { path: dbPath, conversationId, stamp } = file;
    const cached = this.fileCache.get(dbPath);
    if (cached && cached.stamp === stamp) {
      this.fileCache.delete(dbPath);
      this.fileCache.set(dbPath, cached);
      return cached;
    }

    let db: SqliteDatabase | undefined;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN;');

      const cascadeId = this.readCascadeId(db, conversationId);

      let hash = createHash('sha256');
      const hashRow = (...values: unknown[]): number => {
        for (const value of values) {
          if (value instanceof Uint8Array) {
            hash.update(`b${value.length}:`).update(value);
          } else {
            const encoded = JSON.stringify(value);
            hash.update(`j${encoded.length}:`).update(encoded);
          }
        }
        return 1;
      };
      const stepQuery = 'SELECT idx, step_type, metadata FROM steps';
      const genQuery = 'SELECT idx, data FROM gen_metadata';
      let append = false;
      if (cached && cached.cascadeId === cascadeId) {
        const stepMax = db.prepare('SELECT MAX(idx) AS idx FROM steps').all()[0].idx as number | null;
        const genMax = db.prepare('SELECT MAX(idx) AS idx FROM gen_metadata').all()[0].idx as number | null;
        const newSteps = stepMax !== null && (cached.lastStepIdx === null || stepMax > cached.lastStepIdx);
        const newGen = genMax !== null && (cached.lastGenIdx === null || genMax > cached.lastGenIdx);
        // Verify the old rows in the same snapshot before reusing their decoded data.
        db.function('antibar_hash_row', { varargs: true }, hashRow);
        const prefixMatches = (query: string, columns: string, lastIdx: number | null, oldHash: Hash): boolean => {
          if (lastIdx === null) return true;
          hash = createHash('sha256');
          db!.prepare(`SELECT count(antibar_hash_row(${columns})) FROM (${query} WHERE idx <= ? ORDER BY idx LIMIT -1)`).all(lastIdx);
          return hash.digest('hex') === oldHash.copy().digest('hex');
        };
        append = (newSteps || newGen) &&
          !(newSteps && cached.hasUnresolvedSteps) &&
          prefixMatches(stepQuery, 'idx, step_type, metadata', cached.lastStepIdx, cached.stepHash) &&
          prefixMatches(genQuery, 'idx, data', cached.lastGenIdx, cached.genHash);
      }
      const previous = append ? cached : undefined;
      let lastStepIdx = previous?.lastStepIdx ?? null;
      let lastGenIdx = previous?.lastGenIdx ?? null;
      const stepHash = previous?.stepHash.copy() ?? createHash('sha256');
      const genHash = previous?.genHash.copy() ?? createHash('sha256');
      const stepTimes = new Map(previous?.stepTimes);
      const userStepIndices = previous?.userStepIndices.slice() ?? [];
      const stepUsageCandidates = previous?.stepUsageCandidates.slice() ?? [];
      const stepRows = lastStepIdx === null
        ? db.prepare(`${stepQuery} ORDER BY idx`).all()
        : db.prepare(`${stepQuery} WHERE idx > ? ORDER BY idx`).all(lastStepIdx);
      hash = stepHash;
      for (const row of stepRows) {
        hashRow(row.idx, row.step_type, row.metadata);
        if (typeof row.idx !== 'number') continue;
        lastStepIdx = row.idx;
        if (row.step_type === USER_INPUT_STEP_TYPE) {
          userStepIndices.push(row.idx);
        }
        if (!(row.metadata instanceof Uint8Array)) continue;
        try {
          const metaMap = decodeProtoFields(row.metadata);
          const createdMs = protoMilliseconds(
            metaMap.get(1)?.[0] instanceof Uint8Array ? (metaMap.get(1)![0] as Uint8Array) : null,
          );
          if (createdMs !== null) {
            stepTimes.set(row.idx, createdMs);
            const rawStepUsage = metaMap.get(9)?.[0];
            if (rawStepUsage instanceof Uint8Array) {
              try {
                const u = decodeProtoFields(rawStepUsage);
                const inputTokens = Math.max(0, protoFirstNumber(u, 2, 0));
                const cacheReadTokens = Math.max(0, protoFirstNumber(u, 5, 0));
                const outputTokens = Math.max(0, protoFirstNumber(u, 3, 0));
                const thinkingTokens = Math.max(0, protoFirstNumber(u, 9, 0));
                const totalTokens = inputTokens + cacheReadTokens + outputTokens;
                const responseId = protoString(u, 7) || protoString(u, 11);
                if (totalTokens > 0 && responseId) {
                  const modelEnum = protoFirstNumber(u, 1, 0);
                  const model = KNOWN_MODEL_ENUMS.get(modelEnum) || (modelEnum ? `model-${modelEnum}` : 'unknown');
                  stepUsageCandidates.push({
                    id: responseId,
                    conversationId,
                    stepIndex: row.idx,
                    timestampMs: createdMs,
                    model,
                    inputTokens,
                    cacheReadTokens,
                    outputTokens,
                    thinkingTokens,
                    totalTokens,
                  });
                }
              } catch {
                // Ignore malformed step usage
              }
            }
          }
        } catch {
          // Ignore malformed step metadata
        }
      }

      const genRecords = previous?.genRecords.slice() ?? [];
      const genUsageIds = new Set(previous?.genUsageIds);
      let missingTimestampCount = previous?.missingTimestampCount ?? 0;
      let hasUnresolvedSteps = previous?.hasUnresolvedSteps ?? false;

      const genRows = lastGenIdx === null
        ? db.prepare(`${genQuery} ORDER BY idx`).all()
        : db.prepare(`${genQuery} WHERE idx > ? ORDER BY idx`).all(lastGenIdx);
      hash = genHash;
      for (const row of genRows) {
        hashRow(row.idx, row.data);
        if (typeof row.idx !== 'number') continue;
        lastGenIdx = row.idx;
        if (!(row.data instanceof Uint8Array)) continue;
        try {
          const gen = decodeProtoFields(row.data);
          const chat = protoNested(gen, 1);
          const usage = protoNested(chat, 4);
          const usageResponseId = protoString(usage, 7) || protoString(usage, 11);
          if (usageResponseId) genUsageIds.add(usageResponseId);
          const inputTokens = Math.max(0, protoFirstNumber(usage, 2, 0));
          const cacheReadTokens = Math.max(0, protoFirstNumber(usage, 5, 0));
          const outputTokens = Math.max(0, protoFirstNumber(usage, 3, 0));
          const thinkingTokens = Math.max(0, protoFirstNumber(usage, 9, 0));
          const totalTokens = inputTokens + cacheReadTokens + outputTokens;

          const modelEnum = protoFirstNumber(chat, 3, 0);
          const rawDisplay = protoString(chat, 21);
          const rawSlug = protoString(chat, 19);
          const modelName =
            rawDisplay ||
            rawSlug ||
            KNOWN_MODEL_ENUMS.get(modelEnum) ||
            (modelEnum ? `model-${modelEnum}` : '');

          if (!modelName && totalTokens === 0) continue;

          const stepIndices = decodeStepIndices(gen.get(2));
          const stepIndex = stepIndices.length > 0 ? Math.min(...stepIndices) : null;
          const timestamps = stepIndices
            .map((si) => stepTimes.get(si))
            .filter((t): t is number => typeof t === 'number' && Number.isFinite(t));
          if (timestamps.length < stepIndices.length) hasUnresolvedSteps = true;

          if (timestamps.length === 0) {
            if (totalTokens > 0) missingTimestampCount++;
            continue;
          }

          const timestampMs = Math.min(...timestamps);
          const requestId = extractRequestId(chat);
          if (requestId) genUsageIds.add(requestId);
          const executionId = protoString(gen, 4);
          const id = requestId || usageResponseId || `${conversationId}:${executionId}:${row.idx}:${timestampMs}`;

          genRecords.push({
            id,
            conversationId,
            stepIndex,
            timestampMs,
            model: modelName || 'unknown',
            ...(rawSlug ? { modelSlug: rawSlug } : {}),
            inputTokens,
            cacheReadTokens,
            outputTokens,
            thinkingTokens,
            totalTokens,
          });
        } catch {
          // Skip incomplete generation row
        }
      }

      // Include step-only LLM calls (e.g. context compaction step_type=23) not duplicated in gen_metadata
      const records = genRecords.slice();
      const seenIds = new Set(genUsageIds);
      for (const cand of stepUsageCandidates) {
        if (seenIds.has(cand.id)) continue;
        seenIds.add(cand.id);
        records.push(cand);
      }

      const result: ParsedDbData = {
        stamp,
        cascadeId,
        userStepIndices,
        stepTimes,
        records,
        missingTimestampCount,
        lastStepIdx,
        lastGenIdx,
        stepHash,
        genHash,
        genUsageIds,
        genRecords,
        stepUsageCandidates,
        hasUnresolvedSteps,
      };
      this.setCacheEntry(dbPath, result);
      const lastActivityMs = records.reduce((latest, record) => Math.max(latest, record.timestampMs), 0);
      this.indexFile(file, cascadeId, lastActivityMs);
      return result;
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close error
      }
    }
  }

  private collectAllFilesForConversation(
    DatabaseSync: DatabaseSyncConstructor,
    conversationId: string,
  ): ConversationFiles {
    if (!isValidConversationId(conversationId) || !existsSync(this.conversationsDir)) {
      return { primary: null, children: [] };
    }
    let files: DbFile[];
    try {
      ({ files } = this.listConversationFiles());
    } catch {
      return { primary: null, children: [] };
    }
    const primaryFile = files.find((file) => file.conversationId === conversationId);
    if (!primaryFile) return { primary: null, children: [] };
    let primary: ParsedDbData;
    try {
      primary = this.readConversationDb(DatabaseSync, primaryFile);
    } catch {
      return { primary: null, children: [] };
    }

    for (const file of files) {
      if (this.indexedFiles.get(file.path)?.stamp === file.stamp) continue;
      let db: SqliteDatabase | undefined;
      try {
        db = new DatabaseSync(file.path, { readOnly: true });
        db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000;');
        this.indexFile(file, this.readCascadeId(db, file.conversationId));
      } catch {
        this.unindexFile(file.path);
      } finally {
        db?.close();
      }
    }

    const children: ParsedDbData[] = [];
    const childPaths = this.childrenByCascadeId.get(conversationId);
    for (const file of files) {
      if (!childPaths?.has(file.path)) continue;
      try {
        const child = this.readConversationDb(DatabaseSync, file);
        if (child.cascadeId === conversationId) children.push(child);
      } catch {
        // Ignore unreadable child DBs.
      }
    }
    return { primary, children };
  }

  collectRecordsInRange(startMs: number, endMs: number): UsageRecord[] {
    const DatabaseSync = getDatabaseSync();
    if (!DatabaseSync || !existsSync(this.conversationsDir)) return [];
    let files: DbFile[];
    try {
      ({ files } = this.listConversationFiles());
    } catch {
      return [];
    }

    const records: UsageRecord[] = [];
    for (const file of files) {
      if (file.maxMtimeMs < startMs - 60_000) continue;
      try {
        for (const rec of this.readConversationDb(DatabaseSync, file).records) {
          if (rec.timestampMs > startMs && rec.timestampMs <= endMs) records.push(rec);
        }
      } catch {
        // Continue with the readable DBs.
      }
    }
    return records;
  }

  summarizeRange(
    preset: RangePreset,
    startMs: number,
    endMs: number,
    benchmarkEntries: ModelDialBenchmarkEntry[] = [],
    planKey: AntigravityPlanKey = 'pro',
    windowKind: QuotaWindowKind = '5h',
    calibration5hFactor = 1,
    skipExtras = false,
    calibrationWeeklyFactor = 1,
    poolCalibration?: PoolCalibration,
    customRates?: Record<string, CustomModelRate>,
    modelCalibration?: ModelCalibration,
  ): RangeUsageSummary {
    const pricingSource = `${GOOGLE_AI_STUDIO_PRICING_SOURCE} (核对 ${PRICING_VERIFIED_AT})`;
    const customRatesKey = customRates ? JSON.stringify(customRates) : '';
    if (customRatesKey !== this.lastCustomRatesKey) {
      this.lastCustomRatesKey = customRatesKey;
      this.heatmapCache = null;
    }
    const DatabaseSync = getDatabaseSync();

    if (!DatabaseSync) {
      return emptyUnavailableSummary(
        preset,
        startMs,
        endMs,
        '当前 Node 运行时不支持 node:sqlite，无法读取本机对话记录',
        pricingSource,
        planKey,
        windowKind,
      );
    }

    if (!existsSync(this.conversationsDir)) {
      return emptyUnavailableSummary(
        preset,
        startMs,
        endMs,
        `未找到本机对话记录目录 (${this.conversationsDir})`,
        pricingSource,
        planKey,
        windowKind,
      );
    }

    let files: DbFile[];
    let unreadableFiles: number;
    try {
      ({ files, unreadableFiles } = this.listConversationFiles());
    } catch {
      return emptyUnavailableSummary(
        preset,
        startMs,
        endMs,
        '无法读取本机对话记录目录',
        pricingSource,
        planKey,
        windowKind,
      );
    }

    const nowRefMs = Math.max(endMs, Date.now());
    const gridStartDate = new Date(nowRefMs);
    const curDow = gridStartDate.getDay(); // 0 (Sun) .. 6 (Sat)
    const diffToMon = curDow === 0 ? 6 : curDow - 1;
    gridStartDate.setHours(0, 0, 0, 0);
    gridStartDate.setDate(gridStartDate.getDate() - diffToMon - 31 * 7);
    const heatmapStartMs = gridStartDate.getTime();
    const fingerprint = skipExtras ? '' : JSON.stringify(files.map((file) => [file.conversationId, file.stamp]));
    const cachedHeatmap = !skipExtras && unreadableFiles === 0 &&
      this.heatmapCache?.startMs === heatmapStartMs &&
      this.heatmapCache.fingerprint === fingerprint &&
      nowRefMs >= this.heatmapCache.computedThroughMs &&
      nowRefMs < this.heatmapCache.validUntilMs
      ? this.heatmapCache
      : null;
    const buildHeatmap = !skipExtras && !cachedHeatmap;
    const heatmapCutoffMs = heatmapStartMs - 60_000;
    const rangeCutoffMs = startMs - 60_000;
    const nextDay = new Date(nowRefMs);
    nextDay.setHours(24, 0, 0, 0);
    let heatmapValidUntilMs = nextDay.getTime();

    const dedup = new Map<string, UsageRecord>();
    const heatmapDedup = new Map<string, UsageRecord>();
    const dbCascadeMap = new Map<string, string>();
    let scannedFiles = 0;
    let missingTimestampRecords = 0;

    for (const file of files) {
      const indexed = this.indexedFiles.get(file.path);
      const lastActivityMs = indexed?.stamp === file.stamp ? indexed.lastActivityMs : undefined;
      const scanRange = file.maxMtimeMs >= rangeCutoffMs ||
        (!skipExtras && file.maxMtimeMs >= heatmapCutoffMs && (lastActivityMs ?? Infinity) > startMs);
      const scanHeatmap = buildHeatmap && file.maxMtimeMs >= heatmapCutoffMs;
      if (!scanRange && !scanHeatmap) continue;
      try {
        const res = this.readConversationDb(DatabaseSync, file);
        scannedFiles++;
        dbCascadeMap.set(file.conversationId, res.cascadeId);
        missingTimestampRecords += res.missingTimestampCount;
        for (const rec of res.records) {
          if (scanRange && rec.timestampMs > startMs && rec.timestampMs <= endMs) {
            const existing = dedup.get(rec.id);
            if (!existing || rec.totalTokens > existing.totalTokens) dedup.set(rec.id, rec);
          }
          if (!scanHeatmap || rec.timestampMs < heatmapStartMs) continue;
          if (rec.timestampMs > nowRefMs) {
            heatmapValidUntilMs = Math.min(heatmapValidUntilMs, rec.timestampMs);
            continue;
          }
          const existing = heatmapDedup.get(rec.id);
          if (!existing || rec.totalTokens > existing.totalTokens) heatmapDedup.set(rec.id, rec);
        }
      } catch {
        unreadableFiles++;
      }
    }

    if (scannedFiles === 0 && unreadableFiles > 0) {
      return emptyUnavailableSummary(
        preset,
        startMs,
        endMs,
        `本机对话数据库读取失败 (${unreadableFiles} 个文件不可读)`,
        pricingSource,
        planKey,
        windowKind,
      );
    }

    const records = Array.from(dedup.values());
    const dateKeys = listLocalDatesInRange(startMs, endMs);
    const agg = aggregateRecords(records, dateKeys, customRates);
    const estimate5h = estimateQuotaUsage(agg.models, benchmarkEntries, planKey, '5h', records.length > 0, calibration5hFactor, poolCalibration, modelCalibration);
    const estimateWeekly = estimateQuotaUsage(agg.models, benchmarkEntries, planKey, 'weekly', records.length > 0, calibrationWeeklyFactor, poolCalibration, modelCalibration);
    const estimate = windowKind === 'weekly' ? estimateWeekly : estimate5h;

    if (skipExtras) {
      return {
        preset,
        startMs,
        endMs,
        status: records.length === 0 ? 'zero' : 'ok',
        unavailableReason: null,
        source: LOCAL_USAGE_SOURCE,
        totalRequests: records.length,
        inputTokens: agg.inputTokens,
        cacheReadTokens: agg.cacheReadTokens,
        outputTokens: agg.outputTokens,
        thinkingTokens: agg.thinkingTokens,
        totalTokens: agg.totalTokens,
        cacheHitPercent: agg.cacheHitPercent,
        apiEquivalentUsd: agg.apiEquivalentUsd,
        apiEquivalentStatus: agg.apiEquivalentStatus,
        apiPricingSource: pricingSource,
        unpricedModels: agg.unpricedModels,
        estimate,
        estimate5h,
        estimateWeekly,
        models: agg.models,
        dailyBuckets: agg.dailyBuckets,
        sparkline: [],
        heatmapBuckets: [],
        topConversations: [],
        scannedFiles,
        unreadableFiles,
        missingTimestampRecords,
      };
    }

    if (dateKeys.length > 1 && agg.dailyBuckets.length > 0) {
      const recordsByDay = new Map<string, UsageRecord[]>();
      for (const rec of records) {
        const dk = localDateKey(rec.timestampMs);
        const arr = recordsByDay.get(dk);
        if (arr) arr.push(rec);
        else recordsByDay.set(dk, [rec]);
      }
      for (const bucket of agg.dailyBuckets) {
        const dayRecs = recordsByDay.get(bucket.dateKey) ?? [];
        const dayAgg = dayRecs.length > 0 ? aggregateRecords(dayRecs, [], customRates) : null;
        const dayModels = dayAgg ? dayAgg.models : [];
        bucket.models = dayModels;
        bucket.thinkingTokens = dayAgg ? dayAgg.thinkingTokens : 0;
        bucket.estimate5h = estimateQuotaUsage(dayModels, benchmarkEntries, planKey, '5h', dayRecs.length > 0, calibration5hFactor, poolCalibration, modelCalibration);
        bucket.estimateWeekly = estimateQuotaUsage(dayModels, benchmarkEntries, planKey, 'weekly', dayRecs.length > 0, calibrationWeeklyFactor, poolCalibration, modelCalibration);
      }
    }

    // Build 16-bin sparkline across [startMs, endMs]
    const BIN_COUNT = 16;
    const spanMs = Math.max(1, endMs - startMs);
    const binRecords: UsageRecord[][] = Array.from({ length: BIN_COUNT }, () => []);
    for (const rec of records) {
      const rawIdx = Math.floor(((rec.timestampMs - startMs) / spanMs) * BIN_COUNT);
      const idx = Math.max(0, Math.min(BIN_COUNT - 1, rawIdx));
      binRecords[idx].push(rec);
    }
    const sparkline: SparklinePoint[] = binRecords.map((recs, idx) => {
      const bStart = startMs + Math.round((spanMs * idx) / BIN_COUNT);
      const bEnd = startMs + Math.round((spanMs * (idx + 1)) / BIN_COUNT);
      if (recs.length === 0) {
        return { startMs: bStart, endMs: bEnd, requestCount: 0, totalTokens: 0, apiEquivalentUsd: 0, estPercent: 0 };
      }
      const bAgg = aggregateRecords(recs, [], customRates);
      const bEst = estimateQuotaUsage(
        bAgg.models,
        benchmarkEntries,
        planKey,
        windowKind,
        true,
        windowKind === '5h' ? calibration5hFactor : calibrationWeeklyFactor,
        poolCalibration,
        modelCalibration,
      );
      const midPct =
        bEst.minPercent !== null && bEst.maxPercent !== null
          ? Number(((bEst.minPercent + bEst.maxPercent) / 2).toFixed(2))
          : 0;
      return {
        startMs: bStart,
        endMs: bEnd,
        requestCount: recs.length,
        totalTokens: bAgg.totalTokens,
        apiEquivalentUsd: bAgg.apiEquivalentUsd ?? 0,
        estPercent: midPct,
      };
    });

    let heatmapBuckets = cachedHeatmap?.buckets ?? [];
    if (buildHeatmap) {
      const heatmapKeys = listLocalDatesInRange(heatmapStartMs, nowRefMs);
      const heatmapMap = new Map<string, HeatmapBucket>();
      for (const dk of heatmapKeys) {
        heatmapMap.set(dk, { dateKey: dk, requestCount: 0, totalTokens: 0, apiEquivalentUsd: 0 });
      }
      for (const rec of heatmapDedup.values()) {
        const dk = localDateKey(rec.timestampMs);
        const hb = heatmapMap.get(dk);
        if (!hb) continue;
        hb.requestCount += 1;
        hb.totalTokens += rec.totalTokens;
        const eq = calculateApiEquivalentUsd(rec.model, rec.inputTokens, rec.cacheReadTokens, rec.outputTokens, customRates, rec.modelSlug);
        if (eq) {
          hb.apiEquivalentUsd += eq.usd;
        }
      }
      heatmapBuckets = Array.from(heatmapMap.values()).map((b) => ({
        ...b,
        apiEquivalentUsd: Number(b.apiEquivalentUsd.toFixed(4)),
      }));
      if (unreadableFiles === 0) {
        this.heatmapCache = {
          startMs: heatmapStartMs,
          fingerprint,
          computedThroughMs: nowRefMs,
          validUntilMs: heatmapValidUntilMs,
          buckets: heatmapBuckets,
        };
      }
    }

    const byRootConv = new Map<string, { recs: UsageRecord[]; totalTokens: number; lastActivityMs: number }>();
    for (const rec of records) {
      const rootId = dbCascadeMap.get(rec.conversationId) ?? rec.conversationId;
      const entry = byRootConv.get(rootId);
      if (entry) {
        entry.recs.push(rec);
        entry.totalTokens += rec.totalTokens;
        if (rec.timestampMs > entry.lastActivityMs) entry.lastActivityMs = rec.timestampMs;
      } else {
        byRootConv.set(rootId, { recs: [rec], totalTokens: rec.totalTokens, lastActivityMs: rec.timestampMs });
      }
    }
    const convTitles = this.loadConversationTitles(DatabaseSync);
    const topConversations: ConversationRankItem[] = Array.from(byRootConv.entries())
      .sort(([, a], [, b]) => b.totalTokens - a.totalTokens || b.lastActivityMs - a.lastActivityMs)
      .slice(0, 50)
      .map(([conversationId, entry]) => {
        const convAgg = aggregateRecords(entry.recs, [], customRates);
        return {
          conversationId,
          title: convTitles.get(conversationId),
          requestCount: entry.recs.length,
          totalTokens: convAgg.totalTokens,
          apiEquivalentUsd: convAgg.apiEquivalentUsd,
          apiEquivalentStatus: convAgg.apiEquivalentStatus,
          estimate5h: estimateQuotaUsage(convAgg.models, benchmarkEntries, planKey, '5h', true, calibration5hFactor, poolCalibration, modelCalibration),
          estimateWeekly: estimateQuotaUsage(convAgg.models, benchmarkEntries, planKey, 'weekly', true, calibrationWeeklyFactor, poolCalibration, modelCalibration),
          lastActivityMs: entry.lastActivityMs,
        };
      });

    return {
      preset,
      startMs,
      endMs,
      status: records.length === 0 ? 'zero' : 'ok',
      unavailableReason: null,
      source: LOCAL_USAGE_SOURCE,
      totalRequests: records.length,
      inputTokens: agg.inputTokens,
      cacheReadTokens: agg.cacheReadTokens,
      outputTokens: agg.outputTokens,
      thinkingTokens: agg.thinkingTokens,
      totalTokens: agg.totalTokens,
      cacheHitPercent: agg.cacheHitPercent,
      apiEquivalentUsd: agg.apiEquivalentUsd,
      apiEquivalentStatus: agg.apiEquivalentStatus,
      apiPricingSource: pricingSource,
      unpricedModels: agg.unpricedModels,
      estimate,
      estimate5h,
      estimateWeekly,
      models: agg.models,
      dailyBuckets: agg.dailyBuckets,
      sparkline,
      heatmapBuckets,
      topConversations,
      scannedFiles,
      unreadableFiles,
      missingTimestampRecords,
    };
  }

  summarizeConversation(
    conversationId: string,
    benchmarkEntries: ModelDialBenchmarkEntry[] = [],
    planKey: AntigravityPlanKey = 'pro',
    windowKind: QuotaWindowKind = '5h',
    displayMode: InlineDisplayMode = 'both',
    calibration5hFactor = 1,
    calibrationWeeklyFactor = 1,
    poolCalibration?: PoolCalibration,
    customRates?: Record<string, CustomModelRate>,
    modelCalibration?: ModelCalibration,
  ): ConversationUsageSummary {
    return this.summarizeConversationBundle(
      conversationId, [], benchmarkEntries, planKey, windowKind, displayMode,
      calibration5hFactor, calibrationWeeklyFactor, false, poolCalibration, customRates, modelCalibration,
    ).conversation;
  }

  summarizeConversationBundle(
    conversationId: string,
    turnIndices: number[] = [],
    benchmarkEntries: ModelDialBenchmarkEntry[] = [],
    planKey: AntigravityPlanKey = 'pro',
    windowKind: QuotaWindowKind = '5h',
    displayMode: InlineDisplayMode = 'both',
    calibration5hFactor = 1,
    calibrationWeeklyFactor = 1,
    includeAllTurns = false,
    poolCalibration?: PoolCalibration,
    customRates?: Record<string, CustomModelRate>,
    modelCalibration?: ModelCalibration,
  ): { conversation: ConversationUsageSummary; turns: TurnUsageSummary[] } {
    const DatabaseSync = getDatabaseSync();
    const files = DatabaseSync && isValidConversationId(conversationId)
      ? this.collectAllFilesForConversation(DatabaseSync, conversationId)
      : null;
    const effectiveStarts =
      files?.primary && files.primary.userStepIndices.length > 0
        ? files.primary.userStepIndices
        : files?.primary && (files.primary.records.length > 0 || files.children.some((c) => c.records.length > 0))
          ? [0]
          : [];
    const indices = includeAllTurns && turnIndices.length === 0
      ? effectiveStarts.map((_, index) => index)
      : turnIndices;
    return {
      conversation: this.buildConversationSummary(
        conversationId, files, benchmarkEntries, planKey, windowKind, displayMode,
        calibration5hFactor, calibrationWeeklyFactor, poolCalibration, customRates, modelCalibration,
      ),
      turns: this.buildTurnSummaries(
        indices, files, benchmarkEntries, planKey, windowKind, displayMode,
        calibration5hFactor, calibrationWeeklyFactor, poolCalibration, customRates, modelCalibration,
      ),
    };
  }

  private buildConversationSummary(
    conversationId: string,
    files: ConversationFiles | null,
    benchmarkEntries: ModelDialBenchmarkEntry[],
    planKey: AntigravityPlanKey,
    windowKind: QuotaWindowKind,
    displayMode: InlineDisplayMode,
    calibration5hFactor: number,
    calibrationWeeklyFactor: number,
    poolCalibration?: PoolCalibration,
    customRates?: Record<string, CustomModelRate>,
    modelCalibration?: ModelCalibration,
  ): ConversationUsageSummary {
    if (!files) {
      const u5 = unavailableEstimate(planKey, '5h', '无法读取会话数据库');
      const uw = unavailableEstimate(planKey, 'weekly', '无法读取会话数据库');
      return {
        conversationId,
        status: 'unavailable',
        unavailableReason: '无法读取会话数据库',
        requestCount: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        apiEquivalentUsd: null,
        apiEquivalentStatus: 'unavailable',
        unpricedModels: [],
        displayMode,
        estimate: windowKind === 'weekly' ? uw : u5,
        estimate5h: u5,
        estimateWeekly: uw,
        models: [],
      };
    }

    const { primary, children } = files;
    if (!primary) {
      const u5 = unavailableEstimate(planKey, '5h', '未找到会话记录');
      const uw = unavailableEstimate(planKey, 'weekly', '未找到会话记录');
      return {
        conversationId,
        status: 'unavailable',
        unavailableReason: '本机暂无该会话的统计数据库',
        requestCount: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        apiEquivalentUsd: null,
        apiEquivalentStatus: 'unavailable',
        unpricedModels: [],
        displayMode,
        estimate: windowKind === 'weekly' ? uw : u5,
        estimate5h: u5,
        estimateWeekly: uw,
        models: [],
      };
    }

    const dedup = new Map<string, UsageRecord>();
    for (const src of [primary, ...children]) {
      for (const rec of src.records) {
        if (!dedup.has(rec.id)) dedup.set(rec.id, rec);
      }
    }

    const records = Array.from(dedup.values());
    const agg = aggregateRecords(records, [], customRates);
    const estimate5h = estimateQuotaUsage(agg.models, benchmarkEntries, planKey, '5h', records.length > 0, calibration5hFactor, poolCalibration, modelCalibration);
    const estimateWeekly = estimateQuotaUsage(agg.models, benchmarkEntries, planKey, 'weekly', records.length > 0, calibrationWeeklyFactor, poolCalibration, modelCalibration);
    const contextAlert = computeContextAlert(agg.inputTokens, agg.cacheReadTokens, agg.totalTokens, estimateWeekly, true);

    const effectiveTurnStarts =
      primary.userStepIndices.length > 0
        ? [...primary.userStepIndices]
        : records.length > 0
          ? [0]
          : [];

    return {
      conversationId,
      status: records.length === 0 ? 'zero' : 'ok',
      unavailableReason: null,
      totalTurns: effectiveTurnStarts.length,
      turnStartStepIndices: effectiveTurnStarts,
      requestCount: records.length,
      inputTokens: agg.inputTokens,
      cacheReadTokens: agg.cacheReadTokens,
      outputTokens: agg.outputTokens,
      thinkingTokens: agg.thinkingTokens,
      totalTokens: agg.totalTokens,
      apiEquivalentUsd: agg.apiEquivalentUsd,
      apiEquivalentStatus: agg.apiEquivalentStatus,
      unpricedModels: agg.unpricedModels,
      displayMode,
      estimate: windowKind === 'weekly' ? estimateWeekly : estimate5h,
      estimate5h,
      estimateWeekly,
      models: agg.models,
      contextAlert,
    };
  }

  summarizeTurns(
    conversationId: string,
    turnIndices: number[],
    benchmarkEntries: ModelDialBenchmarkEntry[] = [],
    planKey: AntigravityPlanKey = 'pro',
    windowKind: QuotaWindowKind = '5h',
    displayMode: InlineDisplayMode = 'both',
    calibration5hFactor = 1,
    calibrationWeeklyFactor = 1,
    poolCalibration?: PoolCalibration,
    customRates?: Record<string, CustomModelRate>,
    modelCalibration?: ModelCalibration,
  ): TurnUsageSummary[] {
    const DatabaseSync = getDatabaseSync();
    const files = DatabaseSync && isValidConversationId(conversationId)
      ? this.collectAllFilesForConversation(DatabaseSync, conversationId)
      : null;
    return this.buildTurnSummaries(
      turnIndices, files, benchmarkEntries, planKey, windowKind, displayMode,
      calibration5hFactor, calibrationWeeklyFactor, poolCalibration, customRates, modelCalibration,
    );
  }

  private buildTurnSummaries(
    turnIndices: number[],
    files: ConversationFiles | null,
    benchmarkEntries: ModelDialBenchmarkEntry[],
    planKey: AntigravityPlanKey,
    windowKind: QuotaWindowKind,
    displayMode: InlineDisplayMode,
    calibration5hFactor: number,
    calibrationWeeklyFactor: number,
    poolCalibration?: PoolCalibration,
    customRates?: Record<string, CustomModelRate>,
    modelCalibration?: ModelCalibration,
  ): TurnUsageSummary[] {
    if (turnIndices.length === 0) return [];
    if (!files) {
      const u5 = unavailableEstimate(planKey, '5h', '无本机记录');
      const uw = unavailableEstimate(planKey, 'weekly', '无本机记录');
      return turnIndices.map((turnIndex) => ({
        turnIndex,
        status: 'unavailable',
        requestCount: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        apiEquivalentUsd: null,
        apiEquivalentStatus: 'unavailable',
        displayMode,
        estimate: windowKind === 'weekly' ? uw : u5,
        estimate5h: u5,
        estimateWeekly: uw,
      }));
    }

    const { primary, children } = files;
    const hasAnyRecords = Boolean(
      primary && (primary.records.length > 0 || children.some((c) => c.records.length > 0)),
    );
    const starts =
      primary && primary.userStepIndices.length > 0
        ? primary.userStepIndices
        : hasAnyRecords
          ? [0]
          : [];
    if (!primary || starts.length === 0) {
      const u5 = unavailableEstimate(planKey, '5h', '无轮次记录');
      const uw = unavailableEstimate(planKey, 'weekly', '无轮次记录');
      return turnIndices.map((turnIndex) => ({
        turnIndex,
        status: 'unavailable',
        requestCount: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        apiEquivalentUsd: null,
        apiEquivalentStatus: 'unavailable',
        displayMode,
        estimate: windowKind === 'weekly' ? uw : u5,
        estimate5h: u5,
        estimateWeekly: uw,
      }));
    }

    const turnRecords = new Map<number, Map<string, UsageRecord>>();
    const subStatsByTurn = new Map<number, { tokens: number; requests: number }>();
    for (let i = 0; i < starts.length; i++) {
      turnRecords.set(i, new Map());
      subStatsByTurn.set(i, { tokens: 0, requests: 0 });
    }

    const turnStartTimes = starts.map((s) => primary.stepTimes.get(s) ?? 0);

    const assignTurnByTimestamp = (timestampMs: number): number => {
      for (let i = turnStartTimes.length - 1; i >= 0; i--) {
        if (turnStartTimes[i] > 0 && timestampMs >= turnStartTimes[i]) {
          return i;
        }
      }
      return starts.length > 0 ? 0 : -1;
    };

    const assignPrimaryTurn = (rec: UsageRecord): number => {
      if (rec.stepIndex !== null) {
        for (let i = starts.length - 1; i >= 0; i--) {
          if (rec.stepIndex >= starts[i]) return i;
        }
        // System/trigger step before the first explicit user_input belongs to turn 0
        return 0;
      }
      return assignTurnByTimestamp(rec.timestampMs);
    };

    for (const rec of primary.records) {
      const ti = assignPrimaryTurn(rec);
      if (ti >= 0) {
        const map = turnRecords.get(ti)!;
        if (!map.has(rec.id)) map.set(rec.id, rec);
      }
    }

    if (children.length > 0) {
      for (const child of children) {
        for (const rec of child.records) {
          const ti = assignTurnByTimestamp(rec.timestampMs);
          if (ti >= 0) {
            const map = turnRecords.get(ti)!;
            if (!map.has(rec.id)) {
              map.set(rec.id, rec);
              const sub = subStatsByTurn.get(ti)!;
              sub.tokens += rec.totalTokens;
              sub.requests += 1;
            }
          }
        }
      }
    }

    return turnIndices.map((turnIndex) => {
      const recMap = turnRecords.get(turnIndex);
      if (!recMap) {
        const u5 = unavailableEstimate(planKey, '5h', '无匹配轮次');
        const uw = unavailableEstimate(planKey, 'weekly', '无匹配轮次');
        return {
          turnIndex,
          status: 'unavailable',
          requestCount: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          cacheHitPercent: null,
          subagentTokens: 0,
          subagentRequests: 0,
          models: [],
          apiEquivalentUsd: null,
          apiEquivalentStatus: 'unavailable',
          displayMode,
          estimate: windowKind === 'weekly' ? uw : u5,
          estimate5h: u5,
          estimateWeekly: uw,
        };
      }
      const records = Array.from(recMap.values());
      const agg = aggregateRecords(records, [], customRates);
      const sub = subStatsByTurn.get(turnIndex) ?? { tokens: 0, requests: 0 };
      const estimate5h = estimateQuotaUsage(agg.models, benchmarkEntries, planKey, '5h', records.length > 0, calibration5hFactor, poolCalibration, modelCalibration);
      const estimateWeekly = estimateQuotaUsage(agg.models, benchmarkEntries, planKey, 'weekly', records.length > 0, calibrationWeeklyFactor, poolCalibration, modelCalibration);
      const contextAlert = computeContextAlert(agg.inputTokens, agg.cacheReadTokens, agg.totalTokens, estimateWeekly, false);
      return {
        turnIndex,
        status: records.length === 0 ? 'zero' : 'complete',
        requestCount: records.length,
        inputTokens: agg.inputTokens,
        cacheReadTokens: agg.cacheReadTokens,
        outputTokens: agg.outputTokens,
        thinkingTokens: agg.thinkingTokens,
        totalTokens: agg.totalTokens,
        cacheHitPercent: agg.cacheHitPercent,
        subagentTokens: sub.tokens,
        subagentRequests: sub.requests,
        models: agg.models,
        apiEquivalentUsd: agg.apiEquivalentUsd,
        apiEquivalentStatus: agg.apiEquivalentStatus,
        displayMode,
        estimate: windowKind === 'weekly' ? estimateWeekly : estimate5h,
        estimate5h,
        estimateWeekly,
        contextAlert,
      };
    });
  }
}

function computeContextAlert(
  inputTokens: number,
  cacheReadTokens: number,
  totalTokens: number,
  estimateWeekly: QuotaEstimateResult,
  isConversation: boolean,
): ContextAlertKind | null {
  const weeklyMax = estimateWeekly.maxPercent ?? 0;
  const burnCutoff = isConversation ? 25 : 5;
  const tokCutoff = isConversation ? 30_000_000 : 8_000_000;
  if (((estimateWeekly.status === 'ok' || estimateWeekly.status === 'partial') && weeklyMax >= burnCutoff) || totalTokens >= tokCutoff) {
    return 'high_turn_burn';
  }
  const totalIn = inputTokens + cacheReadTokens;
  const cacheFloor = isConversation ? 1_000_000 : 500_000;
  if (totalIn >= cacheFloor && cacheReadTokens / totalIn < 0.25) {
    return 'low_cache_hit';
  }
  return null;
}

function unavailableEstimate(
  planKey: AntigravityPlanKey,
  windowKind: QuotaWindowKind,
  reason: string,
): QuotaEstimateResult {
  return {
    status: 'unavailable',
    minPercent: null,
    maxPercent: null,
    tokenPercent: null,
    apiPercent: null,
    isIndirect: false,
    isIncomplete: true,
    unbenchmarkedModels: [],
    planKey,
    windowKind,
    basisNote: reason,
  };
}

function emptyUnavailableSummary(
  preset: RangePreset,
  startMs: number,
  endMs: number,
  reason: string,
  pricingSource: string,
  planKey: AntigravityPlanKey,
  windowKind: QuotaWindowKind,
): RangeUsageSummary {
  const est5h = unavailableEstimate(planKey, '5h', reason);
  const estWeekly = unavailableEstimate(planKey, 'weekly', reason);
  return {
    preset,
    startMs,
    endMs,
    status: 'unavailable',
    unavailableReason: reason,
    source: LOCAL_USAGE_SOURCE,
    totalRequests: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
    cacheHitPercent: null,
    apiEquivalentUsd: null,
    apiEquivalentStatus: 'unavailable',
    apiPricingSource: pricingSource,
    unpricedModels: [],
    estimate: windowKind === 'weekly' ? estWeekly : est5h,
    estimate5h: est5h,
    estimateWeekly: estWeekly,
    models: [],
    dailyBuckets: [],
    sparkline: [],
    heatmapBuckets: [],
    topConversations: [],
    scannedFiles: 0,
    unreadableFiles: 0,
    missingTimestampRecords: 0,
  };
}
