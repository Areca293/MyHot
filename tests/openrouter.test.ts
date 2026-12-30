import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { after, test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { z } from "zod";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { closeDb, sql } from "@aihot/backend/db";
import { modelRoute } from "@aihot/backend/editorial/models";
import { switchModel } from "@aihot/backend/admin/models";
import { processArticle } from "@aihot/backend/jobs/content";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { autoReleaseUnknownReceipts } from "@aihot/backend/operations/recover";
import { chatJson, MODELS } from "@aihot/backend/providers/llm";
import { modelCooldown, modelQuotaOverview } from "@aihot/backend/providers/model-quota";
import { MANAGED_MODELS } from "@aihot/backend/providers/model-config";
import { groqHeaderQuotas, readProviderBalances, syncProviderBalance } from "@aihot/backend/providers/balance-sync";
import { providersOverview } from "@aihot/backend/admin/providers";
import { admitOpenRouter, openRouterStatus, recoverOpenRouterAvailability, resetOpenRouterBilling } from "@aihot/backend/providers/openrouter";
import { openRouterPaidOverview } from "@aihot/backend/providers/openrouter-paid";
import {
  OPENROUTER_PAID_DEFAULT_MODEL, OPENROUTER_PAID_ROLE, OPENROUTER_PAID_SERVICE,
} from "@aihot/backend/providers/openrouter-paid-policy";
import {
  isZero, OPENROUTER_ENDPOINT, OPENROUTER_MODEL, OPENROUTER_ROLE, OPENROUTER_ROUTES, openRouterPrice, openRouterWire,
} from "@aihot/backend/providers/openrouter-policy";
import { openRouterRateLimit } from "@aihot/backend/providers/openrouter-throttle";
import { BudgetExceededError, ModelOutputError, ModelUnavailableError, ReceiptUnknownError } from "@aihot/backend/providers/receipts";

after(async () => { await stopBoss(); await closeDb(); });

test("Groq headers report RPD and TPM with their own Go-duration reset offsets", () => {
  const now = Date.parse("2026-12-14T08:00:00Z");
  assert.deepEqual(groqHeaderQuotas(new Headers({
    "x-ratelimit-limit-requests": "14400", "x-ratelimit-remaining-requests": "13000", "x-ratelimit-reset-requests": "1h3m",
    "x-ratelimit-limit-tokens": "18000", "x-ratelimit-remaining-tokens": "7500", "x-ratelimit-reset-tokens": "2m59.56s",
  }), now), {
    rpd: { limit: 14400, remaining: 13000, resetAt: "2026-12-14T09:03:00.000Z" },
    tpm: { limit: 18000, remaining: 7500, resetAt: "2026-12-14T08:02:59.560Z" },
  });
});

test("OpenRouter snapshots keep unlimited key usage separate from account credits and dedupe concurrent sync", async t => {
  configure(t, { OPENROUTER_MANAGEMENT_KEY: "local-management-fixture", MODEL_CALLS_ENABLED: "true" });
  t.after(() => sql`DELETE FROM settings WHERE key = 'provider.balance.openrouter'`);
  const hits: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    hits.push(url);
    if (url === `${OPENROUTER_ENDPOINT}/key`) {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer local-openrouter-test-key");
      return Response.json({ data: { limit: null, limit_remaining: null, usage: 2 } });
    }
    assert.equal(url, `${OPENROUTER_ENDPOINT}/credits`);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer local-management-fixture");
    return Response.json({ data: { total_credits: 25, total_usage: 2 } });
  });
  const attempts = await Promise.all([syncProviderBalance("openrouter"), syncProviderBalance("openrouter")]);
  assert.deepEqual(attempts.map(row => row.status).sort(), ["cooldown", "official"]);
  const snapshot = (await readProviderBalances()).openrouter;
  assert.equal(snapshot?.keyLimit?.remaining, null);
  assert.deepEqual(snapshot?.balances, [{ currency: "USD", remaining: 23, limit: 25 }]);
  const overview = await providersOverview(7, false);
  assert.equal(overview.providers.find(p => p.id === "openrouter")?.official?.balances?.[0]?.remaining, 23);
  assert.equal(overview.providers.some(p => p.id === "groq"), false);
  assert.equal(hits.length, 2, "the overview uses only persisted snapshots");
  assert.equal((await sql`SELECT 1 FROM receipt_attempts WHERE service = 'openrouter'`).length, 0);
});

const zeroPrices = { prompt: "0", completion: "0.000", request: "0e-1000" };
const [, nemotron, gemma] = OPENROUTER_ROUTES;
const backupIds = `${nemotron.id},${gemma.id}`;
const models = (pricing: unknown = zeroPrices, id = OPENROUTER_MODEL) => ({ data: [{ id, pricing }] });
const endpoints = (override: Record<string, unknown> = {}) => ({ data: { id: OPENROUTER_MODEL, endpoints: [{
  tag: "baidu", model_id: OPENROUTER_MODEL, status: 0, supports_implicit_caching: false,
  pricing: zeroPrices, context_length: 1_024_000, max_completion_tokens: 921_600,
  supported_parameters: ["reasoning", "temperature", "max_tokens", "response_format", "structured_outputs"],
  ...override,
}] } });
const generation = "gen-fixture-123";
const result = (value: string, cost: number | undefined = 0, model = OPENROUTER_MODEL as string) => ({
  id: generation, model, choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ value }) } }],
  usage: {
    cost, is_byok: false, prompt_tokens: 19, completion_tokens: 5, cost_details: { upstream_inference_cost: 0.125 },
    prompt_tokens_details: { cached_tokens: 3 }, completion_tokens_details: { reasoning_tokens: 1 },
  },
});
const opts = (name: string) => ({
  model: OPENROUTER_ROLE, purpose: "test_openrouter", subject: name, promptVersion: "openrouter-test",
  system: "Use the supplied text.", user: name, schema: z.strictObject({ value: z.string() }),
});

function configure(t: TestContext, overrides: Record<string, string> = {}) {
  const values = {
    AI_ROUTING_ENABLED: "true", AI_FREE_TIER_ONLY: "true", AI_FALLBACK_ENABLED: "true", AI_MAX_RETRIES: "0",
    OPENROUTER_ENABLED: "true", OPENROUTER_API_KEY: "local-openrouter-test-key", OPENROUTER_KILL_SWITCH: "false",
    OPENROUTER_WORKSPACE_CONFIRMED: "true", OPENROUTER_FALLBACK_MODELS: "", GEMINI_API_KEY: "", GROQ_API_KEY: "", LLM_API_KEY: "",
    ...overrides,
  };
  const old = Object.entries(values).map(([name]) => [name, process.env[name]] as const);
  Object.assign(process.env, values);
  t.after(async () => {
    for (const [name, value] of old) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await sql`DELETE FROM settings WHERE key LIKE 'model.openrouter.%' OR key LIKE 'model.quota.%' OR key LIKE 'model.circuit.%'`;
    await sql`DELETE FROM receipts WHERE service IN ('openrouter', 'openrouter_paid', 'gemini', 'groq')`;
  });
}

function transport(t: TestContext) {
  const hits: { model: number; endpoints: number; posts: Array<Record<string, unknown>>; lookup: number; gemini: number; groq: number } =
    { model: 0, endpoints: 0, posts: [], lookup: 0, gemini: 0, groq: 0 };
  const mock = {
    models: () => Response.json({ data: OPENROUTER_ROUTES.map(route => ({ id: route.id, pricing: zeroPrices })) }),
    endpoints: (model = OPENROUTER_MODEL as string) => {
      const route = OPENROUTER_ROUTES.find(route => route.id === model)!;
      const fixture = endpoints({ model_id: route.id, tag: route.provider, context_length: route.context, max_completion_tokens: route.output,
        ...(route.schema ? {} : { supported_parameters: ["reasoning", "temperature", "max_tokens"] }) });
      return Response.json({ data: { ...fixture.data, id: route.id } });
    },
    complete: (payload: Record<string, unknown>): Response | Promise<Response> => Response.json(result("ernie", 0, String(payload.model))),
    generation: () => new Response(null, { status: 404 }),
  };
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    if (input === OPENROUTER_ENDPOINT + "/models") {
      hits.model++;
      assert.equal(init?.headers, undefined, "public metadata must not receive the API key");
      return mock.models();
    }
    const route = OPENROUTER_ROUTES.find(route => input === OPENROUTER_ENDPOINT + `/models/${route.id}/endpoints`);
    if (route) {
      hits.endpoints++;
      return mock.endpoints(route.id);
    }
    if (input === OPENROUTER_ENDPOINT + "/generation?id=" + generation) {
      hits.lookup++;
      return mock.generation();
    }
    if (input === OPENROUTER_ENDPOINT + "/chat/completions") {
      assert.equal(init?.method, "POST");
      assert.equal(init?.redirect, "error");
      const payload = JSON.parse(String(init?.body));
      hits.posts.push(payload);
      return mock.complete(payload);
    }
    if (input === "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions") {
      hits.gemini++;
      return Response.json(result("gemini"));
    }
    if (input === "https://api.groq.com/openai/v1/chat/completions") {
      hits.groq++;
      return Response.json(result("groq"));
    }
    assert.fail(`Unexpected outbound URL ${input}`);
  });
  return { hits, mock };
}

test("OpenRouter pins the exact free model and builds an allowlisted non-streaming request", () => {
  const body = { model: OPENROUTER_MODEL, messages: [{ role: "user", content: "text" }], temperature: 0, max_tokens: 512 };
  const sent = JSON.parse(openRouterWire(body));
  assert.deepEqual(sent.provider, { only: ["baidu"], allow_fallbacks: false, require_parameters: true, max_price: { prompt: 0, completion: 0, request: 0 } });
  assert.equal(sent.stream, false);
  assert.deepEqual(sent.reasoning, { enabled: false });
  for (const model of [OPENROUTER_MODEL.replace(":free", ""), OPENROUTER_MODEL + ":online", "openrouter/auto", "openrouter/free", "other/free:free"]) {
    assert.throws(() => openRouterWire({ ...body, model }), ModelUnavailableError);
  }
  assert.throws(() => openRouterWire({ ...body, model: nemotron.ledger.id }), ModelUnavailableError);
  for (const override of [{ tools: [] }, { plugins: [] }, { cache_control: {} }, { preset: "unsafe" }, { models: ["paid"] },
    { provider: { allow_fallbacks: true } }, { stream: true }, { messages: [{ role: "user", content: [{ type: "image_url" }] }] }]) {
    assert.throws(() => openRouterWire({ ...body, ...override }), ModelUnavailableError);
  }
});

test("OpenRouter price policy refuses nonzero, unknown, missing, or incompatible metadata", () => {
  assert.deepEqual(openRouterPrice(models(), endpoints()), { context: 1_024_000, output: 921_600 });
  const liveFreePrices = { prompt: "0", completion: "0" };
  assert.deepEqual(openRouterPrice(models(liveFreePrices), endpoints({ pricing: { ...liveFreePrices, discount: 0 } })),
    { context: 1_024_000, output: 921_600 });
  for (const pricing of [
    { ...zeroPrices, prompt: "1e-500" }, { ...zeroPrices, completion: "0.0000001" },
    { ...zeroPrices, request: "0.01" }, { ...zeroPrices, internal_reasoning: "1" },
    { ...zeroPrices, input_cache_read: "2" }, { ...zeroPrices, service_fee: "0.005" },
    { prompt: "0" }, { completion: "0" }, { ...zeroPrices, prompt: null }, { ...zeroPrices, request: "free" },
    { ...liveFreePrices, request: null },
  ]) assert.equal(openRouterPrice(models(pricing), endpoints()), null);
  assert.equal(openRouterPrice(models(zeroPrices, OPENROUTER_MODEL.replace(":free", "")), endpoints()), null);
  assert.equal(openRouterPrice(models(), endpoints({ pricing: { ...zeroPrices, request: "0.01" } })), null);
  assert.equal(openRouterPrice(models(), endpoints({ supports_implicit_caching: true })), null);
  assert.equal(openRouterPrice(models(), endpoints({ status: 1 })), null);
  assert.equal(openRouterPrice(models(), endpoints({ supported_parameters: ["temperature", "max_tokens"] })), null);
  assert.equal(isZero("0.000e-999"), true);
  assert.equal(isZero("1e-999"), false);
});

test("unconfirmed workspace and kill switch fail closed, including an alternate ERNIE ID", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false", OPENROUTER_WORKSPACE_CONFIRMED: "false" });
  const spy = t.mock.method(globalThis, "fetch", () => { throw new Error("No fetch expected"); });
  await assert.rejects(chatJson(opts("unverified")), /workspace guards/);
  process.env.OPENROUTER_WORKSPACE_CONFIRMED = "true";
  process.env.OPENROUTER_KILL_SWITCH = "true";
  await assert.rejects(chatJson(opts("kill")), /emergency stop/);
  process.env.OPENROUTER_KILL_SWITCH = "false";
  process.env.OPENROUTER_MODEL = OPENROUTER_MODEL.replace(":free", "");
  t.after(() => { delete process.env.OPENROUTER_MODEL; });
  await assert.rejects(chatJson(opts("paid-model")), /exact free model/);
  process.env.OPENROUTER_MODEL = OPENROUTER_MODEL;
  t.mock.getter(MODELS[OPENROUTER_ROLE]!, "model", () => "openrouter/auto");
  await assert.rejects(chatJson(opts("forged-model")), /violates the free text-only policy/);
  assert.equal(spy.mock.callCount(), 0);
});

test("legacy chat presets cannot reach OpenRouter even when managed routing is disabled", async t => {
  configure(t, { AI_ROUTING_ENABLED: "false", LLM_BASE_URL: "https://eu.openrouter.ai/api/v1",
    LLM_API_KEY: "local-legacy-test-key", LLM_MODEL: "openrouter/auto", OPENROUTER_ENABLED: "false" });
  const spy = t.mock.method(globalThis, "fetch", () => { throw new Error("No fetch expected"); });
  await assert.rejects(chatJson({ ...opts("legacy"), model: "default" }), /guarded ERNIE preset/);
  process.env.OPENROUTER_ENABLED = "true";
  process.env.LLM_BASE_URL = "https://paid.example.test/api";
  await assert.rejects(chatJson({ ...opts("legacy-paid"), model: "default" }), /outside the managed free-tier routes/);
  assert.equal(spy.mock.callCount(), 0);
});

test("OpenRouter shares verified prices and receipts while preserving the original schema and tokens", async t => {
  configure(t);
  const { hits } = transport(t);
  assert.equal((await modelRoute("score")).model, OPENROUTER_ROLE);
  assert.deepEqual(await modelRoute("report"), { model: OPENROUTER_ROLE, fallbackModel: "gemini-flash" });
  const first = await chatJson(opts("first"));
  assert.equal(first.data.value, "ernie");
  assert.equal(first.usage?.prompt_tokens, 19);
  assert.deepEqual(first.usage?.completion_tokens_details, { reasoning_tokens: 1 });
  assert.equal((await chatJson(opts("first"))).reused, true);
  await chatJson(opts("second"));
  assert.equal(hits.model, 1);
  assert.equal(hits.endpoints, 1);
  assert.equal(hits.posts.length, 2);
  assert.deepEqual(hits.posts[0]?.messages, [{ role: "system", content: "Use the supplied text." }, { role: "user", content: "first" }]);
  assert.equal((hits.posts[0]?.response_format as { type: string }).type, "json_schema");
  const [audit] = await sql`SELECT usage->'openrouter' AS billing, cost, request_id, latency_ms FROM receipt_attempts WHERE receipt_id = ${first.receiptId}`;
  assert.equal(audit?.billing.status, "free");
  assert.equal(audit?.billing.actualCost, "0");
  assert.equal(audit?.request_id, generation);
  assert.equal(audit?.cost, 0, "upstream cost is separate from the bill to the account");
  assert.ok(audit?.latency_ms >= 0);
});

test("expired or unavailable price metadata never falls back to stale pricing", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false" });
  const { hits, mock } = transport(t);
  let now = Date.now() + 60_000;
  t.mock.method(Date, "now", () => now);
  mock.models = () => new Response(null, { status: 503 });
  await assert.rejects(chatJson(opts("cold")), /metadata unavailable/);
  mock.models = () => Response.json(models());
  await assert.rejects(chatJson(opts("cooldown")), /metadata unavailable/);
  assert.equal(hits.model, 1);
  now += 16_000;
  await chatJson(opts("warm"));
  mock.models = () => new Response(null, { status: 503 });
  await chatJson(opts("valid-cache"));
  await sql`UPDATE settings SET value = value || '{"verifiedAt":0}' WHERE key = 'model.openrouter.pricing'`;
  await assert.rejects(chatJson(opts("expired")), /metadata unavailable/);
  mock.models = () => Response.json(models({ ...zeroPrices, completion: "0.1" }));
  now += 16_000;
  await assert.rejects(chatJson(opts("new-price")), /pricing or endpoint capabilities/);
  assert.equal(hits.posts.length, 2);
});

test("a second slot can complete while a sibling is pending and a billing stop survives that sibling", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false" });
  const { mock, hits } = transport(t);
  const entered = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  mock.complete = () => {
    if (hits.posts.length > 1) return Response.json(result("charged", 1));
    entered.resolve();
    return response.promise;
  };
  const first = chatJson(opts("sibling"));
  await entered.promise;
  try {
    await assert.rejects(chatJson(opts("second-slot")), /billing audit charged/);
  } finally { response.resolve(Response.json(result("first"))); await first; }
  await assert.rejects(chatJson(opts("paused")), /billing circuit/);
  assert.equal(hits.posts.length, 2);
});

test("a stale dispatch slot expires independently from its unknown billing outcome", async t => {
  configure(t, { OPENROUTER_MAX_CONCURRENCY: "1", AI_FALLBACK_ENABLED: "false" });
  const { hits } = transport(t);
  const { receiptId } = await chatJson(opts("before-crash"));
  await sql`UPDATE receipt_attempts SET status = 'pending', usage = '{"openrouter":{"status":"pending"}}'
    WHERE receipt_id = ${receiptId}`;
  await assert.rejects(chatJson(opts("full")), /waiting for request cost audit/);
  await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() - interval '136 seconds' WHERE receipt_id = ${receiptId}`;
  await chatJson(opts("new-work"));
  assert.equal(hits.posts.length, 2);
  assert.equal((await sql`SELECT status FROM receipt_attempts WHERE receipt_id = ${receiptId}`)[0]!.status, "pending");
});

test("locally queued requests wait, and another worker cannot claim a pending billing slot", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false", OPENROUTER_MAX_CONCURRENCY: "1" });
  const { mock, hits } = transport(t);
  const entered = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  mock.complete = payload => {
    if (hits.posts.length > 1) return Response.json(result("next", 0, String(payload.model)));
    entered.resolve();
    return response.promise;
  };
  const first = chatJson(opts("held"));
  await entered.promise;
  const second = chatJson(opts("queued"));
  try {
    await assert.rejects(sql.begin(tx => admitOpenRouter(tx, OPENROUTER_ROUTES[0], 10, 10)), /waiting for request cost audit/);
    assert.equal(hits.model, 1);
    assert.equal(hits.posts.length, 1);
  } finally { response.resolve(Response.json(result("ernie"))); await first; }
  assert.equal((await second).data.value, "next");
});

test("RPD/RPM count across roles and attempts, with UTC midnight and soft headroom", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false", OPENROUTER_LIMITS: '{"rpm":2,"rpd":3,"softRpm":1,"softRpd":2}' });
  const { hits } = transport(t);
  const one = await chatJson(opts("quota-one"));
  await assert.rejects(chatJson(opts("soft-minute")), /minute soft quota/);
  await chatJson({ ...opts("quota-two"), priority: true });
  await assert.rejects(chatJson({ ...opts("hard-minute"), priority: true }), /minute hard quota/);
  process.env.OPENROUTER_LIMITS = '{"rpm":20,"rpd":3,"softRpd":2}';
  await assert.rejects(chatJson(opts("soft-day")), /daily soft quota/);
  await chatJson({ ...opts("quota-three"), priority: true });
  await assert.rejects(chatJson({ ...opts("hard-day"), priority: true }), /daily hard quota/);
  assert.equal(hits.posts.length, 3);
  // The admin overview follows the database's receipt clock even when the API clock is skewed.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-01-02T00:00:00Z") });
  const snapshot = await modelQuotaOverview().finally(() => t.mock.timers.reset());
  const overview = snapshot.find(row => row.provider === "openrouter");
  assert.equal(overview?.shared.used.rpd, 3);
  assert.equal(overview?.shared.used.dayReset?.toISOString().slice(11), "00:00:00.000Z");
  await sql`UPDATE receipt_attempts SET started_at = date_trunc('day', clock_timestamp(), 'UTC') - interval '1 second' WHERE receipt_id = ${one.receiptId}`;
  assert.equal((await modelQuotaOverview()).find(row => row.provider === "openrouter")?.shared.used.rpd, 2);
});

test("a local minute quota about to expire waits without creating an extra HTTP attempt", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false", OPENROUTER_LIMITS: '{"rpm":2,"softRpm":1}' });
  const { hits } = transport(t);
  const first = await chatJson(opts("before-minute-reset"));
  await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() - interval '59 seconds' WHERE receipt_id = ${first.receiptId}`;
  const second = await chatJson(opts("after-minute-reset"));
  const [attempts] = await sql`SELECT count(*)::int AS n FROM receipt_attempts WHERE receipt_id = ${second.receiptId}`;
  assert.equal(attempts?.n, 1);
  assert.equal(hits.posts.length, 2);
});

test("a fresh article deferred by the minute quota stays queued for its actual reset", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false", OPENROUTER_LIMITS: '{"rpm":2,"softRpm":1}', PREFILTER_MODEL: OPENROUTER_ROLE });
  const { hits } = transport(t);
  await chatJson(opts("full-minute"));
  const source = "openrouter-minute-retry";
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode) VALUES (${source},'News','rss','T1','editorial')`;
  const { articleId } = await upsertMaterial({ sourceId: source, url: "https://example.org/minute-retry", via: "fetch", title: "AI model launch",
    bodyText: "Researchers released this model with new evaluations and detailed benchmark results. ".repeat(10),
    bodyStatus: "ok", publishedAt: new Date(Date.now() - 180_000) });
  const result = await processArticle(articleId);
  assert.equal(result.state, "waiting");
  assert.equal(hits.posts.length, 1);
  const [delayed] = await sql`SELECT j.start_after, j.state, a.processing_retry_at, a.processing_attempts
    FROM pgboss.job j JOIN articles a ON a.id = j.data->>'articleId' WHERE a.id = ${articleId} AND j.name = 'content.analyze'`;
  assert.equal(delayed?.state, "created");
  assert.equal(delayed?.processing_attempts, 0);
  assert.equal(delayed?.start_after.getTime(), delayed?.processing_retry_at.getTime());
  assert.ok(delayed?.start_after.getTime() > Date.now());
});

test("ordinary OpenRouter calls can reach 990 account attempts while priority calls still obey hard caps", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false", OPENROUTER_LIMITS: '{"rpm":1001,"rpd":2000}' });
  const { hits } = transport(t);
  const { receiptId } = await chatJson(opts("quota-defaults"));
  const { reserveModelQuota } = await import("@aihot/backend/providers/model-quota");
  const { MANAGED_MODELS } = await import("@aihot/backend/providers/model-config");
  const model = MANAGED_MODELS[OPENROUTER_ROLE]!;
  const admit = (priority: boolean) => sql.begin(tx => reserveModelQuota(tx, model,
    { estimated_prompt_tokens: 4, estimated_completion_tokens: 4 }, priority));
  // Spread these successful/upstream-rejected historical attempts across the provider account.
  await sql`INSERT INTO receipt_attempts (receipt_id, attempt, service, model, status, started_at)
    SELECT ${receiptId}, i, 'openrouter', 'another/free:free', 'failed', date_trunc('day', clock_timestamp(), 'UTC')
    FROM generate_series(2, 800) i`;
  await admit(false);
  await sql`INSERT INTO receipt_attempts (receipt_id, attempt, service, model, status, started_at)
    SELECT ${receiptId}, i, 'openrouter', 'another/free:free', 'failed', date_trunc('day', clock_timestamp(), 'UTC')
    FROM generate_series(801, 989) i`;
  await admit(false);
  await sql`INSERT INTO receipt_attempts (receipt_id, attempt, service, model, status, started_at)
    VALUES (${receiptId}, 990, 'openrouter', 'another/free:free', 'failed', date_trunc('day', clock_timestamp(), 'UTC'))`;
  await assert.rejects(admit(false), /daily soft quota/);
  await admit(true);
  await sql`INSERT INTO receipt_attempts (receipt_id, attempt, service, model, status, started_at)
    SELECT ${receiptId}, i, 'openrouter', 'another/free:free', 'failed', date_trunc('day', clock_timestamp(), 'UTC')
    FROM generate_series(991, 1000) i`;
  await assert.rejects(admit(true), /daily hard quota/);
  await sql`DELETE FROM receipt_attempts WHERE receipt_id = ${receiptId} AND attempt > 20`;
  await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() WHERE receipt_id = ${receiptId}`;
  await assert.rejects(admit(true), /minute hard quota/);
  assert.equal(hits.posts.length, 1);
});

const upstream = (source = "upstream_provider_shared_pool") => ({ error: { code: 429, message: "Provider returned error", metadata: {
  limit_source: source, raw: "ERNIE is temporarily rate-limited upstream; private-value", provider_name: "Baidu Qianfan", retry_after_seconds: 59,
} } });

test("OpenRouter 429 diagnostics distinguish upstream and account hints without storing raw data", () => {
  const now = Date.parse("2026-12-05T16:00:00Z");
  const limit = openRouterRateLimit(upstream(), new Headers({ "retry-after": "60", "x-ratelimit-reset": String(now + 62_000) }), now);
  assert.equal(limit.scope, "provider");
  assert.equal(limit.source, "upstream_provider_shared_pool");
  assert.equal(limit.providerName, "Baidu Qianfan");
  assert.equal(limit.retryAfterSeconds, 59);
  assert.equal(limit.rawSignal, "upstream");
  assert.equal(limit.delayMs, 62_750);
  assert.doesNotMatch(JSON.stringify(limit), /private-value/);
  for (const [source, daily] of [["openrouter_free_tier_daily", true], ["openrouter_free_tier_per_minute", false]] as const) {
    const account = openRouterRateLimit(upstream(source), new Headers(), now);
    assert.equal(account.scope, "account");
    assert.equal(account.daily, daily);
  }
  assert.equal(openRouterRateLimit(upstream("upstream_model_rate_limit"), new Headers(), now).scope, "model");
  assert.equal(openRouterRateLimit({}, new Headers(), now).daily, false);
});

test("three upstream 429s isolate ERNIE, gate one recovery probe and extend backoff if it fails", async t => {
  configure(t, { OPENROUTER_FALLBACK_MODELS: backupIds, AI_MAX_RETRIES: "5" });
  const { mock, hits } = transport(t);
  mock.complete = payload => payload.model === OPENROUTER_MODEL
    ? Response.json(upstream(), { status: 429 }) : Response.json(result("fallback", 0, String(payload.model)));
  const expire = () => sql`UPDATE settings SET value = value || '{"until":0}' WHERE key LIKE 'model.openrouter.throttle.%'`;
  for (let i = 0; i < 3; i++) {
    assert.equal((await chatJson(opts(`threshold-${i}`))).model, nemotron.role);
    if (i < 2) await expire();
  }
  const scope = (await openRouterStatus()).cooldowns;
  assert.deepEqual(scope.map(row => row.value.scope), ["model", "provider"]);
  assert.ok(scope.every(row => row.value.failures === 3 && row.value.until - Date.now() >= 14 * 60_000));
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    import { openRouterStatus } from "@aihot/backend/providers/openrouter";
    import { closeDb } from "@aihot/backend/db";
    console.log(JSON.stringify((await openRouterStatus()).cooldowns));
    await closeDb();
  `]);
  assert.deepEqual(JSON.parse(stdout).map((row: { value: { scope: string } }) => row.value.scope), ["model", "provider"]);
  assert.equal((await chatJson(opts("still-open"))).model, nemotron.role);
  assert.equal(hits.posts.filter(payload => payload.model === OPENROUTER_MODEL).length, 3);
  assert.match(JSON.stringify(hits.posts[1]?.messages), /matching this JSON Schema/);
  assert.equal(hits.posts[1]?.response_format, undefined);
  await expire();
  let release!: () => void;
  let arrived!: () => void;
  const ready = new Promise<void>(resolve => { arrived = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  mock.complete = async payload => {
    if (payload.model !== OPENROUTER_MODEL) return Response.json(result("fallback", 0, String(payload.model)));
    arrived();
    await gate;
    return Response.json(upstream(), { status: 429 });
  };
  const probe = chatJson(opts("single-probe"));
  await ready;
  const concurrent = [chatJson(opts("parallel-one")), chatJson(opts("parallel-two"))];
  try {
    await assert.rejects(sql.begin(tx => admitOpenRouter(tx, OPENROUTER_ROUTES[0], 10, 10)), /waiting for request cost audit/);
    assert.equal(hits.posts.filter(payload => payload.model === OPENROUTER_MODEL).length, 4);
  } finally { release(); }
  assert.equal((await probe).model, nemotron.role);
  assert.ok((await Promise.all(concurrent)).every(x => x.model === nemotron.role));
  assert.equal(hits.posts.filter(payload => payload.model === OPENROUTER_MODEL).length, 4);
  assert.ok((await openRouterStatus()).cooldowns.every(row => row.value.until - Date.now() >= 29 * 60_000));
  await expire();
  mock.complete = payload => Response.json(result("recovered", 0, String(payload.model)));
  assert.equal((await chatJson(opts("recovery"))).model, OPENROUTER_ROLE);
  assert.equal((await openRouterStatus()).cooldowns.length, 0);
});

test("account 429 bypasses both OpenRouter backups, while model-only throttling can reach Gemma", async t => {
  configure(t, { OPENROUTER_FALLBACK_MODELS: backupIds, GEMINI_API_KEY: "local-gemini", GEMINI_FREE_TIER_CONFIRMED: "true" });
  const { mock, hits } = transport(t);
  mock.complete = () => Response.json(upstream("openrouter_free_tier_per_minute"));
  assert.equal((await chatJson(opts("account-fallback"))).model, "gemini-flash-lite");
  assert.equal((await chatJson(opts("account-cooldown"))).model, "gemini-flash-lite");
  assert.deepEqual(hits.posts.map(x => x.model), [OPENROUTER_MODEL]);
  assert.deepEqual((await openRouterStatus()).cooldowns.map(row => row.value.scope), ["account"]);
  await sql`UPDATE settings SET value = value || '{"until":0}' WHERE key = 'model.openrouter.throttle.account'`;
  mock.complete = payload => payload.model === gemma.id
    ? Response.json(result("gemma", 0, gemma.id)) : Response.json(upstream("upstream_model_rate_limit"), { status: 429 });
  assert.equal((await chatJson(opts("model-fallback"))).model, gemma.role);
  assert.deepEqual(hits.posts.map(x => x.model), [OPENROUTER_MODEL, OPENROUTER_MODEL, nemotron.id, gemma.id]);
  assert.ok((await openRouterStatus()).cooldowns.every(row => row.value.scope === "model"));
});

test("OpenRouter backup billing and quotas are account-wide, with independent price quotes", async t => {
  configure(t, { OPENROUTER_FALLBACK_MODELS: backupIds, AI_FALLBACK_ENABLED: "false", OPENROUTER_LIMITS: '{"rpm":2,"rpd":2}' });
  const { mock, hits } = transport(t);
  await chatJson(opts("account-first"));
  await chatJson({ ...opts("account-second"), model: nemotron.role });
  await assert.rejects(chatJson({ ...opts("account-through-gemma"), model: gemma.role }), /daily hard quota/);
  assert.deepEqual((await modelQuotaOverview()).filter(row => row.provider === "openrouter").map(row => row.remaining.rpd), OPENROUTER_ROUTES.map(() => 0));
  assert.equal(hits.posts.length, 2);
  assert.equal(hits.endpoints, 2);
  delete process.env.OPENROUTER_LIMITS;
  mock.complete = () => Response.json(result("charged", 0.0000001, gemma.id));
  await assert.rejects(chatJson({ ...opts("backup-charge"), model: gemma.role }), /billing audit charged/);
  assert.equal((await openRouterStatus()).billing?.actualModel, gemma.id);
  await assert.rejects(chatJson(opts("all-openrouter-stopped")), /billing circuit/);
  assert.equal(hits.posts.length, 3);
});

test("shared daily 429 honors Retry-After and switches only to confirmed free models", async t => {
  configure(t, { GEMINI_API_KEY: "local-gemini", GEMINI_FREE_TIER_CONFIRMED: "true",
    GROQ_API_KEY: "local-groq", GROQ_FREE_TIER_CONFIRMED: "true" });
  const { hits, mock } = transport(t);
  mock.complete = () => Response.json({ error: { code: 429, message: "rate limited", metadata: { limit_source: "openrouter_free_tier_daily" } } },
    { status: 429, headers: { "Retry-After": "120" } });
  assert.equal((await chatJson(opts("429"))).model, "gemini-flash-lite");
  process.env.GEMINI_FLASH_LITE_MODEL = "paid-gemini";
  t.after(() => { delete process.env.GEMINI_FLASH_LITE_MODEL; });
  assert.equal((await chatJson(opts("429-small-gemini"))).model, "gemini-flash-lite-small");
  process.env.GEMINI_FREE_TIER_CONFIRMED = "false";
  assert.equal((await chatJson(opts("429-groq"))).model, "groq-routine");
  const status = await openRouterStatus();
  assert.ok(status.cooldowns.some(({ value }) => value.scope === "account" && value.until >= Date.now() + 110_000));
  assert.equal(hits.posts.length, 1);
  assert.equal(hits.gemini, 2);
  assert.equal(hits.groq, 1);
  process.env.GROQ_FREE_TIER_CONFIRMED = "false";
  process.env.GEMINI_FREE_TIER_CONFIRMED = "false";
  await assert.rejects(chatJson(opts("all-deferred")), BudgetExceededError);
  assert.equal(hits.posts.length, 1);
});

test("unsupported price policy and fractional charges open a persistent billing circuit", async t => {
  configure(t);
  const { mock, hits } = transport(t);
  mock.complete = () => Response.json({ error: { code: 400, message: "Unsupported provider.max_price" } }, { status: 400 });
  await assert.rejects(chatJson(opts("provider-no-ceiling")), ReceiptUnknownError);
  const stopped = await openRouterStatus();
  assert.equal(stopped.billing?.status, "violation");
  await assert.rejects(chatJson(opts("paused-first")), /billing circuit/);
  await resetOpenRouterBilling(stopped.billing!.attemptId);
  mock.complete = () => new Response(JSON.stringify(result("charged", 9)).replace('"cost":9', '"cost":1e-500'));
  await assert.rejects(chatJson(opts("actual-charge")), ReceiptUnknownError);
  const charged = await openRouterStatus();
  assert.equal(charged.billing?.status, "charged");
  assert.equal(charged.billing?.actualCost, "1e-500");
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
    import { openRouterStatus } from "@aihot/backend/providers/openrouter";
    import { closeDb } from "@aihot/backend/db";
    console.log(JSON.stringify((await openRouterStatus()).billing));
    await closeDb();
  `]);
  assert.equal(JSON.parse(stdout).status, "charged");
  assert.equal((await autoReleaseUnknownReceipts(Date.now() + 3_600_000)).released, 0);
  await assert.rejects(chatJson(opts("paused-after-charge")), /billing circuit/);
  assert.equal(hits.posts.length, 2);
});

test("managed output errors identify invalid editorial fields without recording arbitrary text", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false" });
  const { mock } = transport(t);
  const reply = result("unused");
  mock.complete = () => Response.json(reply);
  const schema = z.strictObject({ title: z.string().min(1, "private validation text"), summary: z.string() });
  for (const [subject, content, expected] of [
    ["bad-fields", '{"title":"","private-key":"private-value"}', /title: too_small.*summary: invalid_type/],
    ["bad-syntax", '{"title":"private-value"","summary":"text"}', /invalid JSON syntax/],
  ] as const) {
    reply.choices[0]!.message.content = content;
    await assert.rejects(chatJson({ ...opts(subject), schema }), ModelOutputError);
    const [row] = await sql`SELECT error FROM receipts WHERE subject = ${subject} AND status = 'failed'`;
    assert.match(row!.error, expected);
    assert.doesNotMatch(row!.error, /private|unused/);
  }
});

test("missing costs stay unknown without delaying later requests or calling the ledger", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false" });
  const { mock, hits } = transport(t);
  const withoutCost = result("generation");
  delete (withoutCost.usage as { cost?: number }).cost;
  mock.complete = () => Response.json(withoutCost);
  const first = await chatJson(opts("unverified-cost"));
  assert.equal(first.data.value, "generation");
  const [attempt] = await sql`SELECT usage->'openrouter' AS audit, cost FROM receipt_attempts WHERE receipt_id = ${first.receiptId}`;
  assert.equal(attempt?.audit.status, "unverified");
  assert.equal(attempt?.audit.actualCost, null);
  assert.equal(attempt?.cost, null);
  assert.equal((await openRouterStatus()).billing, null);
  assert.equal((await chatJson(opts("next-after-missing-cost"))).data.value, "generation");
  assert.equal(hits.posts.length, 2);
  assert.equal(hits.lookup, 0);
});

test("manual review can still verify an exact free ledger version for the pinned upstream", async t => {
  configure(t, { OPENROUTER_FALLBACK_MODELS: backupIds, AI_FALLBACK_ENABLED: "false" });
  const { mock, hits } = transport(t);
  const reply = result("confirmed", 0, nemotron.id);
  delete (reply.usage as { cost?: number }).cost;
  mock.complete = () => Response.json(reply);
  const ledger = { id: generation, model: nemotron.ledger.id, provider_name: "Nvidia", total_cost: 0, is_byok: false };
  const valid = await chatJson({ ...opts("versioned-ledger"), model: nemotron.role });
  const [historical] = await sql`SELECT id, usage->'openrouter' AS audit FROM receipt_attempts WHERE receipt_id = ${valid.receiptId}`;
  await sql`INSERT INTO settings (key, value, updated_by) VALUES ('model.openrouter.billing', ${sql.json({ ...historical!.audit, attemptId: historical!.id })}, 'fixture')`;
  mock.generation = () => Response.json({ data: { ...ledger, provider_name: "unlisted" } });
  await assert.rejects(resetOpenRouterBilling(historical!.id), /still cannot verify/);
  mock.generation = () => Response.json({ data: ledger });
  await resetOpenRouterBilling(historical!.id);
  const [attempt] = await sql`SELECT usage->'openrouter' AS audit FROM receipt_attempts WHERE id = ${historical!.id}`;
  assert.equal(attempt?.audit.status, "free");
  assert.equal(attempt?.audit.ledgerModel, nemotron.ledger.id);
  assert.equal(hits.posts.length, 1);
});

test("validated zero-fee failures get bounded retry and invalid output preserves local validation", async t => {
  configure(t, { GEMINI_API_KEY: "local-gemini", GEMINI_FREE_TIER_CONFIRMED: "true", AI_MAX_RETRIES: "5" });
  const { mock, hits } = transport(t);
  mock.complete = () => Response.json(result("temporarily unavailable"), { status: 503 });
  assert.equal((await chatJson(opts("temporarily-down"))).model, "gemini-flash-lite");
  assert.equal(hits.posts.length, 2);
  const wrong = result("wrong");
  wrong.choices[0]!.message.content = '{"value":42}';
  mock.complete = () => Response.json(wrong);
  assert.equal((await chatJson(opts("invalid-schema"))).data.value, "gemini");
  assert.equal(hits.posts.length, 3);
});

test("BYOK and mismatched actual models are blocked even when the gateway reports zero cost", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false" });
  const { mock, hits } = transport(t);
  const byok = result("byok");
  byok.usage.is_byok = true;
  mock.complete = () => Response.json(byok);
  await assert.rejects(chatJson(opts("byok")), ReceiptUnknownError);
  const { billing } = await openRouterStatus();
  assert.equal(billing?.status, "violation");
  await resetOpenRouterBilling(billing!.attemptId);
  mock.complete = () => Response.json({ ...result("wrong-actual-model"), model: OPENROUTER_MODEL.replace(":free", "") });
  await assert.rejects(chatJson(opts("wrong-actual-model")), ReceiptUnknownError);
  assert.equal((await openRouterStatus()).billing?.status, "violation");
  assert.equal(hits.posts.length, 2);
});

test("a lost response cools only that model and leaves the original attempt's cost unknown", async t => {
  configure(t, { OPENROUTER_FALLBACK_MODELS: backupIds, AI_MAX_RETRIES: "5" });
  const { mock, hits } = transport(t);
  mock.complete = payload => {
    if (payload.model === OPENROUTER_MODEL) throw new Error("local transport lost its response");
    return Response.json(result("fallback", 0, String(payload.model)));
  };
  assert.equal((await chatJson(opts("response-lost"))).model, nemotron.role);
  assert.equal((await chatJson(opts("after-loss"))).model, nemotron.role);
  const [lost] = await sql`SELECT status, cost, usage->'openrouter' AS audit FROM receipt_attempts WHERE model = ${OPENROUTER_MODEL}`;
  assert.equal(lost?.status, "unknown");
  assert.equal(lost?.cost, null);
  assert.equal(lost?.audit.status, "unverified");
  assert.equal((await openRouterStatus()).billing, null);
  assert.deepEqual(hits.posts.map(x => x.model), [OPENROUTER_MODEL, nemotron.id, nemotron.id]);
  assert.equal(hits.lookup, 0);
});

test("legacy uncertainty and finished dispatch slots recover automatically only on a verified free quote", async t => {
  configure(t, { AI_FALLBACK_ENABLED: "false" });
  const { hits, mock } = transport(t);
  const result = await chatJson(opts("old-request"));
  const [old] = await sql`SELECT id FROM receipt_attempts WHERE receipt_id = ${result.receiptId}`;
  const placeHold = (status: string) => sql`INSERT INTO settings (key, value, updated_by)
    VALUES ('model.openrouter.billing', ${sql.json({ attemptId: old!.id, status, generationId: null, actualCost: null })}, 'fixture')`;
  await sql`UPDATE receipt_attempts SET status = 'unknown', cost = NULL, usage = usage || '{"openrouter":{"status":"unverified","actualCost":null}}' WHERE id = ${old!.id}`;
  await placeHold("unverified");
  await sql`UPDATE settings SET value = value || '{"verifiedAt":0}' WHERE key = 'model.openrouter.pricing'`;
  mock.models = () => Response.json(models({ ...zeroPrices, prompt: "0.01" }));
  assert.equal((await recoverOpenRouterAvailability()).status, "price-unverified");
  await assert.rejects(chatJson(opts("pricing-changed")), /pricing or endpoint capabilities/);
  assert.equal(hits.posts.length, 1);
  mock.models = () => Response.json(models());
  const later = Date.now() + 16_000;
  t.mock.method(Date, "now", () => later);
  assert.equal((await recoverOpenRouterAvailability()).status, "recovered");
  const [audit] = await sql`SELECT cost, usage->'openrouter' AS audit FROM receipt_attempts WHERE id = ${old!.id}`;
  assert.equal(audit?.cost, null);
  assert.equal(audit?.audit.status, "unverified");
  await placeHold("pending");
  await sql`UPDATE receipt_attempts SET status = 'pending' WHERE id = ${old!.id}`;
  assert.equal((await recoverOpenRouterAvailability()).status, "pending");
  await sql`UPDATE receipt_attempts SET status = 'unknown' WHERE id = ${old!.id}`;
  assert.equal((await recoverOpenRouterAvailability()).status, "recovered");
  assert.equal((await chatJson(opts("after-recovery"))).data.value, "ernie");
  assert.equal(hits.lookup, 0);
});

test("Tier 4 paid OpenRouter stays idle while free routes succeed, forbids primary selection, and triggers only on total free exhaustion", async t => {
  configure(t, {
    OPENROUTER_PAID_ENABLED: "true",
    OPENROUTER_PAID_API_KEY: "local-openrouter-paid-key",
    OPENROUTER_PAID_MODEL: OPENROUTER_PAID_DEFAULT_MODEL,
    OPENROUTER_PAID_PROVIDERS: "deepinfra",
    OPENROUTER_PAID_MAX_PROMPT_PRICE: "0.4",
    OPENROUTER_PAID_MAX_COMPLETION_PRICE: "1.5",
    OPENROUTER_PAID_DAILY_USD_LIMIT: "0.50",
    OPENROUTER_PAID_MONTHLY_USD_LIMIT: "5.00",
    OPENROUTER_PAID_REASONING_ENABLED: "false",
    OPENROUTER_PAID_STRUCTURED_OUTPUTS: "true",
    OPENROUTER_PAID_VISION: "false",
  });
  t.after(() => {
    for (const key of [
      "OPENROUTER_PAID_ENABLED", "OPENROUTER_PAID_API_KEY", "OPENROUTER_PAID_MODEL", "OPENROUTER_PAID_PROVIDERS",
      "OPENROUTER_PAID_MAX_PROMPT_PRICE", "OPENROUTER_PAID_MAX_COMPLETION_PRICE", "OPENROUTER_PAID_DAILY_USD_LIMIT",
      "OPENROUTER_PAID_MONTHLY_USD_LIMIT", "OPENROUTER_PAID_REASONING_ENABLED", "OPENROUTER_PAID_STRUCTURED_OUTPUTS",
      "OPENROUTER_PAID_VISION", "SCORE_MODEL",
    ]) delete process.env[key];
  });

  // Strictly Tier 4 overflow: cannot be selected directly via step env, admin switch, or direct chatJson call.
  process.env.SCORE_MODEL = OPENROUTER_PAID_ROLE;
  assert.equal((await modelRoute("score")).model, OPENROUTER_ROLE);
  delete process.env.SCORE_MODEL;
  await assert.rejects(switchModel("score", OPENROUTER_PAID_ROLE, "try paid", "tester"), /Tier 4 overflow fallback/);
  await assert.rejects(chatJson({ ...opts("direct-paid"), model: OPENROUTER_PAID_ROLE }), /Tier 4 overflow fallback/);

  const paidPosts: Array<{ auth: string | null; body: Record<string, unknown> }> = [];
  const freePosts: Array<Record<string, unknown>> = [];
  let freeExhausted = false;
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    if (input === OPENROUTER_ENDPOINT + "/models") {
      return Response.json({ data: OPENROUTER_ROUTES.map(route => ({ id: route.id, pricing: zeroPrices })) });
    }
    const route = OPENROUTER_ROUTES.find(r => input === OPENROUTER_ENDPOINT + `/models/${r.id}/endpoints`);
    if (route) {
      const fixture = endpoints({ model_id: route.id, tag: route.provider, context_length: route.context, max_completion_tokens: route.output });
      return Response.json({ data: { ...fixture.data, id: route.id } });
    }
    if (input === OPENROUTER_ENDPOINT + "/chat/completions") {
      const auth = new Headers(init?.headers).get("authorization");
      const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (payload.model === OPENROUTER_PAID_DEFAULT_MODEL) {
        paidPosts.push({ auth, body: payload });
        return Response.json({
          id: "gen-paid-001",
          model: OPENROUTER_PAID_DEFAULT_MODEL,
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ value: "paid-tier4" }) } }],
          usage: { cost: 0.00125, prompt_tokens: 400, completion_tokens: 120 },
        });
      }
      freePosts.push(payload);
      if (freeExhausted) {
        return Response.json(
          { error: { code: 429, message: "daily free limit", metadata: { limit_source: "openrouter_free_tier_daily" } } },
          { status: 429 },
        );
      }
      return Response.json(result("free-ok", 0, String(payload.model)));
    }
    assert.fail(`Unexpected outbound URL ${input}`);
  });

  // 1. While free route works, Tier 4 paid route is never called.
  const freeRes = await chatJson(opts("free-healthy"));
  assert.equal(freeRes.model, OPENROUTER_ROLE);
  assert.equal(freeRes.data.value, "free-ok");
  assert.equal(freePosts.length, 1);
  assert.equal(paidPosts.length, 0);

  // 2. When all free routes are exhausted, automatically spills over to Tier 4 paid route.
  freeExhausted = true;
  const paidRes = await chatJson(opts("overflow-to-tier4"));
  assert.equal(paidRes.model, OPENROUTER_PAID_ROLE);
  assert.equal(paidRes.data.value, "paid-tier4");
  assert.equal(paidPosts.length, 1);
  assert.equal(paidPosts[0]!.auth, "Bearer local-openrouter-paid-key");
  assert.deepEqual(paidPosts[0]!.body.reasoning, { enabled: false });
  assert.deepEqual(paidPosts[0]!.body.provider, {
    only: ["deepinfra"],
    allow_fallbacks: false,
    require_parameters: true,
    max_price: { prompt: 0.4, completion: 1.5, request: 0 },
  });

  // Verify actual USD cost recorded and free billing circuit untouched.
  const [attempt] = await sql`SELECT service, cost, currency, cost_basis, request_id, usage->'openrouter_paid' AS paid FROM receipt_attempts WHERE receipt_id = ${paidRes.receiptId}`;
  assert.equal(attempt?.service, OPENROUTER_PAID_SERVICE);
  assert.equal(Number(attempt?.cost), 0.00125);
  assert.equal(attempt?.currency, "USD");
  assert.equal(attempt?.cost_basis, "actual");
  assert.equal(attempt?.request_id, "gen-paid-001");
  assert.equal(attempt?.paid.status, "billed");
  assert.equal((await openRouterStatus()).billing, null, "paid charge must never trigger free OpenRouter billing circuit");

  // Verify admin overview and providers overview surface Tier 4 metrics accurately.
  const paidOverview = await openRouterPaidOverview(7);
  assert.ok(paidOverview);
  assert.equal(paidOverview.budgets.dailySpentUsd, 0.00125);
  assert.equal(paidOverview.budgets.monthlySpentUsd, 0.00125);
  assert.equal(paidOverview.fallbackCalls.today, 1);
  const providers = await providersOverview(7, false);
  const paidProvider = providers.providers.find(p => p.id === "openrouter_paid");
  assert.equal(paidProvider?.tier, 4);
  assert.equal(paidProvider?.billingModel, "token");
  assert.equal(paidProvider?.period.spendByCurrency.USD?.actual, 0.00125);
  assert.deepEqual(paidProvider?.models?.map(m => m.id), [OPENROUTER_PAID_DEFAULT_MODEL]);
  const freeProvider = providers.providers.find(p => p.id === "openrouter");
  assert.deepEqual(freeProvider?.models?.map(m => m.id), [OPENROUTER_MODEL]);
});

test("Tier 4 paid OpenRouter conservatively estimates missing cost, enforces daily/monthly USD caps, and supports capability flags", async t => {
  configure(t, {
    OPENROUTER_ENABLED: "false",
    OPENROUTER_PAID_ENABLED: "true",
    OPENROUTER_PAID_API_KEY: "local-openrouter-paid-key-2",
    OPENROUTER_PAID_MODEL: OPENROUTER_PAID_DEFAULT_MODEL,
    OPENROUTER_PAID_MAX_PROMPT_PRICE: "0.5",
    OPENROUTER_PAID_MAX_COMPLETION_PRICE: "2.0",
    OPENROUTER_PAID_DAILY_USD_LIMIT: "0.02",
    OPENROUTER_PAID_MONTHLY_USD_LIMIT: "0.05",
    OPENROUTER_PAID_STRUCTURED_OUTPUTS: "false",
    OPENROUTER_PAID_VISION: "false",
  });
  t.after(() => {
    for (const key of [
      "OPENROUTER_PAID_ENABLED", "OPENROUTER_PAID_API_KEY", "OPENROUTER_PAID_MODEL",
      "OPENROUTER_PAID_MAX_PROMPT_PRICE", "OPENROUTER_PAID_MAX_COMPLETION_PRICE",
      "OPENROUTER_PAID_DAILY_USD_LIMIT", "OPENROUTER_PAID_MONTHLY_USD_LIMIT",
      "OPENROUTER_PAID_STRUCTURED_OUTPUTS", "OPENROUTER_PAID_VISION",
    ]) delete process.env[key];
  });

  const paidBodies: Array<Record<string, unknown>> = [];
  let nextCost: number | undefined = undefined;
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    assert.equal(input, OPENROUTER_ENDPOINT + "/chat/completions");
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    paidBodies.push(body);
    return Response.json({
      id: `gen-paid-cap-${paidBodies.length}`,
      model: OPENROUTER_PAID_DEFAULT_MODEL,
      choices: [{ finish_reason: "stop", message: { content: "```json\n" + JSON.stringify({ value: "prompt-json-ok" }) + "\n```" } }],
      usage: { ...(nextCost === undefined ? {} : { cost: nextCost }), prompt_tokens: 1000, completion_tokens: 500 },
    });
  });

  // 1. Prompt-JSON degradation (structuredOutputs=false) + missing upstream cost -> conservative estimate persisted.
  const first = await chatJson({ ...opts("missing-cost"), model: "gemini-flash-lite", maxTokens: 512 });
  assert.equal(first.model, OPENROUTER_PAID_ROLE);
  assert.equal(first.data.value, "prompt-json-ok");
  assert.equal(paidBodies[0]!.response_format, undefined);
  assert.match(String((paidBodies[0]!.messages as Array<{ content: string }>)[0]!.content), /matching this JSON Schema/);
  const [estRow] = await sql`SELECT cost, currency, cost_basis, usage->'openrouter_paid' AS paid FROM receipt_attempts WHERE receipt_id = ${first.receiptId}`;
  assert.equal(estRow?.currency, "USD");
  assert.equal(estRow?.cost_basis, "estimated");
  assert.ok(Number(estRow?.cost) > 0);
  assert.equal(estRow?.paid.status, "estimated");

  // 2. Vision capability matching: image request skips paid route when vision=false, succeeds when vision=true.
  const imgOpts = {
    ...opts("vision-check"),
    model: "gemini-flash-lite",
    maxTokens: 512,
    user: [{ type: "text" as const, text: "Describe image" }, { type: "image_url" as const, image_url: { url: "https://example.test/a.png" } }],
  };
  await assert.rejects(chatJson(imgOpts), BudgetExceededError);
  assert.equal(paidBodies.length, 1, "vision=false must not call paid route for image input");

  process.env.OPENROUTER_PAID_VISION = "true";
  nextCost = 0.015;
  const imgRes = await chatJson(imgOpts);
  assert.equal(imgRes.model, OPENROUTER_PAID_ROLE);
  assert.equal(paidBodies.length, 2);

  // 3. Daily USD budget exhausted (0.0015 + 0.015 = 0.0165; next call with reservedUsd > 0.0035 exceeds 0.02 cap).
  await assert.rejects(
    chatJson({ ...opts("over-daily-cap"), model: "gemini-flash-lite", maxTokens: 4000 }),
    (error: unknown) => error instanceof BudgetExceededError && error.service === OPENROUTER_PAID_SERVICE && /daily USD budget/.test(error.message),
  );
  assert.equal(paidBodies.length, 2, "daily USD breaker must stop request before fetch");

  // 4. Monthly USD budget exhausted (when daily limit is raised above today's spend, monthly limit still blocks).
  const [{ dayOfMonth }] = await sql<{ dayOfMonth: number }[]>`SELECT extract(day FROM clock_timestamp() AT TIME ZONE 'UTC')::int AS "dayOfMonth"`;
  if (dayOfMonth > 1) {
    await sql`UPDATE receipt_attempts SET started_at = clock_timestamp() - interval '1 day', cost = 0.049 WHERE receipt_id = ${imgRes.receiptId}`;
    process.env.OPENROUTER_PAID_DAILY_USD_LIMIT = "0.04";
    process.env.OPENROUTER_PAID_MONTHLY_USD_LIMIT = "0.05";
    await assert.rejects(
      chatJson({ ...opts("over-monthly-cap"), model: "gemini-flash-lite", maxTokens: 2000 }),
      (error: unknown) => error instanceof BudgetExceededError && error.service === OPENROUTER_PAID_SERVICE && /monthly USD budget/.test(error.message),
    );
    assert.equal(paidBodies.length, 2, "monthly USD breaker must stop request before fetch");
  }
});

test("shared free/paid OpenRouter API key is blocked at runtime and rejected by scripts/ai-usage.ts --check-config", async t => {
  configure(t, {
    OPENROUTER_ENABLED: "true",
    OPENROUTER_API_KEY: "shared-secret-key",
    OPENROUTER_WORKSPACE_CONFIRMED: "true",
    OPENROUTER_PAID_ENABLED: "true",
    OPENROUTER_PAID_API_KEY: "shared-secret-key",
  });
  t.after(() => {
    delete process.env.OPENROUTER_PAID_ENABLED;
    delete process.env.OPENROUTER_PAID_API_KEY;
  });

  const execFileAsync = promisify(execFile);
  await assert.rejects(
    execFileAsync(process.execPath, ["scripts/ai-usage.ts", "--check-config"], {
      env: { ...process.env, MODEL_CALLS_ENABLED: "true" },
    }),
    (error: { code?: number; stdout?: string }) => {
      assert.equal(error.code, 1);
      const parsed = JSON.parse(error.stdout ?? "{}") as { ok?: boolean; configIssues?: Array<{ env: string; code: string }> };
      assert.equal(parsed.ok, false);
      assert.ok(parsed.configIssues?.some(issue => issue.env === "OPENROUTER_PAID_API_KEY" && issue.code === "shared_api_key"));
      return true;
    },
  );
});

test("short-window free-tier minute throttling defers instead of spilling into paid Tier 4 while daily free quota remains", async t => {
  configure(t, {
    OPENROUTER_ENABLED: "false",
    GEMINI_API_KEY: "local-gemini-key",
    GEMINI_FREE_TIER_CONFIRMED: "true",
    GEMINI_FLASH_LITE_LIMITS: JSON.stringify({ rpm: 1, softRpm: 1, rpd: 500, softRpd: 499 }),
    GEMINI_SMALL_LIMITS: JSON.stringify({ rpm: 1, softRpm: 1, rpd: 500, softRpd: 499 }),
    OPENROUTER_PAID_ENABLED: "true",
    OPENROUTER_PAID_API_KEY: "local-openrouter-paid-short-window-key",
    OPENROUTER_PAID_MODEL: OPENROUTER_PAID_DEFAULT_MODEL,
  });
  t.after(() => {
    for (const key of [
      "GEMINI_FREE_TIER_CONFIRMED", "GEMINI_FLASH_LITE_LIMITS", "GEMINI_SMALL_LIMITS",
      "OPENROUTER_PAID_ENABLED", "OPENROUTER_PAID_API_KEY", "OPENROUTER_PAID_MODEL",
    ]) delete process.env[key];
  });

  let geminiHits = 0;
  let paidHits = 0;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    if (input.startsWith("https://generativelanguage.googleapis.com/")) {
      geminiHits++;
      return Response.json(result("gemini-free", 0, "gemini-3.5-flash-lite"));
    }
    if (input === OPENROUTER_ENDPOINT + "/chat/completions") {
      paidHits++;
      return Response.json({
        id: `gen-paid-should-wait-${paidHits}`,
        model: OPENROUTER_PAID_DEFAULT_MODEL,
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(paidHits === 1 ? { value: "paid" } : {}) } }],
        usage: { cost: 0.001, prompt_tokens: 100, completion_tokens: 50 },
      });
    }
    assert.fail(`Unexpected outbound URL ${input}`);
  });

  // Fill both Gemini models' 1 RPM window (still 499 RPD left on each).
  assert.equal((await chatJson({ ...opts("gem-rpm-1"), model: "gemini-flash-lite" })).model, "gemini-flash-lite");
  assert.equal((await chatJson({ ...opts("gem-rpm-2"), model: "gemini-flash-lite" })).model, "gemini-flash-lite-small");
  assert.equal(geminiHits, 2);
  assert.equal(paidHits, 0);

  // Next call hits Gemini's short minute window (<= 60s): must defer rather than spending on paid Tier 4.
  await assert.rejects(
    chatJson({ ...opts("gem-rpm-3"), model: "gemini-flash-lite" }),
    (error: unknown) => error instanceof BudgetExceededError && error.service === "gemini" && error.retryAfterSeconds <= 65,
  );
  assert.equal(paidHits, 0, "Tier 4 paid route must not be called while a free route only needs a minute reset");

  await modelCooldown(MANAGED_MODELS["gemini-flash-lite"]!, "provider rate limit", 180_000, true);
  await assert.rejects(chatJson({ ...opts("brief-pause"), model: "gemini-flash-lite" }), BudgetExceededError);
  assert.equal(paidHits, 0, "a free route recovers within the next quota recheck");

  // Keep the daily stop longer than the recheck window even just before Pacific midnight.
  await modelCooldown(MANAGED_MODELS["gemini-flash-lite"]!, "daily quota", 600_000, true, true);
  const optional = { ...opts("background"), purpose: "translate_body", model: "gemini-flash-lite" };
  await assert.rejects(chatJson({ ...optional, deferPaid: true }), BudgetExceededError);
  assert.equal(paidHits, 0);
  const spilled = await chatJson(optional);
  assert.equal(spilled.model, OPENROUTER_PAID_ROLE);
  assert.equal((await chatJson({ ...optional, deferPaid: true })).receiptId, spilled.receiptId);
  assert.equal(paidHits, 1);
  // Paid output failed validation. A free route's cooldown must not turn it
  // into a budget wait that the worker can retry indefinitely.
  await assert.rejects(chatJson({ ...opts("bad-paid-output"), model: "gemini-flash-lite" }), ModelOutputError);
  assert.equal(paidHits, 2);
});

test("calendar-day budgets for OpenRouter (UTC) and Gemini (Pacific) ignore prior-day rolling-24h attempts", async t => {
  configure(t, {
    GEMINI_API_KEY: "local-gemini-key",
    GEMINI_FREE_TIER_CONFIRMED: "true",
    OPENROUTER_PAID_ENABLED: "true",
    OPENROUTER_PAID_API_KEY: "local-openrouter-paid-tz-key",
  });
  t.after(async () => {
    for (const key of ["GEMINI_FREE_TIER_CONFIRMED", "OPENROUTER_PAID_ENABLED", "OPENROUTER_PAID_API_KEY"]) delete process.env[key];
    await sql`DELETE FROM budgets WHERE service IN ('openrouter', 'gemini')`;
  });
  const { hits } = transport(t);

  // Set tight per_day=2 budgets for both openrouter and gemini, then seed 2 attempts from BEFORE their
  // respective midnight resets (still within rolling 24h!). Neither service may be blocked today.
  await sql`
    INSERT INTO budgets (service, per_minute, per_hour, per_day, note)
    VALUES ('openrouter', 20, 2, 2, 'test'), ('gemini', 20, 2, 2, 'test')
    ON CONFLICT (service) DO UPDATE SET per_minute = EXCLUDED.per_minute, per_hour = EXCLUDED.per_hour, per_day = EXCLUDED.per_day`;
  const [orSeed] = await sql<{ id: number }[]>`
    INSERT INTO receipts (logical_key, service, model, purpose, status)
    VALUES ('seed:openrouter:prior-utc-day', 'openrouter', ${OPENROUTER_MODEL}, 'test_openrouter', 'completed') RETURNING id`;
  await sql`
    INSERT INTO receipt_attempts (receipt_id, attempt, service, model, status, started_at)
    SELECT ${orSeed!.id}, i, 'openrouter', ${OPENROUTER_MODEL}, 'received',
           (date_trunc('day', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '2 hours' - (i * interval '1 minute')
    FROM generate_series(1, 2) AS i`;
  const [gmSeed] = await sql<{ id: number }[]>`
    INSERT INTO receipts (logical_key, service, model, purpose, status)
    VALUES ('seed:gemini:prior-pt-day', 'gemini', 'gemini-3.5-flash-lite', 'test_openrouter', 'completed') RETURNING id`;
  await sql`
    INSERT INTO receipt_attempts (receipt_id, attempt, service, model, status, started_at)
    SELECT ${gmSeed!.id}, i, 'gemini', 'gemini-3.5-flash-lite', 'received',
           (date_trunc('day', clock_timestamp() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles') - interval '2 hours' - (i * interval '1 minute')
    FROM generate_series(1, 2) AS i`;

  const orRes = await chatJson(opts("fresh-utc-day"));
  assert.equal(orRes.model, OPENROUTER_ROLE);
  assert.equal(hits.posts.length, 1);

  process.env.OPENROUTER_ENABLED = "false";
  const gmRes = await chatJson({ ...opts("fresh-pt-day"), model: "gemini-flash-lite" });
  assert.equal(gmRes.model, "gemini-flash-lite");
  assert.equal(hits.gemini, 1);
});

test("OpenRouter free backups preserve OPENROUTER_FALLBACK_MODELS priority order and pin quantized providers at $0", async t => {
  configure(t, {
    OPENROUTER_FALLBACK_MODELS: "nvidia/nemotron-3.5-lightning:free,nvidia/nemotron-3.5-super-vl:free",
  });
  const { hits, mock } = transport(t);
  // Primary ERNIE delisted -> falls straight to first configured backup nvidia/nemotron-3.5-lightning:free (nvidia/nvfp4).
  mock.endpoints = (model = OPENROUTER_MODEL as string) => {
    if (model === OPENROUTER_MODEL) return Response.json({ data: { id: model, endpoints: [] } });
    const route = OPENROUTER_ROUTES.find(r => r.id === model)!;
    const fixture = endpoints({
      model_id: route.id,
      tag: route.provider,
      context_length: route.context,
      max_completion_tokens: route.output,
      ...(route.schema ? {} : { supported_parameters: ["reasoning", "temperature", "max_tokens"] }),
    });
    return Response.json({ data: { ...fixture.data, id: route.id } });
  };

  const res = await chatJson(opts("lightning-free-first"));
  assert.equal(res.model, "openrouter-nemotron-lightning-free");
  assert.equal(hits.posts.length, 1);
  assert.equal(hits.posts[0]!.model, "nvidia/nemotron-3.5-lightning:free");
  assert.deepEqual(hits.posts[0]!.provider, {
    only: ["nvidia/nvfp4"],
    allow_fallbacks: false,
    require_parameters: true,
    max_price: { prompt: 0, completion: 0, request: 0 },
  });
});

test("endpoint-incompatible HTTP 400 cools only that model, falls back to the next free route, and does not burn RPD", async t => {
  configure(t, {
    OPENROUTER_FALLBACK_MODELS: "nvidia/nemotron-3.5-super-vl:free,nvidia/nemotron-3.5-lightning:free",
  });
  const { hits, mock } = transport(t);
  mock.endpoints = (model = OPENROUTER_MODEL as string) => {
    if (model === OPENROUTER_MODEL) return Response.json({ data: { id: model, endpoints: [] } });
    const route = OPENROUTER_ROUTES.find(r => r.id === model)!;
    const fixture = endpoints({
      model_id: route.id,
      tag: route.provider,
      context_length: route.context,
      max_completion_tokens: route.output,
      ...(route.schema ? {} : { supported_parameters: ["reasoning", "temperature", "max_tokens"] }),
    });
    return Response.json({ data: { ...fixture.data, id: route.id } });
  };
  mock.complete = payload => {
    if (payload.model === "nvidia/nemotron-3.5-super-vl:free") {
      return Response.json(
        { error: { message: "Reasoning is mandatory for this endpoint and cannot be disabled.", code: 400 } },
        { status: 400 },
      );
    }
    return Response.json(result("lightning-ok", 0, String(payload.model)));
  };

  const first = await chatJson(opts("incompat-400-first"));
  assert.equal(first.model, "openrouter-nemotron-lightning-free");
  assert.equal(first.data.value, "lightning-ok");
  // Second request must skip the cooled incompatible model without burning another 400.
  const second = await chatJson(opts("incompat-400-second"));
  assert.equal(second.model, "openrouter-nemotron-lightning-free");
  assert.deepEqual(hits.posts.map(p => p.model), [
    "nvidia/nemotron-3.5-super-vl:free",
    "nvidia/nemotron-3.5-lightning:free",
    "nvidia/nemotron-3.5-lightning:free",
  ]);
  // The pre-generation HTTP 400 rejection must not consume OpenRouter free RPD (only the 2 successful calls count).
  const overview = (await modelQuotaOverview()).find(row => row.provider === "openrouter");
  assert.equal(overview?.shared.used.rpd, 2);
});

test("free-tier unusable outputs keep falling back across stronger free models and Tier 4 paid instead of stopping after two weak free routes", async t => {
  configure(t, {
    OPENROUTER_MODEL: "nvidia/nemotron-3.5-lightning:free",
    OPENROUTER_FALLBACK_MODELS: "nvidia/nemotron-3-ultra-550b-a55b:free",
    GEMINI_API_KEY: "local-gemini-key",
    GEMINI_FREE_TIER_CONFIRMED: "true",
    OPENROUTER_PAID_ENABLED: "true",
    OPENROUTER_PAID_API_KEY: "local-openrouter-paid-unusable-key",
    OPENROUTER_PAID_MODEL: OPENROUTER_PAID_DEFAULT_MODEL,
  });
  t.after(() => {
    for (const key of [
      "OPENROUTER_MODEL", "GEMINI_FREE_TIER_CONFIRMED",
      "OPENROUTER_PAID_ENABLED", "OPENROUTER_PAID_API_KEY", "OPENROUTER_PAID_MODEL",
    ]) delete process.env[key];
  });

  const called: string[] = [];
  let geminiReturnsValid = true;
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    if (input === OPENROUTER_ENDPOINT + "/models") {
      return Response.json({
        data: OPENROUTER_ROUTES.map(r => ({ id: r.id, pricing: zeroPrices })),
      });
    }
    if (input.startsWith(OPENROUTER_ENDPOINT + "/models/") && input.endsWith("/endpoints")) {
      const id = input.slice((OPENROUTER_ENDPOINT + "/models/").length, -"/endpoints".length);
      const route = OPENROUTER_ROUTES.find(r => r.id === id)!;
      const fixture = endpoints({
        model_id: route.id,
        tag: route.provider,
        context_length: route.context,
        max_completion_tokens: route.output,
        ...(route.schema ? {} : { supported_parameters: ["reasoning", "temperature", "max_tokens"] }),
      });
      return Response.json({ data: { ...fixture.data, id: route.id } });
    }
    if (input === OPENROUTER_ENDPOINT + "/chat/completions") {
      const payload = JSON.parse(String(init?.body)) as { model: string };
      called.push(payload.model);
      if (payload.model === OPENROUTER_PAID_DEFAULT_MODEL) {
        return Response.json({
          id: "gen-paid-rescue",
          model: OPENROUTER_PAID_DEFAULT_MODEL,
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ value: "paid-rescued" }) } }],
          usage: { cost: 0.0005, prompt_tokens: 100, completion_tokens: 50 },
        });
      }
      // Both free OpenRouter routes return schema-invalid output (missing required `value` string).
      return Response.json({
        id: `gen-bad-${called.length}`,
        model: payload.model,
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ wrong: 123 }) } }],
        usage: { cost: 0, prompt_tokens: 100, completion_tokens: 20 },
      });
    }
    if (input.startsWith("https://generativelanguage.googleapis.com/")) {
      const payload = JSON.parse(String(init?.body)) as { model: string };
      called.push(payload.model);
      return Response.json({
        id: `gem-${called.length}`,
        model: payload.model,
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(geminiReturnsValid ? { value: "gemini-rescued" } : { wrong: 123 }) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      });
    }
    assert.fail(`Unexpected outbound URL ${input}`);
  });

  // 1. Selected OPENROUTER_MODEL (lightning) runs first without probing delisted ERNIE;
  // two free unusable outputs (lightning + ultra) now reach Gemini free instead of failing at 2.
  const freeRescue = await chatJson({ ...opts("free-unusable-rescue"), model: "openrouter-nemotron-lightning-free" });
  assert.equal(freeRescue.model, "gemini-flash-lite");
  assert.equal(freeRescue.data.value, "gemini-rescued");
  assert.deepEqual(called, [
    "nvidia/nemotron-3.5-lightning:free",
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "gemini-3.5-flash-lite",
  ]);
  assert.equal((await openRouterStatus()).model, "nvidia/nemotron-3.5-lightning:free");

  // 2. When 3 free routes return unusable output and a 4th free route is also unusable, it stops at the 4-free cap (never loops infinitely).
  called.length = 0;
  geminiReturnsValid = false;
  await assert.rejects(
    chatJson({ ...opts("free-unusable-cap"), model: "openrouter-nemotron-lightning-free" }),
    /unusable output/,
  );
  assert.equal(called.length, 4, "free unusable failovers cap at 4 attempts across distinct free routes");
  assert.equal(called.includes(OPENROUTER_PAID_DEFAULT_MODEL), false, "cap stops before calling paid after 4 consecutive unusable free outputs");
});

test("Gemini HTTP 503 server overload failures do not consume local Gemini RPD or daily budget", async t => {
  configure(t, {
    OPENROUTER_ENABLED: "false",
    GEMINI_API_KEY: "local-gemini-503-key",
    GEMINI_FREE_TIER_CONFIRMED: "true",
    GEMINI_FLASH_LITE_LIMITS: JSON.stringify({ rpm: 15, softRpm: 12, rpd: 2, softRpd: 2 }),
  });
  t.after(() => {
    for (const key of ["GEMINI_FREE_TIER_CONFIRMED", "GEMINI_FLASH_LITE_LIMITS"]) delete process.env[key];
  });

  let callIndex = 0;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    if (input.startsWith("https://generativelanguage.googleapis.com/")) {
      callIndex++;
      if (callIndex <= 2) {
        return Response.json({ error: { message: "The model is overloaded. Please try again later.", status: "UNAVAILABLE" } }, { status: 503 });
      }
      return Response.json(result(`gemini-ok-${callIndex}`, 0, "gemini-3.5-flash-lite"));
    }
    assert.fail(`Unexpected outbound URL ${input}`);
  });

  // First request hits HTTP 503 on both Gemini models (AI_MAX_RETRIES=0 in configure).
  await assert.rejects(chatJson({ ...opts("gem-503-outage"), model: "gemini-flash-lite" }), BudgetExceededError);
  assert.equal(callIndex, 2);

  // Neither 503 overload failure may burn the 2-RPD quota: both subsequent real calls still succeed.
  const first = await chatJson({ ...opts("gem-503-1"), model: "gemini-flash-lite" });
  assert.equal(first.model, "gemini-flash-lite");
  const second = await chatJson({ ...opts("gem-503-2"), model: "gemini-flash-lite" });
  assert.equal(second.model, "gemini-flash-lite");

  const quotas = await modelQuotaOverview();
  const lite = quotas.find(row => row.role === "gemini-flash-lite");
  const small = quotas.find(row => row.role === "gemini-flash-lite-small");
  assert.equal(lite?.used.rpd, 2, "only the 2 successful calls count against Gemini RPD, not the 503s");
  assert.equal(lite?.remaining.rpd, 0);
  assert.equal(small?.used.rpd, 0, "503 on gemini-flash-lite-small does not burn its RPD");
});
