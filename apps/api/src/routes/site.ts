import { hasNonEnglishOriginal } from "@aihot/backend/publication/items";
// First-party site API (/api/site/*). Not public, not versioned, never called /api/v2.
// Reads through the same public read layer as v1; no cookies are read or set. A site with an English edition
// serves the Chinese edition under /api/site/zh and keeps the previous English API address as an alias.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ENGLISH, readingApi, READER_LANGUAGES, WAITING_ENGLISH_SECONDS } from "@aihot/contracts/english";
import { isHistoricalDetail } from "@aihot/contracts/http-cache";
import { inLanguage, type Locale } from "@aihot/contracts/i18n";
import { parsePoolTab } from "@aihot/contracts/pool-filters";
import { ARTICLE_ID_PATTERN, isCategoryKey, isChannelKey, type CategoryKey } from "@aihot/contracts/taxonomy";
import { isReportKey, isReportKind, type ReportIndexResponse, type ReportLatestPage, type ReportNavigationResponse } from "@aihot/contracts/reports";
import { FEED_COUNT_BATCH, STORY_INDEX_MIN_SOURCES, type HeatPoint, type SearchSuggestions, type TimelineFilters } from "@aihot/contracts/site";
import { feedDay, monthRange } from "@aihot/contracts/time";
import { InvalidCursorError } from "@aihot/backend/lib/cursor";
import { exportMarkdown, loadItemDetail, pendingEditionOriginal } from "@aihot/backend/publication/detail";
import { itemUrl } from "@aihot/backend/publication/links";
import { loadPool, poolDayCounts, SearchBusyError } from "@aihot/backend/publication/pool";
import { loadTimeline, timelineDayCounts } from "@aihot/backend/publication/timeline";
import { loadStoryFollowups } from "@aihot/backend/publication/followups";
import { loadGroupReports, MAX_ALSO_FACTS } from "@aihot/backend/publication/groups";
import { hotSearchLinks, loadHotStrip, nextHeatDeadline } from "@aihot/backend/publication/hot";
import { loadSiteStats } from "@aihot/backend/site/stats";
import { itemAvailability } from "@aihot/backend/publication/availability";
import { listTopicSummaries, loadTopicActivity, loadTopicPage, topicBrowseLinks, topicLastPage } from "@aihot/backend/publication/topics";
import { inChineseItems, inChineseRows, itemLanguages } from "@aihot/backend/publication/reader-copy";
import * as english from "@aihot/backend/publication/english";
import { loadHot, loadStoriesArchive, loadStoryDetail, resolveStory, storiesArchiveLastPage } from "@aihot/backend/publication/stories";
import { listReports, loadReport, reportNavigation, loadReportNavigation, loadReportMonth } from "@aihot/backend/publication/reports";
import { clampedInt, looseQuery, strictQuery, sendTextWithEtag, QueryError, sendJsonWithEtag, sendProblem } from "../http/respond.ts";

type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

class BadRequest extends Error {}

export function siteHandler(fn: Handler): Handler {
  return async (req, reply) => {
    try {
      return await fn(req, reply);
    } catch (error) {
      if (error instanceof BadRequest || error instanceof QueryError) return sendProblem(req, reply, { status: 400, code: "invalid_request", detail: error.message });
      if (error instanceof InvalidCursorError) return sendProblem(req, reply, { status: 400, code: "invalid_cursor", detail: error.message });
      if (error instanceof SearchBusyError) {
        req.log = req.log.child({ reason: "search_capacity_exhausted" });
        return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "search busy", retryAfter: error.retryAfter });
      }
      req.log.error({ err: error, path: req.url.split("?")[0] }, "site api error");
      return sendProblem(req, reply, { status: 503, code: "temporarily_unavailable", detail: "temporarily unavailable", retryAfter: 10 });
    }
  };
}

function parseFilters(q: Record<string, string>): TimelineFilters {
  const channel = q.channel ?? "all";
  if (!isChannelKey(channel)) throw new BadRequest("invalid channel");
  const category = q.category ?? null;
  if (category !== null && !isCategoryKey(category)) throw new BadRequest("invalid category");
  const tag = q.tag?.trim() ? q.tag.trim().slice(0, 60) : null;
  return { channel, category: category as CategoryKey | null, tag };
}

function parseFeedFilters(q: Record<string, string>): TimelineFilters {
  const day = q.day === undefined ? undefined : feedDay(q.day, q.offset);
  if (!day && (q.day !== undefined || q.offset !== undefined)) throw new BadRequest("invalid day");
  return { ...parseFilters(q), ...(day && { day }) };
}


export function registerSite(app: FastifyInstance) {
  for (const lang of READER_LANGUAGES) registerReading(app, lang, readingApi("", lang));

  // Markdown export: attachment, 404 when there is nothing to export (same predicate as the button).
  for (const lang of READER_LANGUAGES) app.get(inLanguage("/items/:id/markdown", lang), siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ARTICLE_ID_PATTERN.test(id)) return reply.code(404).type("text/plain; charset=utf-8").send("Not found");
    strictQuery(req, []);
    const md = await exportMarkdown(id, lang);
    if (!md) return reply.code(404).header("Cache-Control", "public, max-age=60").type("text/plain; charset=utf-8").send("Not found");
    reply
      .header("Content-Disposition", `attachment; filename="${md.filename}"`)
      .header("X-Robots-Tag", "noindex")
      .header("Link", `<${itemUrl(id, lang)}>; rel="canonical"`);
    return sendTextWithEtag(req, reply, md.body, {
      contentType: "text/markdown; charset=utf-8", etagPrefix: "markdown",
      cacheControl: "public, max-age=300, s-maxage=3600, must-revalidate",
    });
  }));
}

/** Carry the next observation's absolute deadline into SSR and browser navigation.
 * A freshly rendered story must not restart a five-minute lifetime just before a tick. */
function heatCache(reply: FastifyReply, point: HeatPoint | undefined, seconds: number) {
  const now = Date.now();
  const due = nextHeatDeadline(point, now);
  if (due !== null) {
    const current = reply.getHeader("X-Accel-Expires");
    const deadline = typeof current === "string" && current.startsWith("@") ? Math.min(due, Number(current.slice(1))) : due;
    seconds = Math.min(seconds, deadline - Math.floor(now / 1000));
    reply.header("X-Accel-Expires", seconds > 0 ? `@${deadline}` : "0");
  }
  return seconds > 0 ? `public, max-age=${seconds}, s-maxage=${seconds}` : "no-cache";
}

/** What readers read, in one language: the lists, articles, events, the hot ranking, reports and topics. */
function registerReading(app: FastifyInstance, lang: Locale, base: string) {
  const en = lang === "en";
  const waitingEnglishDeadline = () => `@${Math.floor(Date.now() / 1000) + WAITING_ENGLISH_SECONDS}`;
  function detailCache(reply: FastifyReply, timestamp: string | null | undefined, awaitingEnglish: boolean, recentMaxAge: 60 | 120) {
    if (awaitingEnglish) {
      reply.header("X-Accel-Expires", waitingEnglishDeadline());
      return `public, max-age=${WAITING_ENGLISH_SECONDS}, s-maxage=${WAITING_ENGLISH_SECONDS}, must-revalidate`;
    }
    return isHistoricalDetail(timestamp)
      ? "public, max-age=300, s-maxage=3600, must-revalidate"
      : `public, max-age=${recentMaxAge}, s-maxage=300, must-revalidate`;
  }
  const shown = <T>(data: T, overlay: english.Overlay<T>): T | Promise<T> => (en ? english.inEnglish(data, overlay) : data);
  const send = async <T>(req: FastifyRequest, reply: FastifyReply, data: T, overlay: english.Overlay<T>, opts: { etagPrefix: string; cacheControl: string }) =>
    sendJsonWithEtag(req, reply, await shown(data, overlay), { ...opts, etagPrefix: en ? `en-${opts.etagPrefix}` : opts.etagPrefix });

  app.get(`${base}/timeline`, siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = parseFeedFilters(q);
    if (q.cursor && q.before) throw new BadRequest("cursor and before cannot be combined");
    const limit = clampedInt(q.limit, 1, 40, 20);
    const unfiltered = filters.channel === "all" && !filters.category && !filters.tag && !filters.day && !q.cursor && !q.before;
    const [data, hot] = await Promise.all([
      loadTimeline({ ...filters, lang, cursor: q.cursor || null, before: q.before || null, limit }),
      unfiltered ? loadHotStrip(lang) : null,
    ]);
    // Any cache in front and the home page built from this answer share one absolute deadline.
    reply.header("X-Accel-Expires", `@${Math.floor(Date.now() / 1000) + 60}`);
    const cards = en ? data.cards : await inChineseRows(data.cards);
    return send(req, reply, { ...data, cards, hot }, english.timeline, { etagPrefix: "tl", cacheControl: heatCache(reply, hot?.[0]?.heatHistory?.at(-1), 60) });
  }));

  app.get(`${base}/feed-counts`, siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = { ...parseFilters(q), lang };
    const tokens = (q.days ?? "").split(";");
    if (tokens.length > FEED_COUNT_BATCH) throw new BadRequest("too many dates");
    const days = tokens.map(token => {
      const [date, offset, extra] = token.split(":");
      const day = date && feedDay(date, offset);
      if (!day || !offset || extra !== undefined) throw new BadRequest("invalid day");
      return day;
    });
    if (q.mode !== "all" && q.mode !== "selected") throw new BadRequest("invalid mode");
    const { tab, fields, minScore } = parsePoolTab(q.tab);
    const counts = q.mode === "selected" ? await timelineDayCounts(filters, days)
      : await poolDayCounts({ ...filters, fields, minScore, q: q.q?.trim().slice(0, 200), tab }, days);
    return sendJsonWithEtag(req, reply, counts, { etagPrefix: "feed-counts", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get(`${base}/pool`, siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    const filters = parseFeedFilters(q);
    if (q.cursor && q.before) throw new BadRequest("cursor and before cannot be combined");
    const page = clampedInt(q.page, 1, Number.MAX_SAFE_INTEGER, 1);
    const search = q.q?.trim() ? q.q.trim().slice(0, 200) : null;
    const { tab, fields, minScore } = parsePoolTab(q.tab);
    const data = await loadPool({ ...filters, lang, q: search, tab, fields, minScore, page, cursor: q.cursor || null, before: q.before || null });
    return send(req, reply, en ? data : { ...data, items: await inChineseItems(data.items) }, english.pool, { etagPrefix: "pool", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get(`${base}/items/:id`, siteHandler(async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!ARTICLE_ID_PATTERN.test(id)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found" });
    const available = await itemLanguages(id);
    const original = looseQuery(req).body === "original" || !available[lang];
    const result = await loadItemDetail(id, original ? "original" : lang, undefined, lang);
    if (result.kind === "gone") return sendProblem(req, reply, { status: 410, title: "Gone", code: "withdrawn", detail: "item withdrawn", cacheControl: "public, max-age=60, s-maxage=3600", extensions: { error: "gone" } });
    if (result.kind === "not_found") return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found", cacheControl: "public, max-age=60" });
    const thinEnglish = hasNonEnglishOriginal(result.row) && !result.row.en_tr_complete;
    if (ENGLISH) {
      result.item.enIndexable = result.item.indexable && !thinEnglish && await english.allEnglishReady(english.itemAtomicTexts(result.item));
    }
    const awaitingEn = ENGLISH !== null && result.item.indexable && (en || !thinEnglish) && !result.item.enIndexable;
    const cacheControl = detailCache(reply, result.item.timelineAt ?? result.item.publishedAt, awaitingEn, 60);
    if (en && thinEnglish) result.item.thinEnglish = true;
    const item = !available[lang] ? null : en ? await english.inEnglish(result.item, english.itemDetail) : (await inChineseItems([result.item]))[0];
    if (!item?.title) {
      const other = en ? "zh" : "en";
      return reply.header("Cache-Control", "no-store").send({ editionPending: true, id, availableLanguage: available[other] ? other : null, original: pendingEditionOriginal(result) });
    }
    return sendJsonWithEtag(req, reply, item, { etagPrefix: en ? "en-item" : "item", cacheControl });
  }));

  if (!en) {
    app.get(`${base}/items/:id/original`, siteHandler(async (req, reply) => {
      const id = (req.params as { id: string }).id;
      if (!ARTICLE_ID_PATTERN.test(id)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found" });
      const result = await loadItemDetail(id, "original");
      if (result.kind === "gone") {
        return sendProblem(req, reply, { status: 410, title: "Gone", code: "withdrawn", detail: "item withdrawn", cacheControl: "public, max-age=60, s-maxage=3600", extensions: { error: "gone" } });
      }
      if (result.kind === "not_found") return sendProblem(req, reply, { status: 404, code: "not_found", detail: "item not found", cacheControl: "public, max-age=60" });
      if (ENGLISH) {
        result.item.enIndexable = result.item.indexable && (!hasNonEnglishOriginal(result.row) || !!result.row.en_tr_complete) && await english.allEnglishReady(english.itemAtomicTexts(result.item));
      }
      const awaitingEn = ENGLISH !== null && result.item.indexable && !hasNonEnglishOriginal(result.row) && !result.item.enIndexable;
      const cacheControl = detailCache(reply, result.item.timelineAt ?? result.item.publishedAt, awaitingEn, 60);
      const [item] = await inChineseItems([result.item]);
      if (!item) {
        const { en } = await itemLanguages(id);
        return reply.header("Cache-Control", "no-store").send({ editionPending: true, id, availableLanguage: en ? "en" : null, original: pendingEditionOriginal(result) });
      }
      return sendJsonWithEtag(req, reply, item, { etagPrefix: "item-original", cacheControl });
    }));
  }

  app.get(`${base}/stories/:publicId/followups`, siteHandler(async (req, reply) => {
    // The facts the page lists above (its row's of the day) are left out before the list is cut.
    const exclude = [...new Set((looseQuery(req).exclude ?? "").split(",").filter((id) => /^[A-Za-z0-9_-]{6,40}$/.test(id)))].slice(0, MAX_ALSO_FACTS + 1);
    const result = await loadStoryFollowups((req.params as { publicId: string }).publicId, undefined, exclude, lang);
    if (!result) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "story not found" });
    return send(req, reply, result, english.followups, { etagPrefix: "followups", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get(`${base}/groups/:factId/reports`, siteHandler(async (req, reply) => {
    const q = looseQuery(req);
    // The facts folded into the same timeline row, as the row names them; anything else is not a fact's id.
    const also = [...new Set((q.also ?? "").split(",").filter((id) => /^[A-Za-z0-9_-]{6,40}$/.test(id)))].sort().slice(0, MAX_ALSO_FACTS);
    const data = await loadGroupReports({ factPublicId: (req.params as { factId: string }).factId, ...(also.length ? { also } : {}), ...parseFilters(q), lang });
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "reading group unavailable" });
    return send(req, reply, data, english.groupReports, { etagPrefix: "group", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get(`${base}/items/availability`, siteHandler(async (req, reply) => {
    const ids = (looseQuery(req).ids ?? "").split(",").filter(Boolean);
    reply.header("Cache-Control", "no-store");
    return reply.send(await shown(await itemAvailability(ids, lang), english.availability));
  }));

  app.get(`${base}/stats`, siteHandler(async (req, reply) => {
    return send(req, reply, await loadSiteStats(lang), english.stats, { etagPrefix: "stats", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get(`${base}/topics`, siteHandler(async (req, reply) => {
    return send(req, reply, await listTopicSummaries(lang), english.topics, { etagPrefix: "topics", cacheControl: "public, max-age=300, s-maxage=300" });
  }));

  app.get(`${base}/search/suggestions`, siteHandler(async (req, reply) => {
    const body: SearchSuggestions = { topics: topicBrowseLinks(), hot: await hotSearchLinks(lang) };
    return send(req, reply, body, english.suggestions, { etagPrefix: "suggestions", cacheControl: "public, max-age=30, s-maxage=30, must-revalidate" });
  }));

  app.get(`${base}/topics/:slug/activity`, siteHandler(async (req, reply) => {
    const data = await loadTopicActivity((req.params as { slug: string }).slug);
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "topic activity not found" });
    return send(req, reply, data, english.topicActivity, { etagPrefix: "topic-activity", cacheControl: "private, no-store" });
  }));

  app.get(`${base}/topics/:slug`, siteHandler(async (req, reply) => {
    const slug = (req.params as { slug: string }).slug;
    const page = Number(looseQuery(req).page ?? 1);
    const data = await loadTopicPage(slug, page, undefined, lang);
    if (!data) {
      // A page past the end, as a topic's pages shrink, leads to its last page for now (307): the page comes
      // back as the topic grows. The web page follows, as it follows a merged story for good (308).
      const last = Number.isInteger(page) && page > 1 ? await topicLastPage(slug, undefined, lang) : null;
      if (last !== null && page > last) {
        return reply.code(307).header("Location", `${base}/topics/${encodeURIComponent(slug)}?page=${last}`).header("Cache-Control", "public, max-age=60").send({ mergedInto: String(last) });
      }
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "topic page not found", cacheControl: "public, max-age=60" });
    }
    return send(req, reply, data, english.topicPage, {
      etagPrefix: "topic",
      cacheControl: page === 1 ? "public, max-age=300, s-maxage=3600" : "public, max-age=60, s-maxage=300",
    });
  }));

  app.get(`${base}/hot`, siteHandler(async (req, reply) => {
    // English cards are clipped once translated (english.hot): the Chinese is read whole.
    const data = await loadHot(en ? (text) => text : undefined, undefined, lang);
    return send(req, reply, data, english.hot, { etagPrefix: "hot", cacheControl: heatCache(reply, data.entries[0]?.heatHistory?.at(-1), 30) });
  }));

  app.get(`${base}/stories`, siteHandler(async (req, reply) => {
    const raw = looseQuery(req).page ?? "1";
    const page = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(page) || page < 1) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "stories page not found", cacheControl: "public, max-age=60" });
    }
    const data = en ? await english.loadStoriesArchiveEn(page) : await loadStoriesArchive(page, undefined, lang);
    if (!data) {
      const last = en ? await english.storiesArchiveLastPageEn() : await storiesArchiveLastPage();
      if (page > last) {
        return reply.code(307).header("Location", `${base}/stories?page=${last}`).header("Cache-Control", "public, max-age=60").send({ mergedInto: String(last) });
      }
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "stories page not found", cacheControl: "public, max-age=60" });
    }
    return sendJsonWithEtag(req, reply, data, {
      etagPrefix: en ? "en-stories" : "stories",
      cacheControl: page > 1 ? "public, max-age=60, s-maxage=60" : "public, max-age=60, s-maxage=300",
    });
  }));

  app.get(`${base}/stories/:publicId`, siteHandler(async (req, reply) => {
    const publicId = (req.params as { publicId: string }).publicId;
    const found = await resolveStory(publicId);
    if (found.kind === "merged") {
      return reply.code(308).header("Location", `${base}/stories/${found.target}`).header("Cache-Control", "public, max-age=300").send({ mergedInto: found.target });
    }
    if (found.kind === "not_found") return sendProblem(req, reply, { status: 404, code: "not_found", detail: "story not found", cacheControl: "public, max-age=60" });
    const data = await loadStoryDetail(found.storyId, undefined, undefined, lang);
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "story not public", cacheControl: "public, max-age=60" });
    if (ENGLISH) {
      data.enIndexable = data.sourceCount >= STORY_INDEX_MIN_SOURCES && await english.allEnglishReady(english.storyAtomicTexts(data));
    }
    const body = await shown(data, english.story);
    if ((ENGLISH && data.sourceCount >= STORY_INDEX_MIN_SOURCES && !data.enIndexable)) {
      reply.header("X-Accel-Expires", waitingEnglishDeadline());
    }
    return sendJsonWithEtag(req, reply, body, { etagPrefix: en ? "en-story" : "story", cacheControl: heatCache(reply, body.heatHistory?.at(-1), 60) });
  }));

  app.get(`${base}/reports/:kind`, siteHandler(async (req, reply) => {
    const kind = (req.params as { kind: string }).kind;
    if (!isReportKind(kind)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "unknown report kind" });
    const body: ReportIndexResponse = { kind, items: await listReports(kind, undefined, lang) };
    return send(req, reply, body, english.reportIndex, { etagPrefix: "reports", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  // The latest report page needs its archive selector and the report in one HTTP request.
  app.get(`${base}/reports/:kind/latest-page`, siteHandler(async (req, reply) => {
    const kind = (req.params as { kind: string }).kind;
    if (!isReportKind(kind)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "unknown report kind" });
    const index = await listReports(kind, undefined, lang);
    const report = index[0] ? await loadReport(kind, index[0].key, lang) : null;
    const body: ReportLatestPage = { index: reportNavigation(kind, index, report?.key ?? ""), report };
    return send(req, reply, body, english.reportLatest, { etagPrefix: "report-latest", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get(`${base}/reports/:kind/navigation/:key`, siteHandler(async (req, reply) => {
    const { kind, key } = req.params as { kind: string; key: string };
    if (!isReportKind(kind) || !isReportKey(kind, key)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found" });
    const body: ReportNavigationResponse = { items: await loadReportNavigation(kind, key, lang) };
    return send(req, reply, body, english.reportNavigation, { etagPrefix: "report-navigation", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get(`${base}/reports/daily/months/:month`, siteHandler(async (req, reply) => {
    const { month } = req.params as { month: string };
    if (!monthRange(month)) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "month not found" });
    const body: ReportNavigationResponse = { items: await loadReportMonth("daily", month, lang) };
    return send(req, reply, body, english.reportNavigation, { etagPrefix: "report-month", cacheControl: "public, max-age=60, s-maxage=60" });
  }));

  app.get(`${base}/reports/:kind/:key`, siteHandler(async (req, reply) => {
    const { kind, key } = req.params as { kind: string; key: string };
    if (!isReportKind(kind) || !isReportKey(kind, key)) {
      return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found" });
    }
    const data = await loadReport(kind, key, lang);
    if (!data) return sendProblem(req, reply, { status: 404, code: "not_found", detail: "report not found", cacheControl: "public, max-age=60" });
    if (ENGLISH) data.enIndexable = await english.allEnglishReady(english.reportAtomicTexts(data));
    const cacheControl = detailCache(reply, data.generatedAt, ENGLISH !== null && !data.enIndexable, 120);
    return send(req, reply, data, english.report, { etagPrefix: "report", cacheControl });
  }));
}
