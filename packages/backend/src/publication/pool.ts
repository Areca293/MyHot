// Public pool (/all) with numeric pages, and search in its two orderings.
import { isCacheNotifyConnected, matchesCacheScope, registerLocalCacheInvalidator } from "../lib/cache-notify.ts";
import { type FeedDay, localDayEnd } from "@aihot/contracts/time";
import type { PoolResponse, TimelineFilters } from "@aihot/contracts/site";
import { one, sql, type Db } from "../db.ts";
import { cached, cachedByKey, sharedSearch } from "../lib/cache.ts";
import { decodeCursor, encodeCursor, InvalidCursorError, queryBinding } from "../lib/cursor.ts";
import {
  categoryCondition, channelCondition, FEED_ITEM_COLUMNS, ITEM_FROM, seatHolders, tagCondition, toFeedItemSummary,
  type ItemRow,
} from "./items.ts";
import { browsedCondition, listedCondition } from "./scope.ts";
import { searchPoolIds } from "./search-index.ts";
import { tagTopics, TOPICS } from "./topics.ts";

import type { Locale } from "@aihot/contracts/i18n";
import { readerReady } from "./reader-copy.ts";

export const POOL_PAGE_SIZE = 40;

export class SearchBusyError extends Error {
  readonly retryAfter: number;
  constructor(retryAfter: number) {
    super("search capacity exhausted");
    this.retryAfter = retryAfter;
  }
}

// Search capacity guard: bounded concurrency with a short queue. Overflow answers 503 + Retry-After
// instead of letting machine traffic drag list browsing down.
const MAX_CONCURRENT_SEARCHES = 4;
const MAX_QUEUED_SEARCHES = 8;
let running = 0;
const waiters: Array<() => void> = [];

export async function withSearchCapacity<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_SEARCHES) {
    if (waiters.length >= MAX_QUEUED_SEARCHES) throw new SearchBusyError(5);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = waiters.indexOf(go);
        if (i >= 0) waiters.splice(i, 1);
        reject(new SearchBusyError(5));
      }, 3000);
      const go = () => {
        clearTimeout(timer);
        resolve();
      };
      waiters.push(go);
    });
  }
  running += 1;
  try {
    return await fn(sql);
  } finally {
    running -= 1;
    waiters.shift()?.();
  }
}

/** Search terms: whitespace separated, lower-cased; matched literally by the shared disk index (search-index.ts). */
export function searchTerms(q: string): string[] {
  return q
    .toLowerCase()
    // "多模态RAG" means 多模态 and rag: split where Han meets a Latin word. Digits alone stay attached,
    // so "10月" is still one term rather than 10 and 月.
    .replace(/(\p{Script=Han})(?=[a-z])/gu, "$1 ")
    .replace(/([a-z][a-z0-9]*)(?=\p{Script=Han})/gu, "$1 ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 6);
}

const normalizeAlias = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The company a whole query names: a company topic's slug, full name,
 * each part of "OpenAI / ChatGPT" and its other names. Then the search also takes the articles about
 * that company (their subject tag), so "claude" finds Anthropic's news that never writes the word.
 * Only the whole query counts: "deepseek v4" stays a text search, not all of DeepSeek.
 */
function queryEntityTag(q: string): string | null {
  const want = normalizeAlias(q);
  if (!want) return null;
  const topic = TOPICS.find((t) => t.entityId && t.aliases.some((a) => normalizeAlias(a) === want));
  return topic ? `entity:${topic.entityId}` : null;
}

const POOL_CURSOR = "pl1";

function poolBinding(f: PoolQuery): string {
  return queryBinding({
    c: f.channel, k: f.category, t: f.tag, q: f.q?.trim() || null,
    ...(f.lang === "en" ? { l: f.lang } : {}),
  });
}

function poolFilters(f: PoolQuery) {
  return sql`${channelCondition(f.channel)} ${categoryCondition(f.category)} ${tagCondition(f.tag)} AND ${readerReady(f.lang)}`;
}

/** All listed items under the filters. */
async function listedCount(f: PoolQuery, now: Date): Promise<number> {
  return Number(one(await sql<{ n: number }[]>`
    SELECT count(*) AS n FROM publications p WHERE ${browsedCondition(now)} ${poolFilters(f)}`).n);
}

/** Without a search the total only sets the page count: it is reused for 30 seconds per filter. */
const poolTotal = cachedByKey((f: PoolQuery) => JSON.stringify([f.channel, f.category, f.tag, f.lang]), (f) => listedCount(f, new Date()), { freshMs: 30_000, maxStaleMs: 60_000, maxKeys: 200, listenHealthy: isCacheNotifyConnected });

async function readFreshness() {
  return one(await sql<{ updated_at: Date | null }[]>`SELECT max(p.updated_at) AS updated_at FROM publications p WHERE p.eligible`).updated_at;
}

const poolFreshness = cached(readFreshness,
  { freshMs: 30_000, maxStaleMs: 60_000, listenHealthy: isCacheNotifyConnected, requireListen: true });

registerLocalCacheInvalidator((scope) => {
  if (matchesCacheScope(scope, ["lists"])) {
    poolTotal.clear();
    poolFreshness.clear();
  }
});

export interface PoolQuery extends TimelineFilters {
  lang?: Locale;
  q?: string | null;
  tab?: "time" | "relevance";
  page?: number;
  cursor?: string | null;
  before?: string | null;
  now?: Date;
}

// Identical searches share their read before taking search capacity.
const searchPool = sharedSearch(
  (q: PoolQuery) => JSON.stringify([q.channel, q.category, q.tag, q.q, q.tab, q.page, q.lang, q.day, q.cursor, q.before]),
  queryPool, (q) => !!q.q?.trim(),
);

export function loadPool(query: PoolQuery): Promise<PoolResponse> {
  return searchPool(query, query.now);
}

async function queryPool(query: PoolQuery, now: Date): Promise<PoolResponse> {
  const rawPage = query.page ?? 1;
  const page = Number.isFinite(rawPage) ? Math.min(Math.max(Math.trunc(rawPage), 1), Number.MAX_SAFE_INTEGER) : 1;
  const q = query.q?.trim() || null;
  const jump = Boolean(query.day || query.cursor || query.before);
  const tab = q && !jump && query.tab === "relevance" ? "relevance" : "time";
  const terms = q ? searchTerms(q) : [];
  const entityTag = q ? queryEntityTag(q) : null;
  const filters = poolFilters(query);
  const scope = { channel: query.channel, category: query.category, tag: query.tag, ...(query.day && { day: query.day }) };
  const bind = poolBinding(query);
  if (query.cursor && query.before) throw new InvalidCursorError("cursor and before cannot be combined");
  const decodeBound = (raw: string) => {
    const c = decodeCursor<{ a: number; g: string; b: string }>(POOL_CURSOR, raw);
    if ((c.b !== bind && c.b !== poolBinding({ ...query, lang: undefined })) || typeof c.a !== "number" || typeof c.g !== "string") {
      throw new InvalidCursorError("cursor does not match this query");
    }
    return { a: c.a, g: c.g };
  };
  const after = query.cursor ? decodeBound(query.cursor) : null;
  const before = query.before ? decodeBound(query.before) : null;
  const offset = (page - 1) * POOL_PAGE_SIZE;

  const run = async (db: Db): Promise<{ rows: ItemRow[]; total: number; nextCursor?: string | null; prevCursor?: string | null }> => {
    if (!q || terms.length === 0) {
      if (!jump) {
        const readTotal = () => (query.now ? listedCount(query, now) : poolTotal(query));
        // Page ids from the timeline index first, then the joins for those rows only.
        const readRows = () => db<ItemRow[]>`
          WITH page AS (
            SELECT p.article_id FROM publications p WHERE ${browsedCondition(now)} ${filters}
            ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT ${POOL_PAGE_SIZE} OFFSET ${offset})
          SELECT ${FEED_ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
          ORDER BY p.timeline_at DESC, p.article_id DESC`;
        if (offset === 0) {
          const [rows, total] = await Promise.all([readRows(), readTotal()]);
          return { rows, total };
        }
        const total = await readTotal();
        if (offset >= total) return { rows: [], total };
        return { rows: await readRows(), total };
      }

      const readTotal = () => (query.now ? listedCount(query, now) : poolTotal(query));
      if (before) {
        const boundAt = new Date(before.a);
        const [rawRows, total] = await Promise.all([
          db<ItemRow[]>`
            WITH page AS (
              SELECT p.article_id FROM publications p WHERE ${browsedCondition(now)} ${filters}
                AND (p.timeline_at > ${boundAt} OR (p.timeline_at = ${boundAt} AND p.article_id > ${before.g}))
              ORDER BY p.timeline_at ASC, p.article_id ASC LIMIT ${POOL_PAGE_SIZE + 1})
            SELECT ${FEED_ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
            ORDER BY p.timeline_at DESC, p.article_id DESC`,
          readTotal(),
        ]);
        const hasPrev = rawRows.length > POOL_PAGE_SIZE;
        const rows = hasPrev ? rawRows.slice(rawRows.length - POOL_PAGE_SIZE) : rawRows;
        const first = rows[0];
        const last = rows[rows.length - 1];
        return {
          rows, total,
          prevCursor: hasPrev && first ? encodeCursor(POOL_CURSOR, { a: first.timeline_at.getTime(), g: first.id, b: bind }) : null,
          nextCursor: last ? encodeCursor(POOL_CURSOR, { a: last.timeline_at.getTime(), g: last.id, b: bind }) : null,
        };
      }

      if (after) {
        const boundAt = new Date(after.a);
        const [rawRows, total] = await Promise.all([
          db<ItemRow[]>`
            WITH page AS (
              SELECT p.article_id FROM publications p WHERE ${browsedCondition(now)} ${filters}
                AND (p.timeline_at < ${boundAt} OR (p.timeline_at = ${boundAt} AND p.article_id < ${after.g}))
              ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT ${POOL_PAGE_SIZE + 1})
            SELECT ${FEED_ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
            ORDER BY p.timeline_at DESC, p.article_id DESC`,
          readTotal(),
        ]);
        const hasMore = rawRows.length > POOL_PAGE_SIZE;
        const rows = rawRows.slice(0, POOL_PAGE_SIZE);
        const first = rows[0];
        const last = rows[rows.length - 1];
        return {
          rows, total,
          nextCursor: hasMore && last ? encodeCursor(POOL_CURSOR, { a: last.timeline_at.getTime(), g: last.id, b: bind }) : null,
          prevCursor: first ? encodeCursor(POOL_CURSOR, { a: first.timeline_at.getTime(), g: first.id, b: bind }) : null,
        };
      }

      // Jump to the selected local day in the continuous chronological pool; dates before every item land on the oldest day.
      const fetchBelow = (boundMs: number) => db<ItemRow[]>`
        WITH page AS (
          SELECT p.article_id FROM publications p WHERE ${browsedCondition(now)} ${filters}
            AND p.timeline_at < ${new Date(boundMs)}
          ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT ${POOL_PAGE_SIZE + 1})
        SELECT ${FEED_ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
        ORDER BY p.timeline_at DESC, p.article_id DESC`;
      let [rawRows, total] = await Promise.all([fetchBelow(query.day!.end), readTotal()]);
      if (rawRows.length === 0) {
        const oldest = await db<{ timeline_at: Date }[]>`
          SELECT p.timeline_at FROM publications p WHERE ${browsedCondition(now)} ${filters}
          ORDER BY p.timeline_at ASC, p.article_id ASC LIMIT 1`;
        if (oldest[0]) rawRows = await fetchBelow(localDayEnd(oldest[0].timeline_at.getTime(), query.day!.offset));
      }
      const hasMore = rawRows.length > POOL_PAGE_SIZE;
      const rows = rawRows.slice(0, POOL_PAGE_SIZE);
      const first = rows[0];
      const last = rows[rows.length - 1];
      let hasPrev = false;
      if (first) {
        hasPrev = one(await db<{ has_prev: boolean }[]>`
          SELECT EXISTS(
            SELECT 1 FROM publications p WHERE ${browsedCondition(now)} ${filters}
              AND (p.timeline_at > ${first.timeline_at} OR (p.timeline_at = ${first.timeline_at} AND p.article_id > ${first.id}))
          ) AS has_prev`).has_prev;
      }
      return {
        rows, total,
        nextCursor: hasMore && last ? encodeCursor(POOL_CURSOR, { a: last.timeline_at.getTime(), g: last.id, b: bind }) : null,
        prevCursor: hasPrev && first ? encodeCursor(POOL_CURSOR, { a: first.timeline_at.getTime(), g: first.id, b: bind }) : null,
      };
    }

    const searchScope = { channel: query.channel, category: query.category, tag: query.tag };
    const result = await searchPoolIds(db, {
      terms,
      lang: query.lang,
      entityTag,
      tab,
      filters: searchScope,
      now,
      offset,
      limit: POOL_PAGE_SIZE,
      cap: Infinity,
      ...(jump && { jump: { ...(query.day && { day: query.day }), ...(after && { after }), ...(before && { before }) } }),
    });
    const { ids, total } = result;
    const nextCursor = jump ? (result.hasMore && result.lastAnchor ? encodeCursor(POOL_CURSOR, { a: result.lastAnchor.at, g: result.lastAnchor.id, b: bind }) : null) : undefined;
    const prevCursor = jump ? (result.hasPrev && result.firstAnchor ? encodeCursor(POOL_CURSOR, { a: result.firstAnchor.at, g: result.firstAnchor.id, b: bind }) : null) : undefined;
    if (ids.length === 0) return { rows: [] as ItemRow[], total, ...(jump && { nextCursor, prevCursor }) };
    const hydrated = await db<ItemRow[]>`
      SELECT ${FEED_ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id = ANY(${ids}::text[]) AND ${listedCondition(now)} ${filters}`;
    const byId = new Map(hydrated.map((r) => [r.id, r]));
    const rows = ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
    return { rows, total, ...(jump && { nextCursor, prevCursor }) };
  };

  const metadata = () => query.now ? readFreshness() : poolFreshness.get();
  const pageAndMeta = (db: Db) => Promise.all([run(db), metadata()] as const);
  const [{ rows, total, nextCursor, prevCursor }, freshness] = q ? await withSearchCapacity(pageAndMeta) : await pageAndMeta(sql);
  const holders = await seatHolders(rows, now);
  const items = rows.map((r) => (holders.has(r.id) ? { ...toFeedItemSummary(r), reason: null, sameEvent: holders.get(r.id)! } : toFeedItemSummary(r)));
  return {
    filters: { ...scope, q, tab },
    items,
    tagTopics: tagTopics([...new Set(items.flatMap((i) => i.tags))]),
    page: jump ? 1 : page,
    pageCount: Math.max(1, Math.ceil(total / POOL_PAGE_SIZE)),
    total,
    freshness: (freshness ?? now).toISOString(),
    ...(jump && { nextCursor: nextCursor ?? null, prevCursor: prevCursor ?? null }),
  };
}

/** Count complete reader days. Searches use the same index
 * and matching rules as the list, without loading articles or sorting by score. */
export async function poolDayCounts(query: PoolQuery, days: FeedDay[]): Promise<Record<string, number>> {
  const now = query.now ?? new Date();
  const q = query.q?.trim();
  const terms = q ? searchTerms(q) : [];
  if (q && terms.length) {
    const range = { start: Math.min(...days.map(d => d.start)), end: Math.max(...days.map(d => d.end)) };
    const counts = Object.fromEntries(days.map(day => [day.date, 0]));
    await withSearchCapacity(db => searchPoolIds(db, {
      terms, entityTag: queryEntityTag(q), lang: query.lang,
      tab: query.tab ?? "time", filters: { ...query, day: range }, now, offset: 0, limit: 0, cap: Infinity,
      onMatch(at) {
        const day = days.find(d => d.start <= at && at < d.end);
        if (day) counts[day.date]!++;
      },
    }));
    return counts;
  }
  const ranges = days.map(d => ({ date: d.date, lo: new Date(d.start).toISOString(), hi: new Date(d.end).toISOString() }));
  const rows = await sql<{ date: string; n: number }[]>`
    SELECT d.date, (SELECT count(*)::int FROM publications p
      WHERE p.timeline_at >= d.lo AND p.timeline_at < d.hi AND ${browsedCondition(now)} ${poolFilters(query)}) AS n
    FROM jsonb_to_recordset(${sql.json(ranges)}) AS d(date text, lo timestamptz, hi timestamptz)`;
  return Object.fromEntries(rows.map(row => [row.date, row.n]));
}
