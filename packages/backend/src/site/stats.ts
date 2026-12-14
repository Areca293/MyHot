// Figures for the about page: how much the site covers, counted from the public read layer and kept for
// ten minutes per process (the page itself is cached for five); an older copy is served while the
// counts are read again, so no reader waits for the full-table counts.
import type { SiteStats } from "@aihot/contracts/site";
import type { Locale } from "@aihot/contracts/i18n";
import { sql } from "../db.ts";
import { cachedByKey } from "../lib/cache.ts";
import { matchesCacheScope, registerLocalCacheInvalidator } from "../lib/cache-notify.ts";
import { readerReady } from "../publication/reader-copy.ts";
import { publicSourceName } from "../publication/rules.ts";
import { selectedCondition } from "../publication/scope.ts";

export type { SiteStats };

/** How many sources the about page's river draws, at most. */
const SAMPLE = 180;

const stats = cachedByKey((lang?: Locale) => lang ?? "", lang => querySiteStats(new Date(), lang),
  { freshMs: 10 * 60_000, maxStaleMs: 60 * 60_000, maxKeys: 3 });
registerLocalCacheInvalidator(scope => {
  if (matchesCacheScope(scope, ["chinese", "english"])) stats.clear();
});

export function loadSiteStats(lang?: Locale): Promise<SiteStats> {
  return stats(lang);
}

async function querySiteStats(now: Date, lang?: Locale): Promise<SiteStats> {
  const dayAgo = new Date(now.getTime() - 24 * 3600_000);
  const [[row], kinds, sample, latest] = await Promise.all([
    sql<Array<Omit<SiteStats, "sourceKinds" | "day" | "sampleSources" | "latest"> & { collected: number; selectedDay: number }>>`
      SELECT (SELECT count(*) FROM sources WHERE enabled)::int AS sources,
             (SELECT count(*) FROM publications p WHERE p.visibility <> 'withdrawn')::int AS items,
             (SELECT count(*) FROM publications p WHERE ${selectedCondition(now)})::int AS selected,
             (SELECT count(*) FROM reports WHERE kind = 'daily')::int AS dailies,
             (SELECT count(*) FROM publications p WHERE p.visibility <> 'withdrawn' AND p.discovered_at > ${dayAgo})::int AS collected,
             (SELECT count(*) FROM publications p WHERE ${selectedCondition(now)} AND p.timeline_at > ${dayAgo})::int AS "selectedDay"`,
    sql<{ kind: string; n: number }[]>`SELECT kind, count(*)::int AS n FROM sources WHERE enabled GROUP BY kind ORDER BY kind`,
    // A shuffle that holds for the day, so the river keeps its sources between visits.
    sql<{ name: string; kind: string; heat_only: boolean }[]>`
      SELECT name, kind, participation_mode = 'hot_signal' AS heat_only FROM sources WHERE enabled
      ORDER BY md5(id::text || ${now.toISOString().slice(0, 10)}), id LIMIT ${SAMPLE}`,
    sql<{ id: string; title: string; source: string }[]>`
      SELECT p.article_id AS id, ${lang === "zh" ? sql`coalesce(p.reader_copy->'zh'->>'title', p.title)` : sql`p.title`} AS title,
        s.name AS source FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE ${selectedCondition(now)} AND ${readerReady(lang)} ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT 8`,
  ]);
  const { collected, selectedDay, ...totals } = row!;
  const value: SiteStats = {
    ...totals,
    sourceKinds: Object.fromEntries(kinds.map((k) => [k.kind, k.n])),
    day: { collected, selected: selectedDay },
    sampleSources: sample.map((s) => ({ name: publicSourceName(s.name), kind: s.kind, heatOnly: s.heat_only })),
    latest: latest.map((item) => ({ ...item, source: publicSourceName(item.source) })),
  };
  return value;
}
