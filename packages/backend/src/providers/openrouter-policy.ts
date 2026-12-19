import { z } from "zod";
import { credential, modelCallsEnabled } from "../config.ts";
import { ModelUnavailableError } from "./receipts.ts";

export const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1";
export const OPENROUTER_MODEL = "baidu/ernie-5.5-flash-preview:free";
export const OPENROUTER_ROLE = "openrouter-ernie-free";
export const OPENROUTER_ROUTES = [
  {
    role: OPENROUTER_ROLE, id: OPENROUTER_MODEL, provider: "baidu", schema: true, context: 1_024_000, output: 921_600,
    ledger: { id: "baidu/ernie-5.5-flash-preview-20261110:free", provider: "Baidu" },
  },
  {
    role: "openrouter-nemotron-free", id: "nvidia/nemotron-3-ultra-550b-a55b:free", provider: "nvidia", schema: false, context: 1_000_000, output: 65_536,
    ledger: { id: "nvidia/nemotron-3-ultra-550b-a55b-20260604:free", provider: "Nvidia" },
  },
  {
    role: "openrouter-gemma-free", id: "google/gemma-4-31b-it:free", provider: "google-ai-studio", schema: false, context: 262_144, output: 32_768,
    ledger: { id: "google/gemma-4-31b-it-20260402:free", provider: "Google AI Studio" },
  },
  {
    role: "openrouter-nemotron-super-free", id: "nvidia/nemotron-3.5-super-vl:free", provider: "nvidia", schema: true, context: 1_000_000, output: 131_072,
    ledger: { id: "nvidia/nemotron-3.5-super-vl-20261015:free", provider: "Nvidia" },
  },
  {
    role: "openrouter-nemotron-lightning-free", id: "nvidia/nemotron-3.5-lightning:free", provider: "nvidia/nvfp4", schema: false, context: 1_000_000, output: 65_536,
    ledger: { id: "nvidia/nemotron-3.5-lightning-20260807:free", provider: "Nvidia" },
  },
  {
    role: "openrouter-gemma-26b-free", id: "google/gemma-4-26b-a4b-it:free", provider: "google-ai-studio", schema: false, context: 262_144, output: 32_768,
    ledger: { id: "google/gemma-4-26b-a4b-it-20260403:free", provider: "Google AI Studio" },
  },
] as const;
export type OpenRouterRoute = (typeof OPENROUTER_ROUTES)[number];

export function openRouterRoute(id: unknown): OpenRouterRoute | undefined {
  return OPENROUTER_ROUTES.find(route => route.id === id);
}

/** Active primary free route: defaults to OPENROUTER_ROUTES[0], or any registered free route named by OPENROUTER_MODEL. */
export function primaryOpenRouterRoute(): OpenRouterRoute {
  const configured = process.env.OPENROUTER_MODEL?.trim();
  return (configured && openRouterRoute(configured)) || OPENROUTER_ROUTES[0];
}

export function enabledOpenRouterBackups(): OpenRouterRoute[] {
  const primary = primaryOpenRouterRoute();
  const byId = new Map<string, OpenRouterRoute>(
    OPENROUTER_ROUTES.filter(route => route.role !== primary.role).map(route => [route.id, route]),
  );
  const seen = new Set<string>();
  const out: OpenRouterRoute[] = [];
  for (const raw of (process.env.OPENROUTER_FALLBACK_MODELS ?? "").split(",")) {
    const id = raw.trim();
    const route = byId.get(id);
    if (!route || seen.has(id)) continue;
    seen.add(id);
    out.push(route);
  }
  return out;
}

export function unknownOpenRouterBackups(): string[] {
  const valid = new Set<string>(OPENROUTER_ROUTES.map(route => route.id));
  return [...new Set((process.env.OPENROUTER_FALLBACK_MODELS ?? "").split(",").map(model => model.trim()).filter(Boolean))]
    .filter(id => !valid.has(id));
}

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
  const configuredModel = process.env.OPENROUTER_MODEL?.trim();
  const configuredBase = credential("models", "OPENROUTER_BASE_URL");
  if ((configuredModel && !openRouterRoute(configuredModel)) || (configuredBase && configuredBase.replace(/\/+$/, "") !== OPENROUTER_ENDPOINT)) {
    return "only the exact free model and official endpoint are allowed";
  }
  if (process.env.OPENROUTER_WORKSPACE_CONFIRMED !== "true") return "workspace guards, plugins and BYOK need operator verification";
  if (!openRouterKey()) return "missing API key";
  return null;
}

export function requireOpenRouter(id: unknown): OpenRouterRoute {
  const block = openRouterBlockReason();
  if (block) throw new ModelUnavailableError(`OpenRouter ${block}`);
  const route = openRouterRoute(id);
  if (!route || (route.role !== primaryOpenRouterRoute().role && !enabledOpenRouterBackups().includes(route))) {
    throw new ModelUnavailableError("OpenRouter request violates the free text-only policy or model is disabled");
  }
  return route;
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
  model: z.string(),
  messages: z.array(z.strictObject({ role: z.enum(["system", "user"]), content: z.string() })).min(1).max(2),
  temperature: z.number().min(0).max(2),
  max_tokens: z.number().int().positive(),
  response_format: SchemaFormat.optional(),
});

/** Only local text and schema parameters may cross the OpenRouter transport boundary. */
export function openRouterWire(input: unknown): string {
  const checked = ChatInput.safeParse(input);
  const route = checked.success && openRouterRoute(checked.data.model);
  if (!checked.success || !route || (!route.schema && checked.data.response_format)) {
    throw new ModelUnavailableError("OpenRouter request violates the free text-only policy");
  }
  return JSON.stringify({
    ...checked.data,
    stream: false,
    reasoning: { enabled: false },
    provider: {
      only: [route.provider],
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
  if (!pricing || !isZero(pricing.prompt) || !isZero(pricing.completion)) return false;
  // OpenRouter documents that inference on this exact free variant is unbilled and that
  // per-request pricing only applies to certain providers. These pinned free endpoints
  // omit that optional charge. Any reported charge, including a request fee, must be zero.
  // https://openrouter.ai/collections/free-models
  // https://openrouter.ai/docs/guides/routing/provider-selection#max-price
  return Object.entries(pricing).every(([key, price]) => key === "discount" ? price === 0 || isZero(price) : isZero(price));
}

export function openRouterPrice(models: unknown, endpoints: unknown, expected: OpenRouterRoute = OPENROUTER_ROUTES[0]) {
  const items = record(models)?.data;
  const details = record(record(endpoints)?.data);
  const routes = details?.endpoints;
  const matched = Array.isArray(items) ? items.map(record).filter(row => row?.id === expected.id) : [];
  const pinned = Array.isArray(routes) ? routes.map(record).filter(row =>
    typeof row?.tag === "string" && (row.tag === expected.provider || row.tag.startsWith(expected.provider + "/"))) : [];
  const model = matched[0];
  const route = pinned[0];
  const parameters = Array.isArray(route?.supported_parameters) ? route.supported_parameters : [];
  const required = ["reasoning", "temperature", "max_tokens", ...(expected.schema ? ["response_format", "structured_outputs"] : [])];
  if (matched.length !== 1 || details?.id !== expected.id || pinned.length !== 1 || route?.tag !== expected.provider
    || route.model_id !== expected.id || route.status !== 0 || route.supports_implicit_caching !== false
    || !required.every(key => parameters.includes(key))
    || !pricesAreFree(model?.pricing) || !pricesAreFree(route.pricing)) return null;
  const context = route.context_length;
  const output = route.max_completion_tokens;
  if (typeof context !== "number" || !Number.isSafeInteger(context) || context <= 0
    || typeof output !== "number" || !Number.isSafeInteger(output) || output <= 0) return null;
  return { context, output };
}
