// Public pool (/all) with numeric pages, and search in its two orderings.
import { isCacheNotifyConnected, matchesCacheScope, registerLocalCacheInvalidator } from "../lib/cache-notify.ts";
import type { FeedDay } from "@aihot/contracts/time";
import type { PoolResponse, TimelineFilters } from "@aihot/contracts/site";
import { one, sql, type Db } from "../db.ts";
import { cached, cachedByKey, sharedSearch } from "../lib/cache.ts";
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
export const POOL_MAX_PAGES = 50;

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

function poolFilters(f: PoolQuery) {
  const range = f.day ? sql`AND p.timeline_at >= ${new Date(f.day.start)} AND p.timeline_at < ${new Date(f.day.end)}` : sql``;
  return sql`${channelCondition(f.channel)} ${categoryCondition(f.category)} ${tagCondition(f.tag)} AND ${readerReady(f.lang)} ${range}`;
}

/** The listed items under the filters, up to the pages the pool offers. */
async function listedCount(f: PoolQuery, now: Date): Promise<number> {
  return Number(one(await sql<{ n: number }[]>`
    SELECT count(*) AS n FROM (SELECT 1 FROM publications p WHERE ${browsedCondition(now)}
      ${poolFilters(f)} LIMIT ${POOL_MAX_PAGES * POOL_PAGE_SIZE}) t`).n);
}

/** Without a search the total only sets the page count: it is reused for 30 seconds per filter. */
const poolTotal = cachedByKey((f: PoolQuery) => JSON.stringify([f.channel, f.category, f.tag, f.lang, f.day]), (f) => listedCount(f, new Date()), { freshMs: 30_000, maxStaleMs: 60_000, maxKeys: 200, listenHealthy: isCacheNotifyConnected });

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
  now?: Date;
}

// Identical searches share their read before taking search capacity.
const searchPool = sharedSearch(
  (q: PoolQuery) => JSON.stringify([q.channel, q.category, q.tag, q.q, q.tab, q.page, q.lang, q.day]),
  queryPool, (q) => !!q.q?.trim(),
);

export function loadPool(query: PoolQuery): Promise<PoolResponse> {
  return searchPool(query, query.now);
}

async function queryPool(query: PoolQuery, now: Date): Promise<PoolResponse> {
  const page = Math.min(Math.max(query.page ?? 1, 1), POOL_MAX_PAGES);
  const q = query.q?.trim() || null;
  const tab = q && query.tab === "relevance" ? "relevance" : "time";
  const terms = q ? searchTerms(q) : [];
  const entityTag = q ? queryEntityTag(q) : null;
  const filters = poolFilters(query);
  const scope = { channel: query.channel, category: query.category, tag: query.tag, ...(query.day && { day: query.day }) };
  const offset = (page - 1) * POOL_PAGE_SIZE;
  const cap = POOL_MAX_PAGES * POOL_PAGE_SIZE;

  const run = async (db: Db) => {
    if (!q || terms.length === 0) {
      // Page ids from the timeline index first, then the joins for those rows only.
      const [rows, total] = await Promise.all([
        db<ItemRow[]>`
          WITH page AS (
            SELECT p.article_id FROM publications p WHERE ${browsedCondition(now)} ${filters}
            ORDER BY p.timeline_at DESC, p.article_id DESC LIMIT ${POOL_PAGE_SIZE} OFFSET ${offset})
          SELECT ${FEED_ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id IN (SELECT article_id FROM page)
          ORDER BY p.timeline_at DESC, p.article_id DESC`,
        query.now ? listedCount(query, now) : poolTotal(query),
      ]);
      return { rows, total };
    }

    const { ids, total } = await searchPoolIds(db, {
      terms,
      lang: query.lang,
      entityTag,
      tab,
      filters: scope,
      now,
      offset,
      limit: POOL_PAGE_SIZE,
      cap,
    });
    if (ids.length === 0) return { rows: [] as ItemRow[], total };
    const hydrated = await db<ItemRow[]>`
      SELECT ${FEED_ITEM_COLUMNS} ${ITEM_FROM} WHERE p.article_id = ANY(${ids}::text[]) AND ${listedCondition(now)} ${filters}`;
    const byId = new Map(hydrated.map((r) => [r.id, r]));
    const rows = ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [row] : [];
    });
    return { rows, total };
  };

  const metadata = () => query.now ? readFreshness() : poolFreshness.get();
  const pageAndMeta = (db: Db) => Promise.all([run(db), metadata()] as const);
  const [{ rows, total }, freshness] = q ? await withSearchCapacity(pageAndMeta) : await pageAndMeta(sql);
  const holders = await seatHolders(rows, now);
  const items = rows.map((r) => (holders.has(r.id) ? { ...toFeedItemSummary(r), reason: null, sameEvent: holders.get(r.id)! } : toFeedItemSummary(r)));
  return {
    filters: { ...scope, q, tab },
    items,
    tagTopics: tagTopics([...new Set(items.flatMap((i) => i.tags))]),
    page,
    pageCount: Math.min(POOL_MAX_PAGES, Math.max(1, Math.ceil(total / POOL_PAGE_SIZE))),
    total,
    freshness: (freshness ?? now).toISOString(),
  };
}

/** Count complete reader days before the 50-page cutoff. Searches use the same index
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
