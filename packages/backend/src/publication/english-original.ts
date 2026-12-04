// English reader eligibility comes from the original material, before translations or editorial copy.
import { readFileSync } from "node:fs";
import path from "node:path";
import { HAN } from "@aihot/contracts/english";
import { REPO_ROOT } from "../config.ts";
import { sql, type Db } from "../db.ts";
import { evidenceCondition, storyReportCondition } from "./scope.ts";

interface SeedSource {
  id: string;
  kind: string;
  original_language?: string;
  config: { feedUrl?: string };
}

const { sources } = JSON.parse(readFileSync(path.join(REPO_ROOT, "industry/sources.json"), "utf8")) as { sources: SeedSource[] };
const englishFeeds = sources.filter((s) => s.kind === "rss" && s.original_language === "en" && s.config.feedUrl);
const feedIds = englishFeeds.map((s) => s.id);
const feedUrls = englishFeeds.map((s) => s.config.feedUrl!);

// A feed can mix languages or label an item incorrectly. Check the original title and the first part
// of the original text as well. A short quotation in a longer English article can still be legitimate.
const nativeScript = HAN.slice(0, -1) + "\u3040-\u30ff\u0400-\u052f\u0600-\u06ff\uac00-\ud7af]";
const otherLetters = `[^${nativeScript.slice(1)}`;
const body = sql`left(coalesce(a.x_article->>'text', a.x_post->>'text', a.body_text, a.excerpt, ''), 3000)`;

// Unlabelled material needs both source provenance and some English prose. Latin script alone
// also occurs in French, Spanish and other languages.
const englishWords = String.raw`\m(the|and|with|for|from|this|that|are|has|was|were|will|about|their|which|your|its|been|into|through|there|more)\M`;

export const englishOriginalCondition = () => sql`
  AND EXISTS (
    SELECT 1 FROM articles a
    WHERE a.id = p.article_id
      AND a.title ~ '[A-Za-z]' AND a.title !~ ${nativeScript}
      AND length(regexp_replace(${body}, ${otherLetters}, '', 'g')) * 10 <= length(${body})
      AND (
        lower(split_part(replace(trim(a.language), '_', '-'), '-', 1)) IN ('en', 'eng')
        OR (
          coalesce(lower(trim(a.language)), '') IN ('', 'und', 'unknown')
          AND regexp_count(concat_ws(' ', a.title, left(${body}, 1200)), ${englishWords}, 1, 'i') >= 2
          AND EXISTS (
            SELECT 1 FROM sources s
            WHERE s.id = a.source_id AND (
              s.kind IN ('rss', 'web_list', 'json_list') AND s.config->>'originalLanguage' = 'en'
              OR s.kind = 'rss' AND EXISTS (
                SELECT 1 FROM unnest(${feedIds}::text[], ${feedUrls}::text[]) AS feed(id, url)
                WHERE feed.id = s.id AND feed.url = s.config->>'feedUrl'
              )
            )
          )
        )
      )
  )`;

export interface EnglishOriginal {
  title: string | null;
}

/** The original title can be reused only while public policy allows the original to be shown. */
export async function englishOriginals(ids: Iterable<string>, db: Db = sql): Promise<Map<string, EnglishOriginal>> {
  const keys = [...new Set(ids)];
  if (!keys.length) return new Map();
  const rows = await db<{ id: string; title: string | null }[]>`
    SELECT p.article_id AS id, CASE WHEN NOT p.suppress_original THEN p.original_title END AS title
    FROM publications p
    WHERE p.article_id = ANY(${keys}::text[]) AND p.visibility IN ('public', 'summary-only') ${englishOriginalCondition()}`;
  return new Map(rows.map(({ id, title }) => [id, { title }]));
}

export interface EnglishStoryEvidence {
  publicId: string;
  itemId: string;
  title: string;
  originalTitle: string | null;
}

/** One current English original can supply a safe link title for an event. */
export async function englishStoryEvidence(publicIds: Iterable<string>): Promise<Map<string, EnglishStoryEvidence>> {
  const ids = [...new Set(publicIds)].filter((id) => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id));
  if (!ids.length) return new Map();
  const rows = await sql<EnglishStoryEvidence[]>`
    SELECT DISTINCT ON (st.public_id) st.public_id AS "publicId", p.article_id AS "itemId", p.title,
      CASE WHEN NOT p.suppress_original THEN p.original_title END AS "originalTitle"
    FROM stories st JOIN facts f ON f.story_id = st.id
    JOIN fact_articles fa ON fa.fact_id = f.id JOIN publications p ON p.article_id = fa.article_id
    JOIN sources s ON s.id = p.source_id
    WHERE st.public_id = ANY(${ids}::uuid[]) AND st.merged_into IS NULL
      AND ${evidenceCondition()} AND ${storyReportCondition(new Date())} ${englishOriginalCondition()}
    ORDER BY st.public_id, p.timeline_at DESC, p.article_id DESC`;
  return new Map(rows.map((row) => [row.publicId, row]));
}
