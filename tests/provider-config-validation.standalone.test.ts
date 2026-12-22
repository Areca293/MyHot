// Verifies unified provider config checks and OpenRouter paid Tier 4 safety rules.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  OPENROUTER_PAID_DEFAULT_MODEL, OPENROUTER_PAID_ROLE, inspectOpenRouterPaidConfig,
  openRouterPaidBlockReason, openRouterPaidWire,
} from "@aihot/backend/providers/openrouter-paid-policy";
import { validateProviderConfig } from "@aihot/backend/providers/config-validation";

const ENV_KEYS = [
  "MODEL_CALLS_ENABLED", "AI_ROUTING_ENABLED", "AI_FREE_TIER_ONLY", "AI_PROVIDER_TIERS", "AI_MAX_RETRIES",
  "AI_BATCH_SIZE", "PREFILTER_BATCH_SIZE", "AI_BATCH_INPUT_TOKENS",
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

test("validateProviderConfig checks tiers, OpenRouter, Gemini, Groq, Cloudflare, and direct LLM settings", () => {
  withEnv({
    MODEL_CALLS_ENABLED: "true",
    AI_ROUTING_ENABLED: "true",
    AI_FREE_TIER_ONLY: "true",
    AI_PROVIDER_TIERS: "openrouter,openrouter;gemini,cloudflare;groq",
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
