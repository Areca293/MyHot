// The worker watchdog in the api process: one alert when the heartbeat goes stale, none while it stays
// stale, one recovery when it comes back; a failed send is tried again at the next check.
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { checkWorkerHeartbeat } from "@aihot/backend/operations/watch";
import { sendAlert } from "@aihot/backend/notify/agent";

const T = tag();
const keys = ["heartbeat.worker", "watchdog.worker"];
const envNames = ["WEBHOOK_HUB_URL", "WEBHOOK_HUB_KEY"];
const savedEnv = new Map(envNames.map((name) => [name, process.env[name]]));
const told: string[] = [];
const events: string[] = [];
let duringSend: (() => Promise<void>) | undefined;
let failing = false;
const hub = await stub(async (_hit, req) => {
  await duringSend?.();
  const body = JSON.parse(req.body);
  if (req.url === "/tell") {
    told.push(body.text as string);
    return failing ? new Response("fail", { status: 503 }) : { duplicate: false };
  }
  events.push(body.subject as string);
  return { duplicate: false };
});

async function heartbeat(stale: boolean) {
  const at = new Date(Date.now() - (stale ? 61 * 60_000 : 0));
  await sql`INSERT INTO settings(key,value,updated_by,updated_at) VALUES('heartbeat.worker','{}','test',${at})
    ON CONFLICT(key) DO UPDATE SET updated_at=EXCLUDED.updated_at`;
}

beforeEach(async () => {
  await sql`DELETE FROM settings WHERE key=ANY(${keys}) OR key LIKE 'webhook.event.%'`;
  told.length = 0;
  events.length = 0;
  duringSend = undefined;
  failing = false;
  process.env.WEBHOOK_HUB_URL = `${hub.url}/events`;
  process.env.WEBHOOK_HUB_KEY = `key-${T}`;
});
after(async () => {
  await hub.close();
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  await closeDb();
});

test("one alert when the worker stops, none while it stays stopped, one recovery when it is back", async () => {
  await heartbeat(false);
  await checkWorkerHeartbeat();
  assert.equal(told.length, 0, "a first check that finds the worker running only records it");
  await heartbeat(true);
  await checkWorkerHeartbeat();
  await checkWorkerHeartbeat();
  assert.equal(told.length, 1);
  assert.match(told[0]!, /后台处理服务停了/);
  await heartbeat(false);
  await checkWorkerHeartbeat();
  await checkWorkerHeartbeat();
  assert.equal(told.length, 2);
  assert.match(told[1]!, /已恢复/);
});

test("long alerts split into ordered pieces under the hub payload budget", async () => {
  const lines = Array.from({ length: 900 }, (_, i) => `第 ${i} 个信源：连续抓取失败，读者看不到它的新内容`);
  assert.equal(await sendAlert("系统日报", lines), "sent");
  assert.ok(told.length >= 2);
  assert.match(told.join(""), /^(【[^】]+】)?系统日报\n/);
  assert.ok(told.join("").endsWith(`系统日报\n${lines.join("\n")}`));
});

test("overlapping checks release the advisory lock before notifying and send just one alert", async () => {
  await heartbeat(true);
  let sends = 0;
  duringSend = async () => {
    if (sends++ > 0) return;
    const [row] = await sql`SELECT pg_try_advisory_xact_lock(hashtext('watchdog.worker')) AS acquired`;
    assert.equal(row!.acquired, true);
    await checkWorkerHeartbeat();
  };
  await checkWorkerHeartbeat();
  assert.equal(told.length, 1);
});
