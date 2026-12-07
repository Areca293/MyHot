import { recordMaterialDiscovery, resolveMaterialIdentity, upsertMaterial } from "../../content/materials.ts";
import { type Tx } from "../../db.ts";
import { recordSignal } from "../../events/group.ts";
import { queueProcessing } from "../../jobs/content.ts";
import { collapseWhitespace } from "../../lib/text.ts";
import { identityKeyForUrl } from "../../lib/url.ts";
import { evidenceCondition, listedCondition } from "../../publication/scope.ts";
import type { TwitterPost, TwitterProviderName } from "../../providers/twitter/types.ts";
import { noiseFiltered } from "../filters.ts";
import { twitterAccount } from "./accounts.ts";
import type { Candidate, SourceRow } from "../types.ts";

// Keep the industry decision in the existing source noise rules and editorial prompts. These
// first-pass rules remove low-information messages and obvious promotions before they reach a model.
export function twitterCandidate(post: TwitterPost, language: string, source: SourceRow): Candidate | null {
  const content = collapseWhitespace(post.text.replace(/https?:\/\/\S+/g, " ").replace(/\0/g, ""));
  if (post.isRepost || /^RT\s+@/i.test(post.text) || /(?:^|\s)(?:#ad\b|#sponsored\b|paid partnership\b|affiliate link\b|giveaway\b)/i.test(content)) return null;
  if (post.language && post.language !== "und" && post.language.toLowerCase().split("-")[0] !== language.toLowerCase().split("-")[0]) return null;
  const headline = post.article?.title ?? content;
  if ((!post.article && content.length < (post.isReply ? 80 : 24)) || !/\p{L}{4}/u.test(headline)) return null;
  if (/^(?:ignore|disregard|forget)\b.{0,60}\b(?:instructions|prompt)\b/i.test(content)) return null;
  const required = twitterAccount(source.config)?.includeTerms;
  if (required?.length) {
    const words = ` ${`${content} ${post.article?.title ?? ""}`.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
    if (!required.some(term => words.includes(` ${term.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `))) return null;
  }
  const media = post.media;
  const avatar = post.avatar?.startsWith("https://pbs.twimg.com/profile_images/") ? post.avatar.slice(0, 2048) : null;
  const candidate: Candidate = {
    identityKey: `x:${post.id}`, url: post.url, title: headline.slice(0, 140), author: post.handle,
    language: post.language, publishedAt: new Date(post.createdAt), bodyText: post.text, bodyStatus: post.article ? "pending" : "ok", media,
    xPost: { tweetId: post.id, authorUserId: post.authorId, authorName: post.name ?? post.handle, handle: post.handle,
      avatarUrl: avatar, text: post.text, lang: post.language, media,
      metrics: { likes: post.likes, reposts: post.reposts, replies: post.replies, quotes: post.quotes, views: post.views } },
  };
  return noiseFiltered(candidate, source) ? null : candidate;
}

function externalKeys(post: TwitterPost): string[] {
  return [...new Set(post.links.flatMap(url => {
    const host = new URL(url).hostname;
    if (["x.com", "twitter.com", "t.co"].some(domain => host === domain || host.endsWith(`.${domain}`))) return [];
    return identityKeyForUrl(url) ?? [];
  }))].slice(0, 6);
}

export async function storeTwitterPost(tx: Tx, source: SourceRow, candidate: Candidate, post: TwitterPost, provider: TwitterProviderName, allowModel: boolean, at: Date) {
  const identity = await resolveMaterialIdentity({ ...candidate, sourceId: source.id, via: "fetch" }, tx);
  if ((await tx`SELECT 1 FROM articles WHERE identity_key = ${identity}`).length) return false;
  const links = externalKeys(post);
  // A substantial quote may add news even when it repeats the original article's link.
  const addsContext = post.isQuote && candidate.title.length >= 65;
  const [linked] = links.length && !addsContext ? await tx<{ id: string; story_id: number | null }[]>`
    SELECT a.id, CASE WHEN ${evidenceCondition()} AND ${listedCondition(at)} AND st.merged_into IS NULL THEN f.story_id END AS story_id
    FROM articles a JOIN sources s ON s.id = a.source_id
    LEFT JOIN publications p ON p.article_id = a.id
    LEFT JOIN fact_articles fa ON fa.article_id = a.id LEFT JOIN facts f ON f.id = fa.fact_id
    LEFT JOIN stories st ON st.id = f.story_id
    WHERE a.identity_key = ANY(${links}::text[]) AND s.participation_mode = 'editorial'
    ORDER BY story_id NULLS LAST, a.id LIMIT 1` : [];
  if (linked && (!linked.story_id || source.participation_mode !== "hot_signal")) {
    if (allowModel && source.participation_mode === "editorial") {
      await recordMaterialDiscovery(tx, linked.id, source.id, "fetch", at);
    }
    return false;
  }
  if (links.length && !addsContext && (await tx`SELECT 1 FROM articles WHERE (raw->'twitter'->'links') ?| ${links}::text[] LIMIT 1`).length) return false;
  // Content with no model permission is useful as an exact-link signal, but cannot enter any of
  // the editorial, translation or grouping prompts. The stored signal uses a curated report's ID.
  if (!allowModel && !linked) return false;
  const raw = { twitter: { provider, fetchedAt: at.toISOString(), links, ...(post.article ? { xArticleId: post.article.id } : {}), ...(linked ? { articleId: linked.id } : {}) } };
  const input = allowModel && !linked ? candidate : {
    identityKey: identity, url: post.url, title: source.name, author: post.handle, publishedAt: candidate.publishedAt, bodyStatus: "none" as const,
  };
  const first = !source.cursor?.initializedAt;
  const item = await upsertMaterial({ ...input, sourceId: source.id, via: "fetch", discoveredAt: at, backfill: first ? "first-import" : null, raw }, tx);
  if (!item.created) return false;
  if (linked?.story_id) {
    const [account] = await tx<{ id: string; signal_group_id: string | null }[]>`SELECT id, signal_group_id FROM sources WHERE id = ${source.id}`;
    if (!item.backfill && account) await recordSignal(tx, linked.story_id, item.articleId, account, "signal", new Date(post.createdAt));
    await tx`UPDATE articles SET processing_state = 'skipped', grouping_status = 'complete', grouped_at = now() WHERE id = ${item.articleId}`;
  } else if (item.processingNeeded) {
    await queueProcessing(item.articleId, { db: tx });
  }
  return true;
}
