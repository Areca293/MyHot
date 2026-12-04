import type { ModelPreset } from "@aihot/contracts/site-config";
import { credential } from "../config.ts";

export type ManagedProvider = "gemini" | "groq";
export type ManagedModel = ModelPreset & {
  service: ManagedProvider;
  limitsEnv: string;
  inputLimit: number;
  outputLimit: number;
};

export const GEMINI_SMALL = "gemini-flash-lite-small";
export const GEMINI_LITE = "gemini-flash-lite";
export const GEMINI_ADVANCED = "gemini-flash";
export const GROQ_ROUTINE = "groq-routine";
export const GROQ_ADVANCED = "groq-advanced";

const providers = {
  gemini: { endpoint: "https://generativelanguage.googleapis.com/v1beta/openai",
    baseUrlEnv: "GEMINI_BASE_URL", apiKeyEnv: "GEMINI_API_KEY", confirmation: "GEMINI_FREE_TIER_CONFIRMED" },
  groq: { endpoint: "https://api.groq.com/openai/v1",
    baseUrlEnv: "GROQ_BASE_URL", apiKeyEnv: "GROQ_API_KEY", confirmation: "GROQ_FREE_TIER_CONFIRMED" },
};

export const managedRouting = () => process.env.AI_ROUTING_ENABLED === "true";
export const managedFreeOnly = () => managedRouting() && process.env.AI_FREE_TIER_ONLY !== "false";

function model(service: ManagedProvider, env: [model: string, quota: string, input: string, output: string], defaultId: string,
  reasoning: { effort: string; tokens: number }): ManagedModel {
  const { baseUrlEnv, apiKeyEnv } = providers[service];
  const [modelEnv, limitsEnv, inputEnv, outputEnv] = env;
  return {
    service, limitsEnv, baseUrlEnv, apiKeyEnv,
    get model() { return process.env[modelEnv] || defaultId; },
    get inputLimit() { return aiInt(inputEnv, service === "gemini" ? 1_048_576 : 131_072); },
    get outputLimit() { return aiInt(outputEnv, 65_536); },
    jsonMode: true, vision: service === "gemini", extra: { reasoning_effort: reasoning.effort }, reasoningTokens: reasoning.tokens,
  };
}

export const MANAGED_MODELS: Record<string, ManagedModel> = {
  [GEMINI_LITE]: model("gemini", ["GEMINI_FLASH_LITE_MODEL", "GEMINI_FLASH_LITE_LIMITS", "GEMINI_FLASH_LITE_INPUT_LIMIT", "GEMINI_FLASH_LITE_OUTPUT_LIMIT"],
    "gemini-3.5-flash-lite", { effort: "minimal", tokens: 1024 }),
  [GEMINI_SMALL]: model("gemini", ["GEMINI_SMALL_MODEL", "GEMINI_SMALL_LIMITS", "GEMINI_SMALL_INPUT_LIMIT", "GEMINI_SMALL_OUTPUT_LIMIT"],
    "gemini-3.1-flash-lite", { effort: "minimal", tokens: 1024 }),
  [GEMINI_ADVANCED]: model("gemini", ["GEMINI_FLASH_MODEL", "GEMINI_FLASH_LIMITS", "GEMINI_FLASH_INPUT_LIMIT", "GEMINI_FLASH_OUTPUT_LIMIT"],
    "gemini-3.8-flash", { effort: "low", tokens: 2048 }),
  [GROQ_ROUTINE]: model("groq", ["GROQ_ROUTINE_MODEL", "GROQ_ROUTINE_LIMITS", "GROQ_ROUTINE_INPUT_LIMIT", "GROQ_ROUTINE_OUTPUT_LIMIT"],
    "openai/gpt-oss-120b", { effort: "low", tokens: 1024 }),
  [GROQ_ADVANCED]: model("groq", ["GROQ_ADVANCED_MODEL", "GROQ_ADVANCED_LIMITS", "GROQ_ADVANCED_INPUT_LIMIT", "GROQ_ADVANCED_OUTPUT_LIMIT"],
    "openai/gpt-oss-120b", { effort: "medium", tokens: 2048 }),
};

export function aiInt(name: string, fallback: number, min = 1): number {
  const value = process.env[name];
  if (!value) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min) throw new Error(`${name} must be an integer >= ${min}`);
  return number;
}

export function managedCredentials(model: ManagedModel): { baseUrl: string; apiKey: string | null } {
  const { endpoint: official, confirmation } = providers[model.service];
  const baseUrl = (credential("models", model.baseUrlEnv) ?? official).replace(/\/+$/, "");
  // Billing can only be verified in the provider console. Never send a managed key to a proxy in free-only mode.
  if (managedFreeOnly() && (process.env[confirmation] !== "true" || baseUrl !== official)) {
    return { baseUrl, apiKey: null };
  }
  const legacyGroq = model.service === "groq" && credential("models", "LLM_BASE_URL")?.replace(/\/+$/, "") === official && baseUrl === official;
  return { baseUrl, apiKey: credential("models", model.apiKeyEnv) ?? (legacyGroq ? credential("models", "LLM_API_KEY") : null) };
}

const SMALL_STEPS = new Set(["prefilter", "translateCopy"]);
const ADVANCED_PURPOSES = new Set(["report_weekly", "report_monthly"]);

export function usesAdvancedGemini(model: ModelPreset): boolean {
  return model.model === "gemini-3.8-flash"
    || (model.service === "gemini" && model.model === MANAGED_MODELS[GEMINI_ADVANCED]!.model);
}

export function managedPurposeAllowed(model: ModelPreset, purpose: string): boolean {
  return !managedRouting() || !usesAdvancedGemini(model) || ADVANCED_PURPOSES.has(purpose);
}
const INELIGIBLE_STEPS = new Set(["feedback"]); // Reader-submitted text may contain personal information.

export function managedDefault(capability: string, original: string): string {
  if (!managedRouting()) return original;
  if (original !== "default" && original !== GEMINI_ADVANCED) return original;
  if (INELIGIBLE_STEPS.has(capability)) return original;
  if (capability === "report") return GEMINI_ADVANCED;
  return SMALL_STEPS.has(capability) ? GEMINI_SMALL : GEMINI_LITE;
}

export function managedFallback(primary: string): string | undefined {
  if (process.env.AI_FALLBACK_ENABLED === "false") return undefined;
  if (primary === GEMINI_ADVANCED) return GROQ_ADVANCED;
  if (primary === GEMINI_LITE || primary === GEMINI_SMALL) return GROQ_ROUTINE;
  return undefined;
}
