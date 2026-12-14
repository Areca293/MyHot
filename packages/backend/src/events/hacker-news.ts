// Hacker News discussion evidence attaches by the linked report's identity, without recall or a model.
import { sql } from "../db.ts";
import { upsertMaterial } from "../content/materials.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { evidenceCondition, listedCondition } from "../publication/scope.ts";
import { HACKER_NEWS_ADAPTER, hackerNewsComments, hackerNewsStories, readHackerNews, type HnRead, type HnStory } from "../sources/hacker-news.ts";
import { HEAT_WINDOW_HOURS } from "./hot.ts";
import { recordSignal } from "./group.ts";

type Target = { identity_key: string; article_id: string; story_id: number };
type Match = { item: HnStory; target: Target };

export async function matchHackerNews(read = readHackerNews, at = new Date()) {
  const { lookedUp, stories, removed } = await hackerNewsStories(read);
  const links = stories.flatMap((item) => {
    const key = identityKeyForUrl(item.url);
    return key && item.time * 1000 <= +at ? [{ item, key }] : [];
  });
  const targets = await sql<Target[]>`
    SELECT DISTINCT a.identity_key, p.article_id, f.story_id FROM articles a
    JOIN publications p ON p.article_id = a.id JOIN sources s ON s.id = p.source_id
    JOIN fact_articles fa ON fa.article_id = p.article_id JOIN facts f ON f.id = fa.fact_id
    JOIN stories st ON st.id = f.story_id
    WHERE a.identity_key = ANY(${[...new Set(links.map((link) => link.key))]}::text[])
      AND s.participation_mode = 'editorial' AND st.merged_into IS NULL
      AND ${evidenceCondition()} AND ${listedCondition(at)}
    ORDER BY a.identity_key, f.story_id, p.article_id`;
  const byKey = Map.groupBy(targets, (target) => target.identity_key);
  const matches: Match[] = [];
  let ambiguous = 0;
  for (const { item, key } of links) {
    const candidates = byKey.get(key);
    if (!candidates?.length) continue;
    if (candidates[0]!.story_id !== candidates.at(-1)!.story_id) {
      ambiguous += 1;
      continue;
    }
    matches.push({ item, target: candidates[0]! });
  }
  return { lookedUp, links: links.length, ambiguous, matches, removed };
}

export async function collectHackerNews(sourceId: string, opts: { read?: HnRead; at?: Date } = {}) {
  const [source] = await sql<{ id: string; created_at: Date; signal_group_id: string | null }[]>`
    SELECT id, created_at, signal_group_id FROM sources WHERE id = ${sourceId}
      AND kind = 'json_list' AND config->>'adapter' = ${HACKER_NEWS_ADAPTER} AND participation_mode = 'hot_signal'`;
  if (!source) throw new Error("Hacker News requires a hot_signal source");
  const read = opts.read ?? readHackerNews;
  const at = opts.at ?? new Date();
  const floor = Math.max(+source.created_at, +at - HEAT_WINDOW_HOURS * 3_600_000);
  const { matches, removed, ...result } = await matchHackerNews(read, at);
  if (removed.length) {
    await sql`DELETE FROM story_signals ss USING articles a WHERE ss.article_id = a.id AND ss.source_id = ${sourceId}
      AND a.raw->'hackerNews'->>'threadId' = ANY(${removed.map(String)}::text[])`;
  }
  let observations = 0;
  let created = 0;
  let votes = 0;
  let inspected = 0;
  let truncated = 0;
  const limit = Math.min(60, Math.floor(240 / Math.max(1, matches.length)));
  for (const { item, target } of matches) {
    const thread = await hackerNewsComments(read, item, limit);
    if (thread.removed.length) {
      await sql`DELETE FROM story_signals ss USING articles a WHERE ss.article_id = a.id AND ss.source_id = ${sourceId}
        AND a.identity_key = ANY(${thread.removed.map((id) => `hn:item:${id}`)}::text[])`;
    }
    inspected += thread.inspected;
    truncated += Number(thread.truncated);
    votes += item.score ?? 0;
    const entries = [item, ...thread.comments];
    await sql.begin(async tx => {
      const knownRows = await tx<{ identity_key: string; id: string; source_id: string; story_id: number | null; anchor: string | null }[]>`
        SELECT a.identity_key, a.id, a.source_id, ss.story_id, a.raw->'hackerNews'->>'articleId' AS anchor
        FROM articles a LEFT JOIN story_signals ss ON ss.article_id = a.id
        WHERE a.identity_key = ANY(${entries.map(entry => `hn:item:${entry.id}`)}::text[])
        ORDER BY a.id FOR UPDATE OF a`;
      const knownByKey = new Map(knownRows.map(row => [row.identity_key, row]));
      for (const entry of entries) {
        const observedAt = entry.time ? new Date(entry.time * 1000) : null;
        if (!entry.by || !observedAt || +observedAt <= floor || observedAt > at) continue;
        observations++;
        const identityKey = `hn:item:${entry.id}`;
        const known = knownByKey.get(identityKey);
        if (known && (known.source_id !== sourceId || known.story_id === target.story_id && known.anchor === target.article_id)) continue;
        const url = `https://news.ycombinator.com/item?id=${entry.id}`;
        const material = known ?? { id: (await upsertMaterial({
          sourceId, identityKey, url, title: item.title, author: entry.by, publishedAt: observedAt,
          discoveredAt: at, bodyStatus: "none", via: "fetch", raw: { hackerNews: { threadId: item.id } },
        }, tx)).articleId, source_id: sourceId };
        if ((await tx`SELECT 1 FROM grouping_overrides WHERE article_id = ${material.id}
          UNION ALL SELECT 1 FROM fact_articles WHERE article_id = ${material.id} AND manual LIMIT 1`).length) continue;
        await tx`DELETE FROM story_signals WHERE article_id = ${material.id}`;
        await recordSignal(tx, target.story_id, material.id, source, "signal", observedAt);
        await tx`UPDATE articles SET processing_state = 'skipped', grouping_status = 'complete', grouped_at = now(),
          raw = jsonb_set(raw, '{hackerNews,articleId}', to_jsonb(${target.article_id}::text)) WHERE id = ${material.id}`;
        if (!known) created++;
      }
    });
  }
  return { ...result, matched: matches.length, inspected, truncated, votes, observations, created };
}
