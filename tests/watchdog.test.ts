// The worker watchdog in the api process: one alert when the heartbeat goes stale, none while it stays
// stale, one recovery when it comes back; a failed send is tried again at the next check.
import { stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { installModules, type ServerErrorEvent } from "@aihot/backend/modules";
import { readHeartbeat, startHeartbeat, type Heartbeat } from "@aihot/backend/operations/heartbeat";
import { checkWorkerHeartbeat } from "@aihot/backend/operations/watch";
import { sendAlert } from "@aihot/backend/notify/agent";
import { pollFor } from "./poll.ts";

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

test("a process restarted by systemd after a crash reports it once; an orderly stop and a new release do not", async (t) => {
  const role = `api:${T}`;
  const key = `heartbeat.${role}`;
  const errors: ServerErrorEvent[] = [];
  installModules([{ name: "capture-crash", on: { serverError(event) { errors.push(event); } } }]);
  t.after(async () => { installModules([]); await sql`DELETE FROM settings WHERE key = ${key}`; });
  const start = async (previous: Partial<Heartbeat> | null) => {
    await sql`DELETE FROM settings WHERE key = ${key}`;
    if (previous) await sql`INSERT INTO settings (key, value) VALUES (${key}, ${sql.json({ pid: 1, release: "dev", ...previous })})`;
    const stop = startHeartbeat(role);
    await stop();
    assert.ok((await readHeartbeat(role))!.value.stoppedAt);
  };
  await start(null);
  await start({ stoppedAt: new Date().toISOString() });
  await start({ release: "20261222000000-0123456789" });
  assert.equal(errors.length, 0);
  await start({});
  assert.deepEqual(errors.map(({ source, phase, job }) => ({ source, phase, job })), [{ source: "api", phase: "job", job: "process" }]);

  // A first beat the database refused leaves the crash to be found by the next one.
  await sql`UPDATE settings SET value = ${sql.json({ pid: 1, release: "dev" })} WHERE key = ${key}`;
  t.mock.timers.enable({ apis: ["setInterval"] });
  const lock = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  const blocker = sql.begin(async (tx) => {
    await tx`SELECT 1 FROM settings WHERE key = ${key} FOR UPDATE`;
    held.resolve();
    await lock.promise;
  });
  await held.promise;
  const stop = startHeartbeat(role);
  await pollFor(async () => {
    const [waiting] = await sql<{ pid: number }[]>`SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%INSERT INTO settings%'`;
    if (waiting) await sql`SELECT pg_cancel_backend(${waiting.pid})`;
    return !!waiting;
  }, "the first beat is waiting");
  lock.resolve();
  await blocker;
  assert.equal(errors.length, 1);
  t.mock.timers.tick(60_000);
  await pollFor(() => errors.length === 2, "the second beat found the crash");
  await stop();
  assert.ok((await readHeartbeat(role))!.value.stoppedAt);
});
