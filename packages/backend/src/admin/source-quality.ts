import type { AdminSourceMetrics, AdminSourceTrend, SourceWindow } from "@aihot/contracts/admin";
import { addDays, beijingAt, beijingDate, BEIJING_TIMEZONE } from "@aihot/contracts/time";
import { adminSql as sql } from "../db.ts";
import { listedCondition, selectedCondition } from "../publication/scope.ts";
import { sourceFetchDays } from "../sources/daily-stats.ts";

type Counters = Record<
  "ok" | "failed" | "providerFailed" | "budget" | "notModified" | "found" | "created" | "detailAttempts" | "detailFailures" |
  "duration" | "measured" | "ingested" | "passed" | "blocked" | "skipped" | "pending" | "pool" | "selected" |
  "discoveries" | "duplicates" | "stories",
  number
>;
const ratio = (count: number, total: number) => total ? count / total : null;
const number = (values: Partial<Counters>, name: keyof Counters) => Number(values[name] ?? 0);

function windowStart(window: SourceWindow, now: Date) {
  return window === "all" ? null : beijingAt(addDays(beijingDate(now), 1 - parseInt(window, 10)), "00:00");
}

export async function sourceQuality(window: SourceWindow, sourceId?: string, now = new Date()) {
  const start = windowStart(window, now);
  const dormantSince = new Date(now.getTime() - 14 * 86_400_000);
  const within = sql`(${start}::timestamptz IS NULL OR a.discovered_at >= ${start})`;
  const id = sourceId ?? null;
  const rows = await sql<(Counters & { id: string; mode: string; latest: Date | null })[]>`
    WITH fetching AS (
      SELECT source_id, sum(fetch_ok) AS ok, sum(fetch_failed) AS failed, sum(fetch_provider_failed) AS "providerFailed",
        sum(fetch_budget) AS budget, sum(fetch_304) AS "notModified", sum(found_count) AS found, sum(new_count) AS created,
        sum(detail_attempts) AS "detailAttempts", sum(detail_failures) AS "detailFailures",
        sum(duration_ms_sum) AS duration, sum(duration_ms_count) AS measured
      FROM (${sourceFetchDays(start, now, sourceId)}) per_day GROUP BY source_id
    ), funnel AS (
      SELECT a.source_id, max(a.discovered_at) AS latest, count(*) FILTER (WHERE ${within})::int AS ingested,
        count(*) FILTER (WHERE ${within} AND a.processing_state = 'analyzed')::int AS passed,
        count(*) FILTER (WHERE ${within} AND a.processing_state = 'blocked')::int AS blocked,
        count(*) FILTER (WHERE ${within} AND a.processing_state = 'skipped')::int AS skipped,
        count(*) FILTER (WHERE ${within} AND a.processing_state IN ('new','processing'))::int AS pending,
        count(*) FILTER (WHERE ${within} AND ${listedCondition(now)})::int AS pool,
        count(*) FILTER (WHERE ${within} AND ${selectedCondition(now)})::int AS selected
      FROM articles a LEFT JOIN publications p ON p.article_id = a.id
      WHERE (${within} OR a.discovered_at >= ${dormantSince}) AND (${id}::text IS NULL OR a.source_id = ${id})
      GROUP BY a.source_id
    ), discoveries AS (
      SELECT d.source_id, count(*)::int AS discoveries,
        count(*) FILTER (WHERE d.discovered_at > a.discovered_at)::int AS duplicates
      FROM article_discoveries d JOIN articles a ON a.id = d.article_id
      WHERE (${start}::timestamptz IS NULL OR d.discovered_at >= ${start}) AND (${id}::text IS NULL OR d.source_id = ${id})
      GROUP BY d.source_id
    ), signals AS (
      SELECT source_id, count(DISTINCT story_id)::int AS stories FROM story_signals
      WHERE (${start}::timestamptz IS NULL OR observed_at >= ${start}) AND (${id}::text IS NULL OR source_id = ${id})
      GROUP BY source_id
    )
    SELECT s.id, s.participation_mode AS mode, f.ok, f.failed, f."providerFailed", f.budget, f."notModified", f.found, f.created,
      f."detailAttempts", f."detailFailures", f.duration, f.measured, a.latest, a.ingested, a.passed, a.blocked,
      a.skipped, a.pending, a.pool, a.selected, d.discoveries, d.duplicates, g.stories
    FROM sources s LEFT JOIN fetching f ON f.source_id = s.id LEFT JOIN funnel a ON a.source_id = s.id
    LEFT JOIN discoveries d ON d.source_id = s.id LEFT JOIN signals g ON g.source_id = s.id
    WHERE ${id}::text IS NULL OR s.id = ${id}`;
  return rows.map(({ id, mode, latest, ...values }) => ({ id, latest, metrics: measures(values, mode) }));
}

export function measures(values: Partial<Counters>, mode: string): AdminSourceMetrics {
  const fetch = (key: keyof Counters) => number(values, key);
  const ok = fetch("ok"), failed = fetch("failed"), providerFailed = fetch("providerFailed"), budget = fetch("budget");
  const ingested = fetch("ingested"), passed = fetch("passed"), blocked = fetch("blocked"), selected = fetch("selected");
  const discoveries = fetch("discoveries"), duplicates = fetch("duplicates"), stories = fetch("stories");
  const success = ratio(ok, ok + failed), prefilterPass = ratio(passed, passed + blocked);
  const selectedRate = ratio(selected, ingested), exclusive = ratio(discoveries - duplicates, discoveries);
  const hot = mode === "hot_signal";
  const n = hot ? Math.max(stories, ingested) : ingested;
  const weighted = hot ? .35 * (success ?? 0) + .65 * Math.min(1, stories / 10)
    : .25 * (success ?? 0) + .25 * (prefilterPass ?? 0) + .35 * (selectedRate ?? 0) + .15 * (exclusive ?? 0);
  const qualityScore = Math.round(100 * weighted * n / (n + 5));
  const qualityTier = n < 5 ? "new" : qualityScore >= 80 ? "S" : qualityScore >= 60 ? "A" : qualityScore >= 40 ? "B" : qualityScore >= 20 ? "C" : "D";
  return {
    fetches: { ok, failed, providerFailed, budget, total: ok + failed + providerFailed + budget, notModified: fetch("notModified"),
      found: fetch("found"), created: fetch("created"), detailAttempts: fetch("detailAttempts"), detailFailures: fetch("detailFailures"),
      averageMs: ratio(fetch("duration"), fetch("measured")) },
    funnel: { ingested, prefilterPassed: passed, prefilterBlocked: blocked, pending: fetch("pending"), skipped: fetch("skipped"), pool: fetch("pool"), selected },
    rates: { success, prefilterPass, selected: selectedRate, exclusive },
    contribution: { discoveries, duplicateDiscoveries: duplicates, stories }, qualityScore, qualityTier,
  };
}

export async function sourceDailyTrend(id: string, now = new Date()): Promise<AdminSourceTrend[]> {
  const end = beijingDate(now);
  const start = addDays(end, -29);
  const cutoff = beijingAt(start, "00:00");
  return sql<AdminSourceTrend[]>`
    WITH fetched AS (${sourceFetchDays(cutoff, now, id)}),
    funnel AS (
      SELECT (a.discovered_at AT TIME ZONE ${BEIJING_TIMEZONE})::date AS day, count(*)::int AS ingested,
        count(*) FILTER (WHERE a.processing_state = 'analyzed')::int AS "prefilterPassed",
        count(*) FILTER (WHERE ${selectedCondition(now)})::int AS selected
      FROM articles a LEFT JOIN publications p ON p.article_id = a.id
      WHERE a.source_id = ${id} AND a.discovered_at >= ${cutoff} GROUP BY 1
    )
    SELECT days.day::date::text AS day, coalesce(f.fetch_ok, 0)::int AS ok, coalesce(f.fetch_failed, 0)::int AS failed,
      coalesce(f.fetch_provider_failed, 0)::int AS "providerFailed", coalesce(a.ingested, 0)::int AS ingested,
      coalesce(a."prefilterPassed", 0)::int AS "prefilterPassed", coalesce(a.selected, 0)::int AS selected
    FROM generate_series(${start}::date::timestamp, ${end}::date::timestamp, interval '1 day') days(day)
    LEFT JOIN fetched f ON f.day = days.day::date LEFT JOIN funnel a ON a.day = days.day::date ORDER BY days.day`;
}
