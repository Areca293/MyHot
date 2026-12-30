// Operational alerts and reports go to the configured webhook hub's /tell endpoint.
import { Reply, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDb } from "@aihot/backend/db";
import { sendAlert } from "@aihot/backend/notify/agent";

const T = tag();
const envNames = ["WEBHOOK_HUB_URL", "WEBHOOK_HUB_KEY"];
const savedEnv = new Map(envNames.map((name) => [name, process.env[name]]));
const told: { auth: string | null; key: string; text: string }[] = [];
let hub: "up" | "refusing" | "down" = "up";
const unlabelled = (text: string) => text.replace(/^【[^】]+】/, "");
const hubStub = await stub(async () => (hub === "refusing" ? new Reply(503, { error: "restarting" }) : { duplicate: false }));
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.origin, "https://hub.test");
  assert.equal(url.pathname, "/tell");
  told.push({ auth: new Headers(init?.headers).get("authorization"), ...JSON.parse(String(init?.body)) });
  if (hub === "down") throw new TypeError("fetch failed");
  return realFetch(`${hubStub.url}${url.pathname}`, init);
}) as typeof fetch;

beforeEach(() => {
  told.length = 0;
  hub = "up";
  process.env.WEBHOOK_HUB_URL = "https://hub.test/events";
  process.env.WEBHOOK_HUB_KEY = `source-key-${T}`;
});
after(async () => {
  globalThis.fetch = realFetch;
  await hubStub.close();
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await closeDb();
});

test("with the hub set up, an alert goes to the hub's /tell with the source key", async () => {
  assert.equal(await sendAlert("🔴 网站停止收录", ["影响：读者看不到新内容"]), "sent");
  assert.equal(told.length, 1);
  assert.equal(told[0]!.auth, `Bearer source-key-${T}`);
  assert.match(told[0]!.key, /^[a-z0-9][a-z0-9._-]{0,63}$/);
  assert.equal(unlabelled(told[0]!.text), "🔴 网站停止收录\n影响：读者看不到新内容");
});

test("a long report reaches the hub in pieces, in order, each under its own key", async () => {
  const lines = Array.from({ length: 1200 }, (_, i) => `第 ${i} 行：某个信源这一周的抓取情况和处理结果`);
  assert.equal(await sendAlert("📊 这周的变化", lines), "sent");
  assert.ok(told.length > 1);
  assert.equal(unlabelled(told.map((piece) => piece.text).join("")), ["📊 这周的变化", ...lines].join("\n"));
  assert.equal(new Set(told.map((piece) => piece.key)).size, told.length);
  assert.ok(told.every((piece) => [...piece.text].length <= 20_000), "each piece is within what the hub takes");
});

test("when the hub refuses or cannot be reached, sendAlert returns pending without throwing", async () => {
  for (const state of ["refusing", "down"] as const) {
    told.length = 0;
    hub = state;
    assert.equal(await sendAlert("🟠 有服务快到期了", ["域名 11-06 到期"]), "pending");
    assert.equal(told.length, 1, state);
  }
});

test("without hub credentials nothing goes out", async () => {
  delete process.env.WEBHOOK_HUB_URL;
  assert.equal(await sendAlert("🔴 测试", ["不该发出"]), "disabled");
  assert.deepEqual(told, []);
});
