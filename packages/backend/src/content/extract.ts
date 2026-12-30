// Article body extraction: direct network fetch and database revision persistence.
// Pure HTML/DOM/Readability parsing lives in content/readable.ts.
import { sql, type Db, type Tx } from "../db.ts";
import { guardedFetch, languageHeaders } from "../lib/http-fetch.ts";
import { assertPageContent } from "../lib/page-content.ts";
import { escapeXml } from "../lib/text.ts";
import { isVideoPageUrl } from "../lib/video-url.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { providerConfig, twitterEnabled } from "../providers/twitter/config.ts";
import { chargeTwitter, settleTwitterPage, twitterReceipt } from "../providers/twitter/quota.ts";
import { TwitterRejected, type TwitterArticle } from "../providers/twitter/types.ts";
import { weirProvider } from "../providers/twitter/weir.ts";
import type { SourceRow } from "../sources/types.ts";
import { onlyXArticleLink } from "./posts.ts";
import { contentHash, fillPublicationTime, reviseMaterial, updatePresentation, type MediaItem } from "./materials.ts";
import { markdownBody } from "./markdown.ts";
import { articleCover } from "./cover.ts";
import { collectImageUrls } from "./presentation.ts";
import { textToHtml } from "./sanitize.ts";
import { xVideoFigure } from "./video.ts";
import {
  isSignInRedirect, isSignInUrl, MIN_BODY_CHARS, pagePublicationDate, pageRules, readable, readableDocument,
  type ExtractedBody, type PageFindings, type PageRules, type PreserveRule,
} from "./readable.ts";
import {
  detectBlockedBody, extractMarkdownBody, extractRscBody, fetchAlternateMarkdown, htmlPageMeta,
} from "./web-page.ts";

/**
 * An article page is asked for as HTML: a server that converts whole pages to Markdown on request answers
 * with its menus and YAML metadata and none of the page's date or cover, and bypasses the source's page
 * rules. A page that declares its own Markdown copy
 * (`<link rel="alternate" type="text/markdown">`) and a URL that is a Markdown file are still read as Markdown.
 */
const ARTICLE_ACCEPT = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8";

export {
  isSignInRedirect, isSignInUrl, pagePublicationDate, pageRules, readable, readableDocument,
  type ExtractedBody, type PageRules, type PreserveRule,
};

export async function extractFromUrl(url: string, _subject: string, rules: PageRules = {}, opts: { sourceId?: string } = {}): Promise<ExtractedBody | null> {
  if (isVideoPageUrl(url)) return null;
  const target = new URL(url);
  if (rules.bodyUrlSuffix) target.pathname += rules.bodyUrlSuffix;
  let read: { body: ExtractedBody; pageUrl: string } | null = null;
  const reqHeaders = { accept: ARTICLE_ACCEPT, ...languageHeaders(rules.acceptLanguage) };
  try {
    const res = await guardedFetch(target.href, { headers: reqHeaders, timeoutMs: 20_000, maxBytes: 16 * 1024 * 1024 });
    if (isVideoPageUrl(res.url)) return null;
    if (isSignInRedirect(url, res.url)) return null;
    const type = res.headers.get("content-type") ?? "";
    const landed = res.url || target.href;
    if (res.status === 200 && /^text\/markdown\b/i.test(type)) {
      const raw = res.text();
      if (!detectBlockedBody(raw, type, target.href, landed, res.status)) {
        const got = extractMarkdownBody(raw, landed);
        if (got) read = { body: got, pageUrl: landed };
      }
    } else if (res.status === 200 && /^(?:text\/plain|text\/x-(?:diff|patch))\b/i.test(type)) {
      const text = res.text().trim();
      if (text.length < MIN_BODY_CHARS) return null;
      if (detectBlockedBody(text, type, target.href, landed, res.status)) return null;
      assertPageContent("", text);
      return { html: `<pre>${escapeXml(text)}</pre>`, text, images: [], via: "text" };
    } else if (res.status === 200 && /html/i.test(type)) {
      const html = res.text();
      if (!detectBlockedBody(html, type, target.href, landed, res.status)) {
        const alt = await fetchAlternateMarkdown(html, landed, {
          headers: languageHeaders(rules.acceptLanguage),
          timeoutMs: 20_000,
          maxBytes: 16 * 1024 * 1024,
        });
        if (alt?.status === "ok" && !detectBlockedBody(alt.text, alt.contentType, alt.askedUrl, alt.url, 200)) {
          const got = extractMarkdownBody(alt.text, alt.url, htmlPageMeta(html, landed, rules.utcOffset));
          if (got) read = { body: got, pageUrl: landed };
        }
        if (!read && alt?.status !== "blocked") {
          const found: PageFindings = {};
          const got = readable(html, landed, rules, found) ?? extractRscBody(html, landed, rules);
          if (got) read = { body: got, pageUrl: landed };
        }
      }
    }
  } catch {
    return null;
  }
  // Outside the page's read: a failure of the store while checking the cover is no unreadable page.
  return read ? { ...read.body, cover: await articleCover(read.body.cover ?? null, url, read.pageUrl, opts.sourceId) } : null;
}

/** Ordinary article pages; player pages have no article body, and social posts arrive separately. */
export function pageFetchable(url: string, sourceKind: string): boolean {
  if (sourceKind === "x_search" || sourceKind === "mp_account" || isVideoPageUrl(url)) return false;
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && !/(^|\.)(x\.com|twitter\.com|mp\.weixin\.qq\.com)$/i.test(u.hostname);
  } catch {
    return false;
  }
}

/** Fetches and stores the body of one article. Unconfirmed bodies are recorded as such. */
export async function extractArticleBody(articleId: string): Promise<"ok" | "unconfirmed" | "skipped"> {
  const [a] = await sql<{ id: string; source_id: string; url: string; body_status: string; revision: number; x_post: { tweetId?: string } | null; config: SourceRow["config"]; weir_article: boolean }[]>`
    SELECT a.id, a.source_id, a.url, a.body_status, a.revision, a.x_post, s.config,
      (a.raw->'twitter'->>'provider' = 'weir' AND a.raw->'twitter' ? 'xArticleId') AS weir_article
    FROM articles a JOIN sources s ON s.id = a.source_id WHERE a.id = ${articleId}`;
  if (!a || a.body_status === "ok") return "skipped";
  if (a.x_post?.tweetId) {
    if (a.weir_article) return extractWeirArticle(a.id, a.x_post.tweetId, a.url, a.revision);
    return markUnconfirmed(a.id, a.revision);
  }
  const got = await extractFromUrl(a.url, `article:${a.id}`, pageRules(a.config), { sourceId: a.source_id });
  if (!got) {
    return markUnconfirmed(articleId, a.revision);
  }
  // The body is new content: a new revision, so an analysis of the body-less input counts as stale.
  return sql.begin(async (tx) => {
    const [row] = await tx<{ title: string; excerpt: string | null; content_hash: string | null; media: MediaItem[] }[]>`
      SELECT title, excerpt, content_hash, media FROM articles
      WHERE id = ${articleId} AND revision = ${a.revision} AND body_status <> 'ok' FOR UPDATE`;
    if (!row) return "skipped";
    const time = a.config.detail?.publishedAtAuthoritative === true ? null : await fillPublicationTime(tx, articleId, got.publishedAt, undefined, got.publicationTime);
    const hash = contentHash({ title: row.title, bodyText: got.text, excerpt: row.excerpt });
    // A cover decided before (when the article was first stored) stays.
    const cover = got.cover ? sql.json(got.cover as never) : null;
    if (!time && hash === row.content_hash) {
      await updatePresentation(tx, articleId, { html: got.html, media: row.media.length ? row.media : got.images, cover: got.cover ?? undefined });
      await tx`UPDATE articles SET body_status = 'ok', cover = coalesce(cover, ${cover}::jsonb), updated_at = now() WHERE id = ${articleId}`;
      return "ok";
    }
    await reviseMaterial(tx, articleId, {
      set: sql`body_html = ${got.html}, body_text = ${got.text}, body_status = 'ok', cover = coalesce(cover, ${cover}::jsonb),
        media = CASE WHEN jsonb_array_length(media) = 0 THEN ${sql.json(got.images as never)}::jsonb ELSE media END`,
      hash, title: row.title, bodyText: got.text,
    });
    return "ok";
  });
}

async function markUnconfirmed(articleId: string, revision: number, db: Db = sql): Promise<"unconfirmed" | "skipped"> {
  const rows = await db`UPDATE articles SET body_status = 'unconfirmed', updated_at = now()
    WHERE id = ${articleId} AND revision = ${revision} AND body_status <> 'ok' RETURNING id`;
  return rows.length ? "unconfirmed" : "skipped";
}

function weirArticleHtml(article: TwitterArticle, url: string): string {
  const body = (article.markdown && markdownBody(article.markdown, url)) || textToHtml(article.text);
  const seen = new Set(collectImageUrls({ html: body }));
  const attachments = article.media.map(media => {
    if (media.kind === "video") return xVideoFigure(media);
    return seen.has(media.url) ? "" : `<figure><img src="${escapeXml(media.url)}" alt=""></figure>`;
  });
  return body + attachments.join("");
}

async function extractWeirArticle(articleId: string, tweetId: string, url: string, revision: number): Promise<"ok" | "unconfirmed" | "skipped"> {
  const cfg = providerConfig("weir");
  if (!twitterEnabled() || cfg.reason || !cfg.modelAllowed) return markUnconfirmed(articleId, revision);
  const provider = weirProvider(cfg);
  try {
    const { answer: { page }, receiptId } = await chargeTwitter(provider, twitterReceipt("weir", `article:${articleId}`, String(revision)), 1,
      async () => ({ page: await provider.readPost(tweetId) }));
    const found = page.posts[0]?.articleBody;
    return await sql.begin(async tx => {
      await settleTwitterPage(tx, "weir", receiptId, page);
      await completeReceipt(tx, receiptId);
      return found ? storeXArticle(tx, articleId, revision, { title: found.title, text: found.text, html: weirArticleHtml(found, url) })
        : markUnconfirmed(articleId, revision, tx);
    });
  } catch (error) {
    if (error instanceof TwitterRejected && error.status === 404) return markUnconfirmed(articleId, revision);
    throw error;
  }
}

async function storeXArticle(tx: Tx, articleId: string, revision: number, got: { title: string; text: string; html: string | null }): Promise<"ok" | "skipped"> {
  const [row] = await tx<{ title: string; excerpt: string | null; body_text: string | null; x_post: { text?: string } | null; x_article: { title?: string | null; text?: string; html?: string | null } | null }[]>`
    SELECT title, excerpt, body_text, x_post, x_article FROM articles
    WHERE id = ${articleId} AND revision = ${revision} AND body_status <> 'ok' FOR UPDATE`;
  if (!row) return "skipped";
  const block = (a: { title?: string | null; text?: string } | null) => (a ? [a.title ? `# ${a.title}` : "", a.text ?? ""].filter(Boolean).join("\n\n") : "");
  // The post's own text, without an article appended by an earlier extraction (an admin re-run
  // extracts again from the post; appending once more would repeat the article).
  const previous = block(row.x_article);
  let base = row.body_text ?? "";
  if (previous && base.endsWith(previous)) base = base.slice(0, -previous.length).replace(/\s+$/, "");
  const title = got.title && onlyXArticleLink(row.x_post?.text) ? got.title : row.title;
  const bodyText = [base, block(got)].filter(Boolean).join("\n\n");
  if (bodyText === row.body_text && title === row.title) {
    // The same words can have new media or HTML blocks. Update their presentation (or revise when policy requires review).
    if (got.html) {
      await updatePresentation(tx, articleId, { xArticleHtml: got.html });
    }
    await tx`UPDATE articles SET body_status = 'ok', x_article = ${tx.json(got as never)}, updated_at = now() WHERE id = ${articleId}`;
    return "ok";
  }
  await reviseMaterial(tx, articleId, {
    set: sql`title = ${title}, body_text = ${bodyText}, x_article = ${sql.json(got as never)}, body_status = 'ok'`,
    hash: contentHash({ title, bodyText, excerpt: row.excerpt }), title, bodyText,
  });
  return "ok";
}
