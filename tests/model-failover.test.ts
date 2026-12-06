// Failure modes: outages keep charging the primary; concurrent recovery probes flood it; a restart
// forgets the outage; a saved backup answer is bought again; timeouts lose their billing history;
// budget, input and output errors accidentally trigger a second provider.
import { pointModels, Reply, stub, tag } from "./setup.ts";
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { spawn } from "node:child_process";
import { z } from "zod";
import { sql, closeDb } from "@aihot/backend/db";
import { chatJson } from "@aihot/backend/providers/llm";
import { BudgetExceededError, failureKind, ModelOutputError, ReceiptUnknownError } from "@aihot/backend/providers/receipts";
import { autoReleaseUnknownReceipts } from "@aihot/backend/operations/recover";
import { collectFindings } from "@aihot/backend/operations/alerts";
import { navCounts } from "@aihot/backend/admin/navigation";
import { runsOverview } from "@aihot/backend/admin/runs";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";
import { prefilterArticle } from "@aihot/backend/editorial/prefilter";

const answer = (value: string) => ({ choices: [{ message: { content: JSON.stringify({ value }) } }] });
let primaryAnswer: () => unknown = () => answer("primary");
let backupAnswer: () => unknown = () => answer("backup");
const primary = await stub(() => primaryAnswer());
const backup = await stub(() => backupAnswer());
pointModels(primary.url, ["deepseek-flash", "glm-5.3-flash"]);
pointModels(backup.url, ["qwen3.8-flash"]);
const T = tag();
const request = (name: string) => ({
  model: "deepseek-flash", fallbackModel: "qwen3.8-flash", purpose: "summarize_article",
  subject: `failover:${T}:${name}`, promptVersion: "failover-test", system: "Return the requested value.",
  user: `${T}:${name}`, schema: z.object({ value: z.string() }),
});
beforeEach(async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'model.circuit.%'`;
  primaryAnswer = () => answer("primary"); backupAnswer = () => answer("backup");
});
after(async () => { await Promise.all([primary.close(), backup.close()]); await stopBoss(); await closeDb(); });

test("a 503 uses the backup and a retry reuses its saved answer after the primary recovers", async () => {
  primaryAnswer = () => new Reply(503, { error: "overloaded" });
  const first = await chatJson(request("saved"));
  assert.equal(first.model, "qwen3.8-flash");
  assert.equal(first.data.value, "backup");
  primaryAnswer = () => answer("primary");
  const calls = [primary.hits(), backup.hits()];
  const again = await chatJson(request("saved"));
  assert.equal(again.receiptId, first.receiptId);
  assert.equal(again.reused, true);
  assert.deepEqual([primary.hits(), backup.hits()], calls);
});

test("Groq single-article prefilter sends a JSON prompt and enforces the original wire schema locally", async t => {
  const requests: Array<{ response_format?: { type: string }; messages: Array<{ role: string; content: string }> }> = [];
  const groq = await stub((hit, req) => {
    requests.push(JSON.parse(req.body));
    if (hit === 1) return { choices: [{ message: { content: '{"label":"PASS","reason":42}' } }] };
    if (hit === 2) return { choices: [{ message: { content: '{"label":"PASS","reason":"明确的模型发布"}' } }] };
    return new Reply(400, { request_id: "req_fixture123", error: { code: "json_validate_failed", failed_generation: "untrusted-output" } });
  });
  t.after(groq.close);
  const env = {
    AI_ROUTING_ENABLED: "true", AI_FREE_TIER_ONLY: "false", AI_FALLBACK_ENABLED: "false", PREFILTER_MODEL: "groq-routine",
    GROQ_BASE_URL: groq.url, GROQ_API_KEY: "local-test-key",
  };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  const { invalidateModelCache } = await import("@aihot/backend/editorial/models");
  invalidateModelCache();
  t.after(invalidateModelCache);
  const input = {
    id: `filter-${T}`, revision: 1, title: "A model release", url: "https://example.test/model-release",
    author: null, publishedAt: null, bodyText: "The developer released a new AI model.", excerpt: null, xPost: null, media: [],
    source: { name: "Fixture", kind: "rss", tier: "official", firstParty: true },
  };
  await assert.rejects(prefilterArticle(input), ModelOutputError);
  const result = await prefilterArticle(input);
  assert.equal(result.label, "PASS");
  assert.equal(result.reason, "明确的模型发布");
  assert.equal(result.model, "groq-routine");
  assert.ok(requests.slice(0, 2).every(call => !call.response_format && call.messages[0]?.content.includes("matching this JSON Schema")));

  await assert.rejects(chatJson({ ...request("other-groq-step"), model: "groq-routine", fallbackModel: undefined,
    wireSchema: z.strictObject({ value: z.string() }) }), /json_validate_failed/);
  assert.equal(requests[2]?.response_format?.type, "json_schema");
  const [failed] = await sql`SELECT error, response FROM receipts WHERE request_id = 'req_fixture123'`;
  assert.match(failed?.error, /json_validate_failed/);
  assert.doesNotMatch(JSON.stringify(failed?.response), /untrusted-output/);
  await sql`DELETE FROM receipts WHERE service = 'groq' AND subject IN (${`article:${input.id}@1`}, ${request("other-groq-step").subject})`;
});

test("ten consecutive failures within five minutes stop primary calls across steps and a fresh process, then one probe restores it", async () => {
  primaryAnswer = () => new Reply(503, { error: "overloaded" });
  const before = primary.hits();
  for (let i = 0; i < 9; i++) await chatJson(request(`trip-${i}`));
  assert.equal(primary.hits(), before + 9);
  assert.equal((await sql`SELECT value FROM settings WHERE key='model.circuit.deepseek'`)[0]!.value.openUntil, 0);
  await chatJson(request("trip-9"));
  const calls = primary.hits();
  const grouped = await chatJson({ ...request("group-during-outage"), purpose: "group_signal" });
  assert.equal(grouped.model, "qwen3.8-flash");
  assert.equal(primary.hits(), calls);
  assert.equal((await sql`SELECT 1 FROM receipts WHERE subject = ${request("group-during-outage").subject} AND service = 'deepseek'`).length, 0,
    "an open circuit does not reserve budget or record an unsent attempt");
  const source = `import {z} from 'zod'; import {chatJson} from '@aihot/backend/providers/llm'; import {closeDb} from '@aihot/backend/db'; const r=await chatJson({...${JSON.stringify({ ...request("restart"), schema: undefined })},schema:z.object({value:z.string()})}); console.log(r.model); await closeDb();`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", source], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  let output = ""; let errors = "";
  child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { errors += chunk; });
  assert.equal(await new Promise(resolve => child.on("exit", resolve)), 0, errors);
  assert.match(output, /qwen3\.8-flash/);
  assert.equal(primary.hits(), calls);
  await sql`UPDATE settings SET value = jsonb_set(value, '{openUntil}', ${sql.json(Date.now() - 1)}) WHERE key = 'model.circuit.deepseek'`;
  let release!: () => void; let started!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  primaryAnswer = async () => { started(); await waiting; return answer("primary"); };
  const probe = chatJson(request("probe"));
  await entered;
  try {
    assert.equal((await chatJson(request("while-probing"))).model, "qwen3.8-flash");
    assert.equal(primary.hits(), calls + 1);
  } finally { release(); }
  assert.equal((await probe).model, "deepseek-flash");
  primaryAnswer = () => answer("primary");
  assert.equal((await chatJson(request("restored"))).model, "deepseek-flash");
  assert.equal(primary.hits(), calls + 2);
});

test("a failed recovery probe opens the circuit again without a new batch of primary attempts", async () => {
  primaryAnswer = () => new Reply(503, { error: "overloaded" });
  for (let i = 0; i < 10; i++) await chatJson(request(`reopen-${i}`));
  await sql`UPDATE settings SET value = jsonb_set(value, '{openUntil}', ${sql.json(Date.now() - 1)}) WHERE key = 'model.circuit.deepseek'`;
  const calls = primary.hits();
  await chatJson(request("failed-probe")); await chatJson(request("after-failed-probe"));
  assert.equal(primary.hits(), calls + 1);
});

test("a timed-out primary keeps its unknown receipt after the backup succeeds, and nothing asks anyone to release it", async () => {
  // The timeout is the backup's too: at 30 ms a busy CI runner's backup timed out as well and the test failed.
  primaryAnswer = () => new Promise(() => {});
  const result = await chatJson({ ...request("timeout"), timeoutMs: 300 });
  assert.equal(result.model, "qwen3.8-flash");
  const [original] = await sql`SELECT id, status, request, cost FROM receipts WHERE subject = ${request("timeout").subject} AND service = 'deepseek'`;
  assert.equal(original!.status, "unknown"); assert.equal(original!.cost, null);
  assert.equal(original!.request.fallbackReceiptId, result.receiptId);
  await sql`UPDATE receipts SET updated_at = now() - interval '31 minutes' WHERE id = ${original!.id}`;
  assert.equal((await autoReleaseUnknownReceipts()).released, 0);
  assert.equal((await sql`SELECT status FROM receipts WHERE id = ${original!.id}`)[0]!.status, "unknown");
  // Kept unknown for billing only: not on the admin badge, the runs page's list or the alerts, where
  // such primaries would pile up and push out the receipts that do block work.
  assert.equal((await navCounts()).runs, 0);
  await getBoss(); // the runs page and the alerts read the job tables
  assert.equal((await runsOverview()).receipts.issues.some((receipt) => receipt.id === original!.id), false);
  assert.equal((await collectFindings()).some((finding) => finding.key === "receipts.unknown"), false);
});

test("a timeout at both providers stops and repeated work cannot buy a third request", async () => {
  primaryAnswer = backupAnswer = () => new Promise(() => {});
  const opts = { ...request("both-timeout"), timeoutMs: 30 };
  await assert.rejects(chatJson(opts), ReceiptUnknownError);
  const calls = [primary.hits(), backup.hits()];
  await assert.rejects(chatJson(opts), ReceiptUnknownError);
  assert.deepEqual([primary.hits(), backup.hits()], calls);
});

test("input rejection, unusable output and a stopped budget do not switch provider", async () => {
  const calls = backup.hits();
  primaryAnswer = () => new Reply(400, { error: "invalid input" });
  await assert.rejects(chatJson(request("bad-input")), /400/);
  primaryAnswer = () => ({ choices: [{ message: { content: "broken" } }] });
  await assert.rejects(chatJson(request("bad-output")), ModelOutputError);
  await sql`UPDATE settings SET value = jsonb_set(value, '{openUntil}', ${sql.json(Date.now() + 300_000)}) WHERE key = 'model.circuit.deepseek'`;
  await sql`UPDATE budgets SET per_day = 0 WHERE service = 'deepseek'`;
  try { await assert.rejects(chatJson(request("budget")), BudgetExceededError); }
  finally { await sql`UPDATE budgets SET per_day = 30000 WHERE service = 'deepseek'`; }
  assert.equal(backup.hits(), calls);
});

// A permanent 429 must not buy a fallback or trip the temporary-outage circuit. A real
// rate limit still uses the existing fallback policy and keeps the original attempt failed.
test("429 account refusals stop at the primary while temporary throttling can use the backup", async () => {
  const calls = backup.hits();
  primaryAnswer = () => new Reply(429, { error: { code: "1113", message: "account unavailable" } });
  const opts = { ...request("429-balance"), model: "glm-5.3-flash" };
  await assert.rejects(chatJson(opts), (error: unknown) => failureKind(error) === "refused");
  assert.equal(backup.hits(), calls);
  assert.equal((await sql`SELECT value FROM settings WHERE key='model.circuit.zhipu'`)[0]!.value.failures, 0);
  assert.equal((await sql`SELECT status FROM receipt_attempts WHERE service='zhipu' ORDER BY id DESC LIMIT 1`)[0]!.status, "failed");
  // A spent account pauses the service for a cooldown (providers/receipts.ts); the throttle below is
  // about a service that can still be called.
  await sql`DELETE FROM settings WHERE key='provider.stop.zhipu:glm-5.3-flash'`;
  primaryAnswer = () => new Reply(429, { error: { code: "1302", message: "请求频率过高" } });
  assert.equal((await chatJson({ ...opts, subject: `${opts.subject}-rate`, user: "rate-limited" })).model, "qwen3.8-flash");
  assert.equal(backup.hits(), calls + 1);
});

test("managed routes reserve attempts, validate schema, use the configured backup and reuse its answer", async () => {
  const { modelFor, invalidateModelCache } = await import("@aihot/backend/editorial/models");
  const { modelQuotaOverview } = await import("@aihot/backend/providers/model-quota");
  const env = {
    AI_ROUTING_ENABLED: "true", AI_FREE_TIER_ONLY: "false", AI_MAX_RETRIES: "0",
    GEMINI_BASE_URL: primary.url, GEMINI_API_KEY: "local-test-key",
    GROQ_BASE_URL: backup.url, GROQ_API_KEY: "local-test-key",
    GEMINI_FLASH_LITE_LIMITS: JSON.stringify({ rpd: 2, softRpd: 1 }),
  };
  Object.assign(process.env, env);
  try {
    invalidateModelCache();
    const previousDigestModel = process.env.DIGEST_MODEL;
    process.env.DIGEST_MODEL = "gemini-flash";
    try {
      assert.equal(await modelFor("digest"), "gemini-flash-lite", "an old advanced override must not send ordinary digests there");
    } finally {
      if (previousDigestModel === undefined) delete process.env.DIGEST_MODEL;
      else process.env.DIGEST_MODEL = previousDigestModel;
    }
    const model = "gemini-flash-lite";
    const opts = (name: string) => ({ ...request(name), model, fallbackModel: undefined });
    primaryAnswer = () => ({ ...answer("primary"), usage: { prompt_tokens: 17, completion_tokens: 4, completion_tokens_details: { reasoning_tokens: 2 } } });
    const first = await chatJson(opts("quota-first"));
    assert.equal(first.data.value, "primary");
    const second = await chatJson(opts("quota-soft"));
    assert.equal(second.model, "groq-routine");
    const before = [primary.hits(), backup.hits()];
    assert.equal((await chatJson(opts("quota-soft"))).receiptId, second.receiptId);
    assert.deepEqual([primary.hits(), backup.hits()], before);
    assert.equal((await chatJson({ ...opts("quota-priority"), priority: true })).model, "gemini-flash-lite");
    assert.equal((await chatJson({ ...opts("quota-hard"), priority: true })).model, "groq-routine");
    const lite = (await modelQuotaOverview()).find((row) => row.role === model);
    assert.equal(lite!.used.rpd, 2);
    assert.equal(lite!.used.tpm, 34, "the settled usage replaces the estimate");
    assert.equal(lite!.remaining.rpd, 0);
    const [row] = await sql`SELECT usage FROM receipt_attempts WHERE receipt_id = ${first.receiptId}`;
    assert.equal(row!.usage.completion_tokens_details.reasoning_tokens, 2);
    assert.ok(row!.usage.estimated_prompt_tokens > 17);
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    await sql`DELETE FROM receipt_attempts WHERE service IN ('gemini', 'groq')`;
  }
});

test("routine work uses the small Gemini quota when the main model and eligible Groq route are stopped", async t => {
  const env = {
    AI_ROUTING_ENABLED: "true", AI_FREE_TIER_ONLY: "false", AI_MAX_RETRIES: "0",
    GEMINI_BASE_URL: primary.url, GEMINI_API_KEY: "local-test-key",
    GROQ_BASE_URL: backup.url, GROQ_API_KEY: "local-test-key",
    GROQ_ROUTINE_LIMITS: JSON.stringify({ rpd: 1 }),
  };
  const saved = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(async () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await sql`DELETE FROM settings WHERE key LIKE 'model.quota.%'`;
    await sql`DELETE FROM receipt_attempts WHERE service IN ('gemini', 'groq')`;
  });
  await chatJson({ ...request("recovery-fill-groq"), model: "groq-routine", fallbackModel: undefined });
  const { modelCooldown } = await import("@aihot/backend/providers/model-quota");
  const { MANAGED_MODELS } = await import("@aihot/backend/providers/model-config");
  await modelCooldown(MANAGED_MODELS["gemini-flash-lite"]!, "provider daily quota", 120_000);

  const opts = { ...request("recovery-text"), model: "gemini-flash-lite", fallbackModel: undefined };
  const before = [primary.hits(), backup.hits()];
  const result = await chatJson(opts);
  assert.equal(result.model, "gemini-flash-lite-small");
  assert.equal((await chatJson(opts)).receiptId, result.receiptId);
  const image = await chatJson({ ...opts, subject: `${opts.subject}:image`, user: [
    { type: "text", text: "Analyze the attached image." },
    { type: "image_url", image_url: { url: "data:image/png;base64,eA==" } },
  ] });
  assert.equal(image.model, "gemini-flash-lite-small");
  assert.deepEqual([primary.hits(), backup.hits()], [before[0]! + 2, before[1]]);

  await sql`DELETE FROM settings WHERE key LIKE 'model.quota.gemini:%'`;
  await modelCooldown(MANAGED_MODELS["gemini-flash-lite-small"]!, "provider daily quota", 120_000);
  const copy = await chatJson({ ...request("recovery-copy"), model: "gemini-flash-lite-small",
    purpose: "translate_copy_en", fallbackModel: undefined });
  assert.equal(copy.model, "gemini-flash-lite", "short copy leaves the depleted light and Groq routes");
  assert.deepEqual([primary.hits(), backup.hits()], [before[0]! + 3, before[1]]);
});

test("three Gemini tiers route their own capabilities and never promote routine work to advanced", async (t) => {
  const { modelSources, invalidateModelCache } = await import("@aihot/backend/editorial/models");
  const env = {
    AI_ROUTING_ENABLED: "true", AI_FREE_TIER_ONLY: "false",
    GEMINI_BASE_URL: primary.url, GEMINI_API_KEY: "local-test-key",
    GROQ_BASE_URL: backup.url, GROQ_API_KEY: "local-test-key",
    GEMINI_SMALL_LIMITS: JSON.stringify({ rpd: 1 }),
    GEMINI_FLASH_LIMITS: JSON.stringify({ softRpd: 1, rpd: 2 }),
  };
  const expected = {
    prefilter: ["PREFILTER_MODEL", "gemini-flash-lite-small"],
    translateCopy: ["TRANSLATE_COPY_MODEL", "gemini-flash-lite-small"],
    score: ["SCORE_MODEL", "gemini-flash-lite"],
    structure: ["STRUCTURE_MODEL", "gemini-flash-lite"],
    digest: ["DIGEST_MODEL", "gemini-flash-lite"],
    groupReview: ["GROUP_REVIEW_MODEL", "gemini-flash-lite"],
    translate: ["TRANSLATE_MODEL", "gemini-flash-lite"],
    report: ["REPORT_MODEL", "gemini-flash"],
  };
  const keys = [...Object.keys(env), ...Object.values(expected).map(([name]) => name!)];
  const saved = new Map(keys.map(key => [key, process.env[key]]));
  t.after(async () => {
    for (const [k, value] of saved) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
    await sql`DELETE FROM receipt_attempts WHERE service IN ('gemini', 'groq')`;
  });
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, env);
  invalidateModelCache();
  const routes = await modelSources();
  for (const [capability, [, model]] of Object.entries(expected)) assert.equal(routes[capability]?.model, model, capability);
  const run = (name: string, model: string, purpose: string, priority = false) =>
    chatJson({ ...request(name), model, purpose, priority, fallbackModel: undefined });

  assert.equal((await run("small", routes.prefilter!.model, "prefilter_article")).model, routes.prefilter!.model);
  assert.equal((await run("small-limited", routes.prefilter!.model, "prefilter_article")).model, "groq-routine");
  assert.equal((await run("digest", routes.digest!.model, "story_digest")).model, routes.digest!.model);
  const before = primary.hits();
  assert.equal((await run("wrong-tier", "gemini-flash", "story_digest")).model, "groq-advanced");
  assert.equal(primary.hits(), before, "the advanced provider never sees the regular digest");
  assert.equal((await run("report", routes.report!.model, "report_weekly")).model, "gemini-flash");
  assert.equal((await run("report-soft", routes.report!.model, "report_monthly")).model, "groq-advanced");
  assert.equal((await run("report-headroom", routes.report!.model, "report_weekly", true)).model, "gemini-flash");
  assert.equal((await run("report-hard", routes.report!.model, "report_monthly", true)).model, "groq-advanced");

  const rows = await sql`SELECT model, count(*)::int AS calls FROM receipt_attempts WHERE service = 'gemini' GROUP BY model ORDER BY model`;
  assert.deepEqual(rows.map(({ model, calls }) => [model, calls]), [
    ["gemini-3.1-flash-lite", 1], ["gemini-3.5-flash-lite", 1], ["gemini-3.8-flash", 2],
  ]);
});

test("managed quota is atomic across simultaneous callers for RPM, TPM, and shared RPD", async () => {
  const env = {
    AI_ROUTING_ENABLED: "true", AI_FREE_TIER_ONLY: "false", AI_FALLBACK_ENABLED: "false",
    GEMINI_BASE_URL: primary.url, GEMINI_API_KEY: "local-test-key",
    GEMINI_FLASH_LITE_LIMITS: JSON.stringify({ rpm: 1, tpm: 1000 }), GEMINI_PROJECT_LIMITS: JSON.stringify({ rpd: 1 }),
  };
  Object.assign(process.env, env);
  try {
    const opts = (name: string, model = "gemini-flash-lite") => ({ ...request(name), model, fallbackModel: undefined });
    const before = primary.hits();
    await assert.rejects(chatJson({ ...opts("large"), user: "中".repeat(1500) }), /token quota/);
    const childOpts = { ...opts("parallel-child"), schema: undefined };
    const separateWorker = `
      import { z } from "zod";
      import { chatJson } from "@aihot/backend/providers/llm";
      import { closeDb } from "@aihot/backend/db";
      import { BudgetExceededError } from "@aihot/backend/providers/receipts";
      try {
        await chatJson({ ...${JSON.stringify(childOpts)}, schema: z.object({ value: z.string() }) });
        console.log("sent");
      } catch (error) {
        if (!(error instanceof BudgetExceededError)) throw error;
        console.log("deferred");
      } finally { await closeDb(); }
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", separateWorker], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let workerOutput = "";
    child.stdout.on("data", chunk => { workerOutput += chunk; });
    const childExit = new Promise(resolve => child.on("exit", resolve));
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => chatJson(opts(`parallel-${i}`))));
    assert.equal(await childExit, 0);
    assert.match(workerOutput, /^(sent|deferred)\s*$/);
    assert.equal(results.filter(result => result.status === "fulfilled").length + Number(workerOutput.trim() === "sent"), 1);
    assert.equal(primary.hits(), before + 1);
    assert.ok(results.some(result => result.status === "rejected" && result.reason instanceof BudgetExceededError));
    await assert.rejects(chatJson({ ...opts("advanced-shared", "gemini-flash"), purpose: "report_weekly" }), /shared daily hard quota/);
    assert.equal(primary.hits(), before + 1);
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    await sql`DELETE FROM receipt_attempts WHERE service = 'gemini'`;
  }
});

test("Gemini quota uses Pacific midnight across daylight-saving transitions", async () => {
  const { modelQuotaOverview } = await import("@aihot/backend/providers/model-quota");
  for (const [at, next] of [
    ["2026-03-08T08:00:00Z", "2026-03-09T07:00:00.000Z"],
    ["2026-11-01T07:00:00Z", "2026-11-02T08:00:00.000Z"],
  ]) {
    const [model] = await modelQuotaOverview(new Date(at));
    assert.equal(model!.used.dayReset?.toISOString(), next);
  }
});

test("managed daily 429 persists a stop, content refusal never falls back, and credentials require free-tier confirmation", async () => {
  const env = {
    AI_ROUTING_ENABLED: "true", AI_FREE_TIER_ONLY: "false", AI_MAX_RETRIES: "0",
    GEMINI_BASE_URL: primary.url, GEMINI_API_KEY: "local-test-key",
    GROQ_BASE_URL: backup.url, GROQ_API_KEY: "local-test-key",
  };
  Object.assign(process.env, env);
  try {
    const opts = (name: string) => ({ ...request(name), model: "gemini-flash-lite", fallbackModel: undefined });
    const initialBackup = backup.hits();
    primaryAnswer = () => ({ choices: [{ finish_reason: "content_filter", message: { content: null } }] });
    await assert.rejects(chatJson(opts("safety")), /content_filter/);
    assert.equal(backup.hits(), initialBackup);

    primaryAnswer = () => new Reply(429, { error: { code: 429, message: "Quota exceeded",
      details: [{ violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel", quotaDimensions: { model: "test" } }] }] } });
    assert.equal((await chatJson(opts("429-daily"))).model, "groq-routine");
    const hits = primary.hits();
    primaryAnswer = () => answer("primary");
    assert.equal((await chatJson(opts("429-daily-next"))).model, "groq-routine");
    assert.equal(primary.hits(), hits);
    const [stop] = await sql`SELECT value FROM settings WHERE key LIKE 'model.quota.gemini:%'`;
    assert.equal(stop!.value.reason, "provider daily quota");

    process.env.AI_FREE_TIER_ONLY = "true";
    const backupHits = backup.hits();
    await assert.rejects(chatJson(opts("free-unconfirmed")), /eligible endpoint or credential/);
    assert.deepEqual([primary.hits(), backup.hits()], [hits, backupHits]);
  } finally {
    for (const key of Object.keys(env)) delete process.env[key];
    await sql`DELETE FROM settings WHERE key LIKE 'model.quota.%'`;
    await sql`DELETE FROM receipt_attempts WHERE service IN ('gemini', 'groq')`;
  }
});
