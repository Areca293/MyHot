// The latest hot ranking through the public read layer. A stored entry is shown only while its
// representative is still listed evidence of the story (regrouping or a withdrawal can undo it before
// the next ranking); the web shows heat values, machine exits only ranks (stories.ts).
import { isCacheNotifyConnected, matchesCacheScope, registerLocalCacheInvalidator } from "../lib/cache-notify.ts";
import { needsEnglish } from "@aihot/contracts/english";
import type { Locale } from "@aihot/contracts/i18n";
import { HOT_FACE_LIMIT, type HotParticipant, type HotStripEntry } from "@aihot/contracts/site";
import { sql } from "../db.ts";
import { storedHotRanking, tierRank, type HotEntry, type HotRanking } from "../events/hot.ts";
import { cached, cachedByKey } from "../lib/cache.ts";
import { proxiedImage, proxiedImageSet } from "../media/imgproxy.ts";
import { englishOf, readerReady } from "./reader-copy.ts";
import { publicSourceName } from "./rules.ts";
import { evidenceCondition, listedCondition } from "./scope.ts";

const rankingOptions = { freshMs: 60_000, maxStaleMs: 120_000, listenHealthy: isCacheNotifyConnected, requireListen: true };
const ranking = cached(queryLatestHotRanking, rankingOptions);

export function latestHotRanking(): Promise<HotRanking | null> {
  return ranking.get();
}

/** Search links follow the same current public evidence as every hot-ranking surface. */
export async function hotSearchLinks(lang?: Locale) {
  const ranking = await latestHotRanking();
  return (ranking ? await hotEntries(ranking, lang) : []).slice(0, 5).map(e => ({ rank: e.rank, title: e.title, to: `/story/${e.storyPublicId}` }));
}

async function queryLatestHotRanking(): Promise<HotRanking | null> {
  const row = await storedHotRanking();
  if (!row) return null;
  const now = new Date();
  const entries = row.entries;
  const current = entries.length ? await sql<{ story_id: number; article_id: string; story_title: string; url: string; source_name: string; latest_at: Date }[]>`
    SELECT DISTINCT ON (f.story_id, p.article_id) f.story_id, p.article_id, st.title AS story_title, p.url, s.name AS source_name,
      latest.at AS latest_at
    FROM facts f JOIN stories st ON st.id = f.story_id JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
    JOIN sources s ON s.id = p.source_id
    JOIN LATERAL (
      SELECT max(coalesce(p.published_at, p.discovered_at)) AS at
      FROM facts f JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
      WHERE f.story_id = st.id AND ${evidenceCondition()} AND ${listedCondition(now)}
    ) latest ON true
    WHERE f.story_id = ANY(${entries.map((entry) => entry.storyId)}::bigint[]) AND st.merged_into IS NULL AND p.article_id = ANY(${entries.map((entry) => entry.representativeItemId ?? "")}::text[])
      AND ${evidenceCondition()} AND ${listedCondition(now)}
    ORDER BY f.story_id, p.article_id, (fa.role = 'primary') DESC, f.id` : [];
  const valid = new Map(current.map((report) => [`${report.story_id}:${report.article_id}`, report]));
  // Regrouping can invalidate a saved representative before the next heat refresh. Do not link the
  // event to a report it no longer holds; the next normal ranking can choose its replacement.
  const visible = entries.flatMap((entry) => {
    const report = valid.get(`${entry.storyId}:${entry.representativeItemId}`);
    return report ? [{ ...entry, title: report.story_title, latestAt: report.latest_at.toISOString(), representativeUrl: report.url, representativeSource: report.source_name }] : [];
  });
  return { ...row, entries: visible };
}

/** Keep a ranked event readable through one of its ready reports while a digest or its usual seat waits. */
export async function hotEntries(ranking: HotRanking, lang?: Locale): Promise<Array<HotEntry & { editionSummary?: string | null }>> {
  if (!lang || !ranking.entries.length) return ranking.entries;
  const now = new Date();
  const ready = await sql<{ story_id: number; id: string; title: string; summary: string | null; url: string; name: string; localized: boolean }[]>`
    SELECT DISTINCT ON (f.story_id) f.story_id, p.article_id AS id, p.url, s.name,
      ${lang === "zh" ? sql`coalesce(p.reader_copy->'zh'->>'title', p.title)` : sql`p.title`} AS title,
      ${lang === "zh" ? sql`coalesce(p.reader_copy->'zh'->>'summary', p.summary)` : sql`p.summary`} AS summary,
      p.reader_copy IS NOT NULL AS localized
    FROM unnest(${ranking.entries.map((entry) => entry.storyId)}::bigint[], ${ranking.entries.map((entry) => entry.representativeItemId ?? "")}::text[]) ranked(story_id, item_id)
    JOIN facts f ON f.story_id = ranked.story_id JOIN fact_articles fa ON fa.fact_id = f.id
    JOIN publications p ON p.article_id = fa.article_id JOIN sources s ON s.id = p.source_id
    WHERE ${evidenceCondition()} AND ${listedCondition(now)} AND ${readerReady(lang)}
    ORDER BY f.story_id, (p.article_id = ranked.item_id) DESC, p.timeline_at DESC, p.article_id`;
  const byStory = new Map(ready.map((r) => [Number(r.story_id), r]));
  const translations = lang === "en" ? await englishOf([
    ...ranking.entries.map((e) => e.title), ...ready.map((r) => r.title),
  ].filter(needsEnglish)) : null;
  const inEnglish = (text: string) => needsEnglish(text) ? translations?.get(text) : text;
  return ranking.entries.flatMap((entry) => {
    const row = byStory.get(entry.storyId);
    if (!row) return [];
    const title = lang === "en" ? inEnglish(entry.title) || inEnglish(row.title) : row.localized ? row.title : entry.title;
    if (!title) return [];
    return [{ ...entry, title, representativeItemId: row.id, representativeUrl: row.url, representativeSource: row.name,
      ...(row.localized && { editionSummary: row.summary }) }];
  });
}

/** Participants' public names and faces across the whole ranking, shared by the home strip and the hot page. */
const participantsCache = cachedByKey((ranking: HotRanking) => String(ranking.id), queryRankingParticipants, { ...rankingOptions, maxKeys: 16 });

export function rankingParticipants(ranking: HotRanking) {
  return participantsCache(ranking);
}

registerLocalCacheInvalidator((scope) => {
  if (matchesCacheScope(scope, ["lists", "hot"])) {
    ranking.clear();
    participantsCache.clear();
  }
});


async function queryRankingParticipants(ranking: HotRanking) {
  const ids = ranking.entries.map((e) => e.storyId);
  const sources = [...new Set(ranking.entries.flatMap((e) => e.participants.map((p) => p.sourceId)))];
  // Cached publisher icons belong to the source even when it has no current signal in these stories.
  const faces = await sql<{ id: string; name: string; icon_url: string | null; avatar: string | null }[]>`
    SELECT s.id, s.name, s.icon_url, post.avatar
    FROM sources s
    LEFT JOIN LATERAL (
      SELECT a.x_post->>'avatarUrl' AS avatar
      FROM story_signals ss JOIN articles a ON a.id = ss.article_id
      WHERE s.kind = 'x_search' AND s.icon_url IS NULL AND ss.source_id = s.id AND ss.story_id = ANY(${ids}::bigint[])
        AND nullif(a.x_post->>'avatarUrl', '') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM publications p WHERE p.article_id = a.id AND (p.suppress_original OR p.visibility <> 'public'))
      ORDER BY a.discovered_at DESC, a.id DESC LIMIT 1
    ) post ON true
    WHERE s.id = ANY(${sources}::text[])`;
  const facesById = new Map(faces.map((f) => [f.id, { name: f.name, icon: f.icon_url ?? f.avatar }]));
  return (e: HotEntry): HotParticipant[] => {
    const people = e.participants
      .map((p, i) => {
        const live = facesById.get(p.sourceId);
        return { p, i, name: p.account ?? live?.name ?? p.name, icon: live?.icon ?? null };
      })
      .sort((x, y) => Number(y.p.kind === "editorial") - Number(x.p.kind === "editorial") || tierRank(x.p.tier) - tierRank(y.p.tier) || Number(!!y.icon) - Number(!!x.icon) || x.i - y.i);
    // A publisher's blog and its X account share a public name: listed once, with the first face.
    const named = new Map<string, (typeof people)[number]>();
    for (const person of people) {
      const name = publicSourceName(person.name);
      const key = person.p.account ? `hn:${person.p.account}` : name;
      if (!named.has(key)) named.set(key, { ...person, name });
    }
    // Every name stays for the tooltip; only visible faces carry image URLs.
    return [...named.values()].map(({ p, icon, name }, i): HotParticipant => {
      const person: HotParticipant = { sourceId: p.account ? `${p.sourceId}:${p.account}` : p.sourceId, name, kind: p.kind };
      if (p.kind === "editorial" && i < HOT_FACE_LIMIT) {
        person.iconUrl = proxiedImage(icon, "avatar");
        const srcSet = proxiedImageSet(icon, "avatar");
        if (srcSet) person.iconSrcSet = srcSet;
      }
      return person;
    });
  };
}

/** Home "current hot" strip: 3–5 entries from the same ranking, hidden when there are fewer than 3. */
export async function loadHotStrip(lang?: Locale): Promise<HotStripEntry[] | null> {
  const ranking = await latestHotRanking();
  if (!ranking) return null;
  const entries = await hotEntries(ranking, lang);
  if (entries.length < 3) return null;
  const participants = await rankingParticipants(ranking);
  return entries.slice(0, 5).map((e) => ({
    rank: e.rank,
    title: e.title,
    heat: e.heat,
    trend: e.trend,
    storyPublicId: e.storyPublicId,
    itemId: e.representativeItemId,
    participants: participants(e),
    participantCount: e.participantCount,
  }));
}
