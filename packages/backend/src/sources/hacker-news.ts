// Fixed, free public API. The only URLs fetched are Hacker News item and list endpoints.
import { z } from "zod";
import { forEachConcurrent, guardedFetch, requireOk } from "../lib/http-fetch.ts";

export const HACKER_NEWS_ADAPTER = "hacker_news";
const API = "https://hacker-news.firebaseio.com/v0/";
const ItemId = z.number().int().positive();
const Item = z.object({
  id: ItemId, type: z.string(), by: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  time: z.number().int().positive().max(8_640_000_000_000).optional(),
  url: z.string().optional(), title: z.string().optional(), parent: ItemId.optional(),
  dead: z.boolean().optional(), deleted: z.boolean().optional(), score: z.number().int().optional(),
  kids: z.array(ItemId).default([]),
});

export type HnItem = z.infer<typeof Item>;
export type HnStory = HnItem & Required<Pick<HnItem, "url" | "title" | "time">>;
export type HnRead = (path: `item/${number}` | "topstories" | "newstories") => Promise<unknown>;

export const readHackerNews: HnRead = async (path) =>
  JSON.parse(requireOk(await guardedFetch(`${API}${path}.json`, { timeoutMs: 8_000, maxBytes: 512_000, maxRedirects: 0 }), `Hacker News ${path}`).text());

async function readItem(read: HnRead, id: number): Promise<HnItem | null> {
  const value = Item.safeParse(await read(`item/${id}`));
  return value.success && value.data.id === id ? value.data : null;
}

// Read mutable scores, thread links and tombstones afresh. A missing reply is never a deletion.
async function readItems(read: HnRead, ids: number[]) {
  const items = new Array<HnItem | null>(ids.length);
  const errors: unknown[] = [];
  await forEachConcurrent(ids, 16, async (id, index) => {
    try { items[index] = await readItem(read, id); }
    catch (error) {
      items[index] = null;
      errors.push(error);
    }
  });
  if (errors.length && errors.length === ids.length) throw errors[0];
  return items;
}

export async function hackerNewsStories(read: HnRead) {
  const [recent, top] = await Promise.all([read("newstories"), read("topstories")]);
  // New submissions with few votes often never reach the front page. The top list also catches active older threads.
  const ids = [...new Set([...z.array(ItemId).parse(recent).slice(0, 500), ...z.array(ItemId).parse(top).slice(0, 100)])];
  const stories: HnStory[] = [];
  const removed: number[] = [];
  for (const item of await readItems(read, ids)) {
    if (item?.type !== "story") continue;
    if (item.dead || item.deleted) removed.push(item.id);
    else if (item.url && item.title && item.time) stories.push({ ...item, url: item.url, title: item.title, time: item.time });
  }
  return { lookedUp: ids.length, stories, removed };
}

export async function hackerNewsComments(read: HnRead, root: HnItem, limit: number) {
  const pending = root.kids.map((id) => ({ id, parent: root.id }));
  const seen = new Set([root.id]);
  const comments: HnItem[] = [];
  const removed: number[] = [];
  let inspected = 0;
  while (pending.length && inspected < limit) {
    const batch = [];
    while (pending.length && batch.length < Math.min(16, limit - inspected)) {
      const entry = pending.shift()!;
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      batch.push(entry);
    }
    const items = await readItems(read, batch.map(({ id }) => id));
    inspected += batch.length;
    for (const [i, item] of items.entries()) {
      if (!item || item.type !== "comment" || item.parent !== batch[i]!.parent) continue;
      if (item.dead || item.deleted) removed.push(item.id);
      else comments.push(item);
      for (const id of item.kids) pending.push({ id, parent: item.id });
    }
  }
  return { comments, removed, inspected, truncated: pending.length > 0 };
}
