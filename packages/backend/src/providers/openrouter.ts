import { refreshPrice } from "./price-refresh.ts";
import { sql, type Db } from "../db.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { shutdownSignal } from "../lib/shutdown.ts";
import {
  enabledOpenRouterBackups, isZero, money, openRouterBlockReason, openRouterConfigured, openRouterKey, openRouterPrice,
  OPENROUTER_ENDPOINT, OPENROUTER_MODEL, OPENROUTER_ROUTES, openRouterRoute, parseOpenRouterJson, record, requireOpenRouter, type OpenRouterRoute,
} from "./openrouter-policy.ts";
import { assertOpenRouterAvailable, openRouterRateLimit, openRouterThrottleStatus, settleOpenRouterThrottle } from "./openrouter-throttle.ts";
import { ModelCapacityError } from "./model-quota.ts";
import { annotateReceiptAttempt, BudgetExceededError, budgetMessage, ModelUnavailableError } from "./receipts.ts";

const PRICE_KEY = "model.openrouter.pricing";
const priceKey = (route: OpenRouterRoute) => route.id === OPENROUTER_MODEL ? PRICE_KEY : `${PRICE_KEY}.${encodeURIComponent(route.id)}`;
const BILLING_KEY = "model.openrouter.billing";
const LOCK = "budget:openrouter";
const METADATA_TIMEOUT_MS = 5_000;
let dispatchTail: Promise<unknown> | undefined;

export function isOpenRouterMinuteBudget(error: unknown, includeAccount = false): error is BudgetExceededError {
  return error instanceof BudgetExceededError && (error.message === budgetMessage("openrouter", "shared minute soft quota")
    || error.message === budgetMessage("openrouter", "shared minute hard quota")
    || includeAccount && error.message === budgetMessage("openrouter", "account minute quota"));
}

/** Let parallel steps in one worker share the slot. Postgres still guards the account across workers. */
export async function inOpenRouterDispatchOrder<T>(send: () => Promise<T>): Promise<T> {
  const previous = dispatchTail ?? Promise.resolve();
  let expired: BudgetExceededError | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = new BudgetExceededError("openrouter", "waiting for request cost audit", 15);
      reject(expired);
    }, 25_000);
  });
  const queued = previous.then(async () => {
    clearTimeout(timer);
    if (expired) throw expired;
    shutdownSignal.signal.throwIfAborted();
    try { return await send(); }
    catch (error) {
      // A saturated local minute can clear before the next content sweep. The first admission
      // failed before a receipt or an HTTP request, so wait briefly and check the same cap again.
      if (!isOpenRouterMinuteBudget(error) || error.retryAfterSeconds > 8) throw error;
      await sleep(error.retryAfterSeconds * 1000, undefined, { signal: shutdownSignal.signal });
      return send();
    }
  });
  const tail = queued.then(() => {}, () => {});
  dispatchTail = tail;
  void tail.then(() => { if (dispatchTail === tail) dispatchTail = undefined; });
  return await Promise.race([queued, deadline]);
}

type Price = NonNullable<ReturnType<typeof openRouterPrice>> & { verifiedAt: number };
type AuditState = "pending" | "free" | "rejected" | "charged" | "unverified" | "violation";
type Audit = {
  status: AuditState;
  generationId: string | null;
  actualModel: string | null;
  actualCost: string | null;
  source: "usage" | "generation" | null;
  byok: boolean | null;
  ledgerModel?: string | null;
  ledgerProvider?: string | null;
};
type Billing = Audit & { attemptId: number };

function ttl(): number {
  const value = Number(process.env.OPENROUTER_PRICE_CACHE_TTL_SECONDS ?? 300);
  if (!Number.isSafeInteger(value) || value < 1 || value > 300) {
    throw new ModelUnavailableError("OpenRouter price TTL must be 1–300 seconds");
  }
  return value * 1000;
}

async function metadata(path: string, key?: string): Promise<unknown> {
  const response = await fetch(OPENROUTER_ENDPOINT + path, {
    redirect: "error", signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}),
  });
  if (!response.ok) throw new Error(`OpenRouter metadata HTTP ${response.status}`);
  return parseOpenRouterJson(await response.text());
}

async function priceCache(db: Db, route: OpenRouterRoute): Promise<Price | null> {
  const [row] = await db<{ value: Price }[]>`SELECT value FROM settings WHERE key = ${priceKey(route)}`;
  return row?.value ?? null;
}

let catalog: Promise<unknown> | undefined;
function models() {
  return catalog ??= metadata("/models").finally(() => { catalog = undefined; });
}

export async function prepareOpenRouterPrice(route: OpenRouterRoute, beforeFetch?: () => Promise<void>) {
  requireOpenRouter(route.id);
  const cached = await priceCache(sql, route);
  if (!cached || Date.now() - cached.verifiedAt >= ttl()) await beforeFetch?.();
  await refreshPrice(priceKey(route), cached?.verifiedAt, ttl(), () => verifyPrice(route));
}

async function currentPrice(db: Db, route: OpenRouterRoute) {
  const price = await priceCache(db, route);
  if (!price || Date.now() < price.verifiedAt || Date.now() - price.verifiedAt >= ttl()) {
    throw new ModelUnavailableError("OpenRouter quote expired before dispatch");
  }
  return price;
}

async function verifyPrice(route: OpenRouterRoute) {
  const maxAge = ttl();
  const checkedAt = Date.now();
  let validated: ReturnType<typeof openRouterPrice>;
  try {
    const [catalogData, endpoints] = await Promise.all([
      models(), metadata(`/models/${route.id}/endpoints`),
    ]);
    validated = openRouterPrice(catalogData, endpoints, route);
  } catch {
    throw new ModelUnavailableError("OpenRouter price metadata unavailable");
  }
  if (!validated || Date.now() - checkedAt >= maxAge) {
    throw new ModelUnavailableError("OpenRouter live pricing or endpoint capabilities could not be verified");
  }
  const price = { ...validated, verifiedAt: checkedAt };
  await sql`
    INSERT INTO settings (key, value, updated_by) VALUES (${priceKey(route)}, ${sql.json(price)}, 'openrouter')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp()`;
}

export async function checkOpenRouterPrice(route: OpenRouterRoute = OPENROUTER_ROUTES[0]): Promise<Price> {
  await prepareOpenRouterPrice(route);
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    // Older releases stored upstream 429s as account cooldowns with no source evidence.
    await tx`DELETE FROM settings WHERE key = 'model.quota.openrouter'
      AND value->>'reason' IN ('provider rate limit', 'provider daily quota')`;
    const price = await currentPrice(tx, route);
    const state = await billingState(tx);
    if (state && await mayReleasePriceHold(tx, state)) await releasePriceHold(tx, state);
    return price;
  });
}

async function billingState(db: Db): Promise<Billing | null> {
  const [row] = await db<{ value: Billing }[]>`SELECT value FROM settings WHERE key = ${BILLING_KEY}`;
  return row?.value ?? null;
}

async function mayReleasePriceHold(tx: Db, state: Billing): Promise<boolean> {
  if (state.status === "unverified") return true; // Persisted by versions that required a ledger record for every request.
  if (state.status !== "pending") return false;
  const [attempt] = await tx<{ status: string }[]>`SELECT status FROM receipt_attempts WHERE id = ${state.attemptId} AND service = 'openrouter'`;
  return Boolean(attempt && attempt.status !== "pending");
}

/** Release only an old uncertainty hold or a finished request's dispatch slot, after verifying a free quote. */
async function releasePriceHold(tx: Db, state: Billing) {
  if (state.status === "pending") {
    const { attemptId: _attemptId, ...audit } = state;
    await saveAttemptAudit(tx, state.attemptId, { ...audit, status: "unverified" });
  }
  await annotateReceiptAttempt(tx, state.attemptId, { openrouterPriceHoldReleasedAt: new Date().toISOString() });
  await tx`DELETE FROM settings WHERE key = ${BILLING_KEY}`;
}

export async function recoverOpenRouterAvailability() {
  if (openRouterBlockReason()) return { status: "disabled" };
  const prior = await billingState(sql);
  if (!prior) return { status: "clear" };
  if (!await mayReleasePriceHold(sql, prior)) return { status: prior.status, attemptId: prior.attemptId };
  let verified: OpenRouterRoute | undefined;
  for (const route of [OPENROUTER_ROUTES[0], ...enabledOpenRouterBackups()]) {
    try { await prepareOpenRouterPrice(route); verified = route; break; }
    catch (error) { if (!(error instanceof ModelUnavailableError)) throw error; }
  }
  if (!verified) return { status: "price-unverified", attemptId: prior.attemptId };
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const state = await billingState(tx);
    if (!state) return { status: "clear" };
    if (state.attemptId !== prior.attemptId || !await mayReleasePriceHold(tx, state)) return { status: state.status, attemptId: state.attemptId };
    await currentPrice(tx, verified);
    await releasePriceHold(tx, state);
    return { status: "recovered", attemptId: state.attemptId };
  });
}

export async function admitOpenRouter(tx: Db, route: OpenRouterRoute, input: number, output: number): Promise<number> {
  requireOpenRouter(route.id);
  const billing = await billingState(tx);
  if (billing && !await mayReleasePriceHold(tx, billing)) {
    const pending = billing.status === "pending";
    throw new BudgetExceededError("openrouter", pending ? "waiting for request cost audit" : "billing circuit", pending ? 15 : 300);
  }
  await assertOpenRouterAvailable(tx, route);
  const price = await currentPrice(tx, route);
  if (billing) await releasePriceHold(tx, billing);
  if (input + output > price.context || output > price.output) throw new ModelCapacityError("OpenRouter request exceeds the verified endpoint limits");
  return price.verifiedAt;
}

const blank = (status: AuditState): Audit => ({
  status, generationId: null, actualModel: null, actualCost: null, source: null, byok: null,
});

async function saveBilling(tx: Db, value: Billing, actor = "openrouter"): Promise<void> {
  await tx`
    INSERT INTO settings (key, value, updated_by) VALUES (${BILLING_KEY}, ${tx.json(value)}, ${actor})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = clock_timestamp()`;
}

/** Same receipt transaction as quota and the attempt, before the POST can leave this process. */
export async function claimOpenRouter(tx: Db, attemptId: number, priceVerifiedAt: number): Promise<void> {
  const audit = blank("pending");
  await saveBilling(tx, { ...audit, attemptId });
  await annotateReceiptAttempt(tx, attemptId, { openrouter: audit, priceVerifiedAt });
}

const generationId = (id: unknown): string | null =>
  typeof id === "string" && /^gen-[a-zA-Z0-9_-]{1,180}$/.test(id) ? id : null;
const modelId = (id: unknown): string | null =>
  typeof id === "string" && /^[a-z0-9._-]+\/[a-zA-Z0-9._:-]{1,150}$/.test(id) ? id : null;

function accountAudit(audit: Audit, route: OpenRouterRoute): Audit {
  const cost = audit.actualCost;
  const providerMismatch = audit.ledgerProvider != null && audit.ledgerProvider !== route.ledger.provider;
  const ledgerAlias = audit.actualModel === route.ledger.id && audit.ledgerModel === route.ledger.id
    && audit.ledgerProvider === route.ledger.provider;
  const exact = audit.actualModel === route.id || ledgerAlias;
  const status = cost !== null && !isZero(cost) ? "charged"
    : audit.byok === true || providerMismatch || (audit.actualModel !== null && !exact) ? "violation"
    : audit.generationId && exact && cost !== null && audit.byok === false ? "free" : "unverified";
  return { ...audit, status };
}

async function fromGeneration(id: string, key: string, route: OpenRouterRoute): Promise<Audit | null> {
  try {
    const data = record(record(await metadata("/generation?" + new URLSearchParams({ id }), key))?.data);
    if (!data || data.id !== id) return null;
    const cost = money(data.total_cost);
    const actualModel = modelId(data.model);
    return accountAudit({
      ...blank("unverified"), generationId: id, actualModel, actualCost: cost, ledgerModel: actualModel,
      ledgerProvider: typeof data.provider_name !== "string" ? null : data.provider_name === route.ledger.provider ? route.ledger.provider : "unexpected",
      source: cost !== null ? "generation" : null, byok: typeof data.is_byok === "boolean" ? data.is_byok : null,
    }, route);
  } catch {
    return null;
  }
}

async function saveAttemptAudit(tx: Db, attemptId: number, audit: Audit, usage: Record<string, unknown> | null = null): Promise<void> {
  // The legacy cost column has six decimal places. Preserve every digit in the audit JSON.
  const legacyCost = audit.actualCost !== null && isZero(audit.actualCost) ? "0"
    : /^\d{1,8}(?:\.\d{1,6})?$/.test(audit.actualCost ?? "") ? audit.actualCost : null;
  await annotateReceiptAttempt(tx, attemptId, { ...usage, openrouter: audit }, { requestId: audit.generationId, cost: legacyCost });
}

async function writeAudit(attemptId: number, route: OpenRouterRoute, audit: Audit, usage?: Record<string, unknown> | null,
  event?: Parameters<typeof settleOpenRouterThrottle>[2]) {
  const cooldown = await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const state = await billingState(tx);
    if (state?.attemptId !== attemptId || state.status !== "pending") throw new Error("OpenRouter billing claim changed unexpectedly");
    await saveAttemptAudit(tx, attemptId, audit, usage);
    const limited = event === undefined ? undefined : await settleOpenRouterThrottle(tx, route, event);
    if (audit.status === "free" || audit.status === "rejected" || audit.status === "unverified") await tx`DELETE FROM settings WHERE key = ${BILLING_KEY}`;
    else await saveBilling(tx, { ...audit, attemptId });
    return limited;
  });
  if (audit.status === "charged" || audit.status === "violation") {
    console.error(JSON.stringify({
      level: "error", event: "ai.openrouter_billing_stop", at: new Date().toISOString(),
      requestedModel: route.id, attemptId, ...audit,
    }));
  }
  return cooldown;
}

export async function checkOpenRouterDispatch(attemptId: number, route: OpenRouterRoute, verifiedAt: number): Promise<void> {
  try {
    shutdownSignal.signal.throwIfAborted();
    requireOpenRouter(route.id);
    if (Date.now() < verifiedAt || Date.now() - verifiedAt >= ttl()) {
      throw new ModelUnavailableError("OpenRouter quote expired before dispatch");
    }
  } catch (error) {
    await writeAudit(attemptId, route, blank("rejected"));
    throw error;
  }
}

export async function recordOpenRouterTransportLoss(attemptId: number, route: OpenRouterRoute, headerId: string | null): Promise<void> {
  await writeAudit(attemptId, route, { ...blank("unverified"), generationId: generationId(headerId) }, undefined,
    { scope: "model", source: "transport_loss", delayMs: 60_000, daily: false });
}

export async function auditOpenRouter(
  attemptId: number, route: OpenRouterRoute, body: unknown, usage: Record<string, unknown> | null,
  response: { status: number; headers: Headers; rejected: boolean; policyRejected: boolean },
) {
  const reply = record(body);
  const wireUsage = record(reply?.usage);
  const bodyId = generationId(reply?.id);
  const headerId = generationId(response.headers.get("x-generation-id"));
  const id = bodyId ?? headerId;
  const actualCost = money(wireUsage?.cost);
  const byok = wireUsage?.is_byok ?? reply?.is_byok;
  let audit = accountAudit({
    ...blank("unverified"), generationId: id, actualModel: modelId(reply?.model), actualCost,
    source: actualCost !== null ? "usage" : null, byok: typeof byok === "boolean" ? byok : null,
  }, route);
  if (response.rejected && record(reply?.error) && [400, 401, 402, 403, 404, 429].includes(response.status)
    && !reply?.id && !reply?.usage && !Array.isArray(reply?.choices)) {
    audit = blank(response.policyRejected ? "violation" : "rejected");
  } else if (bodyId && headerId && bodyId !== headerId && audit.status !== "charged") {
    audit = { ...audit, status: "violation" };
  }
  const limit = response.status === 429 ? openRouterRateLimit(body, response.headers) : null;
  const cooldown = await writeAudit(attemptId, route, audit, limit ? { ...usage, openrouterRateLimit: limit } : usage,
    limit ?? (!response.rejected && (audit.status === "free" || audit.status === "unverified")));
  if (audit.status === "charged" || audit.status === "violation") {
    throw new ModelUnavailableError(`OpenRouter billing audit ${audit.status}`);
  }
  return {
    requestId: id,
    cost: audit.status === "free" ? { amount: 0, currency: "USD", basis: "actual" as const } : null,
    cooldown,
  };
}

export async function resetOpenRouterBilling(attemptId: number): Promise<void> {
  requireOpenRouter(OPENROUTER_MODEL);
  const prior = await billingState(sql);
  if (prior?.attemptId !== attemptId) throw new Error("OpenRouter billing stop does not match the reviewed attempt");
  const [attempt] = await sql<{ status: string; model: string }[]>`SELECT status, model FROM receipt_attempts WHERE id = ${attemptId} AND service = 'openrouter'`;
  if (!attempt || attempt.status === "pending") throw new Error("Wait for the attempt to finish or for stale receipt recovery");
  const route = openRouterRoute(attempt.model);
  if (!route) throw new Error("Attempt is outside the guarded OpenRouter model list");
  await verifyPrice(route);
  const uncertain = prior.status === "pending" || prior.status === "unverified";
  const confirmed = uncertain && prior.generationId ? await fromGeneration(prior.generationId, openRouterKey()!, route) : null;
  if (uncertain && confirmed?.status !== "free") throw new Error("OpenRouter still cannot verify a free generation for this attempt");
  await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const current = await billingState(tx);
    if (current?.attemptId !== attemptId || current.status !== prior.status || current.generationId !== prior.generationId) {
      throw new Error("OpenRouter billing stop does not match the reviewed attempt");
    }
    await currentPrice(tx, route);
    if (confirmed) await saveAttemptAudit(tx, attemptId, confirmed);
    await annotateReceiptAttempt(tx, attemptId, { openrouterReviewedAt: new Date().toISOString() });
    await tx`DELETE FROM settings WHERE key = ${BILLING_KEY}`;
  });
}

export async function openRouterStatus(fetchKey = false) {
  const [price, billing, [costs], cooldowns, backupPrices, recentRateLimits] = await Promise.all([
    priceCache(sql, OPENROUTER_ROUTES[0]), billingState(sql),
    sql`
      SELECT count(*)::int AS attempts,
        count(*) FILTER (WHERE usage#>>'{openrouter,status}' IN ('pending', 'unverified') OR usage->'openrouter' IS NULL)::int AS unverified,
        sum((usage#>>'{openrouter,actualCost}')::numeric) FILTER (WHERE started_at >= date_trunc('day', clock_timestamp(), 'UTC'))::text AS "verifiedCostTodayUsd",
        sum((usage#>>'{openrouter,actualCost}')::numeric)::text AS "verifiedCostTotalUsd"
      FROM receipt_attempts WHERE service = 'openrouter' AND origin = 'live'`,
    openRouterThrottleStatus(sql),
    Promise.all(enabledOpenRouterBackups().map(async route => [route.id, await priceCache(sql, route)] as const)),
    sql`SELECT model, started_at AS "requestedAt", usage->'openrouterRateLimit' AS detail
      FROM receipt_attempts WHERE service = 'openrouter' AND started_at > now() - interval '24 hours'
        AND usage ? 'openrouterRateLimit' ORDER BY started_at DESC LIMIT 10`,
  ]);
  let keyUsage: Record<string, unknown> | string | null = null;
  const key = openRouterKey();
  if (fetchKey && key) {
    try {
      const data = record(record(await metadata("/key", key))?.data);
      if (data) keyUsage = Object.fromEntries(
        ["limit", "limit_remaining", "limit_reset", "usage", "usage_daily", "usage_weekly", "usage_monthly", "byok_usage", "is_free_tier"]
          .map(name => [name, typeof data[name] === "number" || typeof data[name] === "boolean" || ["daily", "weekly", "monthly"].includes(String(data[name])) ? data[name] : null]),
      );
    } catch { keyUsage = "unavailable"; }
  }
  return {
    model: OPENROUTER_MODEL, configured: openRouterConfigured(), killSwitch: process.env.OPENROUTER_KILL_SWITCH === "true",
    keyConfigured: Boolean(key),
    blocked: openRouterBlockReason(), billing, price,
    priceCacheRemainingSeconds: price ? Math.max(0, Math.floor((price.verifiedAt + ttl() - Date.now()) / 1000)) : 0,
    costs, keyUsage, cooldowns, recentRateLimits, backupPrices: Object.fromEntries(backupPrices),
  };
}
