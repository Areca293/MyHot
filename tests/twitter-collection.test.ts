import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gate, LOST, Reply, stub } from "./setup.ts";
import { closeDb, sql } from "@aihot/backend/db";
import { QUEUES, stopBoss } from "@aihot/backend/jobs/queue";
import { loadAnalyzeInput } from "@aihot/backend/editorial/input";
import { loadItemDetail } from "@aihot/backend/publication/detail";
import { loadPool } from "@aihot/backend/publication/pool";
import { publishArticle } from "@aihot/backend/publication/publish";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { extractArticleBody } from "@aihot/backend/content/extract";
import { nextUtcMonth } from "@aihot/backend/providers/twitter/http";
import { providerConfig } from "@aihot/backend/providers/twitter/config";
import { inspectBrightData, syncBrightDataUsage } from "@aihot/backend/providers/twitter/brightdata";
import { weirProvider } from "@aihot/backend/providers/twitter/weir";
import { chargeTwitter, saveTwitterState, scheduledAllowance, settleTwitterPage, twitterBudget, twitterReceipt } from "@aihot/backend/providers/twitter/quota";
import { collectTwitter, recoverTwitterSnapshot, twitterStatus } from "@aihot/backend/sources/twitter/collect";
import { xIdAt } from "@aihot/backend/content/posts";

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
  delete process.env.BRIGHTDATA_BILLING_API_KEY;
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
  await sql`DELETE FROM sources WHERE id IN ('x-openai', 'x-first-check', 'fixture-rss')`;
});
after(async () => { await stopBoss(); await closeDb(); });

test("Bright Data diagnostics distinguish data permission from API billing permission and never submit a job", async t => {
  const paths: string[] = [];
  const api = await stub((_n, req) => {
    paths.push(req.url!);
    assert.equal(req.body, "");
    if (req.url === "/status") return { can_make_requests: true, internal: "private-user" };
    return new Reply(403, { message: "private-permission-detail" });
  });
  t.after(api.close);
  Object.assign(process.env, { BRIGHTDATA_API_BASE_URL: api.url, BRIGHTDATA_TWITTER_DATA_ALLOWED: "false",
    BRIGHTDATA_TWITTER_MODEL_ALLOWED: "false", BRIGHTDATA_FREE_ONLY_CONFIRMED: "false", WEIR_ENABLED: "false",
    BRIGHTDATA_BILLING_API_KEY: "finance-only" });
  const result = await inspectBrightData();
  assert.deepEqual(result.configurationIssues, ["data-permission-required", "billing-protection-required"]);
  assert.deepEqual(result.account, { ok: true, data: { canMakeRequests: true } });
  assert.deepEqual(result.freeTier, { ok: false, reason: "permission", status: 403 });
  assert.deepEqual(result.autoRecharge, { ok: false, reason: "permission", status: 403 });
  assert.doesNotMatch(JSON.stringify(result), /private-/);
  await source();
  assert.equal((await collectTwitter()).status, "unavailable");
  assert.deepEqual(paths.sort(), ["/billing/autorecharge", "/billing/pmethods", "/status", "/trials/free_tier"]);
});

test("Bright Data syncs official credits independently and checks the unfunded account before submit", async t => {
  let hasPayment = true;
  let submits = 0;
  const api = await stub((_n, req) => {
    if (req.url === "/trials/free_tier") return brightUsage;
    if (req.url === "/billing/pmethods") return { pmethods: hasPayment ? [{ type: "ccard" }] : [] };
    if (req.url === "/billing/autorecharge") return { regular: { enabled: false }, dataset: { enabled: false } };
    if (req.url === "/customer/balance") return { balance: 7.5, credit: 0, prepayment: 0, pending_costs: 0 };
    assert.match(req.url!, /^\/datasets\/v3\/trigger\?/);
    submits += 1;
    return { snapshot_id: "sd_guarded" };
  });
  t.after(api.close);
  Object.assign(process.env, { BRIGHTDATA_API_BASE_URL: api.url, BRIGHTDATA_TWITTER_DATA_ALLOWED: "false",
    BRIGHTDATA_FREE_ONLY_CONFIRMED: "false", WEIR_ENABLED: "false" });
  await source();
  await syncBrightDataUsage();
  assert.equal((await twitterStatus()).providers[1]?.quota.official?.remaining, 5000);
  assert.equal((await collectTwitter()).status, "unavailable");
  process.env.BRIGHTDATA_TWITTER_DATA_ALLOWED = "true";
  assert.ok((await collectTwitter()).errors?.includes("brightdata: billing-protection-required"));
  assert.equal(submits, 0);
  hasPayment = false;
  await sql`DELETE FROM settings WHERE key = 'twitter.circuit.brightdata'`;
  assert.equal((await collectTwitter()).status, "submitted");
  assert.equal(submits, 1);
});

test("overdue X sources receive a first check and each account in an empty batch has a health run", async t => {
  const queries: string[][] = [];
  const provider = await stub((_n, req) => {
    if (req.url === "/v1/usage") return weirUsage();
    queries.push(JSON.parse(req.body).fromUsers);
    return { data: [] };
  });
  t.after(provider.close);
  process.env.WEIR_API_BASE_URL = provider.url + "/v1";
  await source();
  await sql`UPDATE sources SET last_fetch_at = now() - interval '1 day' WHERE id = 'x-openai'`;
  await sql`INSERT INTO sources (id, name, kind, config, next_fetch_at)
    VALUES ('x-first-check','First Check','x_search','{"query":"from:example","twitter":{"priority":3}}',now() - interval '1 minute')`;
  assert.equal((await collectTwitter()).status, "ok");
  assert.deepEqual(queries, [["example", "OpenAI"]]);
  const runs = await sql`SELECT source_id, status, found_count FROM fetch_runs WHERE source_id IN ('x-first-check','x-openai') ORDER BY source_id`;
  assert.deepEqual(runs.slice(), [
    { source_id: "x-first-check", status: "ok", found_count: 0 },
    { source_id: "x-openai", status: "ok", found_count: 0 },
  ]);
});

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
  assert.equal((await collectTwitter()).status, "ok", "the next cursor fits the same collection run");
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
  await sql`UPDATE sources SET config = jsonb_set(config, '{query}', '"from:GitHub"'::jsonb) WHERE id = 'x-openai'`;
  await due();
  assert.equal((await collectTwitter()).status, "ok");
  assert.deepEqual((calls[3] as { fromUsers: string[] }).fromUsers, ["GitHub"]);
  assert.equal((calls[3] as { sinceId?: string }).sinceId, undefined);
});

test("a newly enabled account only stores posts from its start time through later overlap scans", async t => {
  const earlier = sample();
  const later = sample(10_000);
  const startAfter = new Date(Date.parse(earlier.createdAt) + 5000).toISOString();
  const bounds: string[] = [];
  const stubbed = await stub((_n, req) => {
    if (req.url === "/v1/usage") return weirUsage();
    bounds.push(JSON.parse(req.body).since);
    return { data: [earlier, later], meta: {} };
  });
  t.after(stubbed.close);
  process.env.WEIR_API_BASE_URL = stubbed.url + "/v1";
  const account = { priority: 1, startAfter };
  await source(account);
  assert.equal((await collectTwitter()).created, 1);
  await due();
  assert.equal((await collectTwitter()).created, 0);
  assert.deepEqual(bounds, [startAfter, startAfter]);
  const rows = await sql<{ identity_key: string }[]>`SELECT identity_key FROM articles WHERE source_id = 'x-openai'`;
  assert.deepEqual(rows.map(row => row.identity_key), [`x:${later.id}`]);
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
  await sql`UPDATE sources SET cursor = NULL WHERE id = 'x-openai'`;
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

test("scheduled X batches retain capacity for later UTC hours without raising the daily cap", () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 11, 23, hour));
  for (const batch of [11, 24]) {
    assert.equal(scheduledAllowance(140, 0, batch, at(0)), batch);
    assert.equal(scheduledAllowance(140, batch, batch, at(0)), 0);
    const noon = scheduledAllowance(140, 0, batch, at(12));
    assert.ok(noon > batch && noon < 140);
    assert.equal(scheduledAllowance(140, noon, batch, at(12)), 0);
    assert.equal(scheduledAllowance(140, noon, batch, at(23)), 140 - noon);
    assert.equal(scheduledAllowance(5, 6, batch, at(0)), 0);
  }
});

test("scheduled X waits for the next hour without contacting the provider, but fetch-now can use daily credit", async t => {
  const midnight = new Date().setUTCHours(0, 0, 0, 0);
  t.mock.timers.enable({ apis: ["Date"], now: midnight });
  const paths: string[] = [];
  const api = await stub((_n, req) => {
    paths.push(req.url!);
    return req.url === "/v1/usage" ? weirUsage() : { data: [] };
  });
  t.after(api.close);
  process.env.TWITTER_PROVIDER_PRIORITY = "weir";
  process.env.WEIR_API_BASE_URL = api.url + "/v1";
  await source();
  const provider = weirProvider(providerConfig("weir"));
  const done = await chargeTwitter(provider, distinct("weir", "morning"), 11, async () => ({ page: { ...empty, units: 11 } }));
  await settleTwitterPage(sql, "weir", done.receiptId, done.answer.page);
  paths.length = 0;
  assert.deepEqual(await collectTwitter(), { status: "pending", retryAt: new Date(midnight + 3_600_000).toISOString() });
  assert.equal(paths.length, 0);
  assert.equal((await collectTwitter("x-openai")).status, "ok");
  assert.ok(paths.includes("/v1/x/search"));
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


test("summary-only Twitter material keeps editorial classification and X attribution without publishing post text", async t => {
  const post = sample();
  const avatar = "https://pbs.twimg.com/profile_images/123/fixture.jpg";
  const provider = await stub((_hit, req) => req.url === "/v1/usage" ? weirUsage() : {
    data: [{ ...post, author: { ...post.author, profileImageUrl: avatar } }],
  });
  t.after(provider.close);
  process.env.WEIR_API_BASE_URL = provider.url + "/v1";
  await source();
  assert.equal((await collectTwitter()).created, 1);
  const [article] = await sql<{ id: string }[]>`SELECT id FROM articles WHERE source_id = 'x-openai'`;
  assert.ok(article);
  const input = await loadAnalyzeInput(article.id);
  assert.equal(input?.twitterSummaryOnly, true);
  assert.equal(input?.bodyText, post.text);
  await publishArticle(article.id);
  assert.equal((await loadItemDetail(article.id)).kind, "not_found");
  await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh)
    VALUES (${article.id}, 1, 'rule', 'pass', 'ai-models', '推理接口上线', '新接口支持模型推理与基准结果。')`;
  await publishArticle(article.id);
  const result = await loadItemDetail(article.id);
  assert.equal(result.kind, "found");
  if (result.kind !== "found") return;
  assert.equal(result.item.category, "ai-models");
  assert.equal(result.item.links.original, post.url);
  assert.equal(result.item.xSource?.handle, "OpenAI");
  assert.equal(result.item.xSource?.likes, undefined);
  assert.equal(result.item.x, null);
  assert.equal(result.item.originalTitle, null);
  assert.doesNotMatch(JSON.stringify(result.item), /ships a new inference API/);
  const pool = await loadPool({ channel: "x", category: null, tag: null });
  const card = pool.items.find((item) => item.id === article.id);
  assert.ok(card);
  assert.equal(card.x, null);
  assert.equal(new URL(card.xSource!.avatarUrl!, "https://example.com").searchParams.get("u"), avatar);
  assert.match(card.xSource!.avatarSrcSet!, /mode=avatar/);
});

test("Weir saves original posts, X Articles, photos and playable videos with model calls disabled", async t => {
  const clip = "https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x480/demo.mp4";
  const articleClip = "https://video.twimg.com/tweet_video/demo.mp4";
  const photo = "https://pbs.twimg.com/media/original.jpg?name=orig";
  const poster = "https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/poster.jpg";
  const post = { ...sample(), media: [
    { type: "photo", url: photo },
    { type: "video", url: clip, previewImageUrl: poster },
    { type: "video", url: "https://video.twimg.com.example/movie.mp4" },
  ] };
  const articleId = "456";
  const story = sample(10_000, `https://x.com/i/article/${articleId}`);
  const meta = { id: articleId, title: "Building a new inference benchmark" };
  const text = "The original authors describe their benchmark design and how readers can reproduce the measurements.";
  const calls: string[] = [];
  const provider = await stub((_n, req) => {
    calls.push(req.url!);
    if (req.url === "/v1/usage") return weirUsage();
    if (req.url === "/v1/x/search") return { data: [post, { ...story, article: meta }] };
    assert.equal(req.url, `/v1/x/posts/${story.id}`);
    return { data: { ...story, article: { ...meta, text, markdown: `## Benchmark design\n\n${text}\n\n![](${photo})`,
      media: [{ type: "photo", url: photo }, { type: "animated_gif", url: articleClip }] } } };
  });
  t.after(provider.close);
  process.env.WEIR_API_BASE_URL = provider.url + "/v1";
  await source();
  await sql`UPDATE sources SET site_fulltext = true WHERE id = 'x-openai'`;
  assert.equal((await collectTwitter()).created, 2);
  const [regular, long] = await sql<{ id: string; revision: number; body_status: string; body_text: string; media: unknown }[]>`
    SELECT id, revision, body_status, body_text, media FROM articles WHERE source_id = 'x-openai' ORDER BY published_at`;
  assert.equal(regular!.body_text, post.text);
  assert.deepEqual(regular!.media, [{ kind: "image", url: photo }, { kind: "video", url: clip, poster }]);
  assert.equal(long!.body_status, "pending");
  assert.ok((await sql`SELECT 1 FROM pgboss.job WHERE name = ${QUEUES.extractBody} AND data->>'articleId' = ${long!.id}`).length);
  assert.equal(await extractArticleBody(long!.id), "ok");
  assert.equal(await extractArticleBody(long!.id), "skipped");
  assert.equal(calls.filter(path => path.includes("/posts/")).length, 1);
  assert.deepEqual((await quotaRows()).map(q => q.consumed_units), [3, 1]);
  const [stored] = await sql<{ revision: number; body_text: string }[]>`SELECT revision, body_text FROM articles WHERE id = ${long!.id}`;
  assert.ok(stored!.body_text.includes(text));
  for (const [input, revision, expected] of [[regular!, regular!.revision, clip], [long!, stored!.revision, articleClip]] as const) {
    await sql`INSERT INTO analyses (article_id, input_revision, origin, relevance, category, title_zh, summary_zh)
      VALUES (${input.id}, ${revision}, 'rule', 'pass', 'ai-models', '推理基准', '公布推理基准的方法和结果。')`;
    await publishArticle(input.id);
    const detail = await loadItemDetail(input.id, "original");
    assert.equal(detail.kind, "found");
    if (detail.kind !== "found") throw new Error("Missing authorized detail");
    const html = detail.item.body?.original ?? "";
    assert.match(html, /<video\b[^>]*mode=x-video/);
    assert.ok(html.includes(encodeURIComponent(expected)));
    if (input === regular) assert.equal(detail.item.x?.media.length, 1);
    else {
      assert.match(html, /<h2[^>]*>Benchmark design/);
      assert.equal((html.match(/<img\b/g) ?? []).length, 1);
    }
  }
  await sql`UPDATE sources SET site_fulltext = false WHERE id = 'x-openai'`;
  await publishArticle(regular!.id);
  const restricted = await loadItemDetail(regular!.id, "original");
  assert.equal(restricted.kind, "found");
  if (restricted.kind === "found") assert.equal(restricted.item.body, null);
});

test("unknown official Bright Data allowance and absent keys stop both routes before triggering", async t => {
  const bright = await stub((_hit, req) => req.url === "/trials/free_tier" ? { is_enabled: false, included_credits: 0, used_credits: 0, left_credits: 0 } : new Reply(500, {}));
  t.after(bright.close);
  delete process.env.WEIR_API_KEY;
  process.env.BRIGHTDATA_API_BASE_URL = bright.url;
  await source();
  const result = await collectTwitter();
  assert.equal(result.status, "unavailable");
  assert.deepEqual(result.errors, ["weir: missing-key", "brightdata: quota"]);
  assert.equal(bright.hits(), 1);
  assert.equal((await quotaRows()).length, 0);
});

test("Bright Data URL discovery buys a second capped request only for a new post", async t => {
  const post = sample();
  const inputs: unknown[] = [];
  const bright = await stub((_hit, req) => {
    if (req.url === "/trials/free_tier") return brightUsage;
    if (req.url.startsWith("/datasets/v3/trigger")) {
      inputs.push(JSON.parse(req.body));
      return { snapshot_id: inputs.length === 1 ? "sd_discovery" : "sd_lookup" };
    }
    if (req.url.startsWith("/datasets/v3/progress")) return { status: "ready" };
    return req.url.includes("sd_discovery") ? [{ url: post.url }] : [brightPost(post)];
  });
  t.after(bright.close);
  process.env.WEIR_ENABLED = "false";
  process.env.BRIGHTDATA_API_BASE_URL = bright.url;
  await source();
  assert.equal((await collectTwitter()).status, "submitted");
  await readyForPoll();
  assert.equal((await collectTwitter()).status, "discovered");
  assert.equal((await collectTwitter()).status, "submitted");
  assert.deepEqual(inputs[1], [{ url: post.url }]);
  await readyForPoll();
  assert.equal((await collectTwitter()).created, 1);
  assert.deepEqual((await quotaRows()).map(q => [q.reserved_units, q.consumed_units]), [[3, 1], [1, 1]]);
});
