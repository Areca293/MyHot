// Multi-user community discussion collector (Lobsters, Lemmy, V2EX).
// Attaches discussion posts and comment authors to existing editorial stories via exact URL match
// or zero-LLM canonical event-signature matching. Zero LLM cost.
import { sql } from "../db.ts";
import { upsertMaterial } from "../content/materials.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { evidenceCondition, listedCondition } from "../publication/scope.ts";
import {
  isCommunityAdapter,
  readCommunityThreads,
  type CommunityComment,
  type CommunityPlatform,
  type CommunityThread,
} from "../sources/community.ts";
import { HEAT_WINDOW_HOURS } from "./hot.ts";
import { recordSignal } from "./group.ts";
import { sameEventStories, signatureScore } from "./hacker-news.ts";
import { extractSignature } from "./signature.ts";

type Target = { identity_key: string; article_id: string; story_id: number };
type Match = { thread: CommunityThread; target: Target };

const FALLBACK_MIN_COMMENTS = 3;

export async function matchCommunityThreads(
  platform: CommunityPlatform,
  read: (p: CommunityPlatform) => Promise<CommunityThread[]> = readCommunityThreads,
  at = new Date(),
) {
  const threads = (await read(platform)).filter((t) => +t.createdAt <= +at);
  const urlKeys = new Map<string, string>();
  for (const t of threads) {
    if (!t.url) continue;
    const key = identityKeyForUrl(t.url);
    if (key) urlKeys.set(t.threadId, key);
  }

  const keys = [...new Set(urlKeys.values())];
  const targets = keys.length
    ? await sql<Target[]>`
        SELECT DISTINCT a.identity_key, p.article_id, f.story_id FROM articles a
        JOIN publications p ON p.article_id = a.id JOIN sources s ON s.id = p.source_id
        JOIN fact_articles fa ON fa.article_id = p.article_id JOIN facts f ON f.id = fa.fact_id
        JOIN stories st ON st.id = f.story_id
        WHERE a.identity_key = ANY(${keys}::text[])
          AND s.participation_mode = 'editorial' AND st.merged_into IS NULL
          AND ${evidenceCondition()} AND ${listedCondition(at)}
        ORDER BY a.identity_key, f.story_id, p.article_id`
    : [];
  const byKey = Map.groupBy(targets, (t) => t.identity_key);

  const matches: Match[] = [];
  const unmatchedHot: CommunityThread[] = [];
  let ambiguous = 0;

  for (const thread of threads) {
    const key = urlKeys.get(thread.threadId);
    const candidates = key ? byKey.get(key) : undefined;
    if (candidates?.length) {
      if (candidates[0]!.story_id !== candidates.at(-1)!.story_id) {
        ambiguous += 1;
        continue;
      }
      matches.push({ thread, target: candidates[0]! });
    } else if (thread.commentCount >= FALLBACK_MIN_COMMENTS || thread.score >= 15) {
      unmatchedHot.push(thread);
    }
  }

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

    for (const thread of unmatchedHot) {
      const sig = extractSignature({
        id: `${platform}:${thread.threadId}`,
        title: thread.title,
        url: thread.url ?? thread.discussionUrl,
        publishedAt: thread.createdAt,
      });
      const scored: Array<{ candidate: (typeof indexedStories)[number]; score: number }> = [];
      for (const candidate of indexedStories) {
        const sc = signatureScore(sig, candidate.sig);
        if (sc > 0) scored.push({ candidate, score: sc });
      }
      if (scored.length === 0) continue;
      scored.sort((a, b) => b.score - a.score || Number(b.candidate.row.editorial_count) - Number(a.candidate.row.editorial_count));
      const top = scored[0]!;
      const closeRivals = scored.slice(1).filter((entry) => top.score - entry.score < 0.08);
      if (closeRivals.some((entry) => !sameEventStories(top.candidate.sig, entry.candidate.sig))) continue;
      const cluster = [top, ...closeRivals].sort(
        (a, b) => Number(b.candidate.row.editorial_count) - Number(a.candidate.row.editorial_count) || b.score - a.score,
      );
      const chosen = cluster[0]!.candidate.row;
      matches.push({
        thread,
        target: { identity_key: chosen.identity_key, article_id: chosen.article_id, story_id: Number(chosen.story_id) },
      });
    }
  }

  return { lookedUp: threads.length, ambiguous, matches };
}

export async function collectCommunityDiscussions(
  sourceId: string,
  opts: { read?: (p: CommunityPlatform) => Promise<CommunityThread[]>; at?: Date } = {},
) {
  const [source] = await sql<{ id: string; created_at: Date; signal_group_id: string | null; adapter: string | null }[]>`
    SELECT id, created_at, signal_group_id, config->>'adapter' AS adapter FROM sources WHERE id = ${sourceId}
      AND kind = 'json_list' AND participation_mode = 'hot_signal'`;
  if (!source || !isCommunityAdapter(source.adapter)) {
    throw new Error("Community discussions require a hot_signal json_list source with a community adapter");
  }
  const platform = source.adapter;
  const at = opts.at ?? new Date();
  const floor = Math.max(+source.created_at, +at - HEAT_WINDOW_HOURS * 3_600_000);
  const { lookedUp, ambiguous, matches } = await matchCommunityThreads(platform, opts.read ?? readCommunityThreads, at);

  let observations = 0;
  let created = 0;
  let inspected = 0;
  const perThreadLimit = Math.min(50, Math.floor(600 / Math.max(1, matches.length)));
  const ordered = [...matches].sort((a, b) => (b.thread.commentCount - a.thread.commentCount) || (b.thread.score - a.thread.score));

  for (const { thread, target } of ordered) {
    let comments: CommunityComment[] = [];
    try {
      comments = await thread.readComments(perThreadLimit);
    } catch {
      comments = [];
    }
    inspected += comments.length;

    const entries = [
      { key: `${platform}:item:${thread.threadId}`, author: thread.author, observedAt: thread.createdAt, url: thread.discussionUrl },
      ...comments.map((c) => ({
        key: `${platform}:item:${c.id}`,
        author: c.author,
        observedAt: c.createdAt,
        url: c.url,
      })),
    ];

    await sql.begin(async (tx) => {
      const knownRows = await tx<{ identity_key: string; id: string; source_id: string; story_id: number | null; anchor: string | null }[]>`
        SELECT a.identity_key, a.id, a.source_id, ss.story_id, a.raw->'community'->>'articleId' AS anchor
        FROM articles a LEFT JOIN story_signals ss ON ss.article_id = a.id
        WHERE a.identity_key = ANY(${entries.map((e) => e.key)}::text[])
        ORDER BY a.id FOR UPDATE OF a`;
      const knownByKey = new Map(knownRows.map((row) => [row.identity_key, row]));

      for (const entry of entries) {
        if (!entry.author || +entry.observedAt <= floor || entry.observedAt > at) continue;
        observations++;
        const known = knownByKey.get(entry.key);
        if (known && (known.source_id !== sourceId || (known.story_id === target.story_id && known.anchor === target.article_id))) continue;
        const material = known ?? {
          id: (await upsertMaterial({
            sourceId,
            identityKey: entry.key,
            url: entry.url,
            title: thread.title,
            author: entry.author,
            publishedAt: entry.observedAt,
            discoveredAt: at,
            bodyStatus: "none",
            via: "fetch",
            raw: { community: { platform, threadId: thread.threadId } },
          }, tx)).articleId,
          source_id: sourceId,
        };
        if ((await tx`SELECT 1 FROM grouping_overrides WHERE article_id = ${material.id}
          UNION ALL SELECT 1 FROM fact_articles WHERE article_id = ${material.id} AND manual LIMIT 1`).length) continue;
        await tx`DELETE FROM story_signals WHERE article_id = ${material.id}`;
        await recordSignal(tx, target.story_id, material.id, source, "signal", entry.observedAt);
        await tx`UPDATE articles SET processing_state = 'skipped', grouping_status = 'complete', grouped_at = now(),
          raw = jsonb_set(raw, '{community,articleId}', to_jsonb(${target.article_id}::text)) WHERE id = ${material.id}`;
        if (!known) created++;
      }
    });
  }

  return { platform, lookedUp, ambiguous, matched: matches.length, inspected, observations, created };
}
