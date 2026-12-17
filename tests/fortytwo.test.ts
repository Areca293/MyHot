import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { z } from "zod";
import { closeDb, sql } from "@aihot/backend/db";
import { modelsOverview } from "@aihot/backend/admin/models";
import { fortytwoOverview, fortytwoPendingAudit, fortytwoPricingIsFree, fortytwoUsage, reconcileFortytwo } from "@aihot/backend/providers/fortytwo";
import { FORTYTWO_ENDPOINT, FORTYTWO_MODEL, FORTYTWO_PRICING, FORTYTWO_ROLE, fortytwoInputFingerprint, fortytwoWire } from "@aihot/backend/providers/fortytwo-policy";
import { chatJson, chatTranslation } from "@aihot/backend/providers/llm";
import { managedDefault, managedTiers } from "@aihot/backend/providers/model-config";
import { OPENROUTER_ENDPOINT, OPENROUTER_MODEL, OPENROUTER_ROLE } from "@aihot/backend/providers/openrouter-policy";
import { BudgetExceededError, ReceiptUnknownError } from "@aihot/backend/providers/receipts";

const account = "myhot-fortytwo-fixture";
const cloudflareAccount = "0123456789abcdef0123456789abcdef";
const gemini = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const groq = "https://api.groq.com/openai/v1/chat/completions";
const cloudflare = `https://api.cloudflare.com/client/v4/accounts/${cloudflareAccount}`;
const pricing = (amount = "$0", model: string = FORTYTWO_MODEL) => `<table><thead><tr>${["Model", "Model ID", "Input / 1M tokens", "Cached input / 1M tokens", "Output / 1M tokens"].map(heading => `<th>${heading}</th>`).join("")}</tr></thead><tbody><tr><td>DeepSeek V4.1 Flash 1017 Free</td><td><code>${model}</code></td><td>$0</td><td>$0.00</td><td>${amount}</td></tr></tbody></table>`;
const request = (id: string, purpose = "summarize_article") => ({ model: FORTYTWO_ROLE, purpose, subject: id, system: "Write a summary.",
  user: `Public sample ${id}.`, promptVersion: "test", schema: z.strictObject({ value: z.string() }), maxTokens: 512 });
const metering = { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60,
  prompt_tokens_details: { cached_tokens: 15 }, completion_tokens_details: { reasoning_tokens: 10 } };
const result = (model: string = FORTYTWO_MODEL, value = "summary", usage: unknown = metering, finish = "stop") => ({
  model, choices: [{ finish_reason: finish, message: { content: JSON.stringify({ value }), reasoning: "internal thoughts" } }], usage,
});
const response = (data = result()) => Response.json(data, { headers: { "x-request-id": "fixture-request" } });
const reject = (code: string, status = 429, after = "2") => Response.json({ error: { code } },
  { status, headers: { "retry-after": after, "x-request-id": "fixture-refusal" } });

after(closeDb);

function setup(t: TestContext, env: Record<string, string> = {}) {
  const values = { AI_ROUTING_ENABLED: "true", AI_FREE_TIER_ONLY: "true", AI_FALLBACK_ENABLED: "false", AI_MAX_RETRIES: "0",
    FORTYTWO_ENABLED: "true", FORTYTWO_API_KEY: "fixture-one", FORTYTWO_ACCOUNT_ID: account, FORTYTWO_ACCOUNT_CONFIRMED: "true",
    FORTYTWO_PUBLIC_PURPOSES: "summarize_article,translate_copy_zh,score_article", FORTYTWO_LIMITS: "{}",
    OPENROUTER_ENABLED: "false", CLOUDFLARE_ENABLED: "false", GEMINI_API_KEY: "", GROQ_API_KEY: "", ...env };
  const previous = Object.entries(values).map(([name]) => [name, process.env[name]] as const);
  Object.assign(process.env, values);
  t.after(async () => {
    for (const [name, value] of previous) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await sql`DELETE FROM settings WHERE key LIKE 'model.fortytwo.%' OR key LIKE 'model.openrouter.%' OR key LIKE 'model.cloudflare.%' OR key LIKE 'model.circuit.%' OR key LIKE 'model.quota.%' OR key LIKE 'provider.stop.%'`;
    await sql`DELETE FROM receipts WHERE service IN ('fortytwo','openrouter','gemini','cloudflare','groq')`;
  });
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const prices = { prompt: "0", completion: "0", request: "0" };
  const mock = {
    price: () => new Response(pricing()),
    catalog: () => Response.json({ data: [{ id: FORTYTWO_MODEL }] }),
    post: (_body: Record<string, unknown>): Response | Promise<Response> => response(),
    substitute: (url: string, body: Record<string, unknown>) => {
      const model = String(body.model);
      if (url === OPENROUTER_ENDPOINT + "/chat/completions") return Response.json({ id: "gen-fixture", ...result(model, "backup", { ...metering, cost: 0, is_byok: false }) });
      return response(result(model, "backup"));
    },
  };
  t.mock.method(globalThis, "fetch", async (url: string, opts?: RequestInit) => {
    const headers = new Headers(opts?.headers);
    assert.equal(opts?.redirect, "error");
    if (url === FORTYTWO_PRICING) {
      assert.equal(headers.get("authorization"), null);
      return mock.price();
    }
    if (url === FORTYTWO_ENDPOINT + "/models") {
      assert.equal(headers.get("authorization"), `Bearer ${process.env.FORTYTWO_API_KEY}`);
      return mock.catalog();
    }
    if (url === OPENROUTER_ENDPOINT + "/models") return Response.json({ data: [{ id: OPENROUTER_MODEL, pricing: prices }] });
    if (url === OPENROUTER_ENDPOINT + `/models/${OPENROUTER_MODEL}/endpoints`) return Response.json({ data: { id: OPENROUTER_MODEL, endpoints: [{
      tag: "baidu", model_id: OPENROUTER_MODEL, status: 0, supports_implicit_caching: false, pricing: prices, context_length: 1_024_000,
      max_completion_tokens: 921_600, supported_parameters: ["reasoning", "temperature", "max_tokens", "response_format", "structured_outputs"],
    }] } });
    if (url === cloudflare + "/subscriptions") return Response.json({ success: true, result: [] });
    assert.equal(opts?.method, "POST");
    const body = JSON.parse(String(opts?.body));
    sent.push({ url, body });
    if (url === FORTYTWO_ENDPOINT + "/chat/completions") {
      assert.equal(headers.get("authorization"), `Bearer ${process.env.FORTYTWO_API_KEY}`);
      return mock.post(body);
    }
    assert.ok([gemini, groq, cloudflare + "/ai/v1/chat/completions", OPENROUTER_ENDPOINT + "/chat/completions"].includes(url), `unexpected endpoint ${url}`);
    return mock.substitute(url, body);
  });
  return { sent, mock };
}

const expire = () => sql`UPDATE settings SET value = jsonb_set(value, '{until}', '0') WHERE key LIKE 'model.fortytwo.cooldown.%'`;

test("Fortytwo verifies exact zero pricing for input, cache and output", () => {
  assert.equal(fortytwoPricingIsFree(pricing()), true);
  assert.equal(fortytwoPricingIsFree(pricing("$0.000001")), false);
  assert.equal(fortytwoPricingIsFree(pricing("$0", FORTYTWO_MODEL.replace(":free", ""))), false);
  assert.equal(fortytwoPricingIsFree(pricing() + pricing()), false);
  assert.equal(fortytwoPricingIsFree(pricing().replace("<td>$0.00</td>", "<td>—</td>")), false);
});

test("Fortytwo uses one guarded request path, keeps strict schemas and records usage without reasoning content or unverified charges", async t => {
  const { sent } = setup(t);
  const first = await chatJson(request("first"));
  assert.equal(first.data.value, "summary");
  assert.equal(first.usage?.uncached_input_tokens, 25);
  assert.equal(first.usage?.total_tokens, 60);
  assert.equal(first.usage?.completion_tokens, 20);
  assert.deepEqual(first.usage?.completion_tokens_details, { reasoning_tokens: 10 });
  assert.equal((await chatJson(request("first"))).reused, true);
  await chatJson(request("score", "score_article"));
  assert.equal(sent.length, 2);
  assert.deepEqual(Object.keys(sent[0]!.body).sort(), ["max_tokens", "messages", "model", "reasoning_effort", "response_format", "stream", "temperature"]);
  assert.equal(sent[0]!.body.model, FORTYTWO_MODEL);
  assert.equal(sent[0]!.body.reasoning_effort, "low");
  assert.equal(sent[1]!.body.reasoning_effort, "medium");
  assert.equal(sent[0]!.body.stream, false);
  assert.equal((sent[0]!.body.response_format as { json_schema: { strict: boolean } }).json_schema.strict, true);
  const [stored] = await sql`SELECT r.response, a.usage, a.cost, a.request_id FROM receipts r JOIN receipt_attempts a ON a.receipt_id = r.id WHERE r.id = ${first.receiptId}`;
  assert.doesNotMatch(JSON.stringify(stored), /internal thoughts/);
  assert.equal(stored!.usage.fortytwo_state, "policy_zero");
  assert.equal(stored!.cost, null);
  assert.equal(stored!.request_id, "fixture-request");
  assert.equal(fortytwoUsage({ ...metering, total_tokens: 70 }), null);
  assert.equal(fortytwoUsage({ ...metering, prompt_tokens_details: { cached_tokens: 41 } }), null);
});

test("guard blocks paid IDs, extra tools, private-purpose content, and imported credentials", async t => {
  const { sent } = setup(t, { FORTYTWO_MODEL: FORTYTWO_MODEL.replace(":free", "") });
  await assert.rejects(chatJson(request("paid")), /exact free model/);
  delete process.env.FORTYTWO_MODEL;
  await assert.rejects(chatJson(request("feedback", "judge_feedback")), /approved|feedback/);
  await assert.rejects(chatJson({ ...request("personal"), user: "Write to newsroom@example.com" }), /without personal data/);
  assert.throws(() => fortytwoWire({ model: FORTYTWO_MODEL, messages: [{ role: "user", content: "public" }], temperature: 0,
    max_tokens: 512, tools: [{ type: "web_search" }], stream: false }, "summarize_article", "low"), /requires approved public text/);
  assert.equal(sent.length, 0);
});

test("an input review is bound to the exact public content, purpose, prompt, and subject", async t => {
  const approved = request("reviewed public article");
  const { sent } = setup(t, { FORTYTWO_REVIEWED_INPUTS: fortytwoInputFingerprint(approved.purpose, approved.subject, approved.system, approved.user) });
  await assert.rejects(chatJson({ ...approved, user: `${approved.user} changed` }), /public-content review/);
  await assert.rejects(chatJson({ ...approved, subject: "different article" }), /public-content review/);
  await assert.rejects(chatJson({ ...approved, system: "Different prompt" }), /public-content review/);
  await assert.rejects(chatJson({ ...approved, purpose: "score_article" }), /public-content review/);
  assert.equal((await chatJson(approved)).model, FORTYTWO_ROLE);
  assert.equal(sent.length, 1);
});

test("a changed or unavailable price or catalog stops dispatch after the verified snapshot expires", async t => {
  const { sent, mock } = setup(t);
  let now = Date.now() + 60_000;
  t.mock.method(Date, "now", () => now);
  mock.catalog = () => Response.json({ data: [{ id: FORTYTWO_MODEL.slice(0, -5) }] });
  await assert.rejects(chatJson(request("delisted")), /official free status/);
  assert.match((await fortytwoOverview())?.priceError ?? "", /provider catalog/);
  mock.catalog = () => Response.json({ data: [{ id: FORTYTWO_MODEL }] });
  now += 16_000;
  await chatJson(request("verified"));
  assert.equal((await fortytwoOverview())?.priceError, null);
  await sql`UPDATE settings SET value = jsonb_set(value, '{verifiedAt}', '0') WHERE key LIKE 'model.fortytwo.pricing.%'`;
  mock.price = () => new Response(pricing("$0.01"));
  await assert.rejects(chatJson(request("now-paid")), /official free status/);
  assert.match((await fortytwoOverview())?.priceError ?? "", /pricing page/);
  assert.equal(sent.length, 1);
});

test("rolling requests and token reservations are shared between keys and use separate soft and hard limits", async t => {
  const { sent } = setup(t, { FORTYTWO_REASONING_EFFORT: "none", FORTYTWO_LIMITS: '{"hard":{"rpm":2,"rph":3,"hourlyOutput":545},"soft":{"rpm":1}}' });
  await chatJson(request("first"));
  const previous = process.env.FORTYTWO_API_KEY;
  process.env.FORTYTWO_API_KEY = "fixture-two";
  await assert.rejects(chatJson(request("soft")), /rpm soft quota/);
  await chatJson({ ...request("priority"), priority: true });
  process.env.FORTYTWO_API_KEY = previous;
  await assert.rejects(chatJson({ ...request("hard"), priority: true }), /rpm hard quota/);
  await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() - interval '61 seconds' WHERE service = 'fortytwo'`;
  await assert.rejects(chatJson({ ...request("output"), priority: true }), /hourlyOutput hard quota/);
  process.env.FORTYTWO_LIMITS = '{"hard":{"rph":3,"dailyInput":900},"soft":{"dailyInput":600}}';
  const third = await chatJson({ ...request("second hour"), priority: true });
  await assert.rejects(chatJson(request("rph")), /rph hard quota/);
  await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() - interval '61 minutes', finished_at = clock_timestamp() - interval '61 minutes' WHERE service = 'fortytwo'`;
  const checked = await fortytwoOverview();
  assert.equal(checked?.used.dailyInput, 75);
  assert.equal(checked?.used.hourlyInput, 0);
  assert.equal(checked?.used.rph, 0);
  assert.equal(checked?.remaining?.dailyInput, 825);
  assert.equal((await chatJson(request("second hour"))).receiptId, third.receiptId);
  assert.equal(sent.length, 3);
});

test("daily tokens remain reserved across hours, and hourly/daily input and output limits apply independently", async t => {
  const { sent } = setup(t, { FORTYTWO_REASONING_EFFORT: "none" });
  const first = await chatJson(request("daily-meter"));
  const [reservation] = await sql`SELECT (usage->>'estimated_prompt_tokens')::int AS tokens FROM receipt_attempts WHERE receipt_id = ${first.receiptId}`;
  const needed = reservation!.tokens;
  for (const [metric, cap] of [["hourlyInput", needed + 12], ["dailyInput", needed + 12], ["dailyOutput", 520]] as const) {
    process.env.FORTYTWO_LIMITS = JSON.stringify({ hard: { [metric]: cap } });
    await assert.rejects(chatJson({ ...request("daily-meter"), attemptTag: `check-${metric}` }), new RegExp(`${metric} hard quota`));
  }
  await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() - interval '23 hours', finished_at = clock_timestamp() - interval '23 hours' WHERE service = 'fortytwo'`;
  assert.equal((await fortytwoOverview())?.used.hourlyOutput, 0);
  await assert.rejects(chatJson({ ...request("daily-meter"), attemptTag: "still-within-24-hours" }), /dailyOutput hard quota/);
  await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() - interval '25 hours', finished_at = clock_timestamp() - interval '25 hours' WHERE service = 'fortytwo'`;
  // Reconcile the older actual charge before checking that the quota window itself has cleared.
  const [audit] = await fortytwoPendingAudit(account);
  await reconcileFortytwo(account, [{ id: Number(audit!.id), requestId: audit!.requestId!, cost: "0" }]);
  await chatJson({ ...request("daily-meter"), attemptTag: "cleared-24-hours" });
  assert.equal(sent.length, 2);
});

test("concurrent attempts cannot exceed a shared token reservation", async t => {
  const { mock, sent } = setup(t, { FORTYTWO_REASONING_EFFORT: "none", FORTYTWO_LIMITS: '{"hard":{"hourlyOutput":800}}' });
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  mock.post = async () => { reached.resolve(); await released.promise; return response(); };
  const held = chatJson(request("held"));
  await reached.promise;
  try { await assert.rejects(chatJson(request("competing")), /hourlyOutput hard quota/); }
  finally { released.resolve(); await held; }
  await chatJson(request("fits after correction"));
  assert.equal(sent.length, 2);
});

test("provider errors preserve scoped cooldowns and exclude refused requests from usage", async t => {
  const { mock, sent } = setup(t);
  mock.post = () => reject("concurrency_limit_exceeded", 429, "15");
  await assert.rejects(chatJson(request("concurrency")), (error: unknown) => error instanceof BudgetExceededError && error.retryAfterSeconds >= 15);
  assert.equal((await fortytwoOverview())?.concurrency, 2);
  assert.match((await fortytwoOverview())?.cooldowns[0]?.reason ?? "", /concurrency/);
  await assert.rejects(chatJson(request("during concurrency")), /concurrency/);
  await expire();
  mock.post = () => reject("rate_limit_exceeded", 429, "240");
  await assert.rejects(chatJson(request("rate limited")), (error: unknown) => error instanceof BudgetExceededError && error.retryAfterSeconds >= 240);
  assert.match((await fortytwoOverview())?.cooldowns[0]?.reason ?? "", /account\/model/);
  await expire();
  for (const [status, code, scope] of [[401, "invalid_api_key", "account"], [402, "insufficient_quota", "account"], [403, "account_suspended", "account"],
    [404, "model_not_found", "model"], [503, "server_draining", "provider"]] as const) {
    mock.post = () => reject(code, status);
    await assert.rejects(chatJson(request(code)), BudgetExceededError);
    const [row] = await sql`SELECT key FROM settings WHERE key LIKE ${`model.fortytwo.cooldown.${scope}.%`} AND (value->>'until')::bigint > 0`;
    assert.ok(row);
    await expire();
    await sql`DELETE FROM settings WHERE key LIKE 'provider.stop.fortytwo:%'`;
  }
  assert.equal((await fortytwoOverview())?.used.rph, 0);
  mock.post = () => response();
  assert.equal((await chatJson(request("recovery"))).model, FORTYTWO_ROLE);
  assert.equal(sent.length, 8);
});

test("accepted failure, transport loss and an unexpected charge cool down and record audit evidence without permanent stop", async t => {
  const { mock, sent } = setup(t);
  mock.post = () => reject("upstream_timeout", 504);
  await assert.rejects(chatJson(request("accepted failure")), ReceiptUnknownError);
  await assert.rejects(chatJson(request("cooling after 504")), /response could not be verified/);
  assert.equal((await fortytwoOverview())?.billing, null);
  assert.equal((await fortytwoOverview())?.used.rph, 1);
  assert.equal((await fortytwoOverview())?.used.reserved, 1);
  const [held] = await fortytwoPendingAudit(account);
  await reconcileFortytwo(account, [{ id: Number(held!.id), requestId: held!.requestId!, cost: "0.000000" }]);
  await expire();
  mock.post = async () => { throw new Error("socket closed after dispatch"); };
  await assert.rejects(chatJson(request("socket-lost")), ReceiptUnknownError);
  const afterLoss = await fortytwoOverview();
  assert.equal(afterLoss?.billing, null, "transient transport loss must cool down rather than latch a permanent billing circuit");
  assert.match(afterLoss?.cooldowns[0]?.reason ?? "", /transport outcome/);
  assert.equal(afterLoss?.priceCurrent, false);
  await assert.rejects(chatJson(request("during-transport-cooldown")), /transport outcome/);
  await expire();
  mock.post = () => response();
  assert.equal((await chatJson(request("resumed-after-transport-loss"))).model, FORTYTWO_ROLE);
  const lost = (await fortytwoPendingAudit(account)).find(row => row.state === "transport_loss");
  assert.equal(lost?.requestId, null);
  await reconcileFortytwo(account, [{ id: Number(lost!.id), requestId: "confirmed-official-log-id", cost: "0" }]);
  mock.post = () => response(result(FORTYTWO_MODEL, "paid", { ...metering, cost: 0.00001 }));
  await assert.rejects(chatJson(request("charged")), ReceiptUnknownError);
  await assert.rejects(chatJson(request("cooling after charge")), /nonzero cost/);
  assert.equal((await fortytwoOverview())?.billing, null);
  const [actual] = await sql`SELECT cost::float8 AS cost FROM receipt_attempts WHERE service = 'fortytwo' ORDER BY id DESC LIMIT 1`;
  assert.equal(actual?.cost, 0.00001);
  assert.equal(sent.length, 4);
});

test("policy-only cost stays null without latching a permanent stop, and account Logs reconciliation still updates records", async t => {
  const { sent } = setup(t);
  await chatJson(request("pending logs"));
  const [pending] = await fortytwoPendingAudit(account);
  await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() - interval '25 hours' WHERE id = ${pending!.id}`;
  assert.equal((await fortytwoOverview())?.billing, null);
  await assert.rejects(reconcileFortytwo(account, [{ id: Number(pending!.id), requestId: "wrong", cost: "0" }]), /conflicts/);
  await reconcileFortytwo(account, [{ id: Number(pending!.id), requestId: pending!.requestId!, cost: "0" }]);
  assert.equal((await fortytwoOverview())?.pendingBilling, 0);
  await chatJson(request("resume after audit"));
  assert.equal(sent.length, 2);
});

test("an unrelated reconciliation conflict cannot discard confirmed nonzero billing evidence", async t => {
  const { sent } = setup(t);
  await chatJson(request("pending official charge"));
  const [pending] = await fortytwoPendingAudit(account);
  assert.equal(typeof pending!.id, "number");
  await assert.rejects(reconcileFortytwo(account, [
    { id: pending!.id + 1, requestId: "unmatched-request", cost: "0" },
    { id: pending!.id, requestId: pending!.requestId!, cost: "0.000006" },
  ]), /conflicts/);
  const [row] = await sql`SELECT cost::float8 AS cost, usage->>'fortytwo_state' AS state FROM receipt_attempts WHERE id = ${pending!.id}`;
  assert.equal(row?.cost, 0.000006);
  assert.equal(row?.state, "charged");
  assert.equal(sent.length, 1);
});

const tierEnv = {
  AI_FALLBACK_ENABLED: "true", OPENROUTER_ENABLED: "true", OPENROUTER_WORKSPACE_CONFIRMED: "true", OPENROUTER_API_KEY: "or-fixture",
  GEMINI_API_KEY: "gemini-fixture", GEMINI_FREE_TIER_CONFIRMED: "true", GROQ_API_KEY: "groq-fixture", GROQ_FREE_TIER_CONFIRMED: "true",
  CLOUDFLARE_ENABLED: "true", CLOUDFLARE_ACCOUNT_ID: cloudflareAccount, CLOUDFLARE_WORKERS_FREE_ACCOUNT_ID: cloudflareAccount,
  CLOUDFLARE_API_KEY: "cf-fixture", CLOUDFLARE_BILLING_API_KEY: "cf-billing-fixture",
};

test("tier order keeps OpenRouter ahead of Gemini, Cloudflare translation-only, and Groq last", async t => {
  const { sent, mock } = setup(t, tierEnv);
  assert.deepEqual(managedTiers(), [["fortytwo", "openrouter"], ["gemini", "cloudflare"], ["groq"]]);
  assert.equal(managedDefault("summarize", "default"), FORTYTWO_ROLE);
  mock.post = () => reject("rate_limit_exceeded");
  assert.equal((await chatJson(request("tier 1"))).model, OPENROUTER_ROLE);
  process.env.OPENROUTER_KILL_SWITCH = "true";
  t.after(() => { delete process.env.OPENROUTER_KILL_SWITCH; });
  assert.equal((await chatJson(request("tier 2"))).model, "gemini-flash-lite");
  process.env.GEMINI_API_KEY = "";
  assert.equal((await chatTranslation(request("translate in tier 2", "translate_copy_zh"))).model, "cloudflare-translation");
  assert.equal((await chatJson(request("tier 3"))).model, "groq-routine");
  process.env.GROQ_API_KEY = "";
  await assert.rejects(chatJson(request("safe defer")), BudgetExceededError);
  assert.deepEqual(sent.map(row => row.url), [FORTYTWO_ENDPOINT + "/chat/completions", OPENROUTER_ENDPOINT + "/chat/completions", gemini,
    cloudflare + "/ai/v1/chat/completions", groq]);
});

test("local concurrency and minute pacing defer without spilling to lower tiers while hourly exhaustion falls back", async t => {
  const { sent, mock } = setup(t, { ...tierEnv, FORTYTWO_REASONING_EFFORT: "none",
    FORTYTWO_LIMITS: '{"hard":{"rpm":2,"rph":2},"soft":{"rpm":1,"rph":2}}' });
  assert.equal((await chatJson(request("pace-1"))).model, FORTYTWO_ROLE);
  await assert.rejects(chatJson(request("pace-2")), error => error instanceof BudgetExceededError && /rpm soft quota/.test(error.message));
  assert.equal(sent.length, 1, "ordinary RPM pacing must not spill over to OpenRouter, Gemini, or Groq");
  assert.equal((await chatJson({ ...request("pace-priority"), priority: true })).model, FORTYTWO_ROLE);
  assert.equal((await chatJson(request("hourly-overflow"))).model, OPENROUTER_ROLE, "exhausted hourly quota still falls back");
  assert.equal(sent.length, 3);
  await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() - interval '61 minutes', finished_at = clock_timestamp() - interval '61 minutes' WHERE service = 'fortytwo'`;
  process.env.FORTYTWO_LIMITS = "{}";
  const reached = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
  const release = Promise.withResolvers<void>();
  let inflight = 0;
  mock.post = async () => {
    reached[inflight++]?.resolve();
    await release.promise;
    return response();
  };
  const running = [1, 2, 3, 4].map(n => chatJson(request(`slot-${n}`)));
  await Promise.all(reached.map(gate => gate.promise));
  try {
    await assert.rejects(chatJson(request("slot-5")), error => error instanceof BudgetExceededError && /concurrency reservation/.test(error.message));
    assert.equal(sent.length, 7, "local concurrency pacing must not spill over while hourly and daily quotas remain");
  } finally {
    release.resolve();
    await Promise.all(running);
  }
  mock.post = () => response();
  assert.equal((await chatJson(request("slot-after-release"))).model, FORTYTWO_ROLE);
});

test("default translation routing prefers dedicated Cloudflare before falling back to the general tiers", async t => {
  const { sent } = setup(t, tierEnv);
  assert.equal((await chatTranslation(request("cf-first", "translate_copy_zh"))).model, "cloudflare-translation");
  assert.equal(sent.at(-1)?.url, cloudflare + "/ai/v1/chat/completions");
  process.env.CLOUDFLARE_KILL_SWITCH = "true";
  t.after(() => { process.env.CLOUDFLARE_KILL_SWITCH = "false"; });
  assert.equal((await chatTranslation(request("cf-fallback", "translate_copy_zh"))).model, FORTYTWO_ROLE);
  assert.equal(sent.at(-1)?.url, FORTYTWO_ENDPOINT + "/chat/completions");
});

test("configured tiers change the automatic primary while keeping eligibility checks", async t => {
  const { sent } = setup(t, { ...tierEnv, AI_PROVIDER_TIERS: "openrouter,fortytwo;cloudflare,gemini;groq" });
  const primary = managedDefault("summarize", "default");
  assert.equal(primary, OPENROUTER_ROLE);
  assert.equal((await chatJson({ ...request("reordered"), model: primary })).model, OPENROUTER_ROLE);
  assert.equal(sent.length, 1);
  process.env.AI_PROVIDER_TIERS = "gemini,gemini;cloudflare,openrouter;groq";
  assert.throws(managedTiers, /each managed provider once/);
});

test("truncated and schema-invalid Fortytwo outputs use free fallbacks and appear in admin usage", async t => {
  const { mock } = setup(t, { ...tierEnv, OPENROUTER_ENABLED: "false" });
  mock.post = () => response(result(FORTYTWO_MODEL, "truncated", metering, "length"));
  assert.equal((await chatJson(request("truncation"))).model, "gemini-flash-lite");
  mock.post = () => response({ ...result(), choices: [{ finish_reason: "stop", message: { content: '{"other":1}', reasoning: "ignored" } }] });
  assert.equal((await chatJson(request("invalid output"))).model, "gemini-flash-lite");
  const overview = await modelsOverview();
  const usage = overview.capabilities.find(step => step.key === "summarize")?.usage.find(row => row.service === "fortytwo");
  assert.equal(usage?.failed, 2);
  assert.equal(usage?.fortytwo?.reasoningTokens, 20);
  assert.equal(usage?.fortytwo?.cachedInputTokens, 30);
  assert.equal(overview.fortytwo?.pendingBilling, 2);
});

test("unknown keys in FORTYTWO_REASONING_BY_PURPOSE warn in overview without blocking valid purposes, while invalid efforts stay isolated", async t => {
  const { sent } = setup(t, {
    ...tierEnv,
    OPENROUTER_ENABLED: "false",
    FORTYTWO_PUBLIC_PURPOSES: "prefilter_article,score_article,structure_article,summarize_article",
    FORTYTWO_REASONING_BY_PURPOSE: JSON.stringify({
      prefilter_article: "none",
      score_article: "medium",
      structure_article: "low",
      group_article: "medium",
      group_signal: "medium",
      group_story: "medium",
      group_card: "medium",
      group_review: "medium",
      group_story_review: "medium",
      group_card_review: "medium",
    }),
  });
  assert.equal((await chatJson(request("prefilter-ok", "prefilter_article"))).model, FORTYTWO_ROLE);
  assert.equal((await chatJson(request("score-ok", "score_article"))).model, FORTYTWO_ROLE);
  assert.equal((await chatJson(request("structure-ok", "structure_article"))).model, FORTYTWO_ROLE);
  assert.deepEqual(sent.map(row => row.body.reasoning_effort), ["none", "medium", "low"]);
  const overview = await fortytwoOverview();
  assert.equal(overview?.blocked, null);
  assert.ok(overview?.configWarnings?.some(msg => msg.includes("group_article") && msg.includes("group_signal")));

  // An invalid effort on one known purpose falls back only for that purpose while others keep using Fortytwo.
  process.env.FORTYTWO_REASONING_BY_PURPOSE = JSON.stringify({ score_article: "turbo", summarize_article: "low" });
  assert.equal((await chatJson(request("summarize-ok", "summarize_article"))).model, FORTYTWO_ROLE);
  assert.equal((await chatJson(request("score-bad-effort", "score_article"))).model, "gemini-flash-lite");
  assert.ok((await fortytwoOverview())?.configWarnings?.some(msg => msg.includes("score_article")));

  // Malformed JSON marks Fortytwo blocked in overview and routes directly to fallback without attempting Fortytwo.
  process.env.FORTYTWO_REASONING_BY_PURPOSE = "{broken";
  assert.equal((await fortytwoOverview())?.blocked, "invalid reasoning configuration");
  const beforeMalformed = sent.length;
  assert.equal((await chatJson(request("malformed-map", "summarize_article"))).model, "gemini-flash-lite");
  assert.equal(sent.slice(beforeMalformed).every(row => row.url !== FORTYTWO_ENDPOINT + "/chat/completions"), true);
});
