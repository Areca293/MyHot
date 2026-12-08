import type { ModelPreset } from "@aihot/contracts/site-config";
import { credential } from "../config.ts";
import { enabledOpenRouterBackups, OPENROUTER_ENDPOINT, OPENROUTER_ROLE, OPENROUTER_ROUTES, openRouterBlockReason, openRouterKey } from "./openrouter-policy.ts";

export type ManagedProvider = "gemini" | "groq" | "openrouter";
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
export const managedFreeOnly = () => process.env.OPENROUTER_ENABLED === "true"
  || (managedRouting() && process.env.AI_FREE_TIER_ONLY !== "false");

function model(service: Exclude<ManagedProvider, "openrouter">, env: [model: string, quota: string, input: string, output: string], defaultId: string,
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
  ...Object.fromEntries(OPENROUTER_ROUTES.map(route => [route.role, {
    service: "openrouter", model: route.id, limitsEnv: "OPENROUTER_LIMITS",
    baseUrlEnv: "OPENROUTER_BASE_URL", apiKeyEnv: "OPENROUTER_API_KEY", jsonMode: true, vision: false,
    get inputLimit() { return Math.min(aiInt("OPENROUTER_INPUT_LIMIT", route.context), route.context); },
    get outputLimit() { return Math.min(aiInt("OPENROUTER_OUTPUT_LIMIT", route.output), route.output); },
  } satisfies ManagedModel])),
};

export function aiInt(name: string, fallback: number, min = 1): number {
  const value = process.env[name];
  if (!value) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min) throw new Error(`${name} must be an integer >= ${min}`);
  return number;
}

export function managedCredentials(model: ManagedModel, freeOnly = managedFreeOnly()): { baseUrl: string; apiKey: string | null } {
  if (model.service === "openrouter") {
    const enabled = OPENROUTER_ROUTES[0].id === model.model || enabledOpenRouterBackups().some(route => route.id === model.model);
    return { baseUrl: OPENROUTER_ENDPOINT, apiKey: enabled && !openRouterBlockReason() ? openRouterKey() : null };
  }
  const { endpoint: official, confirmation } = providers[model.service];
  const baseUrl = (credential("models", model.baseUrlEnv) ?? official).replace(/\/+$/, "");
  // Billing can only be verified in the provider console. Never send a managed key to a proxy in free-only mode.
  const freeModels = model.service === "gemini" ? ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3.8-flash"]
    : ["openai/gpt-oss-20b", "openai/gpt-oss-120b"];
  if (freeOnly && (process.env[confirmation] !== "true" || baseUrl !== official || !freeModels.includes(model.model))) {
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
  if (prefersOpenRouter()) return OPENROUTER_ROLE;
  return SMALL_STEPS.has(capability) ? GEMINI_SMALL : GEMINI_LITE;
}

function prefersOpenRouter(): boolean {
  return process.env.AI_PRIMARY_PROVIDER === "openrouter" && !openRouterBlockReason();
}

/** Leave the existing provider order alone for routes that do not involve OpenRouter. */
export function openRouterFallbacks(primary: string, preferred?: string): string[] | undefined {
  const backups = enabledOpenRouterBackups().map(route => route.role);
  const defaults = MANAGED_MODELS[primary]?.service === "openrouter" ? [...backups, GEMINI_LITE, GROQ_ROUTINE, GEMINI_SMALL]
    : primary === GEMINI_ADVANCED && prefersOpenRouter() ? [OPENROUTER_ROLE, ...backups, GROQ_ADVANCED, GEMINI_LITE, GEMINI_SMALL]
    : preferred && MANAGED_MODELS[preferred]?.service === "openrouter" ? [preferred, ...backups, GROQ_ROUTINE, GEMINI_LITE, GEMINI_SMALL] : undefined;
  if (!defaults || process.env.AI_FALLBACK_ENABLED === "false") return defaults && [];
  return preferred && Object.hasOwn(MANAGED_MODELS, preferred) ? [...new Set([preferred, ...defaults])] : defaults;
}

const fallbacks: Record<string, string[]> = {
  [GEMINI_SMALL]: [GROQ_ROUTINE, GEMINI_LITE],
  [GEMINI_LITE]: [GROQ_ROUTINE, GEMINI_SMALL],
  [GROQ_ROUTINE]: [GEMINI_LITE, GEMINI_SMALL],
  [GEMINI_ADVANCED]: [GROQ_ADVANCED, GEMINI_LITE, GEMINI_SMALL],
  [GROQ_ADVANCED]: [GEMINI_ADVANCED, GEMINI_LITE, GEMINI_SMALL],
};

export function managedFallbacks(primary: string, preferred?: string): string[] {
  const openRouter = openRouterFallbacks(primary, preferred);
  if (openRouter) return openRouter;
  const defaults = process.env.AI_FALLBACK_ENABLED === "false" ? [] : fallbacks[primary] ?? [];
  return preferred && preferred !== defaults[0] ? [preferred] : defaults;
}

export function managedFallback(primary: string): string | undefined {
  return managedFallbacks(primary)[0];
}
