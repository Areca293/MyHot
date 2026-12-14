import { addDays, beijingAt, beijingDate, BEIJING_TIMEZONE } from "@aihot/contracts/time";
import { sql } from "../db.ts";

const DAY = sql`(f.started_at AT TIME ZONE ${BEIJING_TIMEZONE})::date`;
const PROVIDER = sql`coalesce(f.detail->>'failureScope' = 'provider', false)`;
const BUDGET = sql`(coalesce(f.detail->>'failureScope' = 'budget', false) OR coalesce(f.error, '') ~* '^Budget for .* exhausted')`;
const MEASURED = sql`(f.status IN ('ok','failed') AND f.finished_at >= f.started_at
  AND NOT coalesce(f.detail->>'notModified' = 'true', false)
  AND NOT coalesce(f.detail->>'unmeasured' = 'true', false))`;
export const FETCH_STAT_COLUMNS = sql`
  count(*) FILTER (WHERE f.status = 'ok') + coalesce(sum((f.detail->>'skippedOk')::integer)
    FILTER (WHERE f.status IN ('ok','failed')), 0) AS fetch_ok,
  count(*) FILTER (WHERE f.status = 'failed' AND NOT ${PROVIDER} AND NOT ${BUDGET}) AS fetch_failed,
  count(*) FILTER (WHERE f.status IN ('failed','skipped') AND ${PROVIDER}) AS fetch_provider_failed,
  count(*) FILTER (WHERE f.status IN ('failed','skipped') AND ${BUDGET}) AS fetch_budget,
  count(*) FILTER (WHERE f.status = 'ok' AND f.detail->>'notModified' = 'true') +
    coalesce(sum((f.detail->>'skipped304')::integer) FILTER (WHERE f.status IN ('ok','failed')), 0) AS fetch_304,
  coalesce(sum(f.found_count) FILTER (WHERE f.status IN ('ok','failed')), 0) AS found_count,
  coalesce(sum(f.new_count) FILTER (WHERE f.status IN ('ok','failed')), 0) AS new_count,
  coalesce(sum((f.detail->>'detailAttempts')::integer), 0) AS detail_attempts,
  coalesce(sum((f.detail->>'detailFailures')::integer), 0) AS detail_failures,
  coalesce(sum(round(extract(epoch FROM f.finished_at - f.started_at) * 1000)::bigint) FILTER (WHERE ${MEASURED}), 0) AS duration_ms_sum,
  count(*) FILTER (WHERE ${MEASURED}) AS duration_ms_count`;

/** Since retention prunes at a day boundary, each retained day can be re-aggregated in full. */
export function sourceHistoryCutoff(now: Date) {
  return beijingAt(addDays(beijingDate(now), -30), "00:00");
}

export async function rollupSourceDays(now = new Date()) {
  const today = beijingAt(beijingDate(now), "00:00");
  const start = sourceHistoryCutoff(now);
  const result = await sql`INSERT INTO source_daily_stats (
      source_id, day, fetch_ok, fetch_failed, fetch_provider_failed, fetch_budget, fetch_304, found_count, new_count,
      detail_attempts, detail_failures, duration_ms_sum, duration_ms_count)
    SELECT f.source_id, ${DAY}, ${FETCH_STAT_COLUMNS}
    FROM fetch_runs f WHERE f.started_at < ${today} AND f.status <> 'running'
      AND (f.started_at >= ${start} OR NOT EXISTS (
        SELECT 1 FROM source_daily_stats ds WHERE ds.source_id = f.source_id AND ds.day = ${DAY}
      ))
    GROUP BY 1, 2
    ON CONFLICT (source_id, day) DO UPDATE SET
      fetch_ok = EXCLUDED.fetch_ok, fetch_failed = EXCLUDED.fetch_failed, fetch_provider_failed = EXCLUDED.fetch_provider_failed,
      fetch_budget = EXCLUDED.fetch_budget, fetch_304 = EXCLUDED.fetch_304, found_count = EXCLUDED.found_count, new_count = EXCLUDED.new_count,
      detail_attempts = EXCLUDED.detail_attempts, detail_failures = EXCLUDED.detail_failures,
      duration_ms_sum = EXCLUDED.duration_ms_sum, duration_ms_count = EXCLUDED.duration_ms_count`;
  return result.count;
}

/** Stored closed days plus today's live rows. After an upgrade, aggregate missing retained dates on demand. */
export function sourceFetchDays(start: Date | null, now: Date, sourceId?: string) {
  const day = beijingDate(now);
  const today = beijingAt(day, "00:00");
  const oldest = sourceHistoryCutoff(now);
  const rawStart = start && start > oldest ? start : oldest;
  const archived = start ? beijingDate(start) : null;
  const forSource = sourceId ?? null;
  return sql`
    SELECT source_id, day, fetch_ok, fetch_failed, fetch_provider_failed, fetch_budget, fetch_304, found_count, new_count,
      detail_attempts, detail_failures, duration_ms_sum, duration_ms_count
    FROM source_daily_stats
    WHERE day < ${day}::date AND (${archived}::date IS NULL OR day >= ${archived}::date)
      AND (${forSource}::text IS NULL OR source_id = ${forSource})
    UNION ALL
    SELECT f.source_id, ${DAY}, ${FETCH_STAT_COLUMNS}
    FROM fetch_runs f WHERE f.started_at >= ${rawStart} AND f.status <> 'running'
      AND (${forSource}::text IS NULL OR f.source_id = ${forSource})
      AND (f.started_at >= ${today} OR NOT EXISTS (
        SELECT 1 FROM source_daily_stats ds WHERE ds.source_id = f.source_id AND ds.day = ${DAY}
      ))
    GROUP BY 1, 2`;
}
