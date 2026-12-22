// Pure, offline validation of AI provider and routing environment configuration.
// Used at worker startup, by `scripts/ai-usage.ts --check-config`, and by diagnostic tests.
import { credential, modelCallsEnabled } from "../config.ts";
import { cloudflareBlockReason, cloudflareTranslationEnabled } from "./cloudflare.ts";
import { aiInt, FREE_MODEL_IDS, managedFreeOnly, managedTiers } from "./model-config.ts";
import { readModelQuotaLimits } from "./model-quota.ts";
import { openRouterBlockReason, openRouterConfigured, unknownOpenRouterBackups } from "./openrouter-policy.ts";
import {
  inspectOpenRouterPaidConfig, openRouterPaidBlockReason, openRouterPaidConfigured, OPENROUTER_PAID_ROLE,
} from "./openrouter-paid-policy.ts";

export interface ProviderConfigIssue {
  severity: "error" | "warning";
  provider: "routing" | "openrouter" | "openrouter_paid" | "gemini" | "groq" | "cloudflare" | "llm";
  env: string;
  code: string;
  message: string;
  invalidKeys?: string[];
}

function checkIntEnv(
  issues: ProviderConfigIssue[],
  provider: ProviderConfigIssue["provider"],
  env: string,
  min = 1,
  max?: number,
) {
  const raw = process.env[env];
  if (raw === undefined || raw === "") return;
  try {
    const value = aiInt(env, min, min);
    if (max !== undefined && value > max) {
      issues.push({ severity: "error", provider, env, code: "invalid_range", message: `${env} must be an integer between ${min} and ${max}` });
    }
  } catch (error) {
    issues.push({ severity: "error", provider, env, code: "invalid_integer", message: error instanceof Error ? error.message : String(error) });
  }
}

function checkQuotaEnv(issues: ProviderConfigIssue[], provider: ProviderConfigIssue["provider"], env: string) {
  const raw = process.env[env];
  if (raw === undefined || raw.trim() === "") return;
  try {
    readModelQuotaLimits(env);
  } catch (error) {
    issues.push({ severity: "error", provider, env, code: "invalid_limits", message: error instanceof Error ? error.message : String(error) });
  }
}

function onlyModelCallsOff(reason: string | null) {
  return reason === "managed free-only routing is required"
    && !modelCallsEnabled()
    && process.env.AI_ROUTING_ENABLED === "true"
    && process.env.AI_FREE_TIER_ONLY !== "false";
}

function onlyModelCallsOffPaid(reason: string | null) {
  return reason === "managed routing and model calls are required"
    && !modelCallsEnabled()
    && process.env.AI_ROUTING_ENABLED === "true";
}

const STEP_MODEL_ENVS = [
  "PREFILTER_MODEL", "SCORE_MODEL", "UNDERSTAND_MODEL", "SUMMARIZE_MODEL", "WORDING_MODEL", "STRUCTURE_MODEL",
  "GROUP_MODEL", "DIGEST_MODEL", "REPORT_MODEL", "TRANSLATE_MODEL", "TRANSLATE_COPY_MODEL", "FEEDBACK_MODEL",
] as const;

const OPENROUTER_PAID_ENVS = [
  "OPENROUTER_PAID_ENABLED", "OPENROUTER_PAID_KILL_SWITCH", "OPENROUTER_PAID_API_KEY", "OPENROUTER_PAID_BASE_URL",
  "OPENROUTER_PAID_MODEL", "OPENROUTER_PAID_PROVIDERS", "OPENROUTER_PAID_MAX_PROMPT_PRICE",
  "OPENROUTER_PAID_MAX_COMPLETION_PRICE", "OPENROUTER_PAID_MAX_REQUEST_PRICE",
  "OPENROUTER_PAID_DAILY_USD_LIMIT", "OPENROUTER_PAID_MONTHLY_USD_LIMIT",
  "OPENROUTER_PAID_REASONING_ENABLED", "OPENROUTER_PAID_STRUCTURED_OUTPUTS", "OPENROUTER_PAID_VISION",
  "OPENROUTER_PAID_LIMITS", "OPENROUTER_PAID_INPUT_LIMIT", "OPENROUTER_PAID_OUTPUT_LIMIT",
] as const;
/** Validates active provider and routing env vars without touching the database or network. */
export function validateProviderConfig(): ProviderConfigIssue[] {
  const issues: ProviderConfigIssue[] = [];

  // 1. Routing and batch sizing
  if (process.env.AI_PROVIDER_TIERS) {
    try {
      managedTiers();
    } catch (error) {
      issues.push({
        severity: "error", provider: "routing", env: "AI_PROVIDER_TIERS", code: "invalid_tiers",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  checkIntEnv(issues, "routing", "AI_MAX_RETRIES", 0);
  checkIntEnv(issues, "routing", "AI_BATCH_SIZE", 1);
  checkIntEnv(issues, "routing", "PREFILTER_BATCH_SIZE", 1);
  checkIntEnv(issues, "routing", "AI_BATCH_INPUT_TOKENS", 1);

  // 2. OpenRouter
  const unknownBackups = unknownOpenRouterBackups();
  if (unknownBackups.length) {
    issues.push({
      severity: "warning", provider: "openrouter", env: "OPENROUTER_FALLBACK_MODELS", code: "unknown_models",
      message: `OPENROUTER_FALLBACK_MODELS ignores unrecognized backup model(s): ${unknownBackups.join(", ")}`,
      invalidKeys: unknownBackups,
    });
  }
  checkQuotaEnv(issues, "openrouter", "OPENROUTER_LIMITS");
  checkIntEnv(issues, "openrouter", "OPENROUTER_MAX_CONCURRENCY", 1, 3);
  checkIntEnv(issues, "openrouter", "OPENROUTER_PRICE_CACHE_TTL_SECONDS", 1, 300);
  checkIntEnv(issues, "openrouter", "OPENROUTER_INPUT_LIMIT", 1);
  checkIntEnv(issues, "openrouter", "OPENROUTER_OUTPUT_LIMIT", 1);
  if (openRouterConfigured()) {
    const block = openRouterBlockReason();
    if (block && !onlyModelCallsOff(block)) {
      issues.push({
        severity: "error", provider: "openrouter", env: "OPENROUTER_ENABLED", code: "provider_blocked",
        message: `OpenRouter is enabled but blocked: ${block}`,
      });
    }
  }

  // 3b. OpenRouter Paid Tier 4 Fallback
  for (const stepEnv of STEP_MODEL_ENVS) {
    if (process.env[stepEnv]?.trim() === OPENROUTER_PAID_ROLE) {
      issues.push({
        severity: "error", provider: "openrouter_paid", env: stepEnv, code: "fallback_only_role",
        message: `${stepEnv} cannot select "${OPENROUTER_PAID_ROLE}" as a primary model; it is strictly reserved as Tier 4 overflow fallback`,
      });
    }
  }
  const openRouterPaidTouched = openRouterPaidConfigured()
    || OPENROUTER_PAID_ENVS.some(name => name !== "OPENROUTER_PAID_ENABLED" && name !== "OPENROUTER_PAID_KILL_SWITCH" && Boolean(process.env[name]?.trim()));
  if (openRouterPaidTouched) {
    const paid = inspectOpenRouterPaidConfig();
    if (paid.sharedFreeKey) {
      issues.push({
        severity: "error", provider: "openrouter_paid", env: "OPENROUTER_PAID_API_KEY", code: "shared_api_key",
        message: "OPENROUTER_PAID_API_KEY must not be identical to free OPENROUTER_API_KEY",
      });
    }
    if (paid.invalidModel) {
      issues.push({
        severity: "error", provider: "openrouter_paid", env: "OPENROUTER_PAID_MODEL", code: "invalid_model",
        message: `OPENROUTER_PAID_MODEL="${paid.invalidModel}" must be an exact paid model ID (e.g. qwen/qwen4-35b-a3b) without :free, :online, or openrouter/ meta-router`,
      });
    }
    if (paid.invalidBaseUrl) {
      issues.push({
        severity: "error", provider: "openrouter_paid", env: "OPENROUTER_PAID_BASE_URL", code: "invalid_base_url",
        message: "OPENROUTER_PAID_BASE_URL must match the official OpenRouter endpoint https://openrouter.ai/api/v1",
      });
    }
    if (paid.invalidProviders.length) {
      issues.push({
        severity: "error", provider: "openrouter_paid", env: "OPENROUTER_PAID_PROVIDERS", code: "invalid_providers",
        message: `OPENROUTER_PAID_PROVIDERS contains invalid provider slug(s): ${paid.invalidProviders.join(", ")}`,
        invalidKeys: paid.invalidProviders,
      });
    }
    for (const item of paid.invalidNumbers) {
      issues.push({
        severity: "error", provider: "openrouter_paid", env: item.env,
        code: item.env.includes("USD_LIMIT") ? "invalid_budget" : "invalid_price",
        message: item.message,
      });
    }
    if (paid.budgetOrderInvalid) {
      issues.push({
        severity: "error", provider: "openrouter_paid", env: "OPENROUTER_PAID_MONTHLY_USD_LIMIT", code: "invalid_budget_range",
        message: "OPENROUTER_PAID_MONTHLY_USD_LIMIT must be greater than or equal to OPENROUTER_PAID_DAILY_USD_LIMIT",
      });
    }
    for (const envName of paid.invalidBooleans) {
      issues.push({
        severity: "error", provider: "openrouter_paid", env: envName, code: "invalid_boolean",
        message: `${envName} must be "true" or "false"`,
      });
    }
    for (const envName of paid.invalidCapacityEnv) {
      issues.push({
        severity: "error", provider: "openrouter_paid", env: envName, code: "invalid_integer",
        message: `${envName} must be an integer >= 1`,
      });
    }
    checkQuotaEnv(issues, "openrouter_paid", "OPENROUTER_PAID_LIMITS");
    if (openRouterPaidConfigured()) {
      const block = openRouterPaidBlockReason();
      const alreadyReported = block === "paid API key must be separate from free OPENROUTER_API_KEY"
        || block === "only the official OpenRouter endpoint is allowed"
        || block === "invalid paid model ID"
        || block === "invalid provider restriction list"
        || block === "invalid price or USD budget limits"
        || block === "invalid paid route configuration";
      if (block && !alreadyReported && !onlyModelCallsOffPaid(block)) {
        issues.push({
          severity: "error", provider: "openrouter_paid", env: "OPENROUTER_PAID_ENABLED", code: "provider_blocked",
          message: `OpenRouter paid fallback is enabled but blocked: ${block}`,
        });
      }
    }
  }

  // 4. Gemini and Groq
  for (const env of ["GEMINI_SMALL_LIMITS", "GEMINI_FLASH_LITE_LIMITS", "GEMINI_FLASH_LIMITS", "GEMINI_PROJECT_LIMITS"] as const) {
    checkQuotaEnv(issues, "gemini", env);
  }
  for (const env of [
    "GEMINI_SMALL_INPUT_LIMIT", "GEMINI_SMALL_OUTPUT_LIMIT",
    "GEMINI_FLASH_LITE_INPUT_LIMIT", "GEMINI_FLASH_LITE_OUTPUT_LIMIT",
    "GEMINI_FLASH_INPUT_LIMIT", "GEMINI_FLASH_OUTPUT_LIMIT",
  ] as const) {
    checkIntEnv(issues, "gemini", env, 1);
  }
  for (const env of ["GROQ_ROUTINE_LIMITS", "GROQ_ADVANCED_LIMITS", "GROQ_ORG_LIMITS"] as const) {
    checkQuotaEnv(issues, "groq", env);
  }
  for (const env of [
    "GROQ_ROUTINE_INPUT_LIMIT", "GROQ_ROUTINE_OUTPUT_LIMIT",
    "GROQ_ADVANCED_INPUT_LIMIT", "GROQ_ADVANCED_OUTPUT_LIMIT",
  ] as const) {
    checkIntEnv(issues, "groq", env, 1);
  }
  if (managedFreeOnly()) {
    if (credential("models", "GEMINI_API_KEY")) {
      if (process.env.GEMINI_FREE_TIER_CONFIRMED !== "true") {
        issues.push({
          severity: "warning", provider: "gemini", env: "GEMINI_FREE_TIER_CONFIRMED", code: "unconfirmed_free_tier",
          message: "GEMINI_API_KEY is set in free-only mode, but GEMINI_FREE_TIER_CONFIRMED is not true",
        });
      }
      for (const env of ["GEMINI_SMALL_MODEL", "GEMINI_FLASH_LITE_MODEL", "GEMINI_FLASH_MODEL"] as const) {
        const modelId = process.env[env]?.trim();
        if (modelId && !(FREE_MODEL_IDS.gemini as readonly string[]).includes(modelId)) {
          issues.push({
            severity: "error", provider: "gemini", env, code: "non_free_model",
            message: `${env}="${modelId}" is not in the free-tier Gemini allowlist (${FREE_MODEL_IDS.gemini.join(", ")})`,
          });
        }
      }
    }
    if (credential("models", "GROQ_API_KEY")) {
      if (process.env.GROQ_FREE_TIER_CONFIRMED !== "true") {
        issues.push({
          severity: "warning", provider: "groq", env: "GROQ_FREE_TIER_CONFIRMED", code: "unconfirmed_free_tier",
          message: "GROQ_API_KEY is set in free-only mode, but GROQ_FREE_TIER_CONFIRMED is not true",
        });
      }
      for (const env of ["GROQ_ROUTINE_MODEL", "GROQ_ADVANCED_MODEL"] as const) {
        const modelId = process.env[env]?.trim();
        if (modelId && !(FREE_MODEL_IDS.groq as readonly string[]).includes(modelId)) {
          issues.push({
            severity: "error", provider: "groq", env, code: "non_free_model",
            message: `${env}="${modelId}" is not in the free-tier Groq allowlist (${FREE_MODEL_IDS.groq.join(", ")})`,
          });
        }
      }
    }
  }

  // 5. Cloudflare
  if (cloudflareTranslationEnabled()) {
    const block = cloudflareBlockReason();
    if (block && block !== "kill switch") {
      issues.push({
        severity: "error", provider: "cloudflare", env: "CLOUDFLARE_ENABLED", code: "provider_blocked",
        message: `Cloudflare translation is enabled but blocked: ${block}`,
      });
    }
  }
  checkIntEnv(issues, "cloudflare", "CLOUDFLARE_BILLING_CACHE_TTL_SECONDS", 1);

  // 6. Direct LLM
  const rawExtra = process.env.LLM_EXTRA_JSON?.trim();
  if (rawExtra) {
    try {
      const parsed: unknown = JSON.parse(rawExtra);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        issues.push({
          severity: "error", provider: "llm", env: "LLM_EXTRA_JSON", code: "malformed_json",
          message: "LLM_EXTRA_JSON must be a JSON object",
        });
      }
    } catch {
      issues.push({
        severity: "error", provider: "llm", env: "LLM_EXTRA_JSON", code: "malformed_json",
        message: "LLM_EXTRA_JSON must be a JSON object",
      });
    }
  }
  checkIntEnv(issues, "llm", "LLM_REASONING_TOKENS", 0);

  return issues;
}
