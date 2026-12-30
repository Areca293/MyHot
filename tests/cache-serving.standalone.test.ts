import "./setup.ts";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import Fastify, { type InjectOptions } from "fastify";
import { z } from "zod";
import { gunzipSync, brotliDecompressSync } from "node:zlib";
import { isHistoricalDetail, originCacheKey, pageCacheKey, PREFIXED_CACHE_SCOPES, shouldEvictPath, STATIC_CACHE_SCOPES } from "@aihot/contracts/http-cache";
import { ResponseStore, type CachedResponse } from "@aihot/contracts/response-cache";
import { resolveRedirect } from "@aihot/contracts/http-policy";
import { installModules } from "@aihot/backend/modules";
import { dispatchLocalCacheInvalidation, matchesCacheScope } from "@aihot/backend/lib/cache-notify";
import { mcpToolName } from "@aihot/contracts/mcp";
import { attachOriginCache, isInternalPrefresh } from "../apps/api/src/http/origin-cache.ts";
import { strictQuery, weakEtag } from "../apps/api/src/http/respond.ts";
import { buildApp } from "../apps/api/src/app.ts";
import { buildMediaApp } from "../apps/api/src/media-main.ts";
import { registerOg } from "../apps/api/src/routes/og.ts";
import { registerMcp } from "../apps/api/src/routes/mcp.ts";
import { pollFor } from "./poll.ts";

test("live UTF-8 responses and prebuilt bytes share their historical weak ETag format", () => {
  const text = "reader 报道\n";
  const bytes = Buffer.from(text);
  assert.equal(weakEtag("lb", text), 'W/"lb-f0148026ff470175"');
  assert.equal(weakEtag("lb", bytes), weakEtag("lb", text));
  assert.equal(weakEtag(null, bytes), 'W/"f0148026ff470175"');
  assert.equal(weakEtag("", text), 'W/"-f0148026ff470175"');
});

test("only valid article and report dates at least one day old get longer cache lifetimes", () => {
  const now = Date.parse("2026-01-02T00:00:00Z");
  assert.ok(isHistoricalDetail("2026-01-01T08:00:00+08:00", now));
  for (const date of ["2026-01-01T00:00:00.001Z", "2026-01-03", "unknown", null, undefined]) {
    assert.equal(isHistoricalDetail(date, now), false);
  }
});

test("scope matching covers both languages, feeds, pages, JSON and Agent Markdown", () => {
  for (const path of ["/", "/_.data", "/zh", "/zh/", "/zh.data", "/api/v1/hot-topics", "/api/site/zh/hot", "/api/site/zh/groups/abc/reports",
    "/api/site/zh/search/suggestions", "/api/site/search/suggestions", "/api/v1/agent/search", "/api/v1/agent/latest", "/zh/feed.xml", "/hot.data"]) {
    for (const scope of ["lists", "content-wide:other"]) assert.ok(shouldEvictPath(path, scope), path);
  }
  for (const scope of ["lists", "content-wide:other"]) assert.equal(shouldEvictPath("/zh/zh", scope), false, scope);
  for (const period of ["daily", "weekly", "monthly"]) {
    for (const suffix of ["", "/2026-10-01"]) {
      for (const scope of ["reports", "content-wide:other"]) assert.ok(shouldEvictPath("/api/v1/agent/" + period + suffix, scope));
    }
  }
  assert.ok(shouldEvictPath("/api/v1/agent/stories/abc", "article:unrelated-article"));
  assert.equal(shouldEvictPath("/daily/2026-10-01", "lists"), false);
  assert.equal(shouldEvictPath("/api/v1/agent/daily/2026-10-01", "lists"), false);
  for (const path of ["/", "/all", "/items/abc", "/daily/2026-10-01", "/api/v1/hot-topics", "/api/site/zh/items/abc"]) {
    assert.equal(shouldEvictPath(path, "media-revocations"), false, `media-revocations must not evict ${path}`);
  }
  // "hot" scope evicts ONLY hot exits (and search suggestions / agent hot / MCP hot-topics), never home/all/v1-items/feeds/sitemap/reports.
  for (const path of ["/hot", "/hot.data", "/hot", "/hot.data", "/api/site/zh/hot", "/api/site/hot",
    "/api/v1/hot-topics", "/api/v1/agent/hot", "/api/site/zh/search/suggestions", "/api/site/search/suggestions"]) {
    assert.ok(shouldEvictPath(path, "hot"), `hot must evict ${path}`);
  }
  for (const path of ["/", "/_.data", "/en", "/all", "/all", "/api/site/zh/timeline", "/api/site/zh/pool",
    "/api/v1/items", "/api/v1/agent/latest", "/zh/feed.xml", "/sitemap.xml", "/daily/2026-10-01"]) {
    assert.equal(shouldEvictPath(path, "hot"), false, `hot must not evict ${path}`);
  }
  // Mechanical exhaustiveness guard: every declared PublicCacheScope (other than "all") must have an
  // explicit branch in shouldEvictPath and matchesCacheScope instead of falling through to fail-closed full-site wipe.
  const sentinelPath = "/__unrelated_sentinel_path__";
  for (const scope of STATIC_CACHE_SCOPES) {
    if (scope === "all") {
      assert.equal(shouldEvictPath(sentinelPath, scope), true);
      assert.equal(matchesCacheScope(scope, ["__sentinel__"], false), true);
      continue;
    }
    assert.equal(shouldEvictPath(sentinelPath, scope), false, `static scope "${scope}" fell through to fail-closed full-site eviction`);
    assert.equal(matchesCacheScope(scope, ["__sentinel__"], false), false, `static scope "${scope}" fell through to fail-closed read-model reset`);
  }
  for (const prefix of PREFIXED_CACHE_SCOPES) {
    const sample = `${prefix}sample-id`;
    assert.equal(shouldEvictPath(sentinelPath, sample), false, `prefixed scope "${sample}" fell through to fail-closed full-site eviction`);
    assert.equal(matchesCacheScope(sample, ["__sentinel__"], false), false, `prefixed scope "${sample}" fell through to fail-closed read-model reset`);
  }
  // Unknown and empty scopes still fail closed.
  for (const unknown of ["", "future-unhandled-scope", "article:", "content-wide:"]) {
    assert.equal(shouldEvictPath(sentinelPath, unknown), true, `unknown/empty scope "${unknown}" must fail closed`);
    assert.equal(matchesCacheScope(unknown, ["__sentinel__"], false), true, `unknown/empty scope "${unknown}" must fail closed`);
  }
});

test("cache keys preserve data selectors and distinguish strict query errors", () => {
  for (const path of ["/zh/feed.xml", "/feed/full.xml", "/.well-known/security.txt", "/sitemaps/a.xml",
    "/api/site/zh/search/suggestions", "/api/site/reports/daily/latest-page", "/api/site/items/abc/original"]) {
    assert.equal(originCacheKey(path, "?ref=a&x=9&cb=rand"), path);
  }
  assert.equal(originCacheKey("/api/site/topics", "?x=%00"), null);
  for (const [path, query, expected] of [
    ["/api/site/timeline", "?tag=x&foo=1&cursor=y", "?cursor=y&tag=x"],
    ["/api/site/zh/pool", "?tag=x&q=y&page=2&extra=a", "?page=2&q=y&tag=x"],
    ["/api/site/zh/topics/model", "?foo=2&page=3", "?page=3"],
    ["/api/site/items/availability", "?ids=one", "?ids=one"],
    ["/api/site/module", "?b=2&a=1", "?a=1&b=2"],
    ["/api/v1/agent/latest", "?window=24h&mode=all", "?mode=all&window=24h"],
    ["/api/v1/items", "?limit=1&limit=2", "?limit=1&limit=2"],
  ]) assert.equal(originCacheKey(path!, query!), path! + expected);
  assert.equal(originCacheKey("/api/site/zh/hot", "?x=%00"), null);
  assert.equal(originCacheKey("/api/site/zh/items/abc", "?%00=1"), null);
  assert.equal(originCacheKey("/api/site/zh/items/abc", "?body=original&from=all"), "/api/site/zh/items/abc?body=original");
  assert.equal(pageCacheKey("/zh/items/abc.data", "?from=all&body=zh"), "/zh/items/abc.data?body=zh");
  assert.equal(pageCacheKey("/items/abc", "?body=zh"), "/items/abc");
  assert.equal(pageCacheKey("/items/abc.data", "?body=original&from=all"), "/items/abc.data?body=original");
  assert.equal(originCacheKey("/api/site/items/abc", "?body=original"), "/api/site/items/abc?body=original");
  for (const pathname of ["/zh", "/zh/items/abc", "/api/site/zh/items/abc", "/og/zh/site.png", "/api/v1/items?lang=zh"]) {
    assert.equal(shouldEvictPath(pathname, "chinese"), true, pathname);
    assert.equal(shouldEvictPath(pathname, "english"), false, pathname);
  }
  for (const pathname of ["/", "/items/abc", "/api/site/items/abc", "/og/site.png", "/api/v1/items?lang=en"]) {
    assert.equal(shouldEvictPath(pathname, "english"), true, pathname);
    assert.equal(shouldEvictPath(pathname, "chinese"), false, pathname);
  }
  assert.equal(originCacheKey("/api/v1/selected/snapshot", "?page=cursor"), null);
  for (const path of ["/hot", "/about.data", "/licenses", "/zh/licenses.data", "/story/abc", "/daily/archive", "/topics/a/page/2.data"]) {
    assert.equal(pageCacheKey(path, "?foo=y&ref=a&cb=rand&from=coding"), path);
  }
  assert.equal(pageCacheKey("/zh.data", "?utm_ref=y&q=hello&channel=x"), "/zh.data?channel=x&q=hello");
  assert.equal(pageCacheKey("/all", "?foo=y&page=2&tag=x"), "/all?page=2&tag=x");
  assert.equal(pageCacheKey("/agent", "?utm_source=y&ref=a&spm=b&_routes=root&from=x&fbclid=c&gclid=d&tab=api"), "/agent?tab=api");
});

test("public negative hits keep status and request identity, and a publication invalidates them", async t => {
  const app = Fastify();
  const cache = attachOriginCache(app, { listenDb: false });
  t.after(() => app.close());
  let reads = 0;
  let published = false;
  const url = "/api/site/zh/items/missing";
  app.get(url, async (req, reply) => {
    reads++;
    reply.header("Cache-Control", "public, max-age=60");
    return published ? reply.send("published")
      : reply.code(404).type("application/problem+json").send({ requestId: req.id, status: 404 });
  });
  const first = await app.inject(url);
  const next = await app.inject(url);
  assert.equal(next.statusCode, 404);
  assert.notEqual(first.json().requestId, next.json().requestId);
  assert.equal(reads, 1);
  published = true;
  cache.invalidate("lists");
  assert.equal((await app.inject(url)).body, "published");
});

test("query permutations share a handler while duplicate, unknown and cursor parameters reach it", async (t) => {
  const app = Fastify();
  const cache = attachOriginCache(app, { listenDb: false });
  t.after(() => app.close());
  let reads = 0;
  let querylessReads = 0;
  app.get("/api/v1/items", async (req, reply) => {
    reads++;
    try { strictQuery(req, ["mode", "window"]); } catch { return reply.code(400).send(); }
    return reply.header("cache-control", "public, max-age=60").send("ok");
  });
  app.get("/api/v1/selected/snapshot", async (_req, reply) => reply.header("cache-control", "public, max-age=60").send("ok"));
  app.get("/llms.txt", async (_req, reply) => {
    querylessReads++;
    return reply.header("cache-control", "public, max-age=120, s-maxage=3600").type("text/plain; charset=utf-8").send("# llms");
  });
  app.get("/api/site/topics", async (_req, reply) => {
    querylessReads++;
    return reply.header("cache-control", "public, max-age=120, s-maxage=3600").send({ ok: true });
  });
  for (const query of ["mode=all&window=24h", "window=24h&mode=all"]) assert.equal((await app.inject("/api/v1/items?" + query)).statusCode, 200);
  assert.equal(reads, 1);
  // Random cache-buster queries on queryless files and site JSON must hit the cached object once.
  for (const u of ["/llms.txt", "/llms.txt?cb=1", "/llms.txt?cb=2&v=rand"]) {
    assert.equal((await app.inject(u)).statusCode, 200);
  }
  for (const u of ["/api/site/topics", "/api/site/topics?cb=1", "/api/site/topics?foo=bar"]) {
    assert.equal((await app.inject(u)).statusCode, 200);
  }
  assert.equal(querylessReads, 2);
  for (const query of ["mode=all&window=24h&b=1", "mode=all&window=24h&mode=all"]) assert.equal((await app.inject("/api/v1/items?" + query)).statusCode, 400);
  await app.inject("/api/v1/selected/snapshot?page=cursor");
  assert.equal(cache.stats().entries, 3);
});

test("narrow invalidation affects only matching active misses, whose followers share one retry", async (t) => {
  const app = Fastify();
  const cache = attachOriginCache(app, { listenDb: false });
  t.after(() => app.close());
  const gate = Promise.withResolvers<void>();
  const calls = new Map<string, number>();
  app.get("/*", async (req, reply) => {
    const number = (calls.get(req.url) ?? 0) + 1;
    calls.set(req.url, number);
    if (number === 1) await gate.promise;
    return reply.header("cache-control", "public, max-age=60").send(String(number));
  });
  const unrelated = app.inject("/daily/2026-10-01");
  const burst = Array.from({ length: 10 }, () => app.inject("/api/v1/hot-topics"));
  await pollFor(() => calls.size === 2, "both leaders started");
  cache.invalidate("lists");
  gate.resolve();
  assert.deepEqual((await Promise.all(burst)).map((r) => [r.body, r.headers["cache-control"]]), [
    ["1", "private, no-store"], ...Array.from({ length: 9 }, () => ["2", "public, max-age=60"]),
  ]);
  assert.equal((await unrelated).headers["cache-control"], "public, max-age=60");
  assert.equal((await app.inject("/daily/2026-10-01")).body, "1");
  assert.deepEqual([...calls.values()].sort(), [1, 2]);

  // media-revocations must never evict OriginCache HTTP entries or trigger SSE page-cache wipes.
  cache.invalidate("media-revocations");
  assert.equal((await app.inject("/daily/2026-10-01")).body, "1");
  assert.equal(calls.get("/daily/2026-10-01"), 1);
});

test("identity and 304 allocate no compressed bytes, each requested encoding is stored once", async (t) => {
  const app = Fastify();
  const cache = attachOriginCache(app, { listenDb: false });
  t.after(() => app.close());
  const body = "printf 'hello world'\n".repeat(150);
  const url = "/llms.txt";
  app.get(url, async (_req, reply) => reply.header("etag", '"shell"').header("cache-control", "public, max-age=60").type("text/plain; charset=utf-8").send(body));
  const get = (encoding: string, conditional = false) => app.inject({ url, headers: {
    "accept-encoding": encoding, ...(conditional ? { "if-none-match": '"shell"' } : {}),
  } });
  for (const cold of ["identity", "br;q=0.2, identity;q=1", "304", "br"]) {
    cache.invalidate("all");
    const answer = await get(cold === "304" ? "br" : cold, cold === "304");
    assert.equal(answer.statusCode, cold === "304" ? 304 : 200);
    const rawSize = Buffer.byteLength(body) + 512;
    assert.equal(cache.stats().bytes, rawSize + (cold === "br" ? answer.rawPayload.length : 0));
    const br = await get("br");
    assert.equal(brotliDecompressSync(br.rawPayload).toString(), body);
    const bytes = cache.stats().bytes;
    assert.equal(bytes, rawSize + br.rawPayload.length);
    assert.equal((await get("gzip", true)).statusCode, 304);
    assert.equal(cache.stats().bytes, bytes);
    const copies = await Promise.all(Array.from({ length: 8 }, () => get("gzip")));
    for (const copy of copies) assert.equal(gunzipSync(copy.rawPayload).toString(), body);
    assert.equal(cache.stats().bytes, bytes + copies[0]!.rawPayload.length);
  }
});

test("a cached compressed body owns its bytes, so the byte cap is what the entries really hold", async () => {
  const store = new ResponseStore<CachedResponse>(1 << 20, 10);
  const raw = Buffer.from("x".repeat(4000));
  const entry: CachedResponse = { pathname: "/a", refreshUrl: "/a", deadlineSec: 2e9, origSharedSec: 60, hits: 0, raw, br: null, gzip: null, sizeBytes: raw.length };
  store.put("/a", entry);
  // zlib hands back a small result as a view into a large output slab.
  const slab = Buffer.alloc(64 * 1024, 7);
  const body = await store.encode(entry, "gzip", async () => slab.subarray(100, 160));
  assert.equal(body!.length, 60);
  assert.equal(body!.buffer.byteLength, 60, "stored gzip must not keep the 64 KiB slab alive");
  assert.deepEqual(body, slab.subarray(100, 160));
  // What the entry keeps and what the next hit serves is that same owned copy.
  assert.equal(entry.gzip, body);
  assert.equal(await store.encode(entry, "gzip", async () => { throw new Error("not compressed again"); }), body);
});

test("share images coalesce equal tags, cap concurrent renders at three and reuse hot PNG bytes", async (t) => {
  const app = Fastify();
  registerOg(app);
  t.after(() => app.close());
  let reads = 0;
  let active = 0;
  let peak = 0;
  const gate = Promise.withResolvers<void>();
  const png = Buffer.from("test cached PNG");
  // Exercise cold renders independently of files saved by other test runs.
  const stat = t.mock.method(fs, "stat", async () => undefined);
  t.after(() => { stat.mock.restore(); syncBuiltinESMExports(); });
  const mock = t.mock.method(fs, "readFile", async (file: string) => {
    assert.match(file, /ogcache[/\\].+\.png$/);
    reads++;
    peak = Math.max(peak, ++active);
    await gate.promise;
    active--;
    return png;
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const urls = ["/og/site.png", "/og/pages/site.png", ...["all", "hot", "daily", "topics"].map((name) => `/og/pages/${name}.png`)];
  const pending = Promise.all(urls.map((url) => app.inject(url)));
  try {
    await pollFor(() => reads >= 3, "three concurrent renders");
    assert.equal(reads, 3);
  } finally { gate.resolve(); }
  const answers = await pending;
  assert.ok(answers.every((answer) => answer.statusCode === 200 && answer.rawPayload.equals(png)));
  assert.equal(peak, 3);
  assert.equal(reads, urls.length - 1);
  for (const url of urls) assert.ok((await app.inject(url)).rawPayload.equals(png));
  assert.equal((await app.inject({ url: urls[0]!, headers: { "if-none-match": String(answers[0]!.headers.etag) } })).statusCode, 304);
  assert.equal(reads, urls.length - 1);
});

test("hot entries refresh inside the deadline and an expired entry never answers while refresh is blocked", async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const app = Fastify();
  const cache = attachOriginCache(app, { listenDb: false, prefreshMinTtlSec: 2 });
  t.after(() => app.close());
  let hits = 0;
  let refreshes = 0;
  let gate = Promise.withResolvers<void>();
  app.get("/test", async (req, reply) => {
    const body = String(++hits).repeat(2048);
    if (isInternalPrefresh(req)) {
      refreshes++;
      assert.equal(req.headers["accept-encoding"], "identity");
      await gate.promise;
    }
    return reply.header("cache-control", "public, max-age=5").send(body);
  });
  const get = () => app.inject({ url: "/test", headers: { "accept-encoding": "identity", "x-aihot-internal-prefresh": "forged" } });
  const br = await app.inject({ url: "/test", headers: { "accept-encoding": "br" } });
  assert.equal(br.headers["content-encoding"], "br");
  await get();
  now += 4_000;
  assert.equal((await get()).body[0], "1");
  await pollFor(() => refreshes === 1, "background refresh");
  assert.equal((await get()).body[0], "1");
  gate.resolve();
  await pollFor(async () => (await get()).body[0] === "2", "replacement visible");
  assert.ok(cache.stats().bytes > 2048 + 512, "refresh preserves the old br representation");
  gate = Promise.withResolvers<void>();
  now += 4_000;
  await get();
  await get();
  await pollFor(() => refreshes === 2, "second refresh started");
  now += 1_000;
  assert.equal((await get()).body[0], "4");
  gate.resolve();
  await new Promise<void>((r) => setImmediate(r));
  assert.equal((await get()).body[0], "4", "late refresh cannot overwrite a newer miss");
});

test("every refresh has its own abort signal, so a finished page can be collected, and closing aborts the one in flight", async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  const app = Fastify();
  const inject = app.inject.bind(app) as (options: InjectOptions) => ReturnType<typeof app.inject>;
  const signals: AbortSignal[] = [];
  t.mock.method(app, "inject", (options: InjectOptions) => {
    if (options.signal) signals.push(options.signal as AbortSignal);
    return inject(options);
  });
  attachOriginCache(app, { listenDb: false, prefreshMinTtlSec: 2 });
  let hits = 0;
  const gate = Promise.withResolvers<void>();
  app.get("/test", async (req, reply) => {
    const body = String(++hits);
    if (isInternalPrefresh(req) && signals.length === 2) await gate.promise;
    return reply.header("cache-control", "public, max-age=5").send(body);
  });
  const get = () => inject({ url: "/test" });
  await get();
  for (const round of [1, 2]) {
    await get();
    now += 4_000;
    await get();
    await pollFor(() => hits === round + 1, `refresh ${round}`);
    await pollFor(async () => round === 2 || (await get()).body === "2", "replacement visible");
  }
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  await Promise.all([app.close(), pollFor(() => signals[1]!.aborted, "refresh in flight aborted").then(() => gate.resolve())]);
  assert.equal(signals[0]!.aborted, false);
});

test("internal bot-reads endpoint accepts only direct loopback, central web redirects skip analytics, and app/media keep aligned HTTP timeouts", async (t) => {
  const recorded: Array<[string, number]> = [];
  installModules([{ name: "capture-redirect", on: { requestAnswered(_req, reply, pathname) { recorded.push([pathname, reply.statusCode]); } } }]);
  const app = await buildApp();
  const media = await buildMediaApp();
  t.after(async () => { await app.close(); await media.close(); installModules([]); });
  const local = await app.inject({ method: "POST", url: "/api/internal/bot-reads", remoteAddress: "127.0.0.1", payload: { items: [] } });
  assert.equal(local.statusCode, 204);
  const remote = await app.inject({ method: "POST", url: "/api/internal/bot-reads", remoteAddress: "192.0.2.1", payload: { items: [] } });
  assert.equal(remote.statusCode, 404);
  for (const path of ["/about/", "/terms/", "/licenses/", "/zh/licenses/"]) {
    const res = await app.inject({ method: "GET", url: path, headers: { "user-agent": "Googlebot/2.1" } });
    assert.equal(res.statusCode, 301, path);
    assert.equal(res.headers.location, path.slice(0, -1));
    assert.ok(!recorded.some(([p]) => p === path), "central web redirects must not enter bot-read analytics");
  }
  for (const { server } of [app, media]) assert.deepEqual([server.keepAliveTimeout, server.headersTimeout, server.requestTimeout], [65000, 66000, 65000]);
});

test("API and media keep their own request limits, diagnostics and discovery responses", async (t) => {
  const errors: string[] = [];
  installModules([{ name: "capture-errors", on: { serverError({ source, path, reqId }) {
    errors.push(`${source} ${path} ${reqId}`);
  } } }]);
  t.after(() => installModules([]));
  for (const service of ["api", "media"] as const) {
    const app = service === "api" ? await buildApp() : await buildMediaApp();
    t.after(() => app.close());
    app.get("/failure", async () => { throw new Error("test failure"); });
    app.post("/upload", async () => "accepted");
    const res = await app.inject({ url: "/failure?token=secret", headers: { "x-request-id": "test.id-01" } });
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers["retry-after"], "30");
    assert.equal(res.json().requestId, "test.id-01");
    const invalid = await app.inject({ url: "/api/unknown", headers: { "x-request-id": "short" } });
    assert.equal(invalid.statusCode, 404);
    assert.equal(invalid.json().code, "not_found");
    assert.notEqual(invalid.json().requestId, "short");
    const large = await app.inject({ method: "POST", url: "/upload", payload: { text: "a".repeat(1024 * 1024) } });
    assert.equal(large.statusCode, service === "api" ? 200 : 413);
    const probe = await app.inject({ url: "/.well-known/openid-configuration" });
    assert.equal(probe.statusCode, 404);
    assert.equal(probe.body, service === "api" ? '{"error":"not_found"}' : "Not found");
  }
  assert.deepEqual(errors, ["api /failure test.id-01", "media /failure test.id-01"]);
});

test("clean ASCII needs no pasted-tail correction; trailing dots, punctuation and malformed escapes retain their semantics", () => {
  for (const ch of "azAZ09/_~:@#&$.-") assert.equal(resolveRedirect("/example/a" + ch + "b", ""), null);
  for (const suffix of [".", "%2E", "%E3%80%82", "!", ")"]) assert.equal(resolveRedirect("/example/a" + suffix, "?q=x")?.location, "/example/a?q=x");
  for (const path of ["/api/v1/items!", "/og/pages/a!", "/zh/feed/b!", "/example/a%E3%80", "/topics/%E6%99%BA"]) assert.equal(resolveRedirect(path, ""), null);
});

test("expired and deterministic invalid image refusals carry bounded public cache headers without validators, while malformed queries stay no-store", async (t) => {
  const app = await buildMediaApp();
  t.after(() => app.close());
  for (const [exp, reason, cc] of [
    ["1700000000", "expired", "public, max-age=86400, s-maxage=86400"],
    ["4102444800", "invalid", "public, max-age=300, s-maxage=300"],
  ]) {
    const result = await app.inject({
      url: "/api/img-proxy?u=https%3A%2F%2Fexample.org%2Fimage.jpg&mode=card&sig=wrong&exp=" + exp,
      headers: { "if-none-match": "*" },
    });
    assert.equal(result.statusCode, 403);
    assert.equal(result.headers["x-img-proxy-sig"], reason);
    assert.equal(result.headers["cache-control"], cc);
    assert.equal(result.headers.etag, undefined);
    assert.equal(result.body, "forbidden\n");
  }
  const missing = await app.inject({ url: "/api/img-proxy?u=https%3A%2F%2Fexample.org%2Fimage.jpg", headers: { "if-none-match": "*" } });
  assert.equal(missing.statusCode, 400);
  assert.equal(missing.headers["x-img-proxy-sig"], "invalid");
  assert.equal(missing.headers["cache-control"], "public, max-age=300, s-maxage=300");
  assert.equal(missing.headers.etag, undefined);
  const duplicate = await app.inject({ url: "/api/img-proxy?u=https%3A%2F%2Fexample.org%2Fa.jpg&u=https%3A%2F%2Fexample.org%2Fb.jpg" });
  assert.equal(duplicate.statusCode, 400);
  assert.equal(duplicate.headers["x-img-proxy-sig"], "invalid");
  assert.equal(duplicate.headers["cache-control"], "no-store");
});

test("MCP module answers survive unrelated lists and reports, and change immediately on their own scope", async (t) => {
  let reads = 0;
  const tool = "get_example_board";
  const name = mcpToolName(tool);
  installModules([{ name: "example", agent: { abilities: [{
    path: "/example-board", title: "Board", ask: "Current board", answer: async () => "board", etagPrefix: "board", cacheControl: "public, max-age=30",
    mcp: { tool, use: "for boards", description: "Read the board", input: z.object({}),
      run: async () => ({ text: "Board " + ++reads, structured: { reads } }) },
  }] } }]);
  const app = Fastify();
  registerMcp(app);
  t.after(async () => { await app.close(); installModules([]); dispatchLocalCacheInvalidation("all"); });
  const call = async () => {
    const version = "2026-07-28";
    const response = await app.inject({ method: "POST", url: "/api/mcp", headers: { host: "localhost", accept: "application/json, text/event-stream",
      "mcp-protocol-version": version, "mcp-method": "tools/call", "mcp-name": name },
      payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {},
        _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {} } } } });
    assert.equal(response.statusCode, 200, response.body);
    const data = response.body.split("\n").find((line) => line.startsWith("data: "));
    return (data ? JSON.parse(data.slice(6)) : response.json()).result;
  };
  const first = await call();
  assert.equal(first.structuredContent.reads, 1);
  for (const scope of ["lists", "reports"]) {
    dispatchLocalCacheInvalidation(scope);
    assert.deepEqual(await call(), first);
  }
  dispatchLocalCacheInvalidation("example-board");
  assert.equal((await call()).structuredContent.reads, 2);
});

test("internal pre-refresh bypasses analytics while ordinary requests and forged headers still count", async (t) => {
  let now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  let answered = 0;
  let rendered = 0;
  installModules([{ name: "metrics", on: { requestAnswered() { answered++; } } }]);
  const app = await buildApp({ originCache: { listenDb: false, prefreshMinTtlSec: 2 } });
  t.after(async () => { await app.close(); installModules([]); });
  app.get("/counter", async (_req, reply) => reply.header("cache-control", "public, max-age=5").send(String(++rendered)));
  await app.inject("/counter");
  await app.inject("/counter");
  now += 4_000;
  await app.inject({ url: "/counter", headers: { "x-aihot-internal-prefresh": "forged" } });
  await pollFor(() => rendered === 2, "prefresh reached the handler");
  await new Promise((r) => setImmediate(r));
  assert.equal(answered, 3);
  assert.equal((await app.inject("/counter")).body, "2");
});

test("followup and group keys keep only their effective filters in canonical order", () => {
  const follow = "/api/site/stories/abc/followups";
  const group = "/api/site/zh/groups/abc/reports";
  assert.equal(originCacheKey(follow, "?utm=x&exclude=abc123"), follow + "?exclude=abc123");
  assert.notEqual(originCacheKey(follow, "?exclude=abc123"), originCacheKey(follow, "?exclude=def456"));
  assert.equal(originCacheKey(group, "?tag=ai&also=abc123&from=x"), group + "?also=abc123&tag=ai");
});
