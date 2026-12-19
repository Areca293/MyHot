import type { ModelPreset } from "@aihot/contracts/site-config";
import { credential } from "../config.ts";
import { CLOUDFLARE_ROLE, cloudflareTranslationEnabled, cloudflareTranslationPurpose } from "./cloudflare-policy.ts";
import { FORTYTWO_CONTEXT, FORTYTWO_ENDPOINT, FORTYTWO_MODEL, FORTYTWO_OUTPUT, FORTYTWO_ROLE, fortytwoBlockReason, fortytwoEnabled, fortytwoKey, fortytwoPurposeAllowed } from "./fortytwo-policy.ts";
import { enabledOpenRouterBackups, OPENROUTER_ENDPOINT, OPENROUTER_ROUTES, openRouterBlockReason, openRouterKey, primaryOpenRouterRoute } from "./openrouter-policy.ts";
import {
  OPENROUTER_PAID_ROLE, OPENROUTER_PAID_SERVICE, openRouterPaidBlockReason, openRouterPaidInputLimit,
  openRouterPaidKey, openRouterPaidModel, openRouterPaidOutputLimit, openRouterPaidVision,
} from "./openrouter-paid-policy.ts";

export type ManagedProvider = "gemini" | "groq" | "openrouter" | "fortytwo" | "openrouter_paid";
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
export const managedFreeOnly = () => process.env.OPENROUTER_ENABLED === "true" || fortytwoEnabled()
  || (managedRouting() && process.env.AI_FREE_TIER_ONLY !== "false");

function model(service: "gemini" | "groq", env: [model: string, quota: string, input: string, output: string], defaultId: string,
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
  [FORTYTWO_ROLE]: {
    service: "fortytwo", model: FORTYTWO_MODEL, limitsEnv: "FORTYTWO_LIMITS",
    baseUrlEnv: "FORTYTWO_BASE_URL", apiKeyEnv: "FORTYTWO_API_KEY", jsonMode: true, vision: false,
    get inputLimit() { return Math.min(aiInt("FORTYTWO_INPUT_LIMIT", FORTYTWO_CONTEXT), FORTYTWO_CONTEXT); },
    get outputLimit() { return Math.min(aiInt("FORTYTWO_OUTPUT_LIMIT", FORTYTWO_OUTPUT), FORTYTWO_OUTPUT); },
  },
  ...Object.fromEntries(OPENROUTER_ROUTES.map(route => [route.role, {
    service: "openrouter", model: route.id, limitsEnv: "OPENROUTER_LIMITS",
    baseUrlEnv: "OPENROUTER_BASE_URL", apiKeyEnv: "OPENROUTER_API_KEY", jsonMode: true, vision: false,
    get inputLimit() { return Math.min(aiInt("OPENROUTER_INPUT_LIMIT", route.context), route.context); },
    get outputLimit() { return Math.min(aiInt("OPENROUTER_OUTPUT_LIMIT", route.output), route.output); },
  } satisfies ManagedModel])),
  [OPENROUTER_PAID_ROLE]: {
    service: OPENROUTER_PAID_SERVICE, limitsEnv: "OPENROUTER_PAID_LIMITS",
    baseUrlEnv: "OPENROUTER_PAID_BASE_URL", apiKeyEnv: "OPENROUTER_PAID_API_KEY", jsonMode: true,
    get model() { return openRouterPaidModel(); },
    get vision() { return openRouterPaidVision(); },
    get inputLimit() { return openRouterPaidInputLimit(); },
    get outputLimit() { return openRouterPaidOutputLimit(); },
  },
};

export function isFallbackOnlyRole(role: string): boolean {
  return role === OPENROUTER_PAID_ROLE;
}

export function aiInt(name: string, fallback: number, min = 1): number {
  const value = process.env[name];
  if (!value) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min) throw new Error(`${name} must be an integer >= ${min}`);
  return number;
}

export const FREE_MODEL_IDS = {
  gemini: ["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3.8-flash"],
  groq: ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
} as const;

export function managedCredentials(model: ManagedModel, freeOnly = managedFreeOnly()): { baseUrl: string; apiKey: string | null } {
  if (model.service === "fortytwo") return { baseUrl: FORTYTWO_ENDPOINT, apiKey: fortytwoBlockReason() ? null : fortytwoKey() };
  if (model.service === "openrouter") {
    const enabled = primaryOpenRouterRoute().id === model.model || enabledOpenRouterBackups().some(route => route.id === model.model);
    return { baseUrl: OPENROUTER_ENDPOINT, apiKey: enabled && !openRouterBlockReason() ? openRouterKey() : null };
  }
  if (model.service === OPENROUTER_PAID_SERVICE) {
    return { baseUrl: OPENROUTER_ENDPOINT, apiKey: openRouterPaidBlockReason() ? null : openRouterPaidKey() };
  }
  const { endpoint: official, confirmation } = providers[model.service];
  const baseUrl = (credential("models", model.baseUrlEnv) ?? official).replace(/\/+$/, "");
  // Billing can only be verified in the provider console. Never send a managed key to a proxy in free-only mode.
  const freeModels: readonly string[] = FREE_MODEL_IDS[model.service];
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
  if (model.service === "fortytwo") return fortytwoPurposeAllowed(purpose);
  if (model.service === OPENROUTER_PAID_SERVICE) return purpose !== "judge_feedback";
  return !managedRouting() || !usesAdvancedGemini(model) || ADVANCED_PURPOSES.has(purpose);
}
const INELIGIBLE_STEPS = new Set(["feedback"]); // Reader-submitted text may contain personal information.

type FreeTierProvider = Exclude<ManagedProvider, "openrouter_paid"> | "cloudflare";
const defaultTiers: FreeTierProvider[][] = [["fortytwo", "openrouter"], ["gemini", "cloudflare"], ["groq"]];

export function managedTiers(): FreeTierProvider[][] {
  const configured = process.env.AI_PROVIDER_TIERS;
  if (!configured) return defaultTiers;
  const tiers = configured.split(";").map(tier => tier.split(",").map(provider => provider.trim() as FreeTierProvider));
  const providers = tiers.flat();
  if (tiers.length !== 3 || providers.length !== 5 || new Set(providers).size !== 5
    || providers.some(provider => !defaultTiers.flat().includes(provider))) {
    throw new Error("AI_PROVIDER_TIERS requires three ordered groups containing each managed provider once");
  }
  return tiers;
}

function tierRoles(preferred?: string, purpose?: string, translation = false): string[] {
  const advanced = ADVANCED_PURPOSES.has(purpose ?? "") || preferred === GEMINI_ADVANCED || preferred === GROQ_ADVANCED;
  const small = purpose === "prefilter_article" || purpose === "prefilter_batch" || purpose?.startsWith("translate_copy_") || preferred === GEMINI_SMALL;
  const gemini = advanced ? [GEMINI_ADVANCED, GEMINI_LITE, GEMINI_SMALL] : small ? [GEMINI_SMALL, GEMINI_LITE] : [GEMINI_LITE, GEMINI_SMALL];
  const ordered: Record<FreeTierProvider, string[]> = {
    fortytwo: !fortytwoBlockReason() && (!purpose || fortytwoPurposeAllowed(purpose)) ? [FORTYTWO_ROLE] : [],
    openrouter: !openRouterBlockReason() ? [primaryOpenRouterRoute().role, ...enabledOpenRouterBackups().map(route => route.role)] : [],
    gemini, cloudflare: translation && cloudflareTranslationPurpose(purpose ?? "") && cloudflareTranslationEnabled() ? [CLOUDFLARE_ROLE] : [],
    groq: advanced ? [GROQ_ADVANCED] : [GROQ_ROUTINE],
  };
  return managedTiers().flatMap(tier => tier.flatMap(provider => ordered[provider]));
}

function paidOverflowRoles(purpose?: string): string[] {
  return !openRouterPaidBlockReason() && purpose !== "judge_feedback" ? [OPENROUTER_PAID_ROLE] : [];
}

export function managedDefault(capability: string, original: string, purposes?: string[]): string {
  if (!managedRouting() || INELIGIBLE_STEPS.has(capability)) return original;
  if (original !== "default" && original !== GEMINI_ADVANCED) return original;
  const gemini = capability === "report" ? GEMINI_ADVANCED : SMALL_STEPS.has(capability) ? GEMINI_SMALL : GEMINI_LITE;
  if (!managedFreeOnly()) return gemini;
  return tierRoles(gemini).find(role => (role !== FORTYTWO_ROLE || !purposes || purposes.some(fortytwoPurposeAllowed))
    && managedCredentials(MANAGED_MODELS[role]!, true).apiKey) ?? gemini;
}

/** Explicit per-step choices remain first. Automatic candidates follow the configured free tiers, then Tier 4 paid overflow if enabled. */
export function managedTierFallbacks(primary: string, purpose?: string, translation = false): string[] {
  if (process.env.AI_FALLBACK_ENABLED === "false") return [];
  return [...tierRoles(primary, purpose, translation), ...paidOverflowRoles(purpose)].filter(role => role !== primary);
}

export function managedTranslationRoles(primary: string, purpose: string) {
  const roles = tierRoles(primary, purpose, true);
  const defaultRole = roles.find(role => role !== CLOUDFLARE_ROLE && managedCredentials(MANAGED_MODELS[role]!, true).apiKey);
  const explicit = MANAGED_MODELS[primary] && defaultRole && primary !== defaultRole && managedCredentials(MANAGED_MODELS[primary]!, true).apiKey;
  const dedicatedCloudflare = !process.env.AI_PROVIDER_TIERS && roles.includes(CLOUDFLARE_ROLE);
  const first = explicit ? primary
    : dedicatedCloudflare ? CLOUDFLARE_ROLE
    : roles.find(role => role === CLOUDFLARE_ROLE || managedCredentials(MANAGED_MODELS[role]!, true).apiKey) ?? primary;
  return [first, ...managedTierFallbacks(first, purpose, true)];
}

const fallbacks: Record<string, string[]> = {
  [GEMINI_SMALL]: [GROQ_ROUTINE, GEMINI_LITE],
  [GEMINI_LITE]: [GROQ_ROUTINE, GEMINI_SMALL],
  [GROQ_ROUTINE]: [GEMINI_LITE, GEMINI_SMALL],
  [GEMINI_ADVANCED]: [GROQ_ADVANCED, GEMINI_LITE, GEMINI_SMALL],
  [GROQ_ADVANCED]: [GEMINI_ADVANCED, GEMINI_LITE, GEMINI_SMALL],
};

export function managedFallbacks(primary: string, preferred?: string, purpose?: string): string[] {
  if (managedFreeOnly() && MANAGED_MODELS[primary]) return managedTierFallbacks(primary, purpose);
  const defaults = process.env.AI_FALLBACK_ENABLED === "false" ? [] : [...(fallbacks[primary] ?? []), ...paidOverflowRoles(purpose)];
  return preferred && preferred !== defaults[0] ? [preferred] : defaults;
}

export function managedFallback(primary: string, purpose?: string): string | undefined {
  return managedFreeOnly() && MANAGED_MODELS[primary] ? managedTierFallbacks(primary, purpose)[0] : managedFallbacks(primary, undefined, purpose)[0];
}
