import type { ItemEditionPending, SiteItemDetail, StoryFollowupsResponse } from "@aihot/contracts/site";
import { apiGet, cachedPage, loadOr404, pagePathname } from "../../lib/api.server";
import { apiIn, localeOf, type Locale } from "../../lib/i18n";
import { titleCacheSeconds } from "../../lib/seo";

/** 事件后续 in the first HTML: how search engines reach the event page. An event without any answers 404. */
function loadFollowups(item: SiteItemDetail, locale: Locale, signal: AbortSignal): Promise<StoryFollowupsResponse | null> {
  if (!item.story) return Promise.resolve(null);
  return apiGet<StoryFollowupsResponse>(apiIn(`/stories/${item.story.publicId}/followups`, locale), { signal }).catch(() => null);
}

const HISTORICAL_ARTICLE_AGE_MS = 24 * 3600_000;

/** Article pages open on the original. Older explicit original URLs still point to that same view. */
export async function loadItemPage(request: Request, id: string, edition: "default" | "original") {
  const locale = localeOf(pagePathname(request));
  const wantsTranslation = edition === "default" && new URL(request.url).searchParams.get("body") === "zh";
  const suffix = locale !== "zh" || wantsTranslation ? "" : edition === "original" ? "/original" : "?body=original";
  const path = apiIn(`/items/${encodeURIComponent(id)}${suffix}`, locale);
  const item = await loadOr404<SiteItemDetail | ItemEditionPending>(path, { signal: request.signal });
  if ("editionPending" in item) return cachedPage(0, { item, followups: null });
  const followups = await loadFollowups(item, locale, request.signal);
  // Historical articles (>24 h old) rarely change and are purged explicitly by ops.purge on edits/withdrawals;
  // browser reuse remains capped at BROWSER_MAX_SECONDS (5 min).
  const publishedMs = Date.parse(item.timelineAt ?? item.publishedAt ?? "");
  const sharedSeconds = Number.isFinite(publishedMs) && Date.now() - publishedMs >= HISTORICAL_ARTICLE_AGE_MS ? 14_400 : 600;
  return cachedPage(titleCacheSeconds(sharedSeconds, locale, item.indexable ? item.title : null), { item, followups });
}
