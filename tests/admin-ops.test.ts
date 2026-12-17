// Operations that must act on what they were meant for: releasing an unknown receipt of any analysis
// step puts its article back into processing.
import { tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { searchContent } from "@aihot/backend/admin/content";
import { listSources } from "@aihot/backend/admin/sources";
import { releaseReceipt } from "@aihot/backend/operations/recover";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { stopBoss } from "@aihot/backend/jobs/queue";

const T = tag();
const SOURCE = `test-ops-${T}`;
after(async () => {
  await stopBoss();
  await closeDb();
});

let n = 0;
async function article() {
  n += 1;
  if (n === 1) await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES (${SOURCE}, 'Ops', 'rss', 'T1', 'editorial', '2100-01-01')`;
  const { articleId } = await upsertMaterial({ sourceId: SOURCE, url: `https://example.com/ops-${T}-${n}`, title: `Ops ${n} ${T}`, bodyText: "b", bodyHtml: "<p>b</p>", bodyStatus: "ok", via: "fetch", publishedAt: new Date(Date.now() - 60_000) });
  return articleId;
}

test("releasing an unknown receipt of an analysis step puts the article back", async () => {
  const id = await article();
  await sql`UPDATE articles SET processing_state = 'failed', processing_error = 'receipt outcome unknown' WHERE id = ${id}`;
  const [r] = await sql<{ id: number }[]>`
    INSERT INTO receipts (logical_key, service, purpose, subject, status) VALUES (${`test-${T}`}, 'glm', 'score_article', ${`article:${id}@1`}, 'unknown') RETURNING id`;
  const out = await releaseReceipt(r!.id, { billed: false, note: "checked" }, "test");
  assert.equal(out?.requeued, true);
  const [a] = await sql<{ processing_state: string }[]>`SELECT processing_state FROM articles WHERE id = ${id}`;
  assert.notEqual(a!.processing_state, "failed");
});

test("retired service budgets are hidden from listBudgets and rejected on updateBudget", async () => {
  const { listBudgets, updateBudget } = await import("@aihot/backend/admin/settings");
  const budgets = await listBudgets();
  assert.equal(budgets.some((b) => b.service === "dajiala"), false, "retired dajiala budget must not appear in live settings");
  await assert.rejects(
    updateBudget("dajiala", { perMinute: 1, perHour: 10, perDay: 100, reason: "test" }, "test"),
    /retired service budget/,
  );
});

test("source domain and publishing channel filters are independent of tier and article category", async () => {
  const id = await article();
  await sql`UPDATE sources SET tags = ARRAY['domain:data','source:project-releases'] WHERE id = ${SOURCE}`;
  await sql`INSERT INTO publications (article_id, title, source_id, channel, url, discovered_at, timeline_at, sort_at, tags, category)
    SELECT id, title, source_id, 'news', url, discovered_at, timeline_at, timeline_at, ARRAY['domain:security'], 'security-advisory'
    FROM articles WHERE id = ${id}`;
  assert.deepEqual((await listSources({ q: SOURCE, domain: "domain:data", sourceTag: "source:project-releases", tier: "T1" })).rows.map(row => row.id), [SOURCE]);
  assert.equal((await listSources({ q: SOURCE, domain: "pending" })).rows.length, 0);
  assert.equal((await listSources({ q: SOURCE, tier: "T2" })).rows.length, 0);
  assert.deepEqual((await searchContent("", { category: "security-advisory", domain: "domain:security" })).map(row => row.id), [id]);
  assert.equal((await searchContent(id, { domain: "domain:data" })).length, 0);
});
