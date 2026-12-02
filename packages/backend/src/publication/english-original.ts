// English reader eligibility comes from the original material, before translations or editorial copy.
import { readFileSync } from "node:fs";
import path from "node:path";
import { HAN } from "@aihot/contracts/english";
import { REPO_ROOT } from "../config.ts";
import { sql, type Db } from "../db.ts";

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
          AND EXISTS (
            SELECT 1 FROM sources s
            JOIN unnest(${feedIds}::text[], ${feedUrls}::text[]) AS feed(id, url)
              ON feed.id = s.id AND feed.url = s.config->>'feedUrl'
            WHERE s.id = a.source_id AND s.kind = 'rss'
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
