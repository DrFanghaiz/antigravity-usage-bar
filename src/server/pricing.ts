export interface ModelPriceRate {
  modelPrefix: string;
  inputPerMillionUsd: number;
  cacheReadPerMillionUsd: number;
  outputPerMillionUsd: number;
  source: string;
  verifiedAt: string;
}

export interface CustomModelRate {
  inputPerMillionUsd: number;
  cacheReadPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export const GOOGLE_AI_STUDIO_PRICING_SOURCE = 'https://aistudio.google.com/docs/pricing';
export const ANTHROPIC_PRICING_SOURCE = 'https://www.anthropic.com/pricing';
export const PRICING_VERIFIED_AT = '2026-12-02';

/**
 * Verified public Standard API rates (USD per 1M tokens).
 * Models without verified public rates are explicitly left unpriced.
 */
export const PUBLIC_MODEL_RATES: ModelPriceRate[] = [
  {
    modelPrefix: 'gemini-4-carbon',
    inputPerMillionUsd: 4.0,
    cacheReadPerMillionUsd: 0.2,
    outputPerMillionUsd: 20.0,
    source: GOOGLE_AI_STUDIO_PRICING_SOURCE,
    verifiedAt: PRICING_VERIFIED_AT,
  },
  {
    modelPrefix: 'gemini-4-argon',
    inputPerMillionUsd: 4.0,
    cacheReadPerMillionUsd: 0.2,
    outputPerMillionUsd: 20.0,
    source: GOOGLE_AI_STUDIO_PRICING_SOURCE,
    verifiedAt: PRICING_VERIFIED_AT,
  },
  {
    modelPrefix: 'gemini-4-neon',
    inputPerMillionUsd: 3.0,
    cacheReadPerMillionUsd: 0.15,
    outputPerMillionUsd: 15.0,
    source: GOOGLE_AI_STUDIO_PRICING_SOURCE,
    verifiedAt: PRICING_VERIFIED_AT,
  },
  {
    modelPrefix: 'gemini-4-hydrogen',
    inputPerMillionUsd: 1.5,
    cacheReadPerMillionUsd: 0.075,
    outputPerMillionUsd: 7.5,
    source: GOOGLE_AI_STUDIO_PRICING_SOURCE,
    verifiedAt: PRICING_VERIFIED_AT,
  },
  {
    modelPrefix: 'gemini-4-helium',
    inputPerMillionUsd: 1.5,
    cacheReadPerMillionUsd: 0.075,
    outputPerMillionUsd: 7.5,
    source: GOOGLE_AI_STUDIO_PRICING_SOURCE,
    verifiedAt: '2026-12-19',
  },
  {
    modelPrefix: 'gemini-3-8-flash',
    inputPerMillionUsd: 0.75,
    cacheReadPerMillionUsd: 0.075,
    outputPerMillionUsd: 3.75,
    source: GOOGLE_AI_STUDIO_PRICING_SOURCE,
    verifiedAt: PRICING_VERIFIED_AT,
  },
  {
    modelPrefix: 'gemini-3-1-pro',
    inputPerMillionUsd: 2.0,
    cacheReadPerMillionUsd: 0.2,
    outputPerMillionUsd: 12.0,
    source: GOOGLE_AI_STUDIO_PRICING_SOURCE,
    verifiedAt: PRICING_VERIFIED_AT,
  },
  {
    modelPrefix: 'claude-opus-5-5',
    inputPerMillionUsd: 4.0,
    cacheReadPerMillionUsd: 0.2,
    outputPerMillionUsd: 20.0,
    source: ANTHROPIC_PRICING_SOURCE,
    verifiedAt: '2026-12-19',
  },
  {
    modelPrefix: 'claude-sonnet-5-5',
    inputPerMillionUsd: 2.0,
    cacheReadPerMillionUsd: 0.1,
    outputPerMillionUsd: 10.0,
    source: ANTHROPIC_PRICING_SOURCE,
    verifiedAt: '2026-12-19',
  },
  {
    modelPrefix: 'claude-opus-4-6',
    inputPerMillionUsd: 5.0,
    cacheReadPerMillionUsd: 0.5,
    outputPerMillionUsd: 25.0,
    source: ANTHROPIC_PRICING_SOURCE,
    verifiedAt: PRICING_VERIFIED_AT,
  },
  {
    modelPrefix: 'claude-sonnet-4-6',
    inputPerMillionUsd: 3.0,
    cacheReadPerMillionUsd: 0.3,
    outputPerMillionUsd: 15.0,
    source: ANTHROPIC_PRICING_SOURCE,
    verifiedAt: PRICING_VERIFIED_AT,
  },
];

export function normalizeModelKey(label: string): string {
  const raw = String(label || '').trim();
  if (/orchestrator/i.test(raw)) {
    if (/helium/i.test(raw)) return 'gemini-4-helium';
    if (/hydrogen/i.test(raw)) return 'gemini-4-hydrogen';
    if (/neon/i.test(raw)) return 'gemini-4-neon';
    if (/argon/i.test(raw)) return 'gemini-4-argon';
    if (/carbon/i.test(raw)) return 'gemini-4-carbon';
  }
  const slug = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/[.\s]+/g, '-')
    .replace(/-+/g, '-');
  const codenameMatch = slug.match(/^gemini-(?:4-)?(carbon|argon|neon|hydrogen|helium)(?:-|$)/);
  if (codenameMatch) {
    return `gemini-4-${codenameMatch[1]}`;
  }
  return slug;
}

export function findPublicRate(
  modelLabel: string,
  customRates?: Record<string, CustomModelRate>,
): ModelPriceRate | null {
  const key = normalizeModelKey(modelLabel);
  if (!key) return null;
  if (customRates) {
    const custom = customRates[key] ?? customRates[modelLabel];
    if (
      custom &&
      Number.isFinite(custom.inputPerMillionUsd) &&
      Number.isFinite(custom.cacheReadPerMillionUsd) &&
      Number.isFinite(custom.outputPerMillionUsd)
    ) {
      return {
        modelPrefix: key,
        inputPerMillionUsd: Math.max(0, custom.inputPerMillionUsd),
        cacheReadPerMillionUsd: Math.max(0, custom.cacheReadPerMillionUsd),
        outputPerMillionUsd: Math.max(0, custom.outputPerMillionUsd),
        source: 'Custom Rate',
        verifiedAt: 'user',
      };
    }
  }
  // Orchestrator / unverified partner models without an explicit public price remain unpriced.
  for (const rate of PUBLIC_MODEL_RATES) {
    if (key === rate.modelPrefix || key.startsWith(`${rate.modelPrefix}-`)) {
      return rate;
    }
  }
  return null;
}

export function calculateApiEquivalentUsd(
  modelLabel: string,
  inputTokens: number,
  cacheReadTokens: number,
  outputTokens: number,
  customRates?: Record<string, CustomModelRate>,
): { usd: number; source: string } | null {
  const rate = findPublicRate(modelLabel, customRates);
  if (!rate) return null;
  const usd =
    (Math.max(0, inputTokens) * rate.inputPerMillionUsd +
      Math.max(0, cacheReadTokens) * rate.cacheReadPerMillionUsd +
      Math.max(0, outputTokens) * rate.outputPerMillionUsd) /
    1_000_000;
  return {
    usd,
    source: rate.verifiedAt === 'user' ? 'Custom Rate' : `${rate.source} (${rate.verifiedAt})`,
  };
}
