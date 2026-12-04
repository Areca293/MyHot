import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gate, LOST, Reply, stub } from "./setup.ts";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { nextUtcMonth } from "@aihot/backend/providers/twitter/http";
import { providerConfig } from "@aihot/backend/providers/twitter/config";
import { weirProvider } from "@aihot/backend/providers/twitter/weir";
import { chargeTwitter, saveTwitterState, settleTwitterPage, twitterBudget, twitterReceipt } from "@aihot/backend/providers/twitter/quota";
import { collectTwitter, recoverTwitterSnapshot, twitterStatus } from "@aihot/backend/sources/twitter/collect";
import { xIdAt } from "@aihot/backend/sources/x";

const empty = { posts: [], urls: [], returned: 0, rejected: 0, units: 1 };
const weirUsage = (free = 5000) => ({ data: { freeGrant: { granted: free, remaining: free, resetsAt: nextUtcMonth() },
  available: free, reserved: 0, balance: free, spendingPaused: false } });
const brightUsage = { is_enabled: true, included_credits: 5000, used_credits: 0, left_credits: 5000 };
const postText = "OpenAI ships a new inference API with new models and benchmark results";
function sample(offset = 0, text = postText, link?: string) {
  const ms = Date.now() - 180_000 + offset;
  const id = String(xIdAt(ms) + 1n);
  return { id, url: `https://x.com/OpenAI/status/${id}`, createdAt: new Date(ms).toISOString(), text, author: { username: "OpenAI" },
    entities: { urls: link ? [link] : [] } };
}
const brightPost = (x: ReturnType<typeof sample>) => ({ id: x.id, url: x.url, date_posted: x.createdAt, description: x.text, user_posted: "OpenAI" });
const readyForPoll = () => sql`UPDATE settings SET value = value - 'nextPoll' WHERE key = 'twitter.snapshot'`;
const due = () => sql`UPDATE sources SET next_fetch_at = NULL WHERE id = 'x-openai'`;
const quotaRows = () => sql<{ provider: string; reserved_units: number; consumed_units: number | null; outcome: string }[]>`
  SELECT provider, reserved_units, consumed_units, outcome FROM twitter_quota_charges ORDER BY attempt_id`;

async function source(twitter = { priority: 1 }) {
  await sql`INSERT INTO sources (id, name, kind, config, site_fulltext)
    VALUES ('x-openai', 'OpenAI', 'x_search', ${sql.json({ query: "from:OpenAI -filter:replies", twitter })}, false)`;
}
const distinct = (name: "weir" | "brightdata", batch: string) => twitterReceipt(name, batch, "first");

beforeEach(async () => {
  Object.assign(process.env, {
    TWITTER_SOURCE_ENABLED: "true", COLLECT_ENABLED: "true", TWITTER_PROVIDER_PRIORITY: "weir,brightdata",
    MODEL_CALLS_ENABLED: "false", WEIR_ENABLED: "true", BRIGHTDATA_ENABLED: "true",
    WEIR_TWITTER_DATA_ALLOWED: "true", BRIGHTDATA_TWITTER_DATA_ALLOWED: "true", WEIR_TWITTER_MODEL_ALLOWED: "true",
    BRIGHTDATA_TWITTER_MODEL_ALLOWED: "true", BRIGHTDATA_FREE_ONLY_CONFIRMED: "true",
    BRIGHTDATA_TWITTER_DATASET_ID: "gd_lwxkxvnf1cynvib9co", BRIGHTDATA_API_KEY: "local", WEIR_API_KEY: "local",
    WEIR_MONTHLY_CREDIT_LIMIT: "4500", WEIR_DAILY_CREDIT_LIMIT: "140", BRIGHTDATA_MONTHLY_RECORD_LIMIT: "4500",
    BRIGHTDATA_DAILY_RECORD_LIMIT: "140", TWITTER_PROVIDER_MAX_RETRIES: "0", TWITTER_QUOTA_RESERVE_PERCENT: "10",
  });
  await sql`DELETE FROM settings WHERE starts_with(key, 'twitter.')`;
  await sql`DELETE FROM receipts WHERE starts_with(service, 'twitter-')`;
  await sql`DELETE FROM articles WHERE source_id IN ('x-openai', 'fixture-rss')`;
  await sql`DELETE FROM sources WHERE id IN ('x-openai', 'fixture-rss')`;
});
after(async () => { await stopBoss(); await closeDb(); });

test("Weir batches, paginates, applies filtering and queues one article per Tweet ID", async t => {
  const first = sample();
  const newer = sample(10_000);
  const ad = sample(20_000, "#ad Paid partnership for a fake giveaway");
  const calls: unknown[] = [];
  const stubbed = await stub((_n, req) => {
    if (req.url === "/v1/usage") return weirUsage();
    const params = JSON.parse(req.body);
    calls.push(params);
    if (calls.length === 1) return { data: [first, first, ad], meta: { nextCursor: "first-cursor" } };
    if (calls.length === 2) return { data: [first], meta: {} };
    return { data: [first, newer], meta: {} };
  });
  t.after(stubbed.close);
  process.env.WEIR_API_BASE_URL = stubbed.url + "/v1";
  await source();
  assert.equal((await collectTwitter()).status, "paging");
  assert.equal((await collectTwitter()).status, "ok");
  await due();
  assert.equal((await collectTwitter()).status, "ok");
  assert.equal((calls[1] as { cursor: string }).cursor, "first-cursor");
  assert.equal((calls[2] as { sinceId: string }).sinceId, ad.id);
  // A dropped ad advances the collection watermark. A duplicate neither revises nor queues again.
  const posts = await sql<{ identity_key: string; revision: number }[]>`SELECT identity_key, revision FROM articles WHERE source_id = 'x-openai'`;
  assert.deepEqual(posts.map(row => ({ ...row })), [{ identity_key: `x:${first.id}`, revision: 1 }]);
  assert.deepEqual((await quotaRows()).map(q => q.consumed_units), [4, 2, 3]);
  const [cursor] = await sql`SELECT cursor->'twitter'->>'lastTweetId' AS id FROM sources WHERE id = 'x-openai'`;
  assert.equal(cursor?.id, ad.id);
  const work = await sql`SELECT data FROM pgboss.job WHERE data->>'articleId' IN (SELECT id FROM articles WHERE source_id = 'x-openai')`;
  assert.equal(work.length, 1);
});

test("Weir rate limits switch once to Bright Data, which reuses the saved snapshot and then lets Weir recover", async t => {
  const first = sample();
  let weirCalls = 0;
  let submissions = 0;
  const weir = await stub((_hit, req) => {
    if (req.url === "/v1/usage") return weirUsage();
    if (++weirCalls === 2) return new Reply(429, {});
    return { data: [first] };
  });
  const bright = await stub((_hit, req) => {
    if (req.url === "/trials/free_tier") return brightUsage;
    if (req.url.startsWith("/datasets/v3/trigger")) {
      submissions += 1;
      return { snapshot_id: "sd_test" };
    }
    if (req.url.startsWith("/datasets/v3/progress")) return { status: "ready" };
    return [brightPost(first)];
  });
  t.after(weir.close);
  t.after(bright.close);
  process.env.WEIR_API_BASE_URL = weir.url + "/v1";
  process.env.BRIGHTDATA_API_BASE_URL = bright.url;
  await source();
  assert.equal((await collectTwitter()).status, "ok");
  await due();
  assert.equal((await collectTwitter()).status, "submitted");
  assert.equal((await collectTwitter()).status, "pending");
  assert.equal((await twitterStatus()).snapshot?.id, "sd_test");
  await readyForPoll();
  assert.equal((await collectTwitter()).status, "ok");
  assert.equal(submissions, 1);
  assert.equal((await sql`SELECT id FROM articles WHERE source_id = 'x-openai'`).length, 1);
  await sql`DELETE FROM settings WHERE key = 'twitter.circuit.weir'`;
  await due();
  assert.equal((await collectTwitter()).provider, "weir");
  assert.deepEqual((await twitterStatus()).router?.switches.map(switching => switching.to), ["weir", "brightdata", "weir"]);
});

test("uncertain Bright Data acknowledgement holds the full cap and blocks duplicate triggers until reconciled", async t => {
  let submissions = 0;
  const provider = await stub((_hit, req) => {
    if (req.url === "/trials/free_tier") return brightUsage;
    if (req.url.startsWith("/datasets/v3/trigger")) { submissions += 1; return LOST; }
    return { status: "failed" };
  });
  t.after(provider.close);
  process.env.WEIR_ENABLED = "false";
  process.env.BRIGHTDATA_API_BASE_URL = provider.url;
  await source();
  assert.equal((await collectTwitter()).status, "unavailable");
  assert.equal((await collectTwitter()).status, "unavailable");
  assert.equal(submissions, 1);
  assert.equal((await twitterStatus()).snapshot?.status, "acknowledgement-unknown");
  assert.equal((await twitterBudget("brightdata")).daily.held, 3);
  assert.deepEqual(await recoverTwitterSnapshot("sd_recovered"), { status: "reconciled" });
  assert.equal((await collectTwitter()).status, "unavailable");
  assert.equal(submissions, 1);
  assert.equal((await twitterBudget("brightdata")).daily.used, 3);
});

test("database reservations arbitrate races and enforce the real allowance, daily/monthly caps and UTC rollover", async () => {
  process.env.WEIR_DAILY_CREDIT_LIMIT = "5";
  process.env.WEIR_MONTHLY_CREDIT_LIMIT = "7";
  const provider = weirProvider(providerConfig("weir"));
  const at = new Date();
  const usage = { free: 8, reserved: 0, remaining: 8, spendable: 8, syncedAt: at.toISOString(), resetsAt: nextUtcMonth(at) };
  const entered = gate();
  const leave = gate();
  const inFlight = chargeTwitter(provider, distinct("weir", "a"), 4, async () => {
    entered.open();
    await leave.promise;
    return { page: { ...empty, units: 4 } };
  }, usage);
  try {
    await entered.promise;
    await assert.rejects(chargeTwitter(provider, distinct("weir", "b"), 2, async () => ({ page: empty }), usage), { kind: "quota" });
    assert.equal((await twitterBudget("weir", usage)).daily.held, 4);
  } finally { leave.open(); }
  const done = await inFlight;
  await settleTwitterPage(sql, "weir", done.receiptId, done.answer.page);
  assert.equal((await twitterBudget("weir", usage)).daily.used, 4);
  assert.equal((await twitterBudget("weir", null)).remaining, 0);
  await saveTwitterState(sql, "twitter.usage.weir", usage);
  assert.equal((await twitterBudget("weir")).remaining, 1);
  const cycle = new Date(usage.resetsAt);
  const renewed = { ...usage, syncedAt: cycle.toISOString(), resetsAt: nextUtcMonth(cycle) };
  assert.equal((await twitterBudget("weir", renewed, sql, cycle)).monthly.used, 0);
  assert.equal((await twitterBudget("weir", renewed, sql, cycle)).monthlyCap, 7);
  await sql`UPDATE twitter_quota_charges SET started_at = ${new Date(+at - 1000)}, settled_at = ${at}, consumed_units = 7`;
  assert.equal((await twitterBudget("weir", usage)).remaining, 0);
  await assert.rejects(chargeTwitter(provider, distinct("weir", "c"), 1, async () => ({ page: empty }), usage), { kind: "quota" });
});

test("an RSS URL with tracking parameters deduplicates before model work; unauthorized post text is discarded", async t => {
  const linked = sample(0, postText, "https://example.com/model-release?utm_source=x");
  const privatePost = sample(500, "Introducing a developer toolkit for researchers with instructions and benchmarks");
  const provider = await stub((_hit, req) => req.url === "/v1/usage" ? weirUsage() : { data: [linked, privatePost] });
  t.after(provider.close);
  process.env.WEIR_API_BASE_URL = provider.url + "/v1";
  await source();
  await sql`INSERT INTO sources (id, name, kind) VALUES ('fixture-rss', 'RSS', 'rss')`;
  await upsertMaterial({ sourceId: "fixture-rss", title: "RSS launch", url: "https://example.com/model-release", via: "fetch" });
  process.env.WEIR_TWITTER_MODEL_ALLOWED = "false";
  assert.equal((await collectTwitter()).created, 0);
  assert.equal((await sql`SELECT id FROM articles WHERE source_id = 'x-openai'`).length, 0);
  assert.equal((await quotaRows())[0]?.consumed_units, 3);
});
