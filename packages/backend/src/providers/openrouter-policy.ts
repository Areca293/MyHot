import { z } from "zod";
import { credential, modelCallsEnabled } from "../config.ts";
import { ModelUnavailableError } from "./receipts.ts";

export const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1";
export const OPENROUTER_MODEL = "baidu/ernie-5.5-flash-preview:free";
export const OPENROUTER_ROLE = "openrouter-ernie-free";
const PROVIDER = "baidu";

// Change only when the production gateway's zero ceilings and this route's charge categories have
// been verified. Deployment configuration cannot override missing provider-side evidence.
export const openRouterEvidence = { zeroCeilingsVerified: (): boolean => false };

export function openRouterConfigured(): boolean {
  return process.env.OPENROUTER_ENABLED === "true" && process.env.OPENROUTER_KILL_SWITCH !== "true";
}

export function openRouterKey(): string | null {
  return credential("models", "OPENROUTER_API_KEY");
}

export function openRouterBlockReason(): string | null {
  if (!openRouterConfigured()) return "disabled or emergency stop";
  if (!modelCallsEnabled() || process.env.AI_ROUTING_ENABLED !== "true" || process.env.AI_FREE_TIER_ONLY === "false") {
    return "managed free-only routing is required";
  }
  const configuredModel = process.env.OPENROUTER_MODEL;
  const configuredBase = credential("models", "OPENROUTER_BASE_URL");
  if ((configuredModel && configuredModel !== OPENROUTER_MODEL) || (configuredBase && configuredBase.replace(/\/+$/, "") !== OPENROUTER_ENDPOINT)) {
    return "only the exact free model and official endpoint are allowed";
  }
  if (!openRouterEvidence.zeroCeilingsVerified()) return "gateway zero-price enforcement is unverified";
  if (process.env.OPENROUTER_WORKSPACE_CONFIRMED !== "true") return "workspace guards, plugins and BYOK need operator verification";
  if (!openRouterKey()) return "missing API key";
  return null;
}

export function requireOpenRouter(): void {
  const block = openRouterBlockReason();
  if (block) throw new ModelUnavailableError(`OpenRouter ${block}`);
}

export function isOpenRouterUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const host = new URL(value).hostname.replace(/\.$/, "");
  return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
}

const SchemaFormat = z.strictObject({
  type: z.literal("json_schema"),
  json_schema: z.strictObject({ name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), strict: z.literal(true), schema: z.record(z.string(), z.unknown()) }),
});
const ChatInput = z.strictObject({
  model: z.literal(OPENROUTER_MODEL),
  messages: z.array(z.strictObject({ role: z.enum(["system", "user"]), content: z.string() })).min(1).max(2),
  temperature: z.number().min(0).max(2),
  max_tokens: z.number().int().positive(),
  response_format: SchemaFormat.optional(),
});

/** Only local text and schema parameters may cross the OpenRouter transport boundary. */
export function openRouterWire(input: unknown): string {
  const checked = ChatInput.safeParse(input);
  if (!checked.success) throw new ModelUnavailableError("OpenRouter request violates the free text-only policy");
  return JSON.stringify({
    ...checked.data,
    stream: false,
    reasoning: { enabled: false },
    provider: {
      only: [PROVIDER],
      allow_fallbacks: false,
      require_parameters: true,
      max_price: { prompt: 0, completion: 0, request: 0 },
    },
  });
}

// Keep the original account-cost number literal even if IEEE-754 would round it down to zero.
export function parseOpenRouterJson(text: string): unknown {
  return JSON.parse(text, (key: string, value: unknown, context?: { source: string }) =>
    (key === "cost" || key === "total_cost") && typeof value === "number" ? context?.source : value);
}

export const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

const decimal = /^(\d{1,40})(?:\.(\d{1,40}))?(?:[eE]([+-]?\d{1,4}))?$/;
export function money(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parts = decimal.exec(value);
  return parts && Math.abs(Number(parts[3] ?? 0)) <= 1000 ? value : null;
}

export function isZero(value: unknown): boolean {
  return money(value) !== null && !/[1-9]/.test(String(value).split(/[eE]/)[0]!);
}

function pricesAreFree(value: unknown): boolean {
  const pricing = record(value);
  if (!pricing || !["prompt", "completion", "request"].every(key => isZero(pricing[key]))) return false;
  // A separately listed charge must be zero, even for an excluded feature. Absent reasoning,
  // media, tools and explicit caching rates are inapplicable to this payload. The pinned
  // endpoint must also advertise that implicit caching is off.
  return Object.entries(pricing).every(([key, price]) => key === "discount" ? price === 0 || isZero(price) : isZero(price));
}

export function openRouterPrice(models: unknown, endpoints: unknown) {
  const items = record(models)?.data;
  const details = record(record(endpoints)?.data);
  const routes = details?.endpoints;
  const matched = Array.isArray(items) ? items.map(record).filter(row => row?.id === OPENROUTER_MODEL) : [];
  const pinned = Array.isArray(routes) ? routes.map(record).filter(row =>
    typeof row?.tag === "string" && (row.tag === PROVIDER || row.tag.startsWith(PROVIDER + "/"))) : [];
  const model = matched[0];
  const route = pinned[0];
  const parameters = Array.isArray(route?.supported_parameters) ? route.supported_parameters : [];
  if (matched.length !== 1 || details?.id !== OPENROUTER_MODEL || pinned.length !== 1 || route?.tag !== PROVIDER
    || route.model_id !== OPENROUTER_MODEL || route.status !== 0 || route.supports_implicit_caching !== false
    || !["reasoning", "temperature", "max_tokens", "response_format", "structured_outputs"].every(key => parameters.includes(key))
    || !pricesAreFree(model?.pricing) || !pricesAreFree(route.pricing)) return null;
  const context = route.context_length;
  const output = route.max_completion_tokens;
  if (typeof context !== "number" || !Number.isSafeInteger(context) || context <= 0
    || typeof output !== "number" || !Number.isSafeInteger(output) || output <= 0) return null;
  return { context, output };
}
