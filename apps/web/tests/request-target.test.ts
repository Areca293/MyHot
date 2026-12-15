// Failure cases: an origin-form // path is read as a URL authority and throws a 500; an unknown
// double-slash path becomes a different host's root; HEAD or single-fetch data follows another rule.
import assert from "node:assert/strict";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { fakeApi, startWebServer, type WebServer } from "./web-server.ts";

let web: WebServer;
const upstreamPaths: string[] = [];
const api = fakeApi((url, _res, req) => {
  upstreamPaths.push(req.url ?? "");
  if (["/api/site/timeline", "/api/site/zh/timeline"].includes(url.pathname)) return { cards: [], nextCursor: null, dayCounts: {}, hot: [], filters: { category: null, channel: null, tag: null } };
});

before(async () => { web = await startWebServer(api); });
after(() => web.stop());

function raw(path: string, method: "GET" | "HEAD" = "GET") {
  return new Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port: web.port, path, method }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

test("origin-form slashes keep the router's homepage and unknown-route semantics", async () => {
  for (const method of ["GET", "HEAD"] as const) {
    const home = await raw("/", method);
    assert.equal(home.status, 200, web.logs());
    for (const path of ["//", "////", "//?category=ai-models"]) {
      const res = await raw(path, method);
      assert.equal(res.status, 200, `${method} ${path}: ${web.logs()}`);
      assert.equal(res.headers["content-type"], home.headers["content-type"]);
      assert.match(res.headers["cache-control"] ?? "", /^public, max-age=\d+, s-maxage=\d+, must-revalidate$/);
      if (method === "HEAD") assert.equal(res.body, "");
    }
    for (const path of ["/unknown-page", "//unknown-page", "//evil.invalid/unknown-page", "//unknown-page.data?token=private"]) {
      const res = await raw(path, method);
      assert.equal(res.status, 404, `${method} ${path}: ${web.logs()}`);
      assert.equal(res.headers["cache-control"], "private, no-store");
      if (method === "HEAD") assert.equal(res.body, "");
    }
  }
  assert.equal(web.logs().replace(/^SSR cache invalidation stream returned HTTP 404\n/gm, ""), "");
  assert.ok(upstreamPaths.every((path) => path.startsWith("/api/site/")));
});

test("the Chinese homepage serves Chinese and legacy English URLs preserve filters", async () => {
  const zh = await raw("/zh?category=ai-models");
  assert.equal(zh.status, 200);
  assert.match(zh.body, /<html lang="zh-CN"/);
  const old = await raw("/en/all?category=ai-models");
  assert.equal(old.status, 301);
  assert.equal(old.headers.location, "/all?category=ai-models");
  assert.equal(old.headers["cache-control"], "private, no-store");
  for (const [from, to] of [["/en", "/"], ["/en/feed.xml", "/feed.xml"], ["/en/llms.txt", "/llms.txt"], ["/og/en/site.png", "/og/site.png"]]) {
    const moved = await raw(from!);
    assert.equal(moved.status, 301);
    assert.equal(moved.headers.location, to);
    assert.equal(moved.headers["cache-control"], "public, max-age=86400");
  }
});
