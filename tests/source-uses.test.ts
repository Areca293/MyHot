// A source can serve uses besides the news pipeline: a module declares each one (its admin label and the
// slowest pace it accepts), a source names the uses it serves, and the admin lists, filters and edits them.
// A use no installed module declares is refused, and a use's pace speeds its sources up without ever
// slowing the news pipeline's own pace or a paid listing's floor; an X account outside the news is read at its uses' pace.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { ZodError } from "zod";
import { closeDb, sql } from "@aihot/backend/db";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { queueProcessing } from "@aihot/backend/jobs/content";
import { QUEUES, stopBoss } from "@aihot/backend/jobs/queue";
import { defineServerModule, installModules } from "@aihot/backend/modules";
import { createSource, listSources, sourceDetail, updateSource } from "@aihot/backend/admin/sources";
import { adaptIntervals, collectSource } from "@aihot/backend/sources/collect";

const BASE_MODULES = [defineServerModule({
  name: "watcher",
  sourceUses: { watch: { label: "盯梢", minutes: 20 }, slow: { label: "慢慢看", minutes: 90 } },
})];
installModules(BASE_MODULES);
const T = tag();
after(async () => { await stopBoss(); await closeDb(); });

const feed = (id: string, uses?: string[]) => ({
  id: `uses-${id}-${T}`, name: `用途 ${id} ${T}`, kind: "rss", config: { feedUrl: `https://example.com/${id}-${T}.xml` }, ...(uses ? { uses } : {}),
});

test("a source names the uses it serves; one no installed module declares is refused", async () => {
  const served = await createSource(feed("served", ["watch", "watch"]), "test");
  assert.ok(served.created);
  assert.deepEqual(served.source.uses, ["watch"], "named once");
  const plain = await createSource(feed("plain"), "test");
  assert.ok(plain.created);
  assert.deepEqual(plain.source.uses, [], "the news pipeline alone");
  await assert.rejects(createSource(feed("unknown", ["nobody"]), "test"), (e: unknown) => e instanceof ZodError && /用途/.test(e.message));
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM sources WHERE id = ${`uses-unknown-${T}`}`;
  assert.equal(n, 0);
});

test("an admin edit changes a source's uses and is audited; an unknown use is refused", async () => {
  const created = await createSource(feed("edited"), "test");
  assert.ok(created.created);
  const id = created.source.id;
  const after = await updateSource(id, { patch: { uses: ["watch", "slow"] }, version: new Date(created.source.updated_at as unknown as string).toISOString(), reason: "加用途" }, "test");
  assert.deepEqual(after!.uses, ["watch", "slow"]);
  const [audit] = await sql<{ before: { uses: string[] }; after: { uses: string[] } }[]>`
    SELECT before, after FROM audit_log WHERE subject = ${`source:${id}`} AND action = 'source.update' ORDER BY id DESC LIMIT 1`;
  assert.deepEqual(audit!.before.uses, []);
  assert.deepEqual(audit!.after.uses, ["watch", "slow"]);
  await assert.rejects(updateSource(id, { patch: { uses: ["nobody"] }, version: new Date(after!.updated_at as Date).toISOString() }, "test"), ZodError);
});

test("the admin lists sources by use and names each use", async () => {
  await createSource(feed("listed", ["slow"]), "test");
  await createSource(feed("unlisted"), "test");
  const list = await listSources({ q: T, use: "slow" });
  assert.ok(list.rows.length >= 1);
  assert.ok(list.rows.every((r) => r.uses.includes("slow")), "only sources serving the use");
  assert.ok(list.rows.some((r) => r.id === `uses-listed-${T}`));
  assert.deepEqual(list.useLabels, { watch: "盯梢", slow: "慢慢看" });
  const detail = await sourceDetail(`uses-listed-${T}`);
  assert.deepEqual(detail!.source.uses, ["slow"]);
  assert.deepEqual(detail!.useLabels, { watch: "盯梢", slow: "慢慢看" });
});

test("a source given a use, or created with one, keeps the use's pace from then on, not from the next daily adaptation", async () => {
  await sql`INSERT INTO sources (id, name, kind, config, participation_mode, interval_minutes, next_fetch_at)
    VALUES (${`uses-slowsignal-${T}`}, 'slow signal', 'rss', ${sql.json({ feedUrl: `https://example.com/slow-${T}.xml` })}, 'hot_signal', 180, now() + interval '3 hours')`;
  const [before] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${`uses-slowsignal-${T}`}`;
  await updateSource(`uses-slowsignal-${T}`, { patch: { uses: ["watch"] }, version: before!.updated_at.toISOString() }, "test");
  const [given] = await sql<{ interval_minutes: number; due_in: number }[]>`
    SELECT interval_minutes, extract(epoch FROM next_fetch_at - now())::int / 60 AS due_in FROM sources WHERE id = ${`uses-slowsignal-${T}`}`;
  assert.equal(given!.interval_minutes, 20);
  assert.ok(given!.due_in <= 20, `read within the use's pace, not in ${given!.due_in} minutes`);
  const created = await createSource({ ...feed("born-watched", ["watch"]), interval_minutes: 60 }, "test");
  assert.ok(created.created);
  const [born] = await sql<{ interval_minutes: number }[]>`SELECT interval_minutes FROM sources WHERE id = ${created.source.id}`;
  assert.equal(born!.interval_minutes, 20);
  // A faster pace of its own stays, whatever its output would make of it.
  const quick = await createSource({ ...feed("born-quick", ["watch"]), interval_minutes: 15 }, "test");
  assert.ok(quick.created);
  assert.equal(quick.source.interval_minutes, 15);
  const plain = await createSource({ ...feed("quick-later"), interval_minutes: 15 }, "test");
  assert.ok(plain.created);
  const later = await updateSource(plain.source.id, { patch: { uses: ["slow"] }, version: new Date(plain.source.updated_at as unknown as string).toISOString() }, "test");
  assert.equal(later!.interval_minutes, 15);
  // A WeChat account is read when reported, not by interval: a use leaves it as it is.
  await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, interval_minutes)
    VALUES (${`uses-mp-${T}`}, 'mp', 'mp_account', ${sql.json({ ghid: `gh_${T}` })}, 'T1_5', 'editorial', 120)`;
  const [mp] = await sql<{ updated_at: Date }[]>`SELECT updated_at FROM sources WHERE id = ${`uses-mp-${T}`}`;
  const watched = await updateSource(`uses-mp-${T}`, { patch: { uses: ["watch"] }, version: mp!.updated_at.toISOString() }, "test");
  assert.equal(watched!.interval_minutes, 120);
});

test("a use's pace speeds its sources up and never slows the news pipeline's pace", async () => {
  installModules([defineServerModule({
    name: "watcher",
    sourceUses: {
      watch: { label: "盯梢", minutes: 20 },
      slow: { label: "慢慢看", minutes: 90 },
      idle: { label: "慢盯", minutes: 180 },
    },
  })]);
  try {
    const rss = (id: string, mode: string, uses: string[], tier = "T2") => sql`
      INSERT INTO sources (id, name, kind, config, tier, participation_mode, uses, interval_minutes)
      VALUES (${`uses-${id}-${T}`}, ${id}, 'rss', ${sql.json({ feedUrl: `https://example.com/${id}-${T}.xml` })}, ${tier}, ${mode}, ${uses}, 45)`;
    await rss("isolated-watch", "isolated", ["watch"]);
    await rss("isolated-slow", "isolated", ["slow"]);
    await rss("isolated-alone", "isolated", []);
    await rss("editorial-watch", "editorial", ["watch"]);
    await rss("editorial-slow", "editorial", ["slow"]);
    await rss("hot-alone", "hot_signal", []);
    await rss("hot-watch", "hot_signal", ["watch"]);
    await rss("hot-slow", "hot_signal", ["slow"]);
    await adaptIntervals();
    const minutes = Object.fromEntries((await sql<{ id: string; interval_minutes: number }[]>`
      SELECT id, interval_minutes FROM sources WHERE id LIKE ${`uses-%-${T}`}`).map((r) => [r.id.slice(5, -T.length - 1), r.interval_minutes]));
    assert.equal(minutes["isolated-watch"], 20, "the use asks for twenty minutes");
    assert.equal(minutes["isolated-slow"], 60, "isolated free RSS stays at its 60m default when the use is slower");
    assert.equal(minutes["isolated-alone"], 60, "nothing asks: default quiet HTTP pace");
    assert.equal(minutes["editorial-watch"], 20, "faster than the news pipeline's quiet hour");
    assert.equal(minutes["editorial-slow"], 60, "a slower use leaves the news pipeline's pace alone");
    assert.equal(minutes["hot-alone"], 180, "quiet hot-signal HTTP feeds wait three hours");
    assert.equal(minutes["hot-watch"], 20, "a faster use speeds up a hot-signal feed");
    assert.equal(minutes["hot-slow"], 90, "a 90m use speeds up a 180m hot-signal feed");
  } finally {
    installModules(BASE_MODULES);
  }
});

test("needsBody pre-filters non-editorial body extraction while leaving editorial and unfiltered uses untouched", async () => {
  installModules([defineServerModule({
    name: "watcher",
    sourceUses: {
      filtered: {
        label: "筛正文",
        minutes: 180,
        needsBody: (post) => /free|免费/i.test(`${post.title} ${post.excerpt ?? ""} ${post.bodyText ?? ""}`),
      },
      whole: { label: "全量", minutes: 180 },
    },
  })]);
  try {
    const mk = (id: string, kind: "web_list" | "x_search", mode: "isolated" | "hot_signal" | "editorial", uses: string[]) => sql`
      INSERT INTO sources (id, name, kind, config, tier, participation_mode, uses, next_fetch_at)
      VALUES (${`gate-${id}-${T}`}, ${id}, ${kind}, ${sql.json(kind === "web_list" ? { url: `https://example.com/${id}` } : { query: `from:u${id.replace(/\W/g, "")} -filter:replies` })}, 'T2', ${mode}, ${uses}, '2100-01-01')`;
    await mk("iso-web", "web_list", "isolated", ["filtered"]);
    await mk("hs-web", "web_list", "hot_signal", ["filtered"]);
    await mk("ed-web", "web_list", "editorial", ["filtered"]);
    await mk("iso-both", "web_list", "isolated", ["filtered", "whole"]);
    await mk("iso-x", "x_search", "isolated", ["filtered"]);

    const routed = async (sourceId: string, title: string, suffix: string, xText?: string) => {
      const mat = xText
        ? {
            sourceId: `gate-${sourceId}-${T}`,
            url: `https://x.com/u/status/${suffix}`,
            title: `${xText} https://x.com/i/article/${suffix}`,
            publishedAt: new Date(Date.now() - 60_000),
            bodyStatus: "pending" as const,
            xPost: { tweetId: suffix, authorName: "u", handle: "u", text: `${xText} https://x.com/i/article/${suffix}`, lang: "zh" },
            raw: { twitter: { provider: "weir", xArticleId: suffix } },
            via: "fetch" as const,
          }
        : { sourceId: `gate-${sourceId}-${T}`, url: `https://example.com/${sourceId}/${suffix}-${T}`, title, publishedAt: new Date(Date.now() - 60_000), bodyStatus: "pending" as const, via: "fetch" as const };
      const { articleId } = await upsertMaterial(mat);
      await queueProcessing(articleId);
      return (await sql<{ name: string }[]>`SELECT name FROM pgboss.job WHERE singleton_key = ${articleId} ORDER BY created_on DESC LIMIT 1`)[0]?.name;
    };

    assert.equal(await routed("iso-web", "普通的框架发布公告", "1"), QUEUES.groupSignal, "irrelevant isolated web_list skips extractBody");
    assert.equal(await routed("iso-web", "新用户免费领 100 万 Token", "2"), QUEUES.extractBody, "matching isolated web_list extracts body");
    assert.equal(await routed("hs-web", "普通的行业新闻讨论", "3"), QUEUES.groupSignal, "irrelevant hot_signal web_list skips extractBody");
    assert.equal(await routed("hs-web", "Free API credits announced", "4"), QUEUES.extractBody, "matching hot_signal web_list extracts body");
    assert.equal(await routed("ed-web", "普通的编辑新闻报道", "5"), QUEUES.extractBody, "editorial sources are never pre-filtered");
    assert.equal(await routed("iso-both", "普通的文章标题", "6"), QUEUES.extractBody, "a co-attached unfiltered use still requests the full body");
    const baseId = BigInt(Date.now()) * 1000n;
    assert.equal(await routed("iso-x", "", String(baseId + 1n), "今天聊聊架构设计心得"), QUEUES.groupSignal, "irrelevant isolated X Article skips paid extraction");
    assert.equal(await routed("iso-x", "", String(baseId + 2n), "这个厂商免费送额度"), QUEUES.extractBody, "matching isolated X Article still extracts");
  } finally {
    installModules(BASE_MODULES);
  }
});

test("the source list shows health and the failure reason, failing sources first", async () => {
  const prefix = `healthcheck-${T}`;
  await sql`INSERT INTO sources (id, name, kind, health, fail_count, last_error) VALUES
    (${`${prefix}-ok`}, ${`${prefix} A`}, 'rss', 'ok', 0, NULL), (${`${prefix}-failing`}, ${`${prefix} B`}, 'rss', 'failing', 6, 'HTTP 503')`;
  const { rows, totals } = await listSources({ q: prefix });
  assert.deepEqual(rows.map(({ id, health, fail_count, last_error }) => ({ id, health, fail_count, last_error })), [
    { id: `${prefix}-failing`, health: "failing", fail_count: 6, last_error: "HTTP 503" },
    { id: `${prefix}-ok`, health: "ok", fail_count: 0, last_error: null },
  ]);
  assert.ok(totals.failing >= 1);
});

test("T1 editorial HTTP sources default to and adapt to 10-minute intervals", async () => {
  const freeT1 = await createSource({
    id: `t1-free-${T}`, name: `T1 free ${T}`, kind: "rss", tier: "T1", participation_mode: "editorial",
    config: { feedUrl: `https://example.com/t1-${T}.xml` },
  }, "test");
  assert.ok(freeT1.created);
  assert.equal(freeT1.source.interval_minutes, 10, "T1 editorial HTTP source starts at 10 minutes");

  await sql`UPDATE sources SET interval_minutes = 60 WHERE id = ${freeT1.source.id}`;
  await adaptIntervals();
  const [row] = await sql<{ interval_minutes: number }[]>`SELECT interval_minutes FROM sources WHERE id = ${freeT1.source.id}`;
  assert.equal(row!.interval_minutes, 10, "adaptIntervals tightens quiet T1 editorial HTTP sources to 10 minutes");
});

test("a listing's minimum poll interval applies at creation, editing and daily adaptation", async () => {
  const draft = feed("paced", ["watch"]);
  const created = await createSource({
    ...draft, tier: "T1", interval_minutes: 15, config: { ...draft.config, minIntervalMinutes: 240 },
  }, "test");
  assert.ok(created.created);
  assert.equal(created.source.interval_minutes, 240);
  const edited = await updateSource(draft.id, {
    patch: { interval_minutes: 30, config: { ...draft.config, minIntervalMinutes: 180 } },
    version: new Date(created.source.updated_at).toISOString(),
  }, "test");
  assert.equal(edited!.interval_minutes, 180);
  await adaptIntervals();
  const [adapted] = await sql<{ interval_minutes: number }[]>`SELECT interval_minutes FROM sources WHERE id = ${draft.id}`;
  assert.equal(adapted!.interval_minutes, 180);
  await assert.rejects(createSource({ ...draft, config: { ...draft.config, minIntervalMinutes: 1441 } }, "test"), /minIntervalMinutes/);
});

test("adaptIntervals tightens active free editorial HTTP feeds to 15-30m while keeping quiet feeds at 60m and respecting minIntervalMinutes", async () => {
  const activeId = `t2-active-${T}`;
  const flooredId = `t2-floored-${T}`;
  const quietId = `t2-quiet-${T}`;
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, interval_minutes, config) VALUES
    (${activeId}, 'Active T2', 'rss', 'T2', 'editorial', 60, ${sql.json({ feedUrl: `https://example.com/${activeId}.xml` })}),
    (${flooredId}, 'Floored T2', 'rss', 'T2', 'editorial', 60, ${sql.json({ feedUrl: `https://example.com/${flooredId}.xml`, minIntervalMinutes: 45 })}),
    (${quietId}, 'Quiet T2', 'rss', 'T2', 'editorial', 60, ${sql.json({ feedUrl: `https://example.com/${quietId}.xml` })})`;
  // Seed 28 recent articles (4/day) on activeId and flooredId -> activeId tightens to 30m, flooredId stops at 45m.
  for (const sid of [activeId, flooredId]) {
    for (let i = 0; i < 28; i++) {
      const aid = `${sid}-art-${i}`;
      await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at)
        VALUES (${aid}, ${sid}, ${aid}, ${`https://example.com/${aid}`}, ${aid}, now() - interval '2 hours', now() - interval '2 hours')`;
    }
  }
  await adaptIntervals();
  const rows = Object.fromEntries((await sql<{ id: string; interval_minutes: number }[]>`
    SELECT id, interval_minutes FROM sources WHERE id IN (${activeId}, ${flooredId}, ${quietId})`).map((r) => [r.id, r.interval_minutes]));
  assert.equal(rows[activeId], 30, "active free T2 editorial feed (4/day) tightens from 60m to 30m");
  assert.equal(rows[flooredId], 45, "explicit minIntervalMinutes floor still binds active free feeds");
  assert.equal(rows[quietId], 60, "quiet free T2 editorial feed stays at 60m");
});

test("adaptIntervals backs off non-T1 sources silent for 14+ days while keeping fresh, official, and module-paced sources fast", async () => {
  const mk = async (id: string, tier: "T1" | "T1_5" | "T2", mode: "editorial" | "hot_signal", config: Record<string, unknown>, createdDaysAgo: number, uses: string[] = [], intervalMinutes = 30) => {
    const fullId = `dormant-${id}-${T}`;
    await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, uses, interval_minutes, created_at)
      VALUES (${fullId}, ${id}, 'rss', ${sql.json(config as never)}, ${tier}, ${mode}, ${uses}, ${intervalMinutes},
        now() - make_interval(days => ${createdDaysAgo}))`;
    return fullId;
  };
  const quietEd = await mk("quiet-ed", "T2", "editorial", { feedUrl: `https://example.com/qe-${T}.xml` }, 20);
  const newEd = await mk("new-ed", "T2", "editorial", { feedUrl: `https://example.com/ne-${T}.xml` }, 3);
  const quietT1 = await mk("quiet-t1", "T1", "editorial", { feedUrl: `https://example.com/qt1-${T}.xml` }, 20);
  const devFeed = await mk("dev-feed", "T1_5", "editorial", { feedUrl: `https://example.com/api-${T}.xml`, publisherRole: "organization" }, 21);
  const quietSig = await mk("quiet-sig", "T2", "hot_signal", { feedUrl: `https://example.com/qs-${T}.xml` }, 20);
  const watchedEd = await mk("watched-ed", "T2", "editorial", { feedUrl: `https://example.com/we-${T}.xml` }, 20, ["watch"]);

  await adaptIntervals();
  const rows = Object.fromEntries((await sql<{ id: string; interval_minutes: number }[]>`
    SELECT id, interval_minutes FROM sources
    WHERE id IN ${sql([quietEd, newEd, quietT1, devFeed, quietSig, watchedEd])}`).map((r) => [r.id, r.interval_minutes]));
  assert.equal(rows[quietEd], 180, "14d-dormant T2 editorial feed backs off to 3h");
  assert.equal(rows[newEd], 60, "recently added T2 editorial feed stays at 1h");
  assert.equal(rows[quietT1], 10, "free T1 editorial HTTP stays at 10m");
  assert.equal(rows[devFeed], 60, "an official T1.5 organization feed avoids the 14-day backoff");
  assert.equal(rows[quietSig], 360, "14d-dormant hot_signal backs off to 6h");
  assert.equal(rows[watchedEd], 20, "module use pace still overrides 14d dormant backoff");
});

test("adaptIntervals preserves official channel pacing through 30 days of silence and backs off other dormant sources", async () => {
  const mk = async (
    id: string,
    kind: "rss" | "web_list",
    tier: "T1" | "T1_5" | "T2",
    mode: "editorial" | "hot_signal",
    config: Record<string, unknown>,
    createdDaysAgo: number,
    intervalMinutes: number,
    uses: string[] = [],
  ) => {
    const fullId = `dormant30-${id}-${T}`;
    await sql`INSERT INTO sources (id, name, kind, config, tier, participation_mode, uses, interval_minutes, created_at)
      VALUES (${fullId}, ${id}, ${kind}, ${sql.json(config as never)}, ${tier}, ${mode}, ${uses}, ${intervalMinutes},
        now() - make_interval(days => ${createdDaysAgo}))`;
    return fullId;
  };

  const t1Zero = await mk("t1-zero", "rss", "T1", "editorial", { feedUrl: `https://example.com/t1z-${T}.xml` }, 45, 1440);
  const releaseLog = await mk("release-log", "web_list", "T1", "editorial", { url: `https://example.com/updates-${T}/`, parseMode: "docusaurus_changelog" }, 60, 10, ["watch"]);
  const t2Zero = await mk("t2-zero", "rss", "T2", "editorial", { feedUrl: `https://example.com/t2z-${T}.xml` }, 35, 30);
  const usesZero = await mk("uses-zero", "rss", "T2", "editorial", { feedUrl: `https://example.com/uz-${T}.xml` }, 40, 1440, ["watch"]);
  const backfillOnly = await mk("backfill-only", "rss", "T2", "editorial", { feedUrl: `https://example.com/bf-${T}.xml` }, 45, 60);
  const freshZero = await mk("fresh-zero", "rss", "T1", "editorial", { feedUrl: `https://example.com/fz-${T}.xml` }, 10, 60);

  // Backfill-only output in the last 30 days does not count as live output.
  const bfArt = `d30-bf-${T}`;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at, backfill)
    VALUES (${bfArt}, ${backfillOnly}, ${bfArt}, ${`https://example.com/${bfArt}`}, 'Backfill', now() - interval '5 days', now() - interval '5 days', true)`;

  await adaptIntervals();
  const ids = [t1Zero, releaseLog, t2Zero, usesZero, backfillOnly, freshZero];
  const read = async () => Object.fromEntries((await sql<{ id: string; interval_minutes: number }[]>`
    SELECT id, interval_minutes FROM sources WHERE id IN ${sql(ids)}`).map((r) => [r.id, r.interval_minutes]));

  const before = await read();
  assert.equal(before[t1Zero], 10, "restore official feeds already slowed to daily checks");
  assert.equal(before[releaseLog], 10, "a quiet official changelog shared with another module stays fast");
  assert.equal(before[t2Zero], 1440, "30d-dormant T2 editorial source converges from 30m to 1440m");
  assert.equal(before[usesZero], 1440, "30d-dormant module-used source stays at 1440m");
  assert.equal(before[backfillOnly], 1440, "backfill-only output does not prevent 30d dormancy");
  assert.equal(before[freshZero], 10, "source younger than 30 days keeps normal T1 10m cadence");

  // Other dormant sources still return to their normal cadence on new output.
  const wokeArt = `d30-woke-${T}`;
  await sql`INSERT INTO articles (id, source_id, identity_key, url, title, discovered_at, timeline_at, backfill)
    VALUES (${wokeArt}, ${t2Zero}, ${wokeArt}, ${`https://example.com/${wokeArt}`}, 'Woke up', now() - interval '1 hour', now() - interval '1 hour', false)`;
  await adaptIntervals();
  const after = await read();
  assert.equal(after[t2Zero], 60, "a fresh article restores hourly checks for a quiet T2 feed");

  // Dormant 1440m standalone source keeps >= 1440m next_fetch_at even on ordinary fetch failure (never shortened to 360m).
  const failingDormant = await mk("fail-dormant", "rss", "T2", "editorial", { feedUrl: "http://127.0.0.1:1/unreachable.xml" }, 45, 1440);
  const failBefore = Date.now();
  const failRes = await collectSource(failingDormant, { force: true });
  assert.equal(failRes.status, "failed");
  const [failedRow] = await sql<{ next_fetch_at: Date | null }[]>`SELECT next_fetch_at FROM sources WHERE id = ${failingDormant}`;
  assert.ok(failedRow?.next_fetch_at && failedRow.next_fetch_at.getTime() >= failBefore + 1435 * 60_000,
    "failing 1440m dormant source must keep >= 1440m backoff instead of capping down to 360m");
});
