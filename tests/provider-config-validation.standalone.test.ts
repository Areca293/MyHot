// Verifies resilient Fortytwo reasoning validation, unified provider config checks, and purpose registry coverage.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import {
  FORTYTWO_MODEL, FORTYTWO_PURPOSES, fortytwoBlockReason, fortytwoEffort, fortytwoPurposeAllowed, fortytwoWire,
  inspectFortytwoConfig, isFortytwoKnownPurpose,
} from "@aihot/backend/providers/fortytwo-policy";
import {
  OPENROUTER_PAID_DEFAULT_MODEL, OPENROUTER_PAID_ROLE, inspectOpenRouterPaidConfig,
  openRouterPaidBlockReason, openRouterPaidWire,
} from "@aihot/backend/providers/openrouter-paid-policy";
import { validateProviderConfig } from "@aihot/backend/providers/config-validation";

const ENV_KEYS = [
  "MODEL_CALLS_ENABLED", "AI_ROUTING_ENABLED", "AI_FREE_TIER_ONLY", "AI_PROVIDER_TIERS", "AI_MAX_RETRIES",
  "AI_BATCH_SIZE", "PREFILTER_BATCH_SIZE", "AI_BATCH_INPUT_TOKENS",
  "FORTYTWO_ENABLED", "FORTYTWO_API_KEY", "FORTYTWO_ACCOUNT_ID", "FORTYTWO_ACCOUNT_CONFIRMED",
  "FORTYTWO_PUBLIC_PURPOSES", "FORTYTWO_REASONING_EFFORT", "FORTYTWO_REASONING_BY_PURPOSE",
  "FORTYTWO_REVIEWED_INPUTS", "FORTYTWO_LIMITS", "FORTYTWO_INPUT_LIMIT", "FORTYTWO_OUTPUT_LIMIT",
  "FORTYTWO_MODEL", "FORTYTWO_BASE_URL",
  "OPENROUTER_ENABLED", "OPENROUTER_API_KEY", "OPENROUTER_WORKSPACE_CONFIRMED", "OPENROUTER_FALLBACK_MODELS",
  "OPENROUTER_LIMITS", "OPENROUTER_MAX_CONCURRENCY", "OPENROUTER_PRICE_CACHE_TTL_SECONDS",
  "OPENROUTER_INPUT_LIMIT", "OPENROUTER_OUTPUT_LIMIT", "OPENROUTER_KILL_SWITCH",
  "OPENROUTER_PAID_ENABLED", "OPENROUTER_PAID_KILL_SWITCH", "OPENROUTER_PAID_API_KEY", "OPENROUTER_PAID_BASE_URL",
  "OPENROUTER_PAID_MODEL", "OPENROUTER_PAID_PROVIDERS", "OPENROUTER_PAID_MAX_PROMPT_PRICE",
  "OPENROUTER_PAID_MAX_COMPLETION_PRICE", "OPENROUTER_PAID_MAX_REQUEST_PRICE",
  "OPENROUTER_PAID_DAILY_USD_LIMIT", "OPENROUTER_PAID_MONTHLY_USD_LIMIT",
  "OPENROUTER_PAID_REASONING_ENABLED", "OPENROUTER_PAID_STRUCTURED_OUTPUTS", "OPENROUTER_PAID_VISION",
  "OPENROUTER_PAID_LIMITS", "OPENROUTER_PAID_INPUT_LIMIT", "OPENROUTER_PAID_OUTPUT_LIMIT", "SCORE_MODEL",
  "GEMINI_API_KEY", "GEMINI_FREE_TIER_CONFIRMED", "GEMINI_SMALL_MODEL", "GEMINI_FLASH_LITE_MODEL", "GEMINI_FLASH_MODEL",
  "GEMINI_SMALL_LIMITS", "GEMINI_FLASH_LITE_LIMITS", "GEMINI_FLASH_LIMITS", "GEMINI_PROJECT_LIMITS",
  "GROQ_API_KEY", "GROQ_FREE_TIER_CONFIRMED", "GROQ_ROUTINE_MODEL", "GROQ_ADVANCED_MODEL",
  "GROQ_ROUTINE_LIMITS", "GROQ_ADVANCED_LIMITS", "GROQ_ORG_LIMITS",
  "CLOUDFLARE_ENABLED", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_WORKERS_FREE_ACCOUNT_ID",
  "CLOUDFLARE_API_KEY", "CLOUDFLARE_BILLING_API_KEY", "CLOUDFLARE_KILL_SWITCH", "CLOUDFLARE_BILLING_CACHE_TTL_SECONDS",
  "LLM_EXTRA_JSON", "LLM_REASONING_TOKENS",
] as const;

const saved = new Map(ENV_KEYS.map(key => [key, process.env[key]]));

after(() => {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function withEnv(values: Record<string, string>) {
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, values);
}

const baseFortytwoEnv = {
  MODEL_CALLS_ENABLED: "true",
  AI_ROUTING_ENABLED: "true",
  AI_FREE_TIER_ONLY: "true",
  FORTYTWO_ENABLED: "true",
  FORTYTWO_API_KEY: "ft-test-key",
  FORTYTWO_ACCOUNT_ID: "myhot-free-account",
  FORTYTWO_ACCOUNT_CONFIRMED: "true",
  FORTYTWO_PUBLIC_PURPOSES: "prefilter_article,prefilter_batch,score_article,structure_article",
};

const sampleBody = () => ({
  model: FORTYTWO_MODEL,
  messages: [{ role: "user", content: "Public AI news item." }],
  temperature: 0.2,
  max_tokens: 512,
});

test("unknown or retired keys in FORTYTWO_REASONING_BY_PURPOSE warn without blocking valid purposes", () => {
  const retired = [
    "group_article", "group_signal", "group_story", "group_card",
    "group_review", "group_story_review", "group_card_review",
  ];
  withEnv({
    ...baseFortytwoEnv,
    FORTYTWO_REASONING_BY_PURPOSE: JSON.stringify({
      prefilter_article: "none",
      score_article: "high",
      structure_article: "low",
      ...Object.fromEntries(retired.map(key => [key, "medium"])),
    }),
  });

  assert.equal(fortytwoBlockReason(), null);
  assert.equal(fortytwoEffort("prefilter_article"), "none");
  assert.equal(fortytwoEffort("prefilter_batch"), "none");
  assert.equal(fortytwoEffort("score_article"), "high");
  assert.equal(fortytwoEffort("structure_article"), "low");

  for (const purpose of ["prefilter_article", "score_article", "structure_article"] as const) {
    const wire = JSON.parse(fortytwoWire(sampleBody(), purpose, fortytwoEffort(purpose))) as { reasoning_effort: string };
    assert.equal(wire.reasoning_effort, fortytwoEffort(purpose));
  }

  const inspection = inspectFortytwoConfig();
  assert.deepEqual(inspection.unknownReasoningPurposes, retired);
  assert.deepEqual(inspection.errors, []);

  const issues = validateProviderConfig();
  assert.equal(issues.length, 1);
  assert.equal(issues[0]!.severity, "warning");
  assert.equal(issues[0]!.env, "FORTYTWO_REASONING_BY_PURPOSE");
  assert.equal(issues[0]!.code, "unknown_purposes");
  assert.deepEqual(issues[0]!.invalidKeys, retired);
});

test("invalid effort on a single known purpose isolates that purpose without breaking others", () => {
  withEnv({
    ...baseFortytwoEnv,
    FORTYTWO_REASONING_BY_PURPOSE: JSON.stringify({
      prefilter_article: "none",
      score_article: "turbo",
      structure_article: "low",
    }),
  });

  assert.equal(fortytwoBlockReason(), null);
  assert.equal(fortytwoEffort("prefilter_article"), "none");
  assert.equal(fortytwoEffort("structure_article"), "low");
  assert.equal(fortytwoEffort("score_article"), null);
  assert.throws(() => fortytwoWire(sampleBody(), "score_article", fortytwoEffort("score_article")), /reasoning effort is invalid/);

  const issues = validateProviderConfig();
  assert.ok(issues.some(issue => issue.severity === "error" && issue.env === "FORTYTWO_REASONING_BY_PURPOSE"
    && issue.code === "invalid_effort" && issue.invalidKeys?.includes("score_article")));

  // If the only approved purpose has an invalid effort, Fortytwo surfaces as blocked globally.
  process.env.FORTYTWO_PUBLIC_PURPOSES = "score_article";
  assert.equal(fortytwoBlockReason(), "invalid reasoning configuration");
});

test("malformed FORTYTWO_REASONING_BY_PURPOSE JSON blocks Fortytwo and reports an error", () => {
  for (const bad of ["{not-json", "[]", '"low"', "42"]) {
    withEnv({ ...baseFortytwoEnv, FORTYTWO_REASONING_BY_PURPOSE: bad });
    assert.equal(fortytwoEffort("prefilter_article"), null);
    assert.equal(fortytwoBlockReason(), "invalid reasoning configuration");
    const issues = validateProviderConfig();
    assert.ok(issues.some(issue => issue.severity === "error" && issue.env === "FORTYTWO_REASONING_BY_PURPOSE" && issue.code === "malformed_json"));
  }
});

test("empty or whitespace FORTYTWO_REASONING_EFFORT falls back to defaults while invalid non-empty fails closed", () => {
  withEnv({ ...baseFortytwoEnv, FORTYTWO_REASONING_EFFORT: "", FORTYTWO_REASONING_BY_PURPOSE: "   " });
  assert.equal(fortytwoBlockReason(), null);
  assert.equal(fortytwoEffort("score_article"), "medium");
  assert.equal(fortytwoEffort("prefilter_article"), "none");
  assert.deepEqual(validateProviderConfig(), []);

  withEnv({ ...baseFortytwoEnv, FORTYTWO_REASONING_EFFORT: "   " });
  assert.equal(fortytwoBlockReason(), null);
  assert.equal(fortytwoEffort("score_article"), "medium");

  withEnv({ ...baseFortytwoEnv, FORTYTWO_REASONING_EFFORT: "turbo" });
  assert.equal(fortytwoEffort("score_article"), null);
  assert.equal(fortytwoBlockReason(), "invalid reasoning configuration");
  assert.ok(validateProviderConfig().some(issue => issue.severity === "error" && issue.env === "FORTYTWO_REASONING_EFFORT"));

  // A valid per-purpose override still works even if the global fallback is misconfigured, while flagging the error.
  process.env.FORTYTWO_REASONING_BY_PURPOSE = JSON.stringify({ score_article: "medium" });
  assert.equal(fortytwoEffort("score_article"), "medium");
  assert.equal(fortytwoEffort("prefilter_article"), null);
  assert.equal(fortytwoBlockReason(), null);
  assert.ok(validateProviderConfig().some(issue => issue.severity === "error" && issue.env === "FORTYTWO_REASONING_EFFORT"));
});

test("FORTYTWO_PUBLIC_PURPOSES warns on unknown entries and blocks when zero valid purposes remain", () => {
  withEnv({ ...baseFortytwoEnv, FORTYTWO_PUBLIC_PURPOSES: "score_article, group_article, judge_feedback" });
  assert.equal(fortytwoPurposeAllowed("score_article"), true);
  assert.equal(fortytwoPurposeAllowed("group_article"), false);
  assert.equal(fortytwoPurposeAllowed("judge_feedback"), false);
  assert.equal(fortytwoBlockReason(), null);
  const partial = validateProviderConfig();
  assert.ok(partial.some(issue => issue.severity === "warning" && issue.env === "FORTYTWO_PUBLIC_PURPOSES"
    && issue.invalidKeys?.includes("group_article") && issue.invalidKeys?.includes("judge_feedback")));

  withEnv({ ...baseFortytwoEnv, FORTYTWO_PUBLIC_PURPOSES: "group_article,group_signal" });
  assert.equal(fortytwoBlockReason(), "no approved public purposes configured");
  const noneValid = validateProviderConfig();
  assert.ok(noneValid.some(issue => issue.severity === "error" && issue.env === "FORTYTWO_PUBLIC_PURPOSES" && issue.code === "no_approved_purposes"));

  withEnv({ ...baseFortytwoEnv, FORTYTWO_PUBLIC_PURPOSES: "prefilter_article,structure_article,summarize_article" });
  const paired = validateProviderConfig();
  assert.ok(paired.some(issue => issue.code === "missing_paired_purpose" && issue.invalidKeys?.includes("prefilter_batch")));
  assert.ok(paired.some(issue => issue.code === "missing_paired_purpose" && issue.invalidKeys?.includes("structure_summarize_article")));
});

test("FORTYTWO_LIMITS, capacity caps, and FORTYTWO_REVIEWED_INPUTS are validated", () => {
  withEnv({ ...baseFortytwoEnv, FORTYTWO_LIMITS: "   ", FORTYTWO_REVIEWED_INPUTS: "" });
  assert.equal(fortytwoBlockReason(), null);
  assert.ok(validateProviderConfig().some(issue => issue.severity === "warning" && issue.env === "FORTYTWO_REVIEWED_INPUTS" && issue.code === "empty_reviewed_inputs"));

  withEnv({ ...baseFortytwoEnv, FORTYTWO_REVIEWED_INPUTS: "not-a-sha256-secret-token" });
  const badFp = validateProviderConfig();
  assert.ok(badFp.some(issue => issue.severity === "warning" && issue.env === "FORTYTWO_REVIEWED_INPUTS"
    && issue.code === "invalid_fingerprints" && !issue.message.includes("not-a-sha256-secret-token")));

  withEnv({ ...baseFortytwoEnv, FORTYTWO_LIMITS: '{"hard":{"unknownMetric":5}}' });
  assert.equal(fortytwoBlockReason(), "invalid quota configuration");
  assert.ok(validateProviderConfig().some(issue => issue.severity === "error" && issue.env === "FORTYTWO_LIMITS"));

  withEnv({ ...baseFortytwoEnv, FORTYTWO_INPUT_LIMIT: "0" });
  assert.equal(fortytwoBlockReason(), "invalid quota configuration");
  assert.ok(validateProviderConfig().some(issue => issue.severity === "error" && issue.env === "FORTYTWO_INPUT_LIMIT"));
});

test("validateProviderConfig checks tiers, OpenRouter, Gemini, Groq, Cloudflare, and direct LLM settings", () => {
  withEnv({
    MODEL_CALLS_ENABLED: "true",
    AI_ROUTING_ENABLED: "true",
    AI_FREE_TIER_ONLY: "true",
    AI_PROVIDER_TIERS: "fortytwo,fortytwo;gemini,cloudflare;groq",
    OPENROUTER_ENABLED: "true",
    OPENROUTER_API_KEY: "or-key",
    OPENROUTER_WORKSPACE_CONFIRMED: "true",
    OPENROUTER_FALLBACK_MODELS: "nvidia/nemotron-3-ultra-550b-a55b:free,unknown/model:free",
    OPENROUTER_MAX_CONCURRENCY: "9",
    OPENROUTER_PRICE_CACHE_TTL_SECONDS: "999",
    GEMINI_API_KEY: "gm-key",
    GEMINI_FREE_TIER_CONFIRMED: "true",
    GEMINI_FLASH_LITE_MODEL: "gemini-paid-pro",
    CLOUDFLARE_ENABLED: "true",
    LLM_EXTRA_JSON: "[]",
    LLM_REASONING_TOKENS: "-1",
  });

  const issues = validateProviderConfig();
  const codes = new Set(issues.map(issue => `${issue.env}:${issue.code}`));
  assert.equal(codes.has("AI_PROVIDER_TIERS:invalid_tiers"), true);
  assert.equal(codes.has("OPENROUTER_FALLBACK_MODELS:unknown_models"), true);
  assert.equal(codes.has("OPENROUTER_MAX_CONCURRENCY:invalid_range"), true);
  assert.equal(codes.has("OPENROUTER_PRICE_CACHE_TTL_SECONDS:invalid_range"), true);
  assert.equal(codes.has("GEMINI_FLASH_LITE_MODEL:non_free_model"), true);
  assert.equal(codes.has("CLOUDFLARE_ENABLED:provider_blocked"), true);
  assert.equal(codes.has("LLM_EXTRA_JSON:malformed_json"), true);
  assert.equal(codes.has("LLM_REASONING_TOKENS:invalid_integer"), true);
});

test("every active non-feedback LLM purpose in backend source is registered in Fortytwo policy", () => {
  const root = path.resolve(import.meta.dirname, "../packages/backend/src");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts")) files.push(full);
    }
  };
  walk(root);

  const discovered = new Set<string>();
  const excluded = new Set(["judge_feedback"]);
  for (const file of files) {
    const content = readFileSync(file, "utf8");
    if (!/\bchat(?:Json|Translation)\s*\(/.test(content)) continue;
    for (const match of content.matchAll(/\bpurpose\s*:\s*["']([a-z0-9_]+)["']/g)) {
      const purpose = match[1]!;
      if (!excluded.has(purpose) && !purpose.startsWith("eval_")) discovered.add(purpose);
    }
    if (content.includes("purpose: `report_${kind}`")) {
      discovered.add("report_weekly");
      discovered.add("report_monthly");
    }
  }

  assert.ok(discovered.size >= 15, `expected to discover active LLM purposes, found ${discovered.size}`);
  const missing = [...discovered].filter(purpose => !isFortytwoKnownPurpose(purpose));
  assert.deepEqual(missing, [], `active LLM purposes missing from FORTYTWO_PURPOSES (${FORTYTWO_PURPOSES.join(", ")})`);
});

test("OpenRouter paid Tier 4 config validation catches shared keys, bad prices/budgets, invalid models, and direct step assignment", () => {
  withEnv({
    MODEL_CALLS_ENABLED: "true",
    AI_ROUTING_ENABLED: "true",
    AI_FREE_TIER_ONLY: "true",
    OPENROUTER_ENABLED: "true",
    OPENROUTER_API_KEY: "same-or-key",
    OPENROUTER_WORKSPACE_CONFIRMED: "true",
    OPENROUTER_PAID_ENABLED: "true",
    OPENROUTER_PAID_API_KEY: "same-or-key",
    OPENROUTER_PAID_BASE_URL: "https://proxy.example.test/v1",
    OPENROUTER_PAID_MODEL: "qwen/qwen4-35b-a3b:free",
    OPENROUTER_PAID_PROVIDERS: "deepinfra,bad provider!",
    OPENROUTER_PAID_MAX_PROMPT_PRICE: "0",
    OPENROUTER_PAID_MAX_COMPLETION_PRICE: "-1",
    OPENROUTER_PAID_DAILY_USD_LIMIT: "10",
    OPENROUTER_PAID_MONTHLY_USD_LIMIT: "5",
    OPENROUTER_PAID_REASONING_ENABLED: "yes",
    OPENROUTER_PAID_LIMITS: '{"rpm":0}',
    OPENROUTER_PAID_INPUT_LIMIT: "0",
    SCORE_MODEL: OPENROUTER_PAID_ROLE,
  });

  assert.equal(openRouterPaidBlockReason(), "paid API key must be separate from free OPENROUTER_API_KEY");
  const issues = validateProviderConfig();
  const codes = new Set(issues.map(issue => `${issue.env}:${issue.code}`));
  assert.equal(codes.has("OPENROUTER_PAID_API_KEY:shared_api_key"), true);
  assert.equal(codes.has("OPENROUTER_PAID_MODEL:invalid_model"), true);
  assert.equal(codes.has("OPENROUTER_PAID_BASE_URL:invalid_base_url"), true);
  assert.equal(codes.has("OPENROUTER_PAID_PROVIDERS:invalid_providers"), true);
  assert.equal(codes.has("OPENROUTER_PAID_MAX_PROMPT_PRICE:invalid_price"), true);
  assert.equal(codes.has("OPENROUTER_PAID_MAX_COMPLETION_PRICE:invalid_price"), true);
  assert.equal(codes.has("OPENROUTER_PAID_MONTHLY_USD_LIMIT:invalid_budget_range"), true);
  assert.equal(codes.has("OPENROUTER_PAID_REASONING_ENABLED:invalid_boolean"), true);
  assert.equal(codes.has("OPENROUTER_PAID_LIMITS:invalid_limits"), true);
  assert.equal(codes.has("OPENROUTER_PAID_INPUT_LIMIT:invalid_integer"), true);
  assert.equal(codes.has("SCORE_MODEL:fallback_only_role"), true);

  withEnv({
    MODEL_CALLS_ENABLED: "true",
    AI_ROUTING_ENABLED: "true",
    AI_FREE_TIER_ONLY: "true",
    OPENROUTER_ENABLED: "true",
    OPENROUTER_API_KEY: "free-or-key",
    OPENROUTER_WORKSPACE_CONFIRMED: "true",
    OPENROUTER_PAID_ENABLED: "true",
    OPENROUTER_PAID_API_KEY: "paid-or-key",
    OPENROUTER_PAID_PROVIDERS: "deepinfra,together",
    OPENROUTER_PAID_MAX_PROMPT_PRICE: "0.4",
    OPENROUTER_PAID_MAX_COMPLETION_PRICE: "1.6",
    OPENROUTER_PAID_DAILY_USD_LIMIT: "0.5",
    OPENROUTER_PAID_MONTHLY_USD_LIMIT: "5",
  });
  assert.equal(openRouterPaidBlockReason(), null);
  assert.deepEqual(validateProviderConfig(), []);
  const { config } = inspectOpenRouterPaidConfig();
  assert.equal(config.model, OPENROUTER_PAID_DEFAULT_MODEL);
  const wire = JSON.parse(openRouterPaidWire({
    model: config.model,
    messages: [{ role: "user", content: "hello" }],
    temperature: 0.2,
    max_tokens: 512,
  }, config));
  assert.equal(wire.stream, false);
  assert.deepEqual(wire.reasoning, { enabled: false });
  assert.deepEqual(wire.provider, {
    only: ["deepinfra", "together"],
    allow_fallbacks: false,
    require_parameters: true,
    max_price: { prompt: 0.4, completion: 1.6, request: 0 },
  });
  assert.throws(() => openRouterPaidWire({
    model: config.model,
    messages: [{ role: "user", content: "hello" }],
    temperature: 0.2,
    max_tokens: 512,
    provider: { max_price: { prompt: 99 } },
  }, config));
});
