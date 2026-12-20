export type RangePreset = '10m' | 'today' | 'week' | '30d' | 'custom';
export type AntigravityPlanKey = 'pro' | 'ultra5x' | 'ultra20x';
export type QuotaWindowKind = '5h' | 'weekly';
export type InlineDisplayMode = '5h' | 'weekly' | 'both';
export type UiLocale = 'auto' | 'zh' | 'en';
export type CdpDiagnosticStatus = 'connected' | 'no_port' | 'port_unreachable' | 'no_target' | 'disabled';
export type ContextAlertKind = 'high_turn_burn' | 'low_cache_hit';

export interface CustomModelRate {
  inputPerMillionUsd: number;
  cacheReadPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export interface CdpDiagnostics {
  status: CdpDiagnosticStatus;
  port: number | null;
  targetUrl: string | null;
  detail: string | null;
}

export interface PeriodComparison {
  currentTokens: number;
  prevTokens: number;
  deltaPercent: number | null;
  currentUsd: number | null;
  prevUsd: number | null;
  currentRequests: number;
  prevRequests: number;
  estimateWeekly?: QuotaEstimateResult;
}

export interface QuotaModelItem {
  label: string;
  modelId: string;
  remainingFraction: number | null;
  remainingPercent: number | null;
  resetTimeIso: string | null;
  resetTimeMs: number | null;
}

export interface QuotaGroup {
  key: string;
  label: string;
  remainingFraction: number | null;
  remainingPercent: number | null;
  resetTimeIso: string | null;
  resetTimeMs: number | null;
  models: QuotaModelItem[];
}

export interface AccountIdentity {
  accountHash: string;
  email: string;
  name: string;
  planName: string;
  tierName: string;
  availablePromptCredits: number | null;
  availableFlowCredits: number | null;
}

export type QuotaReadStatus = 'ok' | 'stale' | 'unavailable';

export interface QuotaSnapshot {
  status: QuotaReadStatus;
  fetchedAtMs: number;
  lastSuccessAtMs: number | null;
  source: string;
  errorMessage: string | null;
  guidance: string | null;
  accountChanged: boolean;
  unauthenticated?: boolean;
  account: AccountIdentity | null;
  groups: QuotaGroup[];
}

export interface QuotaSample {
  tsMs: number;
  groupKey: string;
  groupLabel: string;
  remainingPercent: number;
  resetTimeMs: number | null;
  sessionSeq: number;
}

export interface CycleSegment {
  index: number;
  startMs: number;
  endMs: number;
  startPercent: number;
  endPercent: number;
  deltaPp: number;
  resetTimeMs: number | null;
  sampleCount: number;
  isPartial: boolean;
}

export interface GroupRangeDelta {
  groupKey: string;
  groupLabel: string;
  status: 'ok' | 'partial' | 'unavailable';
  deltaPp: number | null;
  sampleCount: number;
  isPartial: boolean;
  partialReasons: string[];
  segments: CycleSegment[];
  source: string;
}

export interface ModelDialBenchmarkEntry {
  id: string;
  planKey: AntigravityPlanKey;
  planLabel: string;
  modelKey: string;
  modelName: string;
  weeklyTokens: number | null;
  weeklyApiUsd: number | null;
  fiveHourTokens: number | null;
  fiveHourApiUsd: number | null;
  sourceUrl: string;
}

export interface ModelDialCatalogSnapshot {
  status: 'live' | 'cached' | 'snapshot' | 'error';
  lastSuccessAtIso: string | null;
  lastAttemptAtIso: string | null;
  sourceUrl: string;
  chunkUrl: string | null;
  errorMessage: string | null;
  entries: ModelDialBenchmarkEntry[];
}

export interface QuotaEstimateResult {
  status: 'ok' | 'partial' | 'zero' | 'unavailable';
  minPercent: number | null;
  maxPercent: number | null;
  tokenPercent: number | null;
  apiPercent: number | null;
  isIndirect: boolean;
  isIncomplete: boolean;
  unbenchmarkedModels: string[];
  planKey: AntigravityPlanKey;
  windowKind: QuotaWindowKind;
  basisNote: string;
}

export interface UsageRecord {
  id: string;
  conversationId: string;
  stepIndex: number | null;
  timestampMs: number;
  model: string;
  modelSlug?: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
}

export interface ModelUsageSummary {
  model: string;
  modelSlug?: string;
  requestCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  cacheHitPercent: number | null;
  apiEquivalentUsd: number | null;
  pricingStatus: 'priced' | 'unpriced';
  pricingSource: string | null;
}

export interface DailyUsageBucket {
  dateKey: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens?: number;
  totalTokens: number;
  requestCount?: number;
  pricedRequestCount?: number;
  apiEquivalentUsd: number | null;
  isPartialPricing: boolean;
  models?: ModelUsageSummary[];
  estimate5h?: QuotaEstimateResult;
  estimateWeekly?: QuotaEstimateResult;
}

export interface SparklinePoint {
  startMs: number;
  endMs: number;
  requestCount: number;
  totalTokens: number;
  apiEquivalentUsd: number;
  estPercent: number;
}

export interface HeatmapBucket {
  dateKey: string;
  requestCount: number;
  totalTokens: number;
  apiEquivalentUsd: number;
}

export interface ConversationRankItem {
  conversationId: string;
  title?: string;
  requestCount: number;
  totalTokens: number;
  apiEquivalentUsd: number | null;
  apiEquivalentStatus: 'ok' | 'partial' | 'zero' | 'unavailable';
  estimate5h: QuotaEstimateResult;
  estimateWeekly: QuotaEstimateResult;
  lastActivityMs: number;
}

export interface RangeUsageSummary {
  preset: RangePreset;
  startMs: number;
  endMs: number;
  status: 'ok' | 'zero' | 'unavailable';
  unavailableReason: string | null;
  source: string;
  totalRequests: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  cacheHitPercent: number | null;
  apiEquivalentUsd: number | null;
  apiEquivalentStatus: 'ok' | 'partial' | 'zero' | 'unavailable';
  apiPricingSource: string;
  unpricedModels: string[];
  estimate: QuotaEstimateResult;
  estimate5h: QuotaEstimateResult;
  estimateWeekly: QuotaEstimateResult;
  models: ModelUsageSummary[];
  dailyBuckets: DailyUsageBucket[];
  sparkline: SparklinePoint[];
  heatmapBuckets: HeatmapBucket[];
  topConversations: ConversationRankItem[];
  scannedFiles: number;
  unreadableFiles: number;
  missingTimestampRecords: number;
}

export interface ConversationUsageSummary {
  conversationId: string;
  status: 'ok' | 'zero' | 'unavailable';
  unavailableReason: string | null;
  totalTurns?: number;
  turnStartStepIndices?: number[];
  requestCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens?: number;
  totalTokens: number;
  apiEquivalentUsd: number | null;
  apiEquivalentStatus: 'ok' | 'partial' | 'zero' | 'unavailable';
  unpricedModels: string[];
  displayMode: InlineDisplayMode;
  estimate: QuotaEstimateResult;
  estimate5h: QuotaEstimateResult;
  estimateWeekly: QuotaEstimateResult;
  models: ModelUsageSummary[];
  contextAlert?: ContextAlertKind | null;
}

export interface TurnUsageSummary {
  turnIndex: number;
  status: 'complete' | 'running' | 'zero' | 'unavailable';
  requestCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  thinkingTokens?: number;
  totalTokens: number;
  cacheHitPercent?: number | null;
  subagentTokens?: number;
  subagentRequests?: number;
  models?: ModelUsageSummary[];
  apiEquivalentUsd: number | null;
  apiEquivalentStatus: 'ok' | 'partial' | 'zero' | 'unavailable';
  displayMode: InlineDisplayMode;
  estimate: QuotaEstimateResult;
  estimate5h: QuotaEstimateResult;
  estimateWeekly: QuotaEstimateResult;
  contextAlert?: ContextAlertKind | null;
}

export interface UserPreferences {
  planKey: AntigravityPlanKey | null;
  windowKind: QuotaWindowKind;
  inlineDisplayMode: InlineDisplayMode;
  lowQuotaThreshold?: number;
  locale?: UiLocale;
  calibrationResetAtMs?: number;
  customModelRates?: Record<string, CustomModelRate>;
}

export interface QuotaBurnEstimate {
  groupKey: string;
  burnRatePpPerHour: number | null;
  etaMinutes: number | null;
  isLow: boolean;
}

export interface QuotaTimelinePoint {
  tsMs: number;
  remainingPercent: number;
  isReset?: boolean;
}

export interface QuotaTimelineSeries {
  groupKey: string;
  groupLabel: string;
  points: QuotaTimelinePoint[];
}

export interface ModelCalibrationFactor {
  factor5h: number;
  factorWeekly: number;
  observedPp: number;
}

export interface CalibrationSampleRecord {
  groupKey: string;
  groupLabel: string;
  windowKind: QuotaWindowKind;
  startMs: number;
  endMs: number;
  observedPp: number;
  predictedPp: number;
  calibratedPp?: number;
  ratio: number;
}

export interface SidebarQuotaSummary {
  status: QuotaReadStatus;
  minRemainingPercent: number | null;
  lowQuotaThreshold: number;
  isLow: boolean;
  locale: UiLocale;
  update?: {
    hasUpdate: boolean;
    latestVersion: string | null;
  };
  groups: Array<{
    key: string;
    label: string;
    remainingPercent: number | null;
    resetTimeMs: number | null;
    etaMinutes: number | null;
    isLow: boolean;
  }>;
}

export interface UpdateStateSnapshot {
  status: 'idle' | 'up_to_date' | 'update_available' | 'updated' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseUrl: string;
  assetName: string | null;
  assetUrl: string | null;
  checkedAtIso: string | null;
  message: string | null;
}

export interface UsageDashboardPayload {
  pluginVersion: string;
  generatedAtMs: number;
  range: {
    preset: RangePreset;
    startMs: number;
    endMs: number;
  };
  preferences: UserPreferences;
  detectedPlanKey: AntigravityPlanKey;
  quota: QuotaSnapshot;
  quotaDeltas: GroupRangeDelta[];
  quotaBurns?: Record<string, QuotaBurnEstimate>;
  quotaTimeline?: QuotaTimelineSeries[];
  localUsage: RangeUsageSummary;
  modelDial: ModelDialCatalogSnapshot;
  calibration?: {
    factor5h: number;
    observedPp: number;
    segmentCount: number;
    factorWeekly?: number;
    observedWeeklyPp?: number;
    weeklySegmentCount?: number;
    byPool?: Record<string, { factor5h: number; factorWeekly: number; observedPp: number; segmentCount: number }>;
    byModel?: Record<string, ModelCalibrationFactor>;
    maePp?: number | null;
    medianRelErrorPct?: number | null;
    records?: CalibrationSampleRecord[];
    resetAtMs?: number;
  };
  update?: UpdateStateSnapshot;
  cdpAttached?: boolean;
  cdpDiagnostics?: CdpDiagnostics;
  weekComparison?: PeriodComparison;
  hasMultipleAccounts?: boolean;
}
