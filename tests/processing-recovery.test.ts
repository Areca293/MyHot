import { pollFor } from "./poll.ts";
// Recovery must finish the same evaluation that failed, and commit the release, queue and audit together.
import { gate, pointModels, Reply, stub, tag } from "./setup.ts";
import { analysisStep, englishCopy, wantsEnglishCopy, SELECTING_SCORE } from "./analysis-steps.ts";
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { groupArticle } from "@aihot/backend/events/group";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { rerun } from "@aihot/backend/admin/content";
import { processArticle, queueProcessing, registerContentJobs, sweepUnprocessed } from "@aihot/backend/jobs/content";
import { enqueue, getBoss, QUEUES, stopBoss } from "@aihot/backend/jobs/queue";
import { autoReleaseUnknownReceipts, recoverStaleWork, releaseReceipt } from "@aihot/backend/operations/recover";
import { budgetMessage, ReceiptUnknownError } from "@aihot/backend/providers/receipts";

const T = tag();
const SOURCE = `recovery-${T}`;
let original = true;
let refuseScore = true;
const calls: string[] = [];
let heldFailure: { input: string; asked: ReturnType<typeof gate<void>>; release: ReturnType<typeof gate<void>> } | null = null;
const provider = await stub(async (_hit, request) => {
  if (heldFailure && request.body.includes(heldFailure.input)) {
    heldFailure.asked.open();
    await heldFailure.release.promise;
    return new Reply(400, { error: "old revision refused" });
  }
  const step = analysisStep(request.body);
  calls.push(step);
  if (step === "score" && refuseScore) {
    refuseScore = false;
    return new Reply(503, { error: "temporary outage" });
  }
  const content = step === "prefilter" ? { label: original ? "BLOCK" : "PASS", reason: "local fixture" }
    : step === "score" ? { attentionScore: SELECTING_SCORE }
    : step === "structure" ? { category: "ai-models", tags: [], subjects: [], fact: null }
    : { itemType: "model_release", authorRole: "principal", tags: ["模型发布"], editorialJudgment: "模型能力提升", titleZh: `新判断 ${T}`, summaryZh: "模型发布并提供评测和价格。" };
  return { choices: [{ message: { content: JSON.stringify(wantsEnglishCopy(request.body) ? englishCopy('A laboratory announced a new model') : content) } }] };
});
pointModels(provider.url);

before(async () => {
  await sql`INSERT INTO sources (id,name,kind,tier,participation_mode,next_fetch_at)
    VALUES (${SOURCE},'Recovery','rss','T1','editorial','2100-01-01')`;
});
after(async () => { await stopBoss(); await provider.close(); await closeDb(); });
afterEach(async () => {
  await sql`DELETE FROM pgboss.job WHERE data->>'articleId' IN (SELECT id FROM articles WHERE source_id=${SOURCE})`;
});

async function article(name: string) {
  return (await upsertMaterial({ sourceId: SOURCE, url: `https://example.org/${T}/${name}`, title: `AI model ${T} ${name}`,
    bodyText: `AI lab release ${T} ${name}. ` + "The new model includes benchmark and price details. ".repeat(12),
    bodyStatus: "ok", via: "fetch", backfill: "test fixture", publishedAt: new Date(Date.now() - 60_000) })).articleId;
}

/** Wakes this process's analysis workers to fetch now, instead of waiting out their polling interval. */
async function wakeAnalysis() {
  const boss = await getBoss();
  for (const worker of boss.getWipData()) if (worker.name === QUEUES.analyze) boss.notifyWorker(worker.id);
}

/** The analysis jobs just queued, queued a minute ago: the fetch's `start_after <= now` holds even when the VM's clock steps back (on the CI VMs by as much as 0.4 s). */
const queuedMinuteAgo = () => sql`UPDATE pgboss.job SET start_after = start_after - interval '1 minute' WHERE name IN (${QUEUES.analyze}, ${QUEUES.prefilter}) AND state = 'created'`;

async function waitFor(check: () => Promise<boolean>) {
  await pollFor(check, "queue to settle", 15_000);
}

test("recent articles move ahead of live work left behind by a multi-day outage", async () => {
  const backlog = await article("old-live");
  const recent = await article("new-live");
  await sql`UPDATE articles SET backfill=false, discovered_at=CASE WHEN id=${backlog} THEN now()-interval '3 days' ELSE now() END
    WHERE id IN (${backlog},${recent})`;
  await queueProcessing(backlog);
  await queueProcessing(recent);
  await queuedMinuteAgo();
  const boss = await getBoss();
  const [next] = await boss.fetch<{ articleId: string }>(QUEUES.prefilter);
  assert.equal(next?.data.articleId, recent);
  await boss.complete(QUEUES.prefilter, next!.id);
});

test("automatic release resumes only the receipt and revision that blocked analysis", async () => {
  const held = await article("held");
  const rejected = await article("rejected");
  const revised = await article("revised");
  const unknown = async (id: string, key: string) => {
    const [row] = await sql<{ id: number }[]>`INSERT INTO receipts (logical_key, service, purpose, subject, status, updated_at)
      VALUES (${`release-${T}-${key}`}, 'deepseek', 'score_article', ${`article:${id}@1`}, 'unknown', now() - interval '1 hour') RETURNING id`;
    return row!.id;
  };
  await unknown(held, "older");
  await unknown(rejected, "other");
  const stale = await unknown(revised, "prior");
  const current = await unknown(held, "current");
  await sql`UPDATE receipts SET updated_at = now() WHERE id = ${current}`;
  await sql`UPDATE articles SET processing_state = 'failed', processing_attempts = 3,
    revision = CASE WHEN id = ${revised} THEN 2 ELSE 1 END,
    processing_error = CASE WHEN id = ${held} THEN ${`receipt ${current} outcome unknown`}
      WHEN id = ${revised} THEN ${`receipt ${stale} outcome unknown`} ELSE 'unusable output' END
    WHERE id IN (${held}, ${rejected}, ${revised})`;
  assert.deepEqual(await autoReleaseUnknownReceipts(), { released: 3, requeued: 0 });
  const unchanged = await sql`SELECT id FROM articles WHERE id IN (${held}, ${rejected}, ${revised})
    AND processing_state = 'failed' AND processing_attempts = 3`;
  assert.equal(unchanged.length, 3);
  await sql`UPDATE receipts SET updated_at = now() - interval '1 hour' WHERE id = ${current}`;
  assert.deepEqual(await autoReleaseUnknownReceipts(), { released: 1, requeued: 1 });
  assert.equal((await sql`SELECT processing_state FROM articles WHERE id = ${held}`)[0]!.processing_state, "new");
});

test("a failed audit rolls back the receipt release and the processing job", async () => {
  const id = await article("atomic");
  await sql`UPDATE articles SET processing_state='failed',processing_error='unknown receipt' WHERE id=${id}`;
  const [receipt] = await sql<{ id: number }[]>`INSERT INTO receipts (logical_key,service,purpose,subject,status)
    VALUES (${`atomic-${T}`},'deepseek','score_article',${`article:${id}@1`},'unknown') RETURNING id`;
  await sql.unsafe(`CREATE FUNCTION fail_release_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.actor = 'test-release-atomic' THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$`);
  await sql.unsafe("CREATE TRIGGER fail_release_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION fail_release_audit()");
  try {
    await assert.rejects(releaseReceipt(receipt!.id, { billed: false, note: "verified" }, "test-release-atomic"), /injected audit failure/);
  } finally {
    await sql.unsafe("DROP TRIGGER fail_release_audit ON audit_log");
    await sql.unsafe("DROP FUNCTION fail_release_audit()");
  }
  assert.equal((await sql`SELECT status FROM receipts WHERE id=${receipt!.id}`)[0]!.status, "unknown");
  assert.equal((await sql`SELECT processing_state FROM articles WHERE id=${id}`)[0]!.processing_state, "failed");
  assert.equal((await sql`SELECT 1 FROM pgboss.job WHERE data->>'articleId'=${id}`).length, 0);
  const released = await releaseReceipt(receipt!.id, { billed: false, note: "verified" }, "test");
  assert.equal(released?.requeued, true);
  assert.equal((await sql`SELECT 1 FROM audit_log WHERE subject=${`receipt:${receipt!.id}`} AND action='receipt.release'`).length, 1);
  const boss = await getBoss();
  await queuedMinuteAgo();
  const jobs = await boss.fetch(QUEUES.prefilter);
  for (const job of jobs) await boss.complete(QUEUES.prefilter, job.id);
});

test("an authorized recovery preserves unknown billing instead of claiming no charge", async () => {
  const id = await article("billing-unknown");
  await sql`UPDATE articles SET processing_state='failed',processing_error='unknown receipt' WHERE id=${id}`;
  const [receipt] = await sql<{ id: number }[]>`INSERT INTO receipts(logical_key,service,purpose,subject,status)
    VALUES(${`billing-unknown-${T}`},'deepseek','summarize_article',${`article:${id}@1`},'unknown') RETURNING id`;
  await sql`INSERT INTO receipt_attempts(receipt_id,service,attempt,status,error) VALUES(${receipt!.id},'deepseek',1,'unknown','request timed out')`;
  const result = await releaseReceipt(receipt!.id, { billed: null, note: "owner authorized recovery; billing remains unknown" }, "test");
  assert.equal(result?.requeued, true);
  const [record] = await sql`SELECT error FROM receipts WHERE id=${receipt!.id}`;
  assert.match(record!.error, /计费未知/);
  assert.doesNotMatch(record!.error, /供应商未计费/);
  const [logged] = await sql`SELECT after FROM audit_log WHERE action='receipt.release' AND subject=${`receipt:${receipt!.id}`}`;
  assert.equal(logged!.after.billed, null);
});

test("a manual re-evaluation survives extraction, a lost job, and receipt release with the same paid identity", async () => {
  const id = await article("identity");
  const attemptTag = `admin:${T}`;
  const boss = await getBoss();
  await queueProcessing(id, { attemptTag });
  await queuedMinuteAgo();
  const [job] = await boss.fetch(QUEUES.analyze);
  assert.ok(job);
  await boss.complete(QUEUES.prefilter, job.id);
  // The extraction job carries only articleId; its handoff must retain the evaluation identity.
  await queueProcessing(id, { step: "analyze" });
  await queuedMinuteAgo();
  const [afterBody] = await boss.fetch(QUEUES.analyze);
  assert.deepEqual(afterBody!.data, { articleId: id, attemptTag });
  await boss.complete(QUEUES.analyze, afterBody!.id);
  await sql`UPDATE articles SET processing_state='failed' WHERE id=${id}`;
  const [r] = await sql<{ id: number }[]>`INSERT INTO receipts (logical_key,service,purpose,subject,status)
    VALUES (${`identity-${T}`},'deepseek','score_article',${`article:${id}@1`},'unknown') RETURNING id`;
  await releaseReceipt(r!.id, { billed: false, note: "verified" }, "test");
  await queuedMinuteAgo();
  const [afterRelease] = await boss.fetch(QUEUES.analyze);
  assert.deepEqual(afterRelease!.data, { articleId: id, attemptTag });
  await boss.complete(QUEUES.analyze, afterRelease!.id);
});

test("an already released receipt wakes its failed grouping job once, with the original parameters", async () => {
  const id = await article("grouping");
  const [receipt] = await sql<{ id: number }[]>`INSERT INTO receipts (logical_key,service,purpose,subject,status)
    VALUES (${`embedding-${T}`},'dashscope','embedding',${`article:${id}`},'unknown') RETURNING id`;
  const data = { articleId: id, signalOnly: true };
  // Queued and run a minute ago, its receipt released by the admin half a minute ago; the woken job runs now. Stamps
  // made milliseconds apart would trade places when the VM's clock steps back (on the CI VMs by as much as 0.4 s).
  const jobId = await enqueue(QUEUES.group, data, { retryLimit: 0, singletonKey: id, startAfter: new Date(Date.now() - 60_000) });
  const boss = await getBoss();
  const [initial] = await boss.fetch(QUEUES.group);
  assert.equal(initial!.id, jobId);
  await boss.fail(QUEUES.group, jobId!, new ReceiptUnknownError(receipt!.id, "receipt outcome unknown"));
  await sql`UPDATE pgboss.job SET started_on = now() - interval '1 minute' WHERE id = ${jobId!}`;
  await releaseReceipt(receipt!.id, { billed: false, note: "verified" }, "test");
  await sql`UPDATE audit_log SET created_at = now() - interval '30 seconds' WHERE action = 'receipt.release' AND subject = ${`receipt:${receipt!.id}`}`;
  // This also covers a process stopping just after the release, before waking the queue.
  await recoverStaleWork();
  const [resumed] = await boss.fetch(QUEUES.group);
  assert.equal(resumed?.id, jobId);
  assert.deepEqual(resumed!.data, data);
  await boss.fail(QUEUES.group, jobId!, new ReceiptUnknownError(receipt!.id, "failed again after release"));
  await recoverStaleWork();
  assert.equal((await boss.getJobById(QUEUES.group, jobId!))!.state, "failed", "the old release cannot create an endless retry loop");
});

test("the periodic sweep requeues old managed-budget deferrals without waiting for the original reset", async t => {
  const saved = process.env.AI_ROUTING_ENABLED;
  process.env.AI_ROUTING_ENABLED = "true";
  t.after(() => {
    if (saved === undefined) delete process.env.AI_ROUTING_ENABLED;
    else process.env.AI_ROUTING_ENABLED = saved;
  });
  const deferred = await article("old-model-budget");
  const delayed = await article("unrelated-delay");
  await sql`UPDATE articles SET created_at=now()-interval '10 minutes',
    processing_retry_at=now()+interval '8 hours', processing_error=CASE WHEN id=${deferred}
      THEN ${budgetMessage("gemini", "model daily soft quota")} ELSE 'article-specific delay' END
    WHERE id IN (${deferred}, ${delayed})`;
  const hits = provider.hits();
  await sweepUnprocessed();
  await sweepUnprocessed();
  const jobs = await sql`SELECT data->>'articleId' AS id FROM pgboss.job
    WHERE data->>'articleId' IN (${deferred}, ${delayed}) AND state='created'`;
  assert.deepEqual(jobs.map(job => job.id), [deferred]);
  assert.equal(provider.hits(), hits, "the periodic sweep only queues work");
  await sql`UPDATE articles SET processing_state='blocked', processing_retry_at=NULL WHERE id IN (${deferred}, ${delayed})`;
});

test("a temporary provider failure resumes the manual evaluation instead of reinstalling the old verdict", async () => {
  const id = await article("retry");
  assert.equal((await processArticle(id)).state, "block");
  original = false;
  await registerContentJobs(await getBoss());
  const result = await rerun(id, "analyze", `retry-${T}`, "test");
  await wakeAnalysis();
  await waitFor(async () => (await sql`SELECT state FROM pgboss.job WHERE id=${result!.jobId}`)[0]?.state === "completed");
  assert.equal((await sql`SELECT processing_attempts FROM articles WHERE id=${id}`)[0]!.processing_attempts, 1);
  await sql`UPDATE articles SET processing_retry_at=now()-interval '1 minute',created_at=now()-interval '10 minutes' WHERE id=${id}`;
  await sweepUnprocessed();
  await wakeAnalysis();
  await waitFor(async () => (await sql`SELECT 1 FROM pgboss.job WHERE name=${QUEUES.analyze} AND data->>'articleId'=${id} AND state<'completed'`).length === 0);
  assert.equal((await sql`SELECT processing_state FROM articles WHERE id=${id}`)[0]!.processing_state, "analyzed");
  assert.equal((await sql`SELECT selection_candidate FROM publications WHERE article_id=${id}`)[0]!.selection_candidate, true);
  assert.equal(calls.filter((s) => s === "prefilter").length, 2, "one original and one manual prefilter; recovery buys neither again");
  assert.equal(calls.filter((s) => s === "structure").length, 1, "the paid structure response survives the score failure");
});

// Failure modes: an old paid call can fail after a new material revision has already finished;
// its refusal must neither replace that verdict nor restore retries or clear the new queue state.
test("a late refusal for an old revision preserves the new revision's completed processing", async () => {
  const id = await article("revision-race");
  const asked = gate();
  const release = gate();
  heldFailure = { input: `revision-race`, asked, release };
  const jobId = await queueProcessing(id);
  await wakeAnalysis();
  await asked.promise;
  try {
    await upsertMaterial({ sourceId: SOURCE, url: `https://example.org/${T}/revision-race`, title: `Corrected ${T}`,
      bodyText: "A different corrected article body. ".repeat(30), bodyStatus: "ok", via: "fetch", publishedAt: new Date(Date.now() - 60_000) });
    heldFailure = null;
    original = true;
    assert.equal((await processArticle(id)).state, "block");
  } finally {
    heldFailure = null;
    release.open();
  }
  await waitFor(async () => (await sql`SELECT state FROM pgboss.job WHERE id=${jobId}`)[0]?.state === "completed");
  const [current] = await sql`SELECT processing_state, processing_attempts, processing_error, processing_retry_at FROM articles WHERE id=${id}`;
  assert.equal(current!.processing_state, "blocked");
  assert.equal(current!.processing_attempts, 0);
  assert.equal(current!.processing_error, null);
  assert.equal(current!.processing_retry_at, null);
});


// Failure mode: archive analysis finishes but skips the new required grouping confirmation forever.
test("historical analysis queues a free identity confirmation behind live news", async () => {
  const id = await article("historical-confirmation");
  await sql`UPDATE articles SET published_at=now()-interval '30 days',backfill=true WHERE id=${id}`;
  original = false;
  refuseScore = false;
  await processArticle(id);
  const [job] = await sql`SELECT data,priority FROM pgboss.job WHERE name=${QUEUES.group} AND data->>'articleId'=${id} AND state='created'`;
  assert.ok(job, "history must receive a completed identity decision too");
  assert.equal(job!.priority, -2);
  const hits = provider.hits();
  assert.equal((await groupArticle(id)).verdict, "historical");
  assert.equal(provider.hits(), hits, "historical grouping calls no model");
  const [a] = await sql`SELECT grouping_status FROM articles WHERE id=${id}`;
  assert.equal(a!.grouping_status, "complete");
});
