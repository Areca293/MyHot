import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { enqueue, stopBoss } from "@aihot/backend/jobs/queue";
import { workerFindings } from "../server.ts";

after(async () => { await stopBoss(); await closeDb(); });

test("alerts on consecutive failures and overdue work, clears on recovery", async () => {
  const id = await enqueue("sources.fetch", { sourceId: "fixture" });
  await sql`INSERT INTO job_runs (job,status,started_at,finished_at) VALUES
    ('content.sweep','failed',now()-interval '10 minutes',now()-interval '9 minutes'),
    ('content.sweep','failed',now()-interval '5 minutes',now()-interval '4 minutes'),
    ('reports.compose','failed',now()-interval '1 minute',now())`;
  const keys = async () => (await workerFindings(Date.now() + 1000)).map(f => f.key);
  assert.deepEqual(await keys(), ["schedule.failed.content.sweep"]);
  await sql`INSERT INTO job_runs (job,status,finished_at) VALUES ('content.sweep','ok',now())`;
  await sql`UPDATE pgboss.job SET start_after=now()-interval '3 hours' WHERE id=${id}`;
  assert.deepEqual(await keys(), ["queue.stalled.sources.fetch"]);
  await sql`UPDATE pgboss.job SET start_after=now()+interval '1 hour' WHERE id=${id}`;
  assert.deepEqual(await keys(), []);
});
