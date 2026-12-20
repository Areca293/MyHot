import { sha256 } from "../lib/ids.ts";

const STAGGER_MAX_EARLY_MS = 5 * 60_000;
const STAGGER_MAX_LATE_MS = 180 * 60_000;

/**
 * Deterministic phase inside [0, intervalMs) for a source, so sources sharing an interval spread
 * across the full polling cycle instead of waking up in the same minute.
 */
export function sourcePhaseMs(key: string, intervalMinutes: number): number {
  const minutes = Math.max(1, Math.round(intervalMinutes));
  if (minutes <= 1) return 0;
  const intervalMs = minutes * 60_000;
  return parseInt(sha256(key).slice(0, 8), 16) % intervalMs;
}

/**
 * Evenly spaced cohort phase for batched Twitter accounts: groups accounts into a small number of
 * synchronized cohorts across their polling window (e.g. 6 cohorts spaced 2h apart across 12h) so
 * BrightData/Weir search batching stays intact while preventing all accounts from bursting at once.
 */
export function twitterCohortPhaseMs(sourceId: string, intervalMinutes: number): number {
  const minutes = Math.max(1, Math.round(intervalMinutes));
  if (minutes <= 1) return 0;
  const cohorts = minutes >= 360 ? 6 : minutes >= 120 ? 4 : 2;
  const cohort = parseInt(sha256(sourceId).slice(0, 8), 16) % cohorts;
  return Math.floor((cohort * minutes * 60_000) / cohorts);
}

/**
 * Computes the next scheduled fetch time, smoothly converging each source onto its deterministic
 * phase slot `k * intervalMs + phaseMs`.
 *
 * - Never pulls earlier than min(5m, 15% of interval), preserving cadence floors and absorbing
 *   1-minute cron ticks plus normal fetch duration without losing phase lock.
 * - Steps forward at most min(180m, 25% of interval) per cycle so clumped sources fan out across
 *   the full interval within a few runs without skipping a cycle.
 */
export function nextStaggeredFetchAt(key: string, intervalMinutes: number, nowMs = Date.now(), explicitPhaseMs?: number): Date {
  const minutes = Math.max(1, Math.round(intervalMinutes));
  const intervalMs = minutes * 60_000;
  const rawNext = nowMs + intervalMs;
  if (minutes <= 1) return new Date(rawNext);
  const phase = explicitPhaseMs !== undefined
    ? ((explicitPhaseMs % intervalMs) + intervalMs) % intervalMs
    : sourcePhaseMs(key, minutes);
  const rem = ((rawNext - phase) % intervalMs + intervalMs) % intervalMs;
  const maxEarlyMs = Math.min(STAGGER_MAX_EARLY_MS, Math.floor(intervalMs * 0.15));
  if (rem <= maxEarlyMs) return new Date(rawNext - rem);
  const forward = intervalMs - rem;
  const maxLateMs = Math.min(STAGGER_MAX_LATE_MS, Math.floor(intervalMs * 0.25));
  return new Date(rawNext + Math.min(forward, maxLateMs));
}
