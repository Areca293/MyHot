import { z } from "zod";
import { credential, modelCallsEnabled } from "../config.ts";
import { OPENROUTER_ENDPOINT, openRouterKey } from "./openrouter-policy.ts";
import { ModelUnavailableError } from "./receipts.ts";

export const OPENROUTER_PAID_ROLE = "openrouter-paid";
export const OPENROUTER_PAID_SERVICE = "openrouter_paid";
export const OPENROUTER_PAID_DEFAULT_MODEL = "qwen/qwen4-35b-a3b";
export const OPENROUTER_PAID_DEFAULT_MAX_PROMPT_PRICE = 0.5;
export const OPENROUTER_PAID_DEFAULT_MAX_COMPLETION_PRICE = 2.0;
export const OPENROUTER_PAID_DEFAULT_MAX_REQUEST_PRICE = 0;
export const OPENROUTER_PAID_DEFAULT_DAILY_USD_LIMIT = 0.5;
export const OPENROUTER_PAID_DEFAULT_MONTHLY_USD_LIMIT = 5.0;
export const OPENROUTER_PAID_DEFAULT_INPUT_LIMIT = 131_072;
export const OPENROUTER_PAID_DEFAULT_OUTPUT_LIMIT = 16_384;

const PAID_MODEL_RE = /^[a-z0-9][a-z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const PROVIDER_SLUG_RE = /^[a-z0-9][a-z0-9._/-]{0,63}$/i;
const NUMBER_RE = /^\d+(?:\.\d+)?$/;

export interface OpenRouterPaidConfig {
  model: string;
  endpoint: string;
  providers: string[];
  maxPromptPrice: number;
  maxCompletionPrice: number;
  maxRequestPrice: number;
  dailyUsdLimit: number;
  monthlyUsdLimit: number;
  reasoningEnabled: boolean;
  structuredOutputs: boolean;
  vision: boolean;
  inputLimit: number;
  outputLimit: number;
}

export interface OpenRouterPaidConfigInspection {
  config: OpenRouterPaidConfig;
  sharedFreeKey: boolean;
  invalidModel: string | null;
  invalidBaseUrl: string | null;
  invalidProviders: string[];
  invalidNumbers: Array<{ env: string; message: string }>;
  invalidBooleans: string[];
  invalidCapacityEnv: string[];
  budgetOrderInvalid: boolean;
}

export function openRouterPaidConfigured(): boolean {
  return process.env.OPENROUTER_PAID_ENABLED === "true" && process.env.OPENROUTER_PAID_KILL_SWITCH !== "true";
}

export function openRouterPaidKey(): string | null {
  return credential("models", "OPENROUTER_PAID_API_KEY");
}

export function openRouterPaidSharesFreeKey(): boolean {
  const paid = openRouterPaidKey();
  const free = openRouterKey();
  return Boolean(paid && free && paid === free);
}

export function isValidOpenRouterPaidModel(id: string): boolean {
  return PAID_MODEL_RE.test(id) && !id.startsWith("openrouter/");
}

function parseBoolEnv(env: string, fallback: boolean, invalidBooleans: string[]): boolean {
  const raw = process.env[env];
  if (raw === undefined || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  invalidBooleans.push(env);
  return fallback;
}

function parseNumberEnv(
  env: string,
  fallback: number,
  opts: { min: number; max: number; allowZero?: boolean },
  invalidNumbers: Array<{ env: string; message: string }>,
): number {
  const raw = process.env[env];
  if (raw === undefined || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  const value = NUMBER_RE.test(trimmed) ? Number(trimmed) : NaN;
  const tooSmall = opts.allowZero ? value < opts.min : value <= opts.min;
  if (!Number.isFinite(value) || tooSmall || value > opts.max) {
    const comparator = opts.allowZero ? `>= ${opts.min}` : `> ${opts.min}`;
    invalidNumbers.push({ env, message: `${env} must be a number ${comparator} and <= ${opts.max}` });
    return fallback;
  }
  return value;
}

function parseIntEnv(env: string, fallback: number, invalidCapacityEnv: string[]): number {
  const raw = process.env[env];
  if (raw === undefined || raw.trim() === "") return fallback;
  const trimmed = raw.trim();
  const value = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(value) || value < 1) {
    invalidCapacityEnv.push(env);
    return fallback;
  }
  return value;
}

export function inspectOpenRouterPaidConfig(): OpenRouterPaidConfigInspection {
  const rawModel = process.env.OPENROUTER_PAID_MODEL?.trim();
  const model = rawModel || OPENROUTER_PAID_DEFAULT_MODEL;
  const invalidModel = isValidOpenRouterPaidModel(model) ? null : model;

  const rawBase = credential("models", "OPENROUTER_PAID_BASE_URL")?.replace(/\/+$/, "") ?? null;
  const invalidBaseUrl = rawBase && rawBase !== OPENROUTER_ENDPOINT ? rawBase : null;

  const rawProviders = (process.env.OPENROUTER_PAID_PROVIDERS ?? "")
    .split(",")
    .map(item => item.trim())
    .filter(Boolean);
  const providers: string[] = [];
  const invalidProviders: string[] = [];
  for (const slug of rawProviders) {
    if (PROVIDER_SLUG_RE.test(slug)) {
      if (!providers.includes(slug)) providers.push(slug);
    } else {
      invalidProviders.push(slug);
    }
  }

  const invalidNumbers: Array<{ env: string; message: string }> = [];
  const invalidBooleans: string[] = [];
  const invalidCapacityEnv: string[] = [];

  const maxPromptPrice = parseNumberEnv(
    "OPENROUTER_PAID_MAX_PROMPT_PRICE",
    OPENROUTER_PAID_DEFAULT_MAX_PROMPT_PRICE,
    { min: 0, max: 100 },
    invalidNumbers,
  );
  const maxCompletionPrice = parseNumberEnv(
    "OPENROUTER_PAID_MAX_COMPLETION_PRICE",
    OPENROUTER_PAID_DEFAULT_MAX_COMPLETION_PRICE,
    { min: 0, max: 100 },
    invalidNumbers,
  );
  const maxRequestPrice = parseNumberEnv(
    "OPENROUTER_PAID_MAX_REQUEST_PRICE",
    OPENROUTER_PAID_DEFAULT_MAX_REQUEST_PRICE,
    { min: 0, max: 10, allowZero: true },
    invalidNumbers,
  );
  const dailyUsdLimit = parseNumberEnv(
    "OPENROUTER_PAID_DAILY_USD_LIMIT",
    OPENROUTER_PAID_DEFAULT_DAILY_USD_LIMIT,
    { min: 0, max: 10_000 },
    invalidNumbers,
  );
  const monthlyUsdLimit = parseNumberEnv(
    "OPENROUTER_PAID_MONTHLY_USD_LIMIT",
    OPENROUTER_PAID_DEFAULT_MONTHLY_USD_LIMIT,
    { min: 0, max: 100_000 },
    invalidNumbers,
  );

  const reasoningEnabled = parseBoolEnv("OPENROUTER_PAID_REASONING_ENABLED", false, invalidBooleans);
  const structuredOutputs = parseBoolEnv("OPENROUTER_PAID_STRUCTURED_OUTPUTS", true, invalidBooleans);
  const vision = parseBoolEnv("OPENROUTER_PAID_VISION", false, invalidBooleans);
  const inputLimit = parseIntEnv("OPENROUTER_PAID_INPUT_LIMIT", OPENROUTER_PAID_DEFAULT_INPUT_LIMIT, invalidCapacityEnv);
  const outputLimit = parseIntEnv("OPENROUTER_PAID_OUTPUT_LIMIT", OPENROUTER_PAID_DEFAULT_OUTPUT_LIMIT, invalidCapacityEnv);

  const dailyOrMonthlyInvalid = invalidNumbers.some(
    item => item.env === "OPENROUTER_PAID_DAILY_USD_LIMIT" || item.env === "OPENROUTER_PAID_MONTHLY_USD_LIMIT",
  );
  const budgetOrderInvalid = !dailyOrMonthlyInvalid && monthlyUsdLimit < dailyUsdLimit;

  return {
    config: {
      model,
      endpoint: OPENROUTER_ENDPOINT,
      providers,
      maxPromptPrice,
      maxCompletionPrice,
      maxRequestPrice,
      dailyUsdLimit,
      monthlyUsdLimit,
      reasoningEnabled,
      structuredOutputs,
      vision,
      inputLimit,
      outputLimit,
    },
    sharedFreeKey: openRouterPaidSharesFreeKey(),
    invalidModel,
    invalidBaseUrl,
    invalidProviders,
    invalidNumbers,
    invalidBooleans,
    invalidCapacityEnv,
    budgetOrderInvalid,
  };
}

export function openRouterPaidModel(): string {
  return process.env.OPENROUTER_PAID_MODEL?.trim() || OPENROUTER_PAID_DEFAULT_MODEL;
}

export function openRouterPaidStructuredOutputs(): boolean {
  return inspectOpenRouterPaidConfig().config.structuredOutputs;
}

export function openRouterPaidVision(): boolean {
  return inspectOpenRouterPaidConfig().config.vision;
}

export function openRouterPaidInputLimit(): number {
  return inspectOpenRouterPaidConfig().config.inputLimit;
}

export function openRouterPaidOutputLimit(): number {
  return inspectOpenRouterPaidConfig().config.outputLimit;
}

export function openRouterPaidBlockReason(): string | null {
  if (!openRouterPaidConfigured()) return "disabled or emergency stop";
  if (!modelCallsEnabled() || process.env.AI_ROUTING_ENABLED !== "true") {
    return "managed routing and model calls are required";
  }
  const key = openRouterPaidKey();
  if (!key) return "missing API key";
  const inspection = inspectOpenRouterPaidConfig();
  if (inspection.sharedFreeKey) return "paid API key must be separate from free OPENROUTER_API_KEY";
  if (inspection.invalidBaseUrl) return "only the official OpenRouter endpoint is allowed";
  if (inspection.invalidModel) return "invalid paid model ID";
  if (inspection.invalidProviders.length) return "invalid provider restriction list";
  if (inspection.invalidNumbers.length || inspection.budgetOrderInvalid) return "invalid price or USD budget limits";
  if (inspection.invalidBooleans.length || inspection.invalidCapacityEnv.length) return "invalid paid route configuration";
  return null;
}

export function requireOpenRouterPaid(id: unknown): OpenRouterPaidConfig {
  const block = openRouterPaidBlockReason();
  if (block) throw new ModelUnavailableError(`OpenRouter paid ${block}`);
  const { config } = inspectOpenRouterPaidConfig();
  if (id !== config.model) {
    throw new ModelUnavailableError("OpenRouter paid request model does not match configured OPENROUTER_PAID_MODEL");
  }
  return config;
}

export function estimateOpenRouterPaidUsd(promptTokens: number, completionTokens: number, config: OpenRouterPaidConfig): number {
  const promptCost = (Math.max(0, promptTokens) / 1_000_000) * config.maxPromptPrice;
  const completionCost = (Math.max(0, completionTokens) / 1_000_000) * config.maxCompletionPrice;
  return promptCost + completionCost + config.maxRequestPrice;
}

const SchemaFormat = z.strictObject({
  type: z.literal("json_schema"),
  json_schema: z.strictObject({
    name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    strict: z.literal(true),
    schema: z.record(z.string(), z.unknown()),
  }),
});

const TextPart = z.strictObject({ type: z.literal("text"), text: z.string() });
const ImagePart = z.strictObject({ type: z.literal("image_url"), image_url: z.strictObject({ url: z.string().min(1) }) });
const MultimodalContent = z.union([z.string(), z.array(z.union([TextPart, ImagePart])).min(1)]);

function paidChatSchema(vision: boolean) {
  return z.strictObject({
    model: z.string(),
    messages: z.array(z.strictObject({
      role: z.enum(["system", "user"]),
      content: vision ? MultimodalContent : z.string(),
    })).min(1).max(2),
    temperature: z.number().min(0).max(2),
    max_tokens: z.number().int().positive(),
    response_format: SchemaFormat.optional(),
  });
}

/** Only validated parameters plus enforced max_price and reasoning controls may cross the paid OpenRouter boundary. */
export function openRouterPaidWire(input: unknown, config: OpenRouterPaidConfig): string {
  const checked = paidChatSchema(config.vision).safeParse(input);
  if (!checked.success || checked.data.model !== config.model || (!config.structuredOutputs && checked.data.response_format)) {
    throw new ModelUnavailableError("OpenRouter paid request violates the guarded paid policy");
  }
  return JSON.stringify({
    ...checked.data,
    stream: false,
    reasoning: { enabled: config.reasoningEnabled },
    provider: {
      ...(config.providers.length ? { only: config.providers, allow_fallbacks: false } : {}),
      require_parameters: true,
      max_price: {
        prompt: config.maxPromptPrice,
        completion: config.maxCompletionPrice,
        request: config.maxRequestPrice,
      },
    },
  });
}
