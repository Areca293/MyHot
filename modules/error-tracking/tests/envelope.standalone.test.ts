import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { tracker } from "../server.ts";

test("Sentry is opt-in, groups by signature, and sends only bounded diagnostics", async t => {
  const bodies: string[] = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.url, "/proxy/api/42/envelope/");
    assert.match(String(req.headers["x-sentry-auth"]), /sentry_key=fixture/);
    let text = "";
    for await (const part of req) text += part;
    bodies.push(text);
    if (bodies.length === 3) return;
    res.writeHead(bodies.length === 2 ? 500 : 200).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const a = server.address();
  assert.ok(a && typeof a !== "string");
  const env = { SENTRY_DSN: `http://fixture@127.0.0.1:${a.port}/proxy/42`, AIHOT_RELEASE: "rev", AIHOT_ENVIRONMENT: "stage" };
  const error = Object.assign(new Error("Authorization: Bearer hidden Cookie: hidden"), { detail: "SQL hidden", body: "hidden" });
  const event = { source: "api", phase: "request", msg: "hidden", route: "/api/items?key=hidden", path: "/hidden", error } as const;
  assert.equal(await tracker({}).capture(event), false);
  assert.equal(await tracker({ ...env, SENTRY_SAMPLE_RATE: "0" }).capture(event), false);
  const client = tracker(env, 500);
  for (let i = 0; i < 50; i++) client.module.on!.serverError!(event);
  await client.module.stop!();
  assert.equal(bodies.length, 1);
  assert.doesNotMatch(bodies[0], /hidden|Authorization|Cookie|fixture/);
  const [header, item, data] = bodies[0].trim().split("\n").map(line => JSON.parse(line));
  assert.equal(header.event_id, data.event_id);
  assert.equal(item.type, "event");
  assert.equal(data.release, "rev");
  assert.equal(data.environment, "stage");
  assert.equal(data.tags.route, "/api/items");
  assert.match(data.tags.error_signature, /^[a-f0-9]{16}$/);
  assert.deepEqual(data.fingerprint, [data.tags.error_signature]);
  for (const source of ["worker", "media"] as const) {
    assert.equal(client.module.on!.serverError!({ ...event, source }), undefined);
    await client.module.stop!();
  }
  assert.equal(bodies.length, 3);
});
