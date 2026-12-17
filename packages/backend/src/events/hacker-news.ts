// Hacker News discussion evidence attaches by the linked report's identity, or (for high-engagement
// threads whose HN link points at another outlet covering the exact same event) by zero-cost
// canonical event-signature matching without calling any LLM.
import { sql } from "../db.ts";
import { upsertMaterial } from "../content/materials.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { evidenceCondition, listedCondition } from "../publication/scope.ts";
import { HACKER_NEWS_ADAPTER, hackerNewsComments, hackerNewsStories, readHackerNews, type HnRead, type HnStory } from "../sources/hacker-news.ts";
import { HEAT_WINDOW_HOURS } from "./hot.ts";
import { recordSignal } from "./group.ts";
import { bilingualSim, extractSignature, hardConflictCheck, type CanonicalSignature } from "./signature.ts";

type Target = { identity_key: string; article_id: string; story_id: number };
type Match = { item: HnStory; target: Target };

const FALLBACK_MIN_SCORE = 50;
const FALLBACK_MIN_KIDS = 5;
const FALLBACK_GENERIC = new Set([
  "ai", "llm", "llms", "model", "models", "agent", "agents", "open", "source", "new", "release", "releases",
  "launch", "launches", "update", "updates", "report", "reports", "news", "blog", "post", "tech", "tool", "tools",
  "data", "code", "coding", "system", "systems", "cloud", "app", "apps", "api", "apis", "sdk", "sdks", "cli",
  "chat", "search", "web", "use", "using", "based", "first", "more", "show", "ask", "hn", "pdf", "video",
  "feature", "features", "integration", "announces", "announced", "introduces", "introducing", "supports", "support",
  "google", "openai", "anthropic", "meta", "microsoft", "apple", "amazon", "nvidia", "deepmind", "claude", "chatgpt",
]);

function sharedCount(a: ReadonlySet<string>, b: ReadonlySet<string>, exclude?: ReadonlySet<string>): number {
  let n = 0;
  for (const x of a) if (b.has(x) && (!exclude || !exclude.has(x))) n++;
  return n;
}

function signatureScore(hnSig: CanonicalSignature, storySig: CanonicalSignature): number {
  if (storySig.isRoundup || hnSig.isRoundup) return 0;
  if (hardConflictCheck(hnSig, storySig).level !== null) return 0;
  const sharedEntities = sharedCount(hnSig.entities, storySig.entities);
  const sharedModels = sharedCount(hnSig.namedModels, storySig.namedModels) + sharedCount(hnSig.hardwareSkus, storySig.hardwareSkus);
  let sharedPvFamily = 0;
  for (const fam of hnSig.titlePvs.keys()) if (storySig.titlePvs.has(fam) || storySig.objPvs.has(fam)) sharedPvFamily++;
  if (sharedEntities === 0 && sharedModels === 0 && sharedPvFamily === 0) return 0;

  const normTok = (t: string) => t.replace(/^[a-z]:/i, "").toLowerCase();
  // Match strictly against the story's headline/object tokens (never body/summary mentions) to avoid false matches.
  const hnSpecific = new Set([...hnSig.titleEn, ...hnSig.rawProper].map(normTok).filter((t) => t.length >= 3 && !FALLBACK_GENERIC.has(t)));
  const storyTitleSpecific = new Set([...storySig.titleEn, ...storySig.rawProper, ...storySig.factObjTokens].map(normTok).filter((t) => t.length >= 3 && !FALLBACK_GENERIC.has(t)));
  const sharedSpecific = sharedCount(hnSpecific, storyTitleSpecific);
  const hnProper = new Set([...hnSig.rawProper].map(normTok).filter((t) => t.length >= 5 && !FALLBACK_GENERIC.has(t)));
  const sharedProper = sharedCount(hnProper, storyTitleSpecific);
  const sim = bilingualSim(hnSig, storySig);

  if (sharedSpecific === 0 && sharedModels === 0 && sharedPvFamily === 0) return 0;
  if (sim >= 0.45 && (sharedSpecific >= 1 || sharedModels > 0 || sharedPvFamily > 0)) {
    return sim + sharedSpecific * 0.06 + (sharedModels + sharedPvFamily) * 0.08;
  }
  // Short exact product/event titles on HN (e.g. "Gemini Titanium"): every specific title token matches the story title.
  if (hnSpecific.size >= 2 && hnSpecific.size <= 4 && sharedSpecific === hnSpecific.size) {
    return Math.max(sim, 0.35) + sharedSpecific * 0.12 + (sharedModels + sharedPvFamily) * 0.10;
  }
  if (sharedSpecific >= 2 && sim >= 0.25) {
    return sim + sharedSpecific * 0.08 + (sharedModels + sharedPvFamily) * 0.10;
  }
  if (sharedProper >= 1 && sim >= 0.30) {
    return sim + sharedProper * 0.08 + (sharedModels + sharedPvFamily) * 0.08;
  }
  return 0;
}

function sameEventStories(a: CanonicalSignature, b: CanonicalSignature): boolean {
  if (hardConflictCheck(a, b).level !== null) return false;
  if (sharedCount(a.entities, b.entities) === 0) return false;
  return bilingualSim(a, b) >= 0.30;
}

export async function matchHackerNews(read = readHackerNews, at = new Date()) {
  const sinceSec = Math.floor((+at - HEAT_WINDOW_HOURS * 3_600_000) / 1000);
  const { lookedUp, stories, removed } = await hackerNewsStories(read, { sinceSec });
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
  const unmatchedHot: Array<{ item: HnStory; key: string }> = [];
  let ambiguous = 0;
  for (const { item, key } of links) {
    const candidates = byKey.get(key);
    if (candidates?.length) {
      if (candidates[0]!.story_id !== candidates.at(-1)!.story_id) {
        ambiguous += 1;
        continue;
      }
      matches.push({ item, target: candidates[0]! });
    } else if ((item.score ?? 0) >= FALLBACK_MIN_SCORE && item.kids.length >= FALLBACK_MIN_KIDS) {
      unmatchedHot.push({ item, key });
    }
  }

  // Zero-LLM signature fallback for high-engagement HN threads that link to another outlet covering
  // the exact same active story (e.g., Reuters or official blog URL not yet in our editorial articles).
  if (unmatchedHot.length > 0) {
    const recentStories = await sql<{
      story_id: number;
      story_title: string;
      article_id: string;
      identity_key: string;
      original_title: string | null;
      title: string;
      summary: string | null;
      latest_at: Date;
      editorial_count: number;
    }[]>`
      WITH ed AS (
        SELECT f.story_id, count(DISTINCT p.source_id) AS editorial_count
        FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id
        JOIN publications p ON p.article_id = fa.article_id JOIN sources s ON s.id = p.source_id
        WHERE s.participation_mode = 'editorial' AND ${evidenceCondition()} AND ${listedCondition(at)}
        GROUP BY f.story_id
      )
      SELECT DISTINCT ON (st.id) st.id AS story_id, st.title AS story_title, p.article_id, a.identity_key,
             p.original_title, p.title, p.summary, coalesce(st.latest_at, p.timeline_at) AS latest_at,
             coalesce(ed.editorial_count, 1) AS editorial_count
      FROM stories st
      JOIN ed ON ed.story_id = st.id
      JOIN facts f ON f.story_id = st.id
      JOIN fact_articles fa ON fa.fact_id = f.id
      JOIN publications p ON p.article_id = fa.article_id
      JOIN articles a ON a.id = p.article_id
      JOIN sources s ON s.id = p.source_id
      WHERE st.merged_into IS NULL
        AND coalesce(st.latest_at, p.timeline_at) > ${at}::timestamptz - make_interval(hours => ${HEAT_WINDOW_HOURS + 24})
        AND s.participation_mode = 'editorial'
        AND ${evidenceCondition()} AND ${listedCondition(at)}
      ORDER BY st.id, (fa.role = 'primary') DESC, p.selected DESC, p.score DESC NULLS LAST, p.timeline_at ASC`;

    const indexedStories = recentStories.map((row) => ({
      row,
      sig: extractSignature({
        id: `story:${row.story_id}`,
        title: row.original_title || row.title || row.story_title,
        titleZh: row.story_title,
        summaryZh: row.summary,
        publishedAt: row.latest_at,
      }),
    }));

    for (const { item } of unmatchedHot) {
      const hnSig = extractSignature({
        id: `hn:${item.id}`,
        title: item.title,
        url: item.url,
        publishedAt: new Date(item.time * 1000),
      });
      const scored: Array<{ candidate: (typeof indexedStories)[number]; score: number }> = [];
      for (const candidate of indexedStories) {
        const sc = signatureScore(hnSig, candidate.sig);
        if (sc > 0) scored.push({ candidate, score: sc });
      }
      if (scored.length === 0) continue;
      scored.sort((a, b) => b.score - a.score || Number(b.candidate.row.editorial_count) - Number(a.candidate.row.editorial_count));
      const top = scored[0]!;
      // Split stories of the same event tie in score: prefer the canonical story with more editorial coverage,
      // while still rejecting genuinely ambiguous ties between two different events.
      const closeRivals = scored.slice(1).filter((entry) => top.score - entry.score < 0.08);
      if (closeRivals.some((entry) => !sameEventStories(top.candidate.sig, entry.candidate.sig))) continue;
      const cluster = [top, ...closeRivals].sort(
        (a, b) => Number(b.candidate.row.editorial_count) - Number(a.candidate.row.editorial_count) || b.score - a.score,
      );
      const chosen = cluster[0]!.candidate.row;
      matches.push({
        item,
        target: { identity_key: chosen.identity_key, article_id: chosen.article_id, story_id: Number(chosen.story_id) },
      });
    }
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
  const limit = Math.min(60, Math.floor(1500 / Math.max(1, matches.length)));
  const ordered = [...matches].sort((a, b) => (b.item.kids.length - a.item.kids.length) || ((b.item.score ?? 0) - (a.item.score ?? 0)));
  for (const { item, target } of ordered) {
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
