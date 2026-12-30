// What the judging steps read about an article: loaded once per analysis and rendered per step.
import { createHash } from "node:crypto";
import { forEachConcurrent } from "../lib/http-fetch.ts";
import sharp from "sharp";
import { describePublicationTime } from "../sources/dates.ts";
import { sourceFetchesBody } from "../sources/uses.ts";
import { sql } from "../db.ts";
import { collapseWhitespace, htmlBlockText, mergeDistinctText, truncate } from "../lib/text.ts";
import { produceImage, rasterImage, SVG_PASSTHROUGH_MAX_BYTES } from "../media/images.ts";
import { editorialPolicy } from "../modules.ts";
import type { EditorialLoadedImages, EditorialLoadImagesOptions } from "./policy.ts";
import type { ContentPart } from "../providers/llm.ts";
import { truncateBodyHeadTail } from "./writing.ts";
import { withXArticle } from "../content/posts.ts";
import { collectImageUrls, htmlAltText, mediaAltText } from "../content/presentation.ts";

export interface AnalyzeInputArticle {
  id: string;
  revision: number;
  title: string;
  url: string;
  author: string | null;
  language?: string | null;
  publishedAt: Date | null;
  publicationTime?: string | null;
  /** When the site first saw it; never evidence of when the source published it. */
  discoveredAt?: Date | null;
  bodyText: string | null;
  fullBodyText?: string | null;
  excerpt: string | null;
  /** pending: no body fetched yet; ok; unconfirmed: fetching failed; none. */
  bodyStatus?: string;
  xPost: Record<string, any> | null;
  twitterSummaryOnly?: boolean;
  rawXPostText?: string | null;
  rawXQuotedText?: string | null;
  xArticleText?: string | null;
  imageUrls?: string[];
  media: Array<Record<string, any>>;
  source: {
    name: string;
    kind: string;
    tier: string;
    /** Raises the tier's selection threshold (industry/selection.ts classes); null for none. */
    selectionClass?: string | null;
    firstParty: boolean;
    tags?: string[];
    ownerEntityId?: string | null;
    /** The source asks for the article page (fetchPublicContent, detail pages, web listings). */
    fetchesBody?: boolean;
    language?: string | null;
    siteFulltext?: boolean;
  };
  /** Stored Chinese translation of the body (e.g. a full post whose original was truncated). */
  translationZh?: string | null;
  /** Readers have had it in 精选 and its latest judgement still selected it (runSelectionScores). */
  standing?: boolean;
}

export async function loadAnalyzeInput(articleId: string): Promise<AnalyzeInputArticle | null> {
  return (await loadInputs([articleId], Boolean(editorialPolicy().reviewAnalysis)))[0] ?? null;
}

export function loadPrefilterInputs(ids: string[]) {
  return loadInputs(ids, false);
}

async function loadInputs(ids: string[], review: boolean): Promise<AnalyzeInputArticle[]> {
  const rows = await sql<{
    id: string; revision: number; title: string; url: string; author: string | null; language: string | null; published_at: Date | null; publication_time: string | null; discovered_at: Date;
    body_text: string | null; body_html: string | null; excerpt: string | null; body_status: string; x_post: Record<string, any> | null; x_article: { title?: string; text?: string; html?: string } | null;
    cover: Record<string, any> | null; media: Array<Record<string, any>>; source_name: string; source_kind: string; tier: string; selection_class: string | null; source_tags: string[]; owner_entity_id: string | null;
    config: Record<string, any>; site_fulltext: boolean; twitter_summary_only: boolean; translation_zh: string | null; standing: boolean | null;
  }[]>`
    SELECT a.id, a.revision, a.title, a.url, a.author, a.language, a.published_at, a.publication_time, a.discovered_at, a.body_text, a.excerpt, a.body_status, a.x_post, a.x_article, a.media,
           ${review ? sql`a.body_html, a.cover` : sql`NULL AS body_html, NULL AS cover`},
           s.name AS source_name, s.kind AS source_kind, s.tier, s.selection_class, s.tags AS source_tags, s.owner_entity_id, s.config, s.site_fulltext,
           (a.raw ? 'twitter') AND NOT s.site_fulltext AS twitter_summary_only, tr.body_text AS translation_zh,
           (EXISTS (SELECT 1 FROM selected_state st WHERE st.article_id = a.id)
             AND (SELECT x.selected FROM analyses x WHERE x.article_id = a.id ORDER BY x.input_revision DESC, x.id DESC LIMIT 1)) AS standing
    FROM articles a JOIN sources s ON s.id = a.source_id
    LEFT JOIN translations tr ON tr.article_id = a.id AND tr.lang = 'zh' AND tr.revision >= a.revision
    WHERE a.id = ANY(${ids}::text[])`;
  return rows.map(row => ({
    id: row.id, revision: row.revision, title: row.title, url: row.url, author: row.author, language: row.language, publishedAt: row.published_at, publicationTime: row.publication_time, discoveredAt: row.discovered_at,
    bodyText: row.body_text,
    ...(row.twitter_summary_only ? { twitterSummaryOnly: true } : {}),
    excerpt: row.excerpt, bodyStatus: row.body_status, xPost: withXArticle(row.x_post, row.x_article),
    ...(review ? {
      fullBodyText: mergeDistinctText(row.body_text, htmlBlockText(row.body_html), htmlAltText(row.body_html), mediaAltText(row.media), typeof row.cover?.alt === "string" ? row.cover.alt : null) || null,
      rawXPostText: mergeDistinctText(row.x_post?.text ? String(row.x_post.text) : null, mediaAltText(row.x_post?.media)) || null,
      rawXQuotedText: mergeDistinctText(row.x_post?.quoted?.text ? String(row.x_post.quoted.text) : null, mediaAltText(row.x_post?.quoted?.media)) || null,
      xArticleText: mergeDistinctText(row.x_article?.title, row.x_article?.text, htmlBlockText(row.x_article?.html), htmlAltText(row.x_article?.html)) || null,
      imageUrls: collectImageUrls({ html: row.body_html, xArticleHtml: row.x_article?.html ?? null, cover: row.cover, media: row.media, xPost: row.x_post }),
    } : {}),
    media: row.media,
    source: {
      name: row.source_name, kind: row.source_kind, tier: row.tier, selectionClass: row.selection_class, firstParty: row.tier === "T1", tags: row.source_tags, ownerEntityId: row.owner_entity_id,
      language: typeof row.config.language === "string" ? row.config.language
        : typeof row.config.acceptLanguage === "string" ? row.config.acceptLanguage.split(/[,;]/)[0] : null,
      fetchesBody: sourceFetchesBody(row.source_kind, row.config, row.site_fulltext), siteFulltext: row.site_fulltext,
    },
    translationZh: row.translation_zh,
    standing: row.standing === true,
  }));
}

const KIND_LABEL: Record<string, string> = {
  rss: "RSS", web_list: "网页", json_list: "网页接口", x_search: "X 帖子", mp_account: "微信公众号", external: "外部上报",
};

/** The material as the structure step reads it (source facts, text, link). */
export function buildMaterial(a: AnalyzeInputArticle): string {
  // Conditions often occur at the end of an announcement: head+tail truncation keeps opening facts
  // and closing pricing/availability limits while stating omitted middle text explicitly.
  const body = (text: string) => truncateBodyHeadTail(text);
  const lines: string[] = [];
  lines.push("<source>");
  lines.push(`名称：${a.source.name}`);
  lines.push(`类型：${KIND_LABEL[a.source.kind] ?? a.source.kind}；分级：${a.source.tier}；一手来源：${a.source.firstParty ? "是" : "否"}`);
  lines.push("</source>");
  lines.push("<material>");
  if (a.publishedAt) lines.push(`发布时间：${describePublicationTime(a.publishedAt, a.publicationTime)}`);
  if (a.author) lines.push(`作者：${a.author}`);
  if (a.xPost) {
    lines.push(`作者：${a.xPost.authorName ?? ""} (@${a.xPost.handle ?? ""})`);
    lines.push(`帖子：\n${body(String(a.xPost.text ?? a.title))}`);
    if (a.xPost.quoted?.text) lines.push(`引用的帖子（@${a.xPost.quoted.handle ?? ""}）：\n${body(String(a.xPost.quoted.text))}`);
    if (a.translationZh) lines.push(`帖子中文译文：\n${truncate(a.translationZh, 4000)}`);
  } else {
    lines.push(`标题：${collapseWhitespace(a.title)}`);
    const original = a.bodyText ?? a.excerpt ?? "";
    lines.push(original ? `正文：\n${body(original)}` : "正文：（无）");
    if (a.translationZh && !a.bodyText) lines.push(`正文中文译文：\n${truncate(a.translationZh, 5000)}`);
  }
  lines.push(`原文链接：${a.url}`);
  lines.push("</material>");
  return lines.join("\n");
}

function rawInputHash(body: Buffer): string {
  return `raw:${createHash("sha256").update(body).digest("hex")}`;
}

function dataUriHash(uri: string): string {
  return createHash("sha256").update(uri).digest("hex");
}


/** Prefer the language visible in the article. Provider and source hints resolve sparse material. */
export function materialLanguage(a: AnalyzeInputArticle): string {
  const text = [a.title, a.xPost?.text ?? a.bodyText ?? a.excerpt].filter(Boolean).join(" ");

  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return "ja";
  if (/\p{Script=Hangul}/u.test(text)) return "ko";
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  if (han > 0 && (letters < 12 || han / letters >= 0.2)) return "zh";
  const declared = [a.language, a.source.language].find((hint) => hint && !/^(und|unknown|other|zxx)$/i.test(hint));
  const hint = declared?.toLowerCase().split(/[-_]/)[0];
  if (/^[\p{Script=Latin}\p{N}\p{P}\p{Z}\s]+$/u.test(text) && /[a-z]{2,} +[a-z]{2,}/i.test(text)) {
    return hint && !["zh", "ja", "ko"].includes(hint) ? hint : "en";
  }
  return hint ?? "und";
}

async function imagePart(body: Buffer, type: string): Promise<{ part: ContentPart; padded: boolean } | null> {
  if (!/^image\/(jpeg|png|webp)$/.test(type)) return null;
  const { width, height } = await sharp(body).metadata();
  // Vision providers reject either side at 10 pixels or below. Pad thin thumbnails without
  // dropping review evidence, stretching their content or changing the reader's cached image.
  let padded = false;
  if (width! <= 10 || height! <= 10) {
    body = await sharp(body).extend({ top: 0, left: 0, right: Math.max(0, 11 - width!), bottom: Math.max(0, 11 - height!), background: "#fff" }).toBuffer();
    padded = true;
  }
  return { part: { type: "image_url", image_url: { url: `data:${type};base64,${body.toString("base64")}` } }, padded };
}

/**
 * The article's first image, inlined along with its source URL so later review stages can reuse
 * the already-decoded bitmap without invoking sharp a second time.
 */
export async function firstImageEntry(a: Pick<AnalyzeInputArticle, "media"> & Partial<Pick<AnalyzeInputArticle, "xPost">>): Promise<{ url: string; part: ContentPart } | null> {
  const image = [...(a.xPost?.media ?? []), ...(a.xPost?.quoted?.media ?? []), ...(a.media ?? [])].find((m: any) => m.kind === "image" && m.url);
  if (!image) return null;
  const url = String(image.url).trim();
  if (!url) return null;
  try {
    let { body, type } = await produceImage(url, "thumb");
    // The display can retain a large vector to save transfer; the model still needs the bitmap
    // thumbnail it received before that optimization. Compact SVGs keep their existing omission.
    if (type === "image/svg+xml" && body.length > SVG_PASSTHROUGH_MAX_BYTES) {
      ({ body, type } = await rasterImage(body, type, "thumb"));
    }
    const built = await imagePart(body, type);
    return built ? { url, part: built.part } : null;
  } catch {
    return null;
  }
}

/**
 * The article's first image, inlined: models often cannot reach the original hosts, so they get the
 * site's cached thumbnail. None when it cannot be fetched.
 * A post without its own image shows the quoted post's (a reaction to a chart or a launch card).
 */
export async function firstImagePart(a: Pick<AnalyzeInputArticle, "media"> & Partial<Pick<AnalyzeInputArticle, "xPost">>): Promise<ContentPart | null> {
  return (await firstImageEntry(a))?.part ?? null;
}

const MAX_REVIEW_IMAGES = 16;

function decodeDataImage(url: string): { body: Buffer; type: string } | null {
  const m = /^data:(image\/[a-z0-9.+-]+)(?:;charset=[^;,]+)?;base64,([a-z0-9+/=\s]+)$/i.exec(url);
  if (!m) return null;
  return { type: m[1]!.toLowerCase(), body: Buffer.from(m[2]!.replace(/\s+/g, ""), "base64") };
}

export interface LoadArticleImagesOptions extends EditorialLoadImagesOptions {
  /** Images already decoded earlier in the same analysis (e.g. the understanding step's first image). */
  preloaded?: ReadonlyMap<string, ContentPart>;
}

/**
 * Loads up to MAX_REVIEW_IMAGES displayable article images as bitmap thumbnails for vision review.
 * When `knownHashes` is supplied, candidate hashes are checked before calling sharp so cached images
 * bypass metadata/padding/rasterization work while preserving cached negative verdicts.
 * Individual fetch/decode failures and overflow images beyond the cap are recorded in `unverifiedUrls`
 * instead of aborting verified siblings, so callers can verify what loaded and strip only unverified URLs.
 */
export async function loadArticleImageParts(urls: readonly string[], opts?: LoadArticleImagesOptions): Promise<EditorialLoadedImages> {
  const unique = [...new Set(urls.map((u) => u.trim()).filter(Boolean))];
  const toInspect = unique.slice(0, MAX_REVIEW_IMAGES);
  const overflow = unique.slice(MAX_REVIEW_IMAGES);
  const parts: Array<ContentPart | undefined> = new Array(toInspect.length);
  const preHashes: Array<string | null | undefined> = new Array(toInspect.length);
  const cachedHashes: Array<string | undefined> = new Array(toInspect.length);
  const failed: Array<string | undefined> = new Array(toInspect.length);

  type Fetched =
    | { kind: "preloaded"; part: ContentPart }
    | { kind: "raster"; body: Buffer; type: string; rawHash: string }
    | { kind: "bitmap"; body: Buffer; type: string; rawHash: string; dataHash: string };
  const fetched: Array<Fetched | undefined> = new Array(toInspect.length);

  await forEachConcurrent(toInspect, 4, async (url, index) => {
    try {
      const reused = opts?.preloaded?.get(url);
      if (reused) {
        fetched[index] = { kind: "preloaded", part: reused };
        return;
      }
      if (/^data:image\//i.test(url)) {
        const decoded = decodeDataImage(url);
        if (!decoded) {
          failed[index] = url;
          return;
        }
        fetched[index] = { kind: "raster", body: decoded.body, type: decoded.type, rawHash: rawInputHash(decoded.body) };
        return;
      }
      const { body, type } = await produceImage(url, "thumb");
      if (type === "image/svg+xml") {
        fetched[index] = { kind: "raster", body, type, rawHash: rawInputHash(body) };
      } else if (/^image\/(jpeg|png|webp)$/.test(type)) {
        const uri = `data:${type};base64,${body.toString("base64")}`;
        fetched[index] = { kind: "bitmap", body, type, rawHash: rawInputHash(body), dataHash: dataUriHash(uri) };
      } else {
        failed[index] = url;
      }
    } catch {
      failed[index] = url;
    }
  });

  // Check cache BEFORE invoking sharp so previously reviewed images skip decode, metadata and rasterization.
  const candidates: string[] = [];
  if (opts?.knownHashes) {
    for (const item of fetched) {
      if (!item || item.kind === "preloaded") continue;
      if (item.kind === "bitmap") candidates.push(item.dataHash, item.rawHash);
      else candidates.push(item.rawHash);
    }
  }
  const known = candidates.length > 0 && opts?.knownHashes ? await opts.knownHashes([...new Set(candidates)]) : null;

  const toDecode: number[] = [];
  for (let i = 0; i < fetched.length; i++) {
    const item = fetched[i];
    if (!item) continue;
    if (item.kind === "preloaded") {
      parts[i] = item.part;
      preHashes[i] = null;
      continue;
    }
    if (known) {
      const hit = item.kind === "bitmap"
        ? (known.has(item.dataHash) ? item.dataHash : known.has(item.rawHash) ? item.rawHash : null)
        : (known.has(item.rawHash) ? item.rawHash : null);
      if (hit) {
        cachedHashes[i] = hit;
        continue;
      }
    }
    toDecode.push(i);
  }

  await forEachConcurrent(toDecode, 4, async (index) => {
    const item = fetched[index]!;
    if (item.kind === "preloaded") return;
    try {
      let body = item.body;
      let type = item.type;
      let transformed = false;
      if (item.kind === "raster") {
        ({ body, type } = await rasterImage(body, type, "thumb"));
        transformed = true;
      }
      const built = await imagePart(body, type);
      if (built) {
        parts[index] = built.part;
        preHashes[index] = transformed || built.padded ? item.rawHash : null;
      } else {
        failed[index] = toInspect[index];
      }
    } catch {
      failed[index] = toInspect[index];
    }
  });

  const outParts: ContentPart[] = [];
  const outPreHashes: Array<string | null> = [];
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] !== undefined) {
      outParts.push(parts[i]!);
      outPreHashes.push(preHashes[i] ?? null);
    }
  }
  const resolvedCachedHashes = cachedHashes.filter((h): h is string => h !== undefined);
  const unverifiedUrls = [...failed.filter((u): u is string => u !== undefined), ...overflow];
  return {
    parts: outParts,
    ...(resolvedCachedHashes.length ? { cachedHashes: resolvedCachedHashes } : {}),
    ...(outPreHashes.some((h) => h !== null) ? { preHashes: outPreHashes } : {}),
    unverifiedCount: unverifiedUrls.length,
    unverifiedUrls,
  };
}
