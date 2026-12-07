import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { weirProvider } from "@aihot/backend/providers/twitter/weir";
import { brightDataProvider } from "@aihot/backend/providers/twitter/brightdata";
import { TwitterError, TwitterRejected, type TwitterProviderName } from "@aihot/backend/providers/twitter/types";
import { nextUtcMonth } from "@aihot/backend/providers/twitter/http";

const id = "2095932456356422072";
const url = `https://x.com/OpenAI/status/${id}`;
const published = "2026-09-04T17:50:12.000Z";
const row = { id, url, text: "A new model release with an API and benchmark results", createdAt: published, author: { username: "OpenAI" }, likeCount: 0 };
const brightRow = { id, url, description: row.text, date_posted: "2026-09-04T18:50:12+01:00", user_posted: "OpenAI", likes: "0" };
const search = { handles: ["OpenAI", "GitHub"], since: published, until: nextUtcMonth(), limit: 3, sinceId: "123", language: "en" };

type Reply = { data?: unknown; text?: string; status?: number; headers?: Record<string, string>; hang?: boolean };
async function server(t: TestContext, queue: Reply[]) {
  const calls: Array<{ url: string; auth: string | undefined; body: any }> = [];
  const http = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ url: req.url!, auth: req.headers.authorization, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null });
    const reply = queue.shift() ?? { status: 500 };
    if (reply.hang) return;
    res.writeHead(reply.status ?? 200, reply.headers);
    res.end(reply.text ?? JSON.stringify(reply.data));
  });
  await new Promise<void>(resolve => http.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { http.close(() => resolve()); http.closeAllConnections(); }));
  return { calls, config: (name: TwitterProviderName, timeout = 1000) => ({
    name, base: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, key: "mock", billingKey: "billing-mock",
    dataset: "gd_lwxkxvnf1cynvib9co", reason: null, issues: [], modelAllowed: false, enabled: true, verifyUnfunded: false,
    timeout, daily: 140, monthly: 4500,
  }) };
}

test("Weir uses the workspace grant, batch filters, exact times, limit and cursor; duplicates still cost", async t => {
  const { calls, config } = await server(t, [
    { data: { data: { balance: 7, reserved: 2, available: 5, freeGrant: { granted: 20, remaining: 7, resetsAt: nextUtcMonth() }, spendingPaused: false } } },
    { data: { data: [row, row, { id }], meta: { nextCursor: "page-two" } }, headers: { "x-credits-charged": "4" } },
    { data: { data: [], meta: { nextCursor: "page-two" } } },
  ]);
  const provider = weirProvider(config("weir"));
  assert.equal((await provider.usage()).spendable, 5);
  const page = await provider.search({ ...search, query: "model release" });
  assert.equal(page.units, 4);
  assert.equal(page.posts.length, 2);
  assert.equal(page.posts[0]?.likes, 0);
  assert.equal(page.posts[0]?.views, undefined);
  assert.equal(page.rejected, 1);
  assert.equal(page.next, "page-two");
  assert.deepEqual(calls.map(call => call.url), ["/usage", "/x/search"]);
  assert.equal(calls[1]?.auth, "Bearer mock");
  assert.deepEqual(calls[1]?.body, { fromUsers: search.handles, query: "model release", language: "en", since: search.since, until: search.until, sinceId: "123", sort: "latest", onlyOriginal: true, limit: 3 });
  const empty = await provider.search({ ...search, cursor: page.next });
  assert.equal(empty.units, 1);
  assert.deepEqual(empty.posts, []);
  assert.equal(empty.paginationError, true);
});

test("Weir refuses purchased balances and unknown grants", async t => {
  const { config } = await server(t, [
    { data: { data: { balance: 99, reserved: 0, available: 99, freeGrant: { granted: 20, remaining: 7, resetsAt: nextUtcMonth() }, spendingPaused: false } } },
    { data: { data: { freeGrant: null } } },
  ]);
  const provider = weirProvider(config("weir"));
  await assert.rejects(provider.usage(), { kind: "configuration" });
  await assert.rejects(provider.usage(), { kind: "quota" });
});

test("Bright Data reads official credits, submits capped account URLs and normalizes a completed snapshot", async t => {
  const clip = "https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/720x480/demo.mp4";
  const photo = "https://pbs.twimg.com/media/photo.jpg";
  const { calls, config } = await server(t, [
    { data: { is_enabled: true, included_credits: 20, used_credits: 7, left_credits: 13 } },
    { data: { snapshot_id: "sd_mock" } },
    { data: { status: "running" } },
    { data: { status: "ready" } },
    { data: [{ ...brightRow, photos: [photo], videos: [clip, "https://video.twimg.com.example/movie.mp4"] },
      { url: "https://twitter.com/GitHub/status/123" }, { error: "dead page" }] },
    { data: { status: "failed" } },
  ]);
  const provider = brightDataProvider(config("brightdata"));
  assert.equal((await provider.usage()).spendable, 12);
  assert.equal(calls[0]?.auth, "Bearer billing-mock");
  const snapshot = await provider.submit({ handles: search.handles, limit: 2 });
  const target = new URL(calls[1]!.url, "https://api.brightdata.com");
  assert.equal(target.pathname, "/datasets/v3/trigger");
  assert.equal(target.searchParams.get("discover_by"), "profile_url");
  assert.deepEqual(calls[1]?.body, { input: search.handles.map(handle => ({ url: `https://x.com/${handle}`, num_of_posts: 2, include_reposts: false })), limit_per_input: 2 });
  assert.equal(await provider.poll(snapshot), "pending");
  assert.equal(await provider.poll(snapshot), "ready");
  const page = await provider.download(snapshot, 4);
  assert.equal(page?.units, 3);
  assert.equal(page?.rejected, 1);
  assert.equal(page?.posts[0]?.createdAt, published);
  assert.equal(page?.posts[0]?.likes, 0);
  assert.equal(page?.posts[0]?.views, undefined);
  assert.deepEqual(page?.posts[0]?.media, [{ kind: "image", url: photo }, { kind: "video", url: clip }]);
  assert.deepEqual(page?.urls, ["https://x.com/GitHub/status/123"]);
  assert.equal(await provider.poll(snapshot), "failed");
});

test("HTTP errors, invalid response, and timeouts are typed and provider payloads stay private", async t => {
  const { config } = await server(t, [
    ...[401, 403, 429, 500].map(status => ({ status, data: { secret: "do not log" }, headers: { "retry-after": "120" } })),
    { text: "{invalid" }, { hang: true }, { status: 500, data: {} },
  ]);
  const provider = weirProvider(config("weir"));
  for (const kind of ["authentication", "permission", "rate-limit", "server"]) {
    await assert.rejects(provider.search(search), error => error instanceof TwitterRejected && error.kind === kind
      && (error.retryAt ?? 0) > Date.now() && !error.message.includes("do not log"));
  }
  await assert.rejects(provider.search(search), { kind: "invalid-response" });
  await assert.rejects(weirProvider(config("weir", 30)).search(search), { kind: "timeout" });
  await assert.rejects(brightDataProvider(config("brightdata")).submit({ handles: ["GitHub"], limit: 1 }),
    error => error instanceof TwitterError && error.kind === "server");
});
