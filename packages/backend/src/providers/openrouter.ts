import { sql, type Db } from "../db.ts";
import { shutdownSignal } from "../lib/shutdown.ts";
import {
  isZero, money, openRouterBlockReason, openRouterConfigured, openRouterEvidence, openRouterKey, openRouterPrice,
  OPENROUTER_ENDPOINT, OPENROUTER_MODEL, parseOpenRouterJson, record, requireOpenRouter,
} from "./openrouter-policy.ts";
import { ModelCapacityError } from "./model-quota.ts";
import { annotateReceiptAttempt, BudgetExceededError, ModelUnavailableError } from "./receipts.ts";

const PRICE_KEY = "model.openrouter.pricing";
const BILLING_KEY = "model.openrouter.billing";
const LOCK = "budget:openrouter";
const METADATA_TIMEOUT_MS = 5_000;
type Price = NonNullable<ReturnType<typeof openRouterPrice>> & { verifiedAt: number };
type AuditState = "pending" | "free" | "rejected" | "charged" | "unverified" | "violation";
type Audit = {
  status: AuditState;
  generationId: string | null;
  actualModel: string | null;
  actualCost: string | null;
  source: "usage" | "generation" | null;
  byok: boolean | null;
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

async function priceCache(db: Db): Promise<Price | null> {
  const [row] = await db<{ value: Price }[]>`SELECT value FROM settings WHERE key = ${PRICE_KEY}`;
  return row?.value ?? null;
}

async function verifyPrice(tx: Db, refresh = false): Promise<Price> {
  const cached = await priceCache(tx);
  const maxAge = ttl();
  if (!refresh && cached && Date.now() >= cached.verifiedAt && Date.now() - cached.verifiedAt < maxAge) return cached;
  const checkedAt = Date.now();
  let validated: ReturnType<typeof openRouterPrice>;
  try {
    const [models, endpoints] = await Promise.all([
      metadata("/models"), metadata(`/models/${OPENROUTER_MODEL}/endpoints`),
    ]);
    validated = openRouterPrice(models, endpoints);
  } catch {
    throw new ModelUnavailableError("OpenRouter price metadata unavailable");
  }
  if (!validated || Date.now() - checkedAt >= maxAge) {
    throw new ModelUnavailableError("OpenRouter live pricing or endpoint capabilities could not be verified");
  }
  const price = { ...validated, verifiedAt: checkedAt };
  await tx`
    INSERT INTO settings (key, value, updated_by) VALUES (${PRICE_KEY}, ${tx.json(price)}, 'openrouter')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp()`;
  return price;
}

export async function checkOpenRouterPrice(): Promise<Price> {
  return sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    return verifyPrice(tx);
  });
}

async function billingState(db: Db): Promise<Billing | null> {
  const [row] = await db<{ value: Billing }[]>`SELECT value FROM settings WHERE key = ${BILLING_KEY}`;
  return row?.value ?? null;
}

export async function admitOpenRouter(tx: Db, input: number, output: number): Promise<number> {
  requireOpenRouter();
  const billing = await billingState(tx);
  if (billing) {
    const pending = billing.status === "pending";
    throw new BudgetExceededError("openrouter", pending ? "waiting for request cost audit" : "billing circuit", pending ? 15 : 300);
  }
  const price = await verifyPrice(tx);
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

function accountAudit(audit: Audit): Audit {
  const cost = audit.actualCost;
  const status = cost !== null && !isZero(cost) ? "charged"
    : audit.byok === true || (audit.actualModel !== null && audit.actualModel !== OPENROUTER_MODEL) ? "violation"
    : audit.generationId && audit.actualModel === OPENROUTER_MODEL && cost !== null && audit.byok === false ? "free" : "unverified";
  return { ...audit, status };
}

async function fromGeneration(id: string, key: string): Promise<Audit | null> {
  try {
    const data = record(record(await metadata("/generation?" + new URLSearchParams({ id }), key))?.data);
    if (!data || data.id !== id) return null;
    const cost = money(data.total_cost);
    return accountAudit({
      ...blank("unverified"), generationId: id, actualModel: modelId(data.model), actualCost: cost,
      source: cost !== null ? "generation" : null, byok: typeof data.is_byok === "boolean" ? data.is_byok : null,
    });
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

async function writeAudit(attemptId: number, audit: Audit, usage?: Record<string, unknown> | null): Promise<void> {
  await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const state = await billingState(tx);
    if (state?.attemptId !== attemptId || state.status !== "pending") throw new Error("OpenRouter billing claim changed unexpectedly");
    await saveAttemptAudit(tx, attemptId, audit, usage);
    if (audit.status === "free" || audit.status === "rejected") await tx`DELETE FROM settings WHERE key = ${BILLING_KEY}`;
    else await saveBilling(tx, { ...audit, attemptId });
  });
  if (audit.status === "unverified" || audit.status === "charged" || audit.status === "violation") {
    console.error(JSON.stringify({
      level: "error", event: "ai.openrouter_billing_stop", at: new Date().toISOString(),
      requestedModel: OPENROUTER_MODEL, attemptId, ...audit,
    }));
  }
}

export async function checkOpenRouterDispatch(attemptId: number, verifiedAt: number): Promise<void> {
  try {
    shutdownSignal.signal.throwIfAborted();
    requireOpenRouter();
    if (Date.now() < verifiedAt || Date.now() - verifiedAt >= ttl()) {
      throw new ModelUnavailableError("OpenRouter quote expired before dispatch");
    }
  } catch (error) {
    await writeAudit(attemptId, blank("rejected"));
    throw error;
  }
}

export async function recordOpenRouterTransportLoss(attemptId: number): Promise<void> {
  await writeAudit(attemptId, blank("unverified"));
}

export async function auditOpenRouter(
  attemptId: number, body: unknown, key: string, usage: Record<string, unknown> | null, rejection: "rejected" | "policy" | null,
): Promise<{ requestId: string | null; cost: { amount: number; currency: string; basis: "actual" } | null }> {
  const reply = record(body);
  const wireUsage = record(reply?.usage);
  const id = generationId(reply?.id);
  const actualCost = money(wireUsage?.cost);
  const byok = wireUsage?.is_byok ?? reply?.is_byok;
  let audit = accountAudit({
    ...blank("unverified"), generationId: id, actualModel: modelId(reply?.model), actualCost,
    source: actualCost !== null ? "usage" : null, byok: typeof byok === "boolean" ? byok : null,
  });
  if (rejection && !reply?.id && !reply?.usage && !Array.isArray(reply?.choices)) {
    audit = blank(rejection === "policy" ? "violation" : "rejected");
  } else if (audit.status === "unverified" && id) {
    // Persist the generation ID before lookup, so a crash leaves enough evidence to reconcile it.
    await writeAudit(attemptId, { ...audit, status: "pending" }, usage);
    const lookup = await fromGeneration(id, key);
    if (lookup) audit = accountAudit({
      ...lookup, actualModel: audit.actualModel ?? lookup.actualModel,
      actualCost: lookup.actualCost ?? audit.actualCost, source: lookup.source ?? audit.source,
      byok: lookup.byok ?? audit.byok,
      ...(lookup.status === "violation" ? { actualModel: lookup.actualModel, byok: lookup.byok } : {}),
    });
  }
  await writeAudit(attemptId, audit, usage);
  if (audit.status !== "free" && audit.status !== "rejected") {
    throw new ModelUnavailableError(`OpenRouter billing audit ${audit.status}`);
  }
  return {
    requestId: id,
    cost: audit.status === "free" ? { amount: 0, currency: "USD", basis: "actual" } : null,
  };
}

export async function resetOpenRouterBilling(attemptId: number): Promise<void> {
  requireOpenRouter();
  await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`;
    const current = await billingState(tx);
    if (current?.attemptId !== attemptId) throw new Error("OpenRouter billing stop does not match the reviewed attempt");
    const [attempt] = await tx<{ status: string }[]>`SELECT status FROM receipt_attempts WHERE id = ${attemptId} AND service = 'openrouter'`;
    if (!attempt || attempt.status === "pending") throw new Error("Wait for the attempt to finish or for stale receipt recovery");
    await verifyPrice(tx, true);
    if (current.status === "pending" || current.status === "unverified") {
      const confirmed = current.generationId && await fromGeneration(current.generationId, openRouterKey()!);
      if (!confirmed || confirmed.status !== "free") throw new Error("OpenRouter still cannot verify a free generation for this attempt");
      await saveAttemptAudit(tx, attemptId, confirmed);
    }
    await annotateReceiptAttempt(tx, attemptId, { openrouterReviewedAt: new Date().toISOString() });
    await tx`DELETE FROM settings WHERE key = ${BILLING_KEY}`;
  });
}

export async function openRouterStatus(fetchKey = false) {
  const [price, billing, [costs]] = await Promise.all([
    priceCache(sql), billingState(sql),
    sql`
      SELECT count(*)::int AS attempts,
        count(*) FILTER (WHERE usage#>>'{openrouter,status}' IN ('pending', 'unverified') OR usage->'openrouter' IS NULL)::int AS unverified,
        sum((usage#>>'{openrouter,actualCost}')::numeric) FILTER (WHERE started_at >= date_trunc('day', clock_timestamp(), 'UTC'))::text AS "verifiedCostTodayUsd",
        sum((usage#>>'{openrouter,actualCost}')::numeric)::text AS "verifiedCostTotalUsd"
      FROM receipt_attempts WHERE service = 'openrouter' AND origin = 'live'`,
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
    keyConfigured: Boolean(key), zeroCeilingsVerified: openRouterEvidence.zeroCeilingsVerified(),
    blocked: openRouterBlockReason(), billing, price,
    priceCacheRemainingSeconds: price ? Math.max(0, Math.floor((price.verifiedAt + ttl() - Date.now()) / 1000)) : 0,
    costs, keyUsage,
  };
}
