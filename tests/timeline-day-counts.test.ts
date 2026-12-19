import { beijingDate, feedDay } from "@aihot/contracts/time";
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { beijingMidnight, monthDay } from "@aihot/contracts/time";
import { timelineDayCounts, timelineDayAnchors, loadTimeline } from "@aihot/backend/publication/timeline";
import { monthDay as pageMonthDay } from "../apps/web/app/lib/format.ts";

after(closeDb);
const descending = (anchors: number[]) => anchors.sort((a, b) => b - a).map(anchor => ({ anchor }));

test("complete UTC buckets keep boundary instants and duplicate anchors", () => {
  assert.deepEqual(timelineDayAnchors([], []), {});
  const midnight = Date.parse("2026-01-01T00:00:00Z");
  const grouped = descending([midnight - 1, midnight, midnight, midnight + 1, midnight + 86_400_000, midnight - 10 * 86_400_000]);
  const buckets = timelineDayAnchors(grouped, [{ anchor_at: new Date(midnight) }]);
  assert.deepEqual(buckets["2025-12-31"], [midnight - 1]);
  assert.deepEqual(buckets["2026-01-01"], [midnight + 1, midnight, midnight]);
  assert.deepEqual(buckets["2026-01-02"], [midnight + 86_400_000]);
  assert.equal(Object.values(buckets).flat().length, 5);
});

test("day headers name the year only for a day outside today's year", () => {
  assert.equal(monthDay("2026-10-05", "2026-10-19"), "10月5日");
  assert.equal(monthDay("2019-02-19", "2026-10-19"), "2019年2月19日");
  assert.equal(monthDay("2025-12-31", "2026-01-01"), "2025年12月31日");
  assert.equal(monthDay("2019-02-19"), "2月19日");
  // The pages' dates (a story's report days, a topic's "更新" line, "月日 时:分") do the same, by Beijing's year.
  const october = Date.parse("2026-10-05T09:00:00+08:00");
  assert.equal(pageMonthDay("2026-10-05", october, "zh"), "10月5日");
  assert.equal(pageMonthDay("2026-01-01", october, "zh"), "1月1日");
  assert.equal(pageMonthDay("2019-02-19", october, "zh"), "2019年2月19日");
  // The year turns at Beijing midnight: not yet at 23:30 on 31 December, and 00:30 on 1 January is still 31 December in UTC.
  const lastHalfHour = Date.parse("2026-12-31T23:30:00+08:00");
  assert.equal(pageMonthDay("2026-12-31", lastHalfHour, "zh"), "12月31日");
  assert.equal(pageMonthDay("2027-01-01", lastHalfHour, "zh"), "2027年1月1日");
  const firstHalfHour = Date.parse("2027-01-01T00:30:00+08:00");
  assert.equal(new Date(firstHalfHour).getUTCFullYear(), 2026);
  assert.equal(pageMonthDay("2026-12-31", firstHalfHour, "zh"), "2026年12月31日");
  assert.equal(pageMonthDay("2027-01-01", firstHalfHour, "zh"), "1月1日");
});

test("real grouped timeline pagination keeps whole-day counts across midnight", async () => {
  const T = tag();
  const source = `day-counts-${T}`;
  const facts: number[] = [];
  const groups: Array<{ anchor: number; gk: string; key: string }> = [];
  const midnight = beijingMidnight("2024-02-29").getTime();
  const now = new Date("2024-03-02T00:00:00Z");
  await sql`INSERT INTO sources(id,name,kind,tier) VALUES(${source},'Day counts','rss','T1')`;
  const add = async (index: string, at: number, fact: number | null = null, story: number | null = null) => {
    const id = `${T}-${index}`;
    const date = new Date(at);
    await sql`INSERT INTO articles(id,source_id,identity_key,url,title,discovered_at,timeline_at)
      VALUES(${id},${source},${id},'https://example.test/days',${id},${date},${date})`;
    await sql`INSERT INTO publications(article_id,title,source_id,channel,url,discovered_at,timeline_at,sort_at,eligible,selected,visible_after,visibility,tags,fact_id,story_id)
      VALUES(${id},${id},${source},'news','https://example.test/days',${date},${date},${date},true,true,${date},'public',${[T]},${fact},${story})`;
    if (fact !== null) await sql`INSERT INTO fact_articles(fact_id,article_id,role) VALUES(${fact},${id},'report')`;
    return id;
  };
  for (let index = 0; index < 52; index++) {
    const anchor = midnight + 10_000 - Math.floor(index / 2) * 1000;
    const id = await add(String(index), anchor);
    groups.push({ anchor, gk: `a${id}`, key: `a${id}` });
  }
  const [story] = await sql<{ id: number; public_id: string }[]>`INSERT INTO stories(public_id,title,first_report_at,latest_at)
    VALUES(gen_random_uuid(),'Day story',${now},${now}) RETURNING id, public_id::text AS public_id`;
  for (const storyId of [null, story!.id]) {
    const publicId = `day-${T}-${facts.length}`;
    const [fact] = await sql<{ id: number }[]>`INSERT INTO facts(public_id,story_id,title)
      VALUES(${publicId},${storyId},'Day fact') RETURNING id`;
    facts.push(fact!.id);
    const anchor = storyId ? midnight : midnight - 86_400_000;
    await add(`group-${facts.length}-a`, anchor - 1, fact!.id, storyId);
    await add(`group-${facts.length}-b`, anchor, fact!.id, storyId);
    // A fact of an event is the event's row of the day it first appeared; its report after midnight does not move it.
    const day = beijingDate(anchor - 1);
    groups.push(storyId
      ? { anchor: anchor - 1, gk: `s${storyId}:${day}`, key: `s:${story!.public_id}:${day}` }
      : { anchor: anchor - 1, gk: `f${fact!.id}`, key: `f:${publicId}` });
  }
  groups.sort((a, b) => b.anchor - a.anchor || (a.gk < b.gk ? 1 : -1));
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page++) {
    const data = await loadTimeline({ channel: "all", category: null, tag: T, now, limit: 7, cursor });
    const pageGroups = groups.slice(seen.length, seen.length + 7);
    assert.deepEqual(data.cards.map(card => card.key), pageGroups.map(group => group.key));
    assert.deepEqual(Object.values(data.dayCountAnchors).flat().sort((a, b) => b - a), groups.map((group) => group.anchor));
    seen.push(...data.cards.map(card => card.key));
    cursor = data.nextCursor;
    if (!cursor) break;
  }
  assert.deepEqual(seen, groups.map(group => group.key));
  const day = feedDay("2024-02-29", "480")!;
  const earlierDay = feedDay("2024-02-28", "480")!;
  const counts = await timelineDayCounts({ channel: "all", category: null, tag: T, now }, [day, feedDay("2024-03-01", "480")!]);
  assert.deepEqual(counts, { "2024-02-29": groups.filter(g => g.anchor >= midnight).length, "2024-03-01": 0 });
  // Jumping to an earlier day lands at that day's position in the continuous timeline and paginates both ways.
  const jumped = await loadTimeline({ channel: "all", category: null, tag: T, now, day: earlierDay, limit: 10 });
  const earlierIndex = groups.findIndex(g => g.anchor < earlierDay.end);
  assert.deepEqual(jumped.cards.map(c => c.key), groups.slice(earlierIndex, earlierIndex + 10).map(g => g.key));
  assert.ok(jumped.prevCursor, "newer rows exist above the jumped day");
  assert.ok(jumped.nextCursor, "older rows continue below the jumped day");
  const downward = await loadTimeline({ channel: "all", category: null, tag: T, now, cursor: jumped.nextCursor, limit: 40 });
  assert.deepEqual([...jumped.cards, ...downward.cards].map(c => c.key), groups.slice(earlierIndex).map(g => g.key));
  assert.equal(downward.nextCursor, null);
  // Scrolling upward via `before` recovers every newer item above the jump in newest-first order.
  const above: string[] = [];
  let prev: string | null = jumped.prevCursor ?? null;
  while (prev) {
    const up = await loadTimeline({ channel: "all", category: null, tag: T, now, before: prev, limit: 7 });
    above.unshift(...up.cards.map(c => c.key));
    prev = up.prevCursor ?? null;
  }
  assert.deepEqual(above, groups.slice(0, earlierIndex).map(g => g.key));
  // Jumping to a date older than every item lands on the oldest day with news rather than an empty page.
  const ancient = await loadTimeline({ channel: "all", category: null, tag: T, now, day: feedDay("2020-01-01", "480")!, limit: 10 });
  assert.ok(ancient.cards.length > 0);
  assert.ok(ancient.prevCursor);
  await assert.rejects(loadTimeline({ channel: "all", category: null, tag: `${T}-other`, now, cursor: jumped.nextCursor }), /cursor/);
  await assert.rejects(loadTimeline({ channel: "all", category: null, tag: T, now, cursor: jumped.nextCursor, before: jumped.prevCursor }), /cursor/);
  const empty = await loadTimeline({ channel: "all", category: null, tag: `${T}-empty`, now });
  assert.deepEqual([empty.cards, empty.dayCountAnchors, empty.nextCursor, empty.prevCursor], [[], {}, null, null]);
});
