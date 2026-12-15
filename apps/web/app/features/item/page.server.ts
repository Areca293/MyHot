import { WAITING_ENGLISH_SECONDS } from "@aihot/contracts/english";
import type { ItemEditionPending, SiteItemDetail, StoryFollowupsResponse } from "@aihot/contracts/site";
import { apiGet, cachedPage, loadOr404, pagePathname } from "../../lib/api.server";
import { apiIn, localeOf, type Locale } from "../../lib/i18n";
import { titleCacheSeconds } from "../../lib/seo";
import { attachServerBody } from "./ssr-body";

/**
 * 事件后续 in the first HTML: how search engines reach the event page. An event without any answers 404.
 * A page that leads its row lists the row's facts above, so they are left out of it, by fact.
 */
function loadFollowups(item: SiteItemDetail, locale: Locale, signal: AbortSignal): Promise<StoryFollowupsResponse | null> {
  if (!item.story) return Promise.resolve(null);
  const listed = item.developments?.length && item.group ? [item.group.factId, ...(item.group.alsoFactIds ?? [])] : [];
  const query = listed.length ? `?exclude=${listed.map(encodeURIComponent).join(",")}` : "";
  return apiGet<StoryFollowupsResponse>(apiIn(`/stories/${item.story.publicId}/followups${query}`, locale), { signal }).catch(() => null);
}

const HISTORICAL_ARTICLE_AGE_MS = 24 * 3600_000;
const HISTORICAL_ARTICLE_SHARED_SECONDS = 86_400;

/** Article pages open on the original. Older explicit original URLs still point to that same view. */
export async function loadItemPage(request: Request, id: string, edition: "default" | "original") {
  const locale = localeOf(pagePathname(request));
  const wantsTranslation = edition === "default" && new URL(request.url).searchParams.get("body") === "zh";
  const suffix = locale === "en" ? (new URL(request.url).searchParams.get("body") === "original" ? "?body=original" : "")
    : wantsTranslation ? "" : edition === "original" ? "/original" : "?body=original";
  const path = apiIn(`/items/${encodeURIComponent(id)}${suffix}`, locale);
  const upstream = new Headers();
  const rawItem = await loadOr404<SiteItemDetail | ItemEditionPending>(path, { signal: request.signal, responseHeaders: upstream });
  if ("editionPending" in rawItem) return cachedPage(0, { item: rawItem, followups: null });
  const { followups: inlinedFollowups, ...detail } = rawItem;
  const followups = inlinedFollowups !== undefined ? inlinedFollowups : await loadFollowups(detail, locale, request.signal);
  let item: SiteItemDetail = detail;
  if (!new URL(request.url).pathname.endsWith(".data") && detail.body) {
    const activeHtml = detail.body[detail.bodyLanguage] ?? detail.body.original ?? detail.body.zh;
    if (activeHtml) {
      item = { ...detail, body: { ...detail.body, ...(detail.body.en === undefined ? {} : { en: null }), zh: null, original: null } };
      attachServerBody(item, activeHtml);
    }
  }
  // Historical articles (>24 h old) rarely change and are purged explicitly by ops.purge on edits/withdrawals;
  // browser reuse remains capped at BROWSER_MAX_SECONDS (5 min).
  const publishedMs = Date.parse(item.timelineAt ?? item.publishedAt ?? "");
  const sharedSeconds = Number.isFinite(publishedMs) && Date.now() - publishedMs >= HISTORICAL_ARTICLE_AGE_MS
    ? HISTORICAL_ARTICLE_SHARED_SECONDS
    : 600;
  const waitingEn = locale === "en" && item.indexable && !item.thinEnglish && item.enIndexable === false;
  const titleToCheck = item.indexable && !(locale === "en" && item.thinEnglish) ? item.title : null;
  const ttl = waitingEn ? Math.min(sharedSeconds, WAITING_ENGLISH_SECONDS) : titleCacheSeconds(sharedSeconds, locale, titleToCheck);
  return cachedPage(ttl, { item, followups }, upstream);
}
