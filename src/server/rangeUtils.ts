import type { RangePreset } from '../shared/types.js';

export function resolveRangeWindow(
  preset: RangePreset,
  nowMs = Date.now(),
  customStartMs?: number,
  customEndMs?: number,
): { preset: RangePreset; startMs: number; endMs: number } {
  if (preset === '10m') {
    return {
      preset: '10m',
      startMs: nowMs - 10 * 60 * 1000,
      endMs: nowMs,
    };
  }

  if (preset === 'today') {
    const start = new Date(nowMs);
    start.setHours(0, 0, 0, 0);
    return {
      preset: 'today',
      startMs: start.getTime(),
      endMs: nowMs,
    };
  }

  if (preset === 'week') {
    const d = new Date(nowMs);
    const day = d.getDay(); // 0 (Sun) .. 6 (Sat)
    const diffToMonday = day === 0 ? 6 : day - 1;
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - diffToMonday);
    return {
      preset: 'week',
      startMs: d.getTime(),
      endMs: nowMs,
    };
  }

  if (preset === '30d') {
    const d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - 29);
    return {
      preset: '30d',
      startMs: d.getTime(),
      endMs: nowMs,
    };
  }

  // Custom range: validate and clamp
  const safeEnd =
    typeof customEndMs === 'number' && Number.isFinite(customEndMs) ? Math.min(customEndMs, nowMs) : nowMs;
  const safeStart =
    typeof customStartMs === 'number' && Number.isFinite(customStartMs)
      ? Math.min(customStartMs, safeEnd)
      : safeEnd - 60 * 60 * 1000;

  return {
    preset: 'custom',
    startMs: safeStart,
    endMs: safeEnd,
  };
}
