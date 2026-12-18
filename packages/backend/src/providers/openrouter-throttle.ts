import type { Db } from "../db.ts";
import { record, type OpenRouterRoute } from "./openrouter-policy.ts";
import { BudgetExceededError } from "./receipts.ts";

const PREFIX = "model.openrouter.throttle.";
const ACCOUNT = PREFIX + "account";
const TRIP_AFTER = 3;
const BASE_COOLDOWN_MS = 15 * 60_000;
const SHORT_COOLDOWN_MS = 60_000;
const MAX_DELAY_MS = 7 * 86_400_000;

type Scope = "account" | "provider" | "model";
type Cooldown = { scope: Scope; until: number; failures: number; backoffs: number; source: string | null };
type RateLimit = {
  scope: Scope;
  source: string | null;
  providerName: string | null;
  rawSignal: "upstream" | "account" | "present" | null;
  retryAfterSeconds: number | null;
  headers: { retryAfter: string | null; reset: string | null; limit: number | null; remaining: number | null };
  daily: boolean;
  delayMs: number;
};

const providerKey = (route: OpenRouterRoute) => PREFIX + "provider." + route.provider.split("/")[0]!;
const modelKey = (route: OpenRouterRoute) => PREFIX + "model." + encodeURIComponent(route.id);
const routeKeys = (route: OpenRouterRoute) => [providerKey(route), modelKey(route)];

const seconds = (value: unknown) => {
  const parsed = typeof value === "number" || typeof value === "string" && /^\d{1,9}(?:\.\d{1,6})?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? Math.min(MAX_DELAY_MS / 1000, parsed) : null;
};
const knownProvider = (value: unknown) => typeof value === "string" && /^(?:Baidu(?: Qianfan)?|Decart|Nvidia|Google AI Studio)$/i.test(value) ? value : null;

/** Read the error body in memory. Upstream `raw` can contain prompts or secrets, so save its signal only. */
export function openRouterRateLimit(body: unknown, headers: Headers, now = Date.now()): RateLimit {
  const error = record(record(body)?.error);
  const metadata = record(error?.metadata);
  const source = typeof metadata?.limit_source === "string" && /^[a-z0-9_]{1,80}$/.test(metadata.limit_source) ? metadata.limit_source : null;
  const raw = metadata?.raw;
  const rawText = (typeof raw === "string" ? raw : JSON.stringify(raw ?? "")).slice(0, 4096);
  const rawSignal = /temporarily rate.limited upstream|upstream.*(?:rate.limit|too many requests)/i.test(rawText) ? "upstream"
    : /openrouter_free_tier_|openrouter account/i.test(rawText) ? "account" : raw == null ? null : "present";
  const providerName = knownProvider(metadata?.provider_name);
  const scope: Scope = source === "upstream_provider_shared_pool" ? "provider"
    : source === "upstream_model_rate_limit" || !source && providerName && rawSignal === "upstream" ? "model" : "account";
  const daily = scope === "account" && source === "openrouter_free_tier_daily";
  const retryAfterSeconds = seconds(metadata?.retry_after_seconds ?? error?.retry_after_seconds);
  const retryAfter = headers.get("retry-after")?.trim() ?? "";
  const delta = seconds(retryAfter);
  const date = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(retryAfter) ? Date.parse(retryAfter) : NaN;
  const reset = headers.get("x-ratelimit-reset")?.trim() ?? "";
  const resetAt = /^\d{10}$/.test(reset) ? Number(reset) * 1000 : /^\d{13}$/.test(reset) ? Number(reset) : NaN;
  const delay = Math.max((retryAfterSeconds ?? 0) * 1000, (delta ?? 0) * 1000,
    Number.isFinite(date) ? date - now : 0, Number.isFinite(resetAt) ? resetAt - now : 0);
  return { scope, source, providerName, rawSignal, retryAfterSeconds, daily,
    headers: { retryAfter: delta !== null || Number.isFinite(date) ? retryAfter : null, reset: Number.isFinite(resetAt) ? reset : null,
      limit: seconds(headers.get("x-ratelimit-limit")), remaining: seconds(headers.get("x-ratelimit-remaining")) },
    delayMs: delay > 0 ? Math.min(MAX_DELAY_MS, delay + 750) : SHORT_COOLDOWN_MS,
  };
}

export class OpenRouterRouteLimitError extends BudgetExceededError {
  constructor(scope: "provider" | "model", until: number, now: number, source: string | null) {
    super("openrouter", source === "probe" ? "waiting for request cost audit" : source === "transport_loss" ? "model transport cooldown" : `${scope} upstream cooldown`, Math.max(1, Math.ceil((until - now) / 1000)));
  }
}

function limited(state: Cooldown, now: number): BudgetExceededError {
  if (state.scope !== "account") return new OpenRouterRouteLimitError(state.scope, state.until, now, state.source);
  const reason = state.source === "openrouter_free_tier_daily" ? "provider daily quota"
    : state.source === "openrouter_free_tier_per_minute" ? "account minute quota" : "account cooldown after 429";
  return new BudgetExceededError("openrouter", reason, Math.max(1, Math.ceil((state.until - now) / 1000)));
}

async function states(db: Db, keys: string[]) {
  return db<{ key: string; value: Cooldown }[]>`SELECT key, value FROM settings WHERE key = ANY(${keys})`;
}

export async function assertOpenRouterAvailable(tx: Db, route: OpenRouterRoute) {
  const now = Date.now();
  const rows = await states(tx, [ACCOUNT, ...routeKeys(route)]);
  const account = rows.find(row => row.key === ACCOUNT && row.value.until > now);
  if (account) throw limited(account.value, now);
  const blocked = rows.map(row => row.value).filter(row => row.until > now).sort((a, b) => b.until - a.until)[0];
  if (blocked) throw limited(blocked, now);
  return rows.some(row => row.value.backoffs > 0);
}

async function save(tx: Db, key: string, value: Cooldown) {
  await tx`INSERT INTO settings (key, value, updated_by) VALUES (${key}, ${tx.json(value)}, 'openrouter')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp()`;
}

function upstreamCooldown(scope: "provider" | "model", previous: Cooldown | undefined, source: string | null, now: number, delay: number): Cooldown {
  const failures = (previous?.failures ?? 0) + 1;
  const backoffs = failures >= TRIP_AFTER ? Math.min(4, (previous?.backoffs ?? 0) + 1) : 0;
  const cooldown = backoffs > 0 ? BASE_COOLDOWN_MS * 2 ** (backoffs - 1) : 0;
  return { scope, until: Math.max(previous?.until ?? 0, now + Math.max(delay, cooldown)), failures, backoffs, source };
}

/** Admission and settlement share the existing account lock and billing claim. The claim is the half-open probe permit. */
export async function settleOpenRouterThrottle(tx: Db, route: OpenRouterRoute, event: Pick<RateLimit, "scope" | "source" | "daily" | "delayMs"> | boolean) {
  const now = Date.now();
  if (typeof event !== "boolean" && event.scope === "account") {
    const [existing] = await states(tx, [ACCOUNT]);
    const utcMidnight = Math.floor(now / 86_400_000) * 86_400_000 + 86_400_000;
    const state: Cooldown = { scope: "account", until: Math.max(existing?.value.until ?? 0, now + event.delayMs, event.daily ? utcMidnight : 0),
      failures: (existing?.value.failures ?? 0) + 1, backoffs: 0, source: event.source };
    await save(tx, ACCOUNT, state);
    return limited(state, now);
  }
  const keys = routeKeys(route);
  if (event === true) {
    await tx`DELETE FROM settings WHERE key = ANY(${[ACCOUNT, ...keys]}) AND (value->>'until')::bigint <= ${now}`;
    return;
  }
  const current = new Map((await states(tx, keys)).map(row => [row.key, row.value]));
  if (event === false) {
    for (const [key, state] of current) {
      if (state.backoffs && state.scope !== "account") await save(tx, key, upstreamCooldown(state.scope, state, state.source, now, 0));
    }
    return;
  }
  const model = upstreamCooldown("model", current.get(modelKey(route)), event.source, now, event.delayMs);
  await save(tx, modelKey(route), model);
  if (event.scope === "model") return limited(model, now);
  const provider = upstreamCooldown("provider", current.get(providerKey(route)), event.source, now, event.delayMs);
  await save(tx, providerKey(route), provider);
  return limited(provider.until >= model.until ? provider : model, now);
}

export async function openRouterThrottleStatus(db: Db) {
  return db<{ key: string; value: Cooldown }[]>`SELECT key, value FROM settings WHERE starts_with(key, ${PREFIX}) ORDER BY key`;
}
