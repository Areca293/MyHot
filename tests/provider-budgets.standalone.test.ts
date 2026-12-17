// Verifies that paid request budget defaults derive accurately from configured providers and .env quota vars.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { envProviderBudgets } from "@aihot/backend/providers/budgets";

const ENV_KEYS = [
  "FORTYTWO_ENABLED", "FORTYTWO_API_KEY", "FORTYTWO_LIMITS",
  "OPENROUTER_ENABLED", "OPENROUTER_API_KEY", "OPENROUTER_LIMITS",
  "OPENROUTER_PAID_ENABLED", "OPENROUTER_PAID_API_KEY", "OPENROUTER_PAID_LIMITS",
  "GEMINI_API_KEY", "GEMINI_SMALL_MODEL", "GEMINI_SMALL_LIMITS", "GEMINI_FLASH_LITE_MODEL", "GEMINI_FLASH_LITE_LIMITS", "GEMINI_FLASH_MODEL", "GEMINI_FLASH_LIMITS", "GEMINI_PROJECT_LIMITS",
  "CLOUDFLARE_ENABLED", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_KEY", "CLOUDFLARE_DAILY_NEURON_LIMIT", "CLOUDFLARE_SOFT_NEURON_LIMIT",
  "GROQ_API_KEY", "GROQ_ROUTINE_MODEL", "GROQ_ROUTINE_LIMITS", "GROQ_ADVANCED_MODEL", "GROQ_ADVANCED_LIMITS", "GROQ_ORG_LIMITS",
  "LLM_API_KEY", "LLM_BASE_URL",
  "WEIR_ENABLED", "WEIR_API_KEY", "WEIR_DAILY_CREDIT_LIMIT",
  "BRIGHTDATA_ENABLED", "BRIGHTDATA_API_KEY", "BRIGHTDATA_DAILY_RECORD_LIMIT", "BRIGHTDATA_BILLING_API_KEY",
] as const;

const saved = new Map(ENV_KEYS.map((k) => [k, process.env[k]]));

after(() => {
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function clearAll() {
  for (const k of ENV_KEYS) delete process.env[k];
}

test("envProviderBudgets maps configured providers and .env quota variables in operator order", () => {
  clearAll();
  process.env.FORTYTWO_ENABLED = "true";
  process.env.FORTYTWO_API_KEY = "ft-key";
  process.env.FORTYTWO_LIMITS = JSON.stringify({ hard: { rpm: 10, rph: 250 } });
  process.env.OPENROUTER_ENABLED = "true";
  process.env.OPENROUTER_API_KEY = "or-key";
  process.env.OPENROUTER_LIMITS = JSON.stringify({ rpm: 20, rpd: 1000, softRpm: 18, softRpd: 999 });
  process.env.GEMINI_API_KEY = "gm-key";
  process.env.GEMINI_SMALL_MODEL = "gemini-3.1-flash-lite";
  process.env.GEMINI_SMALL_LIMITS = JSON.stringify({ rpm: 15, rpd: 500 });
  process.env.GEMINI_FLASH_LITE_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_FLASH_LITE_LIMITS = JSON.stringify({ rpm: 15, rpd: 500 });
  process.env.GEMINI_FLASH_MODEL = "gemini-3.8-flash";
  process.env.GEMINI_FLASH_LIMITS = JSON.stringify({ rpm: 3, rpd: 6 });
  process.env.CLOUDFLARE_ENABLED = "true";
  process.env.CLOUDFLARE_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
  process.env.CLOUDFLARE_API_KEY = "cf-key";
  process.env.CLOUDFLARE_DAILY_NEURON_LIMIT = "10000";
  process.env.CLOUDFLARE_SOFT_NEURON_LIMIT = "9900";
  process.env.GROQ_API_KEY = "gq-key";
  process.env.GROQ_ROUTINE_MODEL = "openai/gpt-oss-120b";
  process.env.GROQ_ROUTINE_LIMITS = JSON.stringify({ rpm: 30, rpd: 1000 });
  process.env.GROQ_ADVANCED_MODEL = "openai/gpt-oss-120b";
  process.env.GROQ_ADVANCED_LIMITS = JSON.stringify({ rpm: 30, rpd: 1000 });
  process.env.LLM_API_KEY = "gq-key";
  process.env.LLM_BASE_URL = "https://api.groq.com/openai/v1";
  process.env.WEIR_ENABLED = "true";
  process.env.WEIR_API_KEY = "weir-key";
  process.env.WEIR_DAILY_CREDIT_LIMIT = "140";
  process.env.BRIGHTDATA_ENABLED = "true";
  process.env.BRIGHTDATA_API_KEY = "bd-key";
  process.env.BRIGHTDATA_DAILY_RECORD_LIMIT = "140";

  const budgets = envProviderBudgets();
  assert.deepEqual(budgets, [
    { operator: "fortytwo", service: "fortytwo", perMinute: 10, perHour: 250, perDay: 6000 },
    { operator: "openrouter", service: "openrouter", perMinute: 20, perHour: 1000, perDay: 1000 },
    { operator: "gemini", service: "gemini", perMinute: 33, perHour: 1006, perDay: 1006 },
    { operator: "cloudflare", service: "cloudflare", perMinute: 30, perHour: 300, perDay: 1000 },
    { operator: "groq", service: "groq", perMinute: 30, perHour: 1000, perDay: 1000 },
    { operator: "weir", service: "twitter-weir", perMinute: 30, perHour: 140, perDay: 140 },
    { operator: "brightdata", service: "twitter-brightdata", perMinute: 30, perHour: 140, perDay: 140 },
  ]);
});

test("envProviderBudgets applies project/org caps and excludes unconfigured providers", () => {
  clearAll();
  process.env.GEMINI_API_KEY = "gm-key";
  process.env.GEMINI_SMALL_LIMITS = JSON.stringify({ rpm: 15, rpd: 500 });
  process.env.GEMINI_FLASH_LITE_LIMITS = JSON.stringify({ rpm: 15, rpd: 500 });
  process.env.GEMINI_FLASH_LIMITS = JSON.stringify({ rpm: 3, rpd: 6 });
  process.env.GEMINI_PROJECT_LIMITS = JSON.stringify({ rpm: 20, rpd: 400 });

  const budgets = envProviderBudgets();
  assert.deepEqual(budgets, [
    { operator: "gemini", service: "gemini", perMinute: 20, perHour: 400, perDay: 400 },
  ]);

  process.env.OPENROUTER_PAID_ENABLED = "true";
  process.env.OPENROUTER_PAID_API_KEY = "or-paid-key";
  process.env.OPENROUTER_PAID_LIMITS = JSON.stringify({ rpm: 15, rpd: 300 });
  assert.deepEqual(envProviderBudgets(), [
    { operator: "gemini", service: "gemini", perMinute: 20, perHour: 400, perDay: 400 },
    { operator: "openrouter_paid", service: "openrouter_paid", perMinute: 15, perHour: 300, perDay: 300 },
  ]);
});
