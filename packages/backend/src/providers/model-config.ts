import type { ModelPreset } from "@aihot/contracts/site-config";
import { credential } from "../config.ts";

export type ManagedProvider = "gemini" | "groq";
export type ManagedModel = ModelPreset & {
  service: ManagedProvider;
  limitPrefix: string;
  inputLimit: number;
  outputLimit: number;
};

export const GEMINI_LITE = "gemini-flash-lite";
export const GEMINI_ADVANCED = "gemini-flash";
export const GROQ_ROUTINE = "groq-routine";
export const GROQ_ADVANCED = "groq-advanced";

const endpoints = {
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  groq: "https://api.groq.com/openai/v1",
};

export const managedRouting = () => process.env.AI_ROUTING_ENABLED === "true";
export const managedFreeOnly = () => managedRouting() && process.env.AI_FREE_TIER_ONLY !== "false";
const providerPrefix = (service: ManagedProvider) => service.toUpperCase();

function model(service: ManagedProvider, limitPrefix: string, defaultId: string, extra: Record<string, unknown>, reasoningTokens: number): ManagedModel {
  const prefix = providerPrefix(service);
  return {
    service, limitPrefix, baseUrlEnv: prefix + "_BASE_URL", apiKeyEnv: prefix + "_API_KEY",
    get model() { return process.env[limitPrefix + "_MODEL"] || defaultId; },
    get inputLimit() { return aiInt(limitPrefix + "_INPUT_LIMIT", service === "gemini" ? 1_048_576 : 131_072); },
    get outputLimit() { return aiInt(limitPrefix + "_OUTPUT_LIMIT", 65_536); },
    jsonMode: true, vision: service === "gemini", extra, reasoningTokens,
  };
}

export const MANAGED_MODELS: Record<string, ManagedModel> = {
  [GEMINI_LITE]: model("gemini", "GEMINI_FLASH_LITE", "gemini-3.5-flash-lite", { reasoning_effort: "minimal" }, 1024),
  [GEMINI_ADVANCED]: model("gemini", "GEMINI_FLASH", "gemini-3.8-flash", { reasoning_effort: "low" }, 2048),
  [GROQ_ROUTINE]: model("groq", "GROQ_ROUTINE", "openai/gpt-oss-120b", { reasoning_effort: "low" }, 1024),
  [GROQ_ADVANCED]: model("groq", "GROQ_ADVANCED", "openai/gpt-oss-120b", { reasoning_effort: "medium" }, 2048),
};

export function aiInt(name: string, fallback: number, min = 1): number {
  const value = process.env[name];
  if (!value) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min) throw new Error(`${name} must be an integer >= ${min}`);
  return number;
}

export function managedCredentials(model: ManagedModel): { baseUrl: string; apiKey: string | null } {
  const official = endpoints[model.service];
  const baseUrl = (credential("models", model.baseUrlEnv) ?? official).replace(/\/+$/, "");
  // Billing can only be verified in the provider console. Never send a managed key to a proxy in free-only mode.
  if (managedFreeOnly() && (process.env[providerPrefix(model.service) + "_FREE_TIER_CONFIRMED"] !== "true" || baseUrl !== official)) {
    return { baseUrl, apiKey: null };
  }
  const legacyGroq = model.service === "groq" && credential("models", "LLM_BASE_URL")?.replace(/\/+$/, "") === official && baseUrl === official;
  return { baseUrl, apiKey: credential("models", model.apiKeyEnv) ?? (legacyGroq ? credential("models", "LLM_API_KEY") : null) };
}

const ADVANCED_STEPS = new Set(["groupReview", "digest", "report"]);
const INELIGIBLE_STEPS = new Set(["feedback"]); // Reader-submitted text may contain personal information.

export function managedDefault(capability: string, original: string): string {
  if (!managedRouting() || original !== "default") return original;
  if (INELIGIBLE_STEPS.has(capability)) return original;
  return ADVANCED_STEPS.has(capability) ? GEMINI_ADVANCED : GEMINI_LITE;
}

export function managedFallback(primary: string): string | undefined {
  if (process.env.AI_FALLBACK_ENABLED === "false") return undefined;
  if (primary === GEMINI_ADVANCED) return GROQ_ADVANCED;
  if (primary === GEMINI_LITE) return GROQ_ROUTINE;
  return undefined;
}
