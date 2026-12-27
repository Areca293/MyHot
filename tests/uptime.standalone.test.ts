import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { checkEndpoints } from "../scripts/check-public-endpoints.ts";

test("public GET probes validate content, readiness, release and deadline", async t => {
  let scenario = "healthy";
  const server = createServer((req, res) => {
    assert.equal(req.method, "GET");
    assert.doesNotMatch(req.url!, /internal/);
    if (scenario === "timeout" && req.url === "/zh") return;
    if (req.url === "/api/readyz" && scenario === "degraded") res.statusCode = 503;
    res.end(req.url?.startsWith("/api/") ? JSON.stringify({
      ok: true, db: "ok", items: [], release: scenario === "missing" ? undefined : "fixture",
    }) : "MyHOT");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = `http://127.0.0.1:${addr.port}`;
  const good = await checkEndpoints(base);
  assert.equal(good.filter(r => r.ok).length, 6);
  assert.equal(good.find(r => r.path === "/api/health")?.release, "fixture");
  scenario = "degraded";
  assert.equal((await checkEndpoints(base)).find(r => !r.ok)?.status, 503);
  scenario = "missing";
  assert.equal((await checkEndpoints(base)).find(r => !r.ok)?.path, "/api/health");
  scenario = "timeout";
  assert.ok((await checkEndpoints(base, 100)).some(r => r.path === "/zh" && r.error === "timeout"));
});
