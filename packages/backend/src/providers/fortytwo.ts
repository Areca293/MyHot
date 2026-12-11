import { setTimeout as sleep } from "node:timers/promises";
import { load } from "cheerio";
import { z } from "zod";
import { sql, type Db } from "../db.ts";
import { shutdownSignal } from "../lib/shutdown.ts";
import { modelQuotaClock, ModelCapacityError } from "./model-quota.ts";
import { managedUsage } from "./managed-transport.ts";
import { isZero, money, parseOpenRouterJson, record } from "./openrouter-policy.ts";
import { FORTYTWO_ENDPOINT, FORTYTWO_MODEL, FORTYTWO_PRICING, FORTYTWO_TIMEOUT_MS, fortytwoAccount, fortytwoBlockReason } from "./fortytwo-policy.ts";
import { annotateReceiptAttempt, BudgetExceededError, ModelUnavailableError, ProviderRejectedError, rejectionDetail } from "./receipts.ts";

const lock = "budget:fortytwo";
const PRICE_TTL = 300_000;
const AUDIT_HOURS = 24;
const LEASE_SECONDS = FORTYTWO_TIMEOUT_MS / 1000 + 15;
const PRICE_HEADERS = ["Model", "Model ID", "Input / 1M tokens", "Cached input / 1M tokens", "Output / 1M tokens"];
const hardDefaults = { rpm: 10, rph: 250, hourlyInput: 500_000, hourlyOutput: 100_000, dailyInput: 3_000_000, dailyOutput: 1_000_000 };
const softDefaults = { rpm: 9, rph: 240, hourlyInput: 475_000, hourlyOutput: 95_000, dailyInput: 2_850_000, dailyOutput: 950_000 };
const quotaKeys = Object.keys(hardDefaults) as Array<keyof typeof hardDefaults>;
type Quota = typeof hardDefaults;
const Positive = z.int().positive().optional();
const Caps = z.strictObject({ rpm: Positive, rph: Positive, hourlyInput: Positive, hourlyOutput: Positive, dailyInput: Positive, dailyOutput: Positive });
const Limits = z.strictObject({ hard: Caps.optional(), soft: Caps.optional() });
const quota = (get: (key: keyof Quota) => number) => Object.fromEntries(quotaKeys.map(key => [key, get(key)])) as Quota;

function limits() {
  try {
    const caps = Limits.parse(JSON.parse(process.env.FORTYTWO_LIMITS || "{}"));
    const hard = quota(key => Math.min(caps.hard?.[key] ?? hardDefaults[key], hardDefaults[key]));
    return { hard, soft: quota(key => Math.min(caps.soft?.[key] ?? softDefaults[key], hard[key])) };
  } catch {
    throw new ModelUnavailableError("Fortytwo quota configuration is invalid");
  }
}

const setting = (account: string, scope: string) => `model.fortytwo.${scope}.${account}`;
type Price = { verifiedAt: number };
type Cooldown = { reason: string; until: number; strikes: number; cap?: number; recoverAt?: number };
const scopes = ["account", "model", "concurrency", "provider"] as const;
type Scope = typeof scopes[number];
const coolKey = (account: string, scope: Scope) => setting(account, `cooldown.${scope}`);
const deferred = (reason: string, seconds = 300) => new BudgetExceededError("fortytwo", reason, Math.max(1, Math.ceil(seconds)));
const longerMetrics = ["rph", "hourlyInput", "hourlyOutput", "dailyInput", "dailyOutput"] as const;

export class FortytwoShortWindowError extends BudgetExceededError {
  readonly scope: "concurrency" | "rpm";
  constructor(scope: "concurrency" | "rpm", reason: string, retryAfterSeconds: number) {
    super("fortytwo", reason, Math.max(1, Math.ceil(retryAfterSeconds)));
    this.scope = scope;
  }
}

export function isFortytwoShortWindowBudget(error: unknown): error is FortytwoShortWindowError {
  return error instanceof FortytwoShortWindowError;
}

/** Briefly wait inline when the 1-minute window is about to open, without spilling over to lower tiers. */
export async function paceFortytwo<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof FortytwoShortWindowError) || error.scope !== "rpm" || error.retryAfterSeconds > 8) throw error;
    await sleep(error.retryAfterSeconds * 1000, undefined, { signal: shutdownSignal.signal });
    return send();
  }
}

async function get<T>(db: Db, key: string): Promise<T | undefined> {
  const [row] = await db<{ value: T }[]>`SELECT value FROM settings WHERE key = ${key}`;
  return row?.value;
}

async function transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
  const result = await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${lock}))`;
    return { value: await fn(tx) };
  });
  return result.value;
}

async function set(db: Db, key: string, value: Record<string, unknown>) {
  await db`INSERT INTO settings (key, value, updated_by) VALUES (${key}, ${db.json(value as never)}, 'fortytwo')
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp()`;
}

export function fortytwoPricingIsFree(html: string): boolean {
  const $ = load(html);
  const rows = $("table").toArray().flatMap(table => {
    const headers = $(table).find("thead th").map((_, cell) => $(cell).text().trim()).get();
    if (JSON.stringify(headers) !== JSON.stringify(PRICE_HEADERS)) return [];
    return $(table).find("tbody tr").toArray().map(row => $(row).children("td").map((_, cell) => $(cell).text().trim()).get());
  }).filter(cells => cells[1] === FORTYTWO_MODEL);
  return rows.length === 1 && rows[0]!.length === PRICE_HEADERS.length
    && rows[0]!.slice(2).every(price => price.startsWith("$") && isZero(price.slice(1)));
}

async function verifyPrice(tx: Db, account: string, key: string, now: Date) {
  const priceKey = setting(account, "pricing");
  const cached = await get<Price>(tx, priceKey);
  const verifiedAt = now.getTime();
  if (cached && verifiedAt >= cached.verifiedAt && verifiedAt - cached.verifiedAt < PRICE_TTL) return cached.verifiedAt;
  const options = { redirect: "error" as const, signal: AbortSignal.timeout(8_000) };
  try {
    const [pricing, models] = await Promise.all([
      fetch(FORTYTWO_PRICING, { ...options, headers: { accept: "text/html", "cache-control": "no-cache" } }),
      fetch(`${FORTYTWO_ENDPOINT}/models`, { ...options, headers: { authorization: `Bearer ${key}` } }),
    ]);
    if (!pricing.ok || !models.ok) throw new Error("Fortytwo metadata fetch failed");
    const catalog: unknown = record(await models.json())?.data;
    if (!Array.isArray(catalog) || catalog.filter(item => record(item)?.id === FORTYTWO_MODEL).length !== 1
      || !fortytwoPricingIsFree(await pricing.text())) throw new Error("Fortytwo free model could not be verified");
  } catch {
    throw deferred("official free status could not be verified");
  }
  await set(tx, priceKey, { verifiedAt });
  return verifiedAt;
}

function activeCap(cooldown: Cooldown | undefined, now: number) {
  // Start with a small local cap. A concurrency refusal reduces it across workers, and
  // the cap returns to its initial level after a quiet period. The provider cap can vary.
  return cooldown?.cap && (cooldown.recoverAt ?? 0) > now ? cooldown.cap : 4;
}

async function usageWindow(db: Db, account: string, exact: string) {
  const clock = db`${exact}::text::timestamptz`;
  const [row] = await db<Array<Quota & { reserved: number; inFlight: number; minuteReset: Date | null }>>`
    WITH recent AS (
      SELECT started_at, coalesce(finished_at, started_at) AS settled_at, status, usage,
        coalesce((usage->>'uncached_input_tokens')::bigint, (usage->>'estimated_prompt_tokens')::bigint, 0) AS input,
        coalesce((usage->>'completion_tokens')::bigint, (usage->>'estimated_completion_tokens')::bigint, 0) AS output
      FROM receipt_attempts
      WHERE service = 'fortytwo' AND model = ${FORTYTWO_MODEL} AND origin = 'live'
        AND started_at > ${clock} - interval '24 hours' - make_interval(secs => ${LEASE_SECONDS})
        AND usage->>'fortytwo_account' = ${account} AND NOT coalesce(usage->>'fortytwo_state' IN ('refused', 'unsent'), false)
    )
    SELECT count(*) FILTER (WHERE started_at > ${clock} - interval '1 minute')::int AS rpm,
           count(*) FILTER (WHERE started_at > ${clock} - interval '1 hour')::int AS rph,
           coalesce(sum(input) FILTER (WHERE settled_at > ${clock} - interval '1 hour'), 0)::float8 AS "hourlyInput",
           coalesce(sum(output) FILTER (WHERE settled_at > ${clock} - interval '1 hour'), 0)::float8 AS "hourlyOutput",
           coalesce(sum(input) FILTER (WHERE settled_at > ${clock} - interval '24 hours'), 0)::float8 AS "dailyInput",
           coalesce(sum(output) FILTER (WHERE settled_at > ${clock} - interval '24 hours'), 0)::float8 AS "dailyOutput",
           count(*) FILTER (WHERE NOT (usage ? 'uncached_input_tokens'))::int AS reserved,
           count(*) FILTER (WHERE status = 'pending' AND started_at > ${clock} - make_interval(secs => ${LEASE_SECONDS}))::int AS "inFlight",
           min(started_at) FILTER (WHERE started_at > ${clock} - interval '1 minute') + interval '1 minute' AS "minuteReset"
    FROM recent`;
  return row!;
}

async function billingBlock(db: Db, account: string) {
  const stop = await get<{ reason: string }>(db, setting(account, "billing"));
  if (stop) return stop.reason;
  const [row] = await db<{ reason: string }[]>`
    SELECT CASE usage->>'fortytwo_state'
             WHEN 'unverified' THEN 'request cost could not be confirmed'
             WHEN 'dispatched' THEN 'dispatched request has no audit result'
             ELSE 'account Logs reconciliation is overdue' END AS reason
    FROM receipt_attempts WHERE service = 'fortytwo' AND origin = 'live' AND cost IS NULL
      AND usage->>'fortytwo_account' = ${account}
      AND (usage->>'fortytwo_state' = 'unverified'
           OR (usage->>'fortytwo_state' = 'dispatched' AND started_at <= clock_timestamp() - make_interval(secs => ${LEASE_SECONDS}))
           OR (usage->>'fortytwo_state' = 'policy_zero' AND started_at <= clock_timestamp() - make_interval(hours => ${AUDIT_HOURS})))
    ORDER BY id DESC LIMIT 1`;
  return row?.reason ?? null;
}

async function cooldowns(db: Db, account: string, now: number) {
  const rows = await db<{ key: string; value: Cooldown }[]>`SELECT key, value FROM settings WHERE key IN ${db(scopes.map(scope => coolKey(account, scope)))}`;
  const active = rows.filter(row => row.value.until > now).sort((a, b) => b.value.until - a.value.until);
  return { active, cap: activeCap(rows.find(row => row.key === coolKey(account, "concurrency"))?.value, now) };
}

async function checkState(db: Db, account: string, now: number) {
  const billing = await billingBlock(db, account);
  if (billing) throw deferred(`billing circuit: ${billing}`);
  const { active, cap } = await cooldowns(db, account, now);
  if (active[0]) throw deferred(active[0].value.reason, (active[0].value.until - now) / 1000);
  return cap;
}

/** The receipt transaction holds the same provider lock for all keys and processes. */
export async function reserveFortytwo(tx: Db, account: string, key: string, input: number, output: number, priority = false) {
  const { now, exact } = await modelQuotaClock(tx);
  const concurrency = await checkState(tx, account, now.getTime());
  const caps = limits();
  const used = await usageWindow(tx, account, exact);
  const needed = { rpm: 1, rph: 1, hourlyInput: input, hourlyOutput: output, dailyInput: input, dailyOutput: output };
  const longerWindowAvailable = longerMetrics.every(metric => {
    const cap = priority ? caps.hard[metric] : caps.soft[metric];
    return used[metric] + needed[metric] <= cap;
  });
  if (used.inFlight >= concurrency) {
    throw longerWindowAvailable
      ? new FortytwoShortWindowError("concurrency", "concurrency reservation", 5)
      : deferred("concurrency reservation", 5);
  }
  const rpmSeconds = used.minuteReset ? Math.max(1, Math.ceil((used.minuteReset.getTime() - now.getTime()) / 1000)) : 10;
  const retrySeconds: Quota = { rpm: rpmSeconds, rph: 60, hourlyInput: 60, hourlyOutput: 60, dailyInput: 300, dailyOutput: 300 };
  for (const metric of quotaKeys) {
    if (needed[metric] > caps.hard[metric]) throw new ModelCapacityError(`Fortytwo request exceeds ${metric} hard quota`);
    if (used[metric] + needed[metric] > caps.hard[metric]) {
      throw metric === "rpm" && longerWindowAvailable
        ? new FortytwoShortWindowError("rpm", `${metric} hard quota`, retrySeconds[metric])
        : deferred(`${metric} hard quota`, retrySeconds[metric]);
    }
    if (!priority && used[metric] + needed[metric] > caps.soft[metric]) {
      throw metric === "rpm" && longerWindowAvailable
        ? new FortytwoShortWindowError("rpm", `${metric} soft quota`, retrySeconds[metric])
        : deferred(`${metric} soft quota`, retrySeconds[metric]);
    }
  }
  return verifyPrice(tx, account, key, now);
}

export async function claimFortytwo(tx: Db, attemptId: number, account: string, verifiedAt: number) {
  await annotateReceiptAttempt(tx, attemptId, { fortytwo_account: account, fortytwo_state: "reserved", fortytwo_price_verified_at: verifiedAt });
}

export async function dispatchFortytwo(attemptId: number, account: string, verifiedAt: number) {
  const failure = await transaction(async tx => {
    const now = Date.now();
    try {
      await checkState(tx, account, now);
      if (fortytwoBlockReason() || now < verifiedAt || now - verifiedAt >= PRICE_TTL) throw deferred("free pricing verification expired");
    } catch (error) {
      if (!(error instanceof BudgetExceededError)) throw error;
      await annotateReceiptAttempt(tx, attemptId, { fortytwo_state: "unsent" });
      return error;
    }
    await annotateReceiptAttempt(tx, attemptId, { fortytwo_state: "dispatched" });
    return null;
  });
  return failure;
}

export function fortytwoUsage(value: unknown): Record<string, unknown> | null {
  const usage = managedUsage(value);
  const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = usage ?? {};
  const cached = record(usage?.prompt_tokens_details)?.cached_tokens;
  const reasoning = record(usage?.completion_tokens_details)?.reasoning_tokens;
  if (typeof input !== "number" || typeof output !== "number" || typeof total !== "number" || input + output !== total
    || ![input, output, total].every(Number.isSafeInteger) || (cached !== undefined && (typeof cached !== "number" || cached > input))
    || (reasoning !== undefined && (typeof reasoning !== "number" || reasoning > output))) return null;
  // Missing cache detail leaves all prompt tokens reserved as uncached. Keep the distinction in statistics.
  return { ...usage, uncached_input_tokens: input - (typeof cached === "number" ? cached : 0), fortytwo_cache_reported: cached !== undefined };
}

async function setCooldown(tx: Db, account: string, scope: Scope, reason: string, retryAfter: number, minimum: number) {
  const now = Date.now();
  const sk = coolKey(account, scope);
  const previous = await get<Cooldown>(tx, sk);
  const strikes = previous && previous.until + 5 * 60_000 > now ? previous.strikes + 1 : 1;
  const until = Math.max(previous?.until ?? 0, now + Math.max(retryAfter, Math.min(300_000, minimum * 2 ** Math.min(strikes - 1, 6))));
  const cap = scope === "concurrency" ? Math.max(1, Math.floor(activeCap(previous, now) / 2)) : undefined;
  await set(tx, sk, { reason, until, strikes, ...(cap ? { cap, recoverAt: until + 5 * 60_000 } : {}) });
  return deferred(reason, (until - now) / 1000);
}

function retryAfter(response: Response) {
  const value = response.headers.get("retry-after")?.trim() ?? "";
  const delay = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}

export const fortytwoRequestId = (response?: Response) => {
  const id = response?.headers.get("x-request-id") ?? "";
  return /^[\w.-]{1,160}$/.test(id) ? id : null;
};

export async function recordFortytwoLoss(account: string, attemptId: number, requestId: string | null, unsent: boolean) {
  await transaction(async tx => {
    await annotateReceiptAttempt(tx, attemptId, { fortytwo_state: unsent ? "unsent" : "transport_loss" }, { requestId, cost: null });
    if (!unsent) {
      // Force live zero-price re-verification and pause briefly instead of latching a permanent stop on sleep/disconnect.
      await tx`DELETE FROM settings WHERE key = ${setting(account, "pricing")}`;
      await setCooldown(tx, account, "provider", "transport outcome could not be verified", 0, 60_000);
    }
  });
}

type FortytwoOutcome = {
  usage: Record<string, unknown> | null; requestId: string | null;
  rejection?: ProviderRejectedError; cooldown?: BudgetExceededError;
};

export async function auditFortytwo(account: string, attemptId: number, response: Response, body: string): Promise<FortytwoOutcome> {
  let reply: Record<string, unknown> | null = null;
  try { reply = record(parseOpenRouterJson(body)); } catch { /* Missing evidence is handled below. */ }
  const requestId = fortytwoRequestId(response);
  const raw = record(reply?.usage);
  const usage = fortytwoUsage(raw);
  const prices = [raw?.cost, raw?.total_cost, reply?.cost, reply?.total_cost].filter(value => value !== undefined);
  const charge = prices.find(value => money(value) !== null && !isZero(value));
  const tools = raw?.server_tool_use;
  const toolValues = Object.values(record(tools) ?? {});
  const unexpectedTools = tools !== undefined && (!record(tools) || toolValues.some(value => value !== 0));
  const code = rejectionDetail(body).code;
  const status = response.status;
  const refused = (status >= 400 && status < 500) || status === 503 && ["admission_unavailable", "server_draining"].includes(code);
  const reportedZero = prices.length > 0 && prices.every(isZero);
  const state = charge !== undefined ? "charged"
    : unexpectedTools || (prices.length && !reportedZero) ? "unverified"
    : refused ? "refused" : response.ok && reply?.model === FORTYTWO_MODEL && usage && requestId
      ? "policy_zero" : "unverified";
  const actual = charge !== undefined ? String(charge) : null;
  const fallback = { usage, requestId };
  const outcome = await transaction(async tx => {
    await annotateReceiptAttempt(tx, attemptId, { ...usage, fortytwo_state: state, ...(actual ? { fortytwo_cost_source: "response" } : {}) }, { requestId, cost: actual });
    if (charge !== undefined) await set(tx, setting(account, "billing"), { reason: "provider reported a nonzero cost", attemptId });
    if (state === "charged" || state === "unverified" || response.ok) return fallback;
    const classification: { scope: Scope; reason: string; min: number } | null = code === "concurrency_limit_exceeded" && status === 429 ? { scope: "concurrency", reason: "provider concurrency limit", min: 1000 }
      : code === "rate_limit_exceeded" && status === 429 ? { scope: "model", reason: "account/model rate limit", min: 5000 }
      : ((status === 429 && code === "billing_limit_exceeded") || [401, 402, 403].includes(status)) ? { scope: "account", reason: "account authentication or billing restriction", min: 300_000 }
      : status === 404 ? { scope: "model", reason: "provider model unavailable", min: 60_000 }
      : status === 429 || status === 503 ? { scope: "provider", reason: "provider capacity unavailable", min: 1000 }
      : null;
    if (status === 404 || status === 402) await tx`DELETE FROM settings WHERE key = ${setting(account, "pricing")}`;
    const cooldown = classification ? await setCooldown(tx, account, classification.scope, classification.reason,
      retryAfter(response), classification.min) : undefined;
    const reason = classification?.reason ?? (code === "context_length_exceeded" ? "context_limit" : "request_failed");
    return { ...fallback, cooldown, rejection: new ProviderRejectedError(`Fortytwo HTTP ${status}: ${reason}`, status, Boolean(cooldown)) };
  });
  // Commit audit evidence before the receipt handler marks the logical result unknown.
  if (state === "charged" || state === "unverified") throw new Error(`Fortytwo ${state} response requires account Logs reconciliation`);
  return outcome;
}

export async function fortytwoPendingAudit(account: string) {
  return sql<{ id: number; requestId: string | null; at: Date; state: string }[]>`
    SELECT id::float8 AS id, request_id AS "requestId", started_at AS at, usage->>'fortytwo_state' AS state
    FROM receipt_attempts WHERE service = 'fortytwo' AND origin = 'live' AND cost IS NULL
      AND usage->>'fortytwo_account' = ${account} AND usage->>'fortytwo_state' IN ('policy_zero', 'unverified', 'transport_loss', 'dispatched')
      AND (status <> 'pending' OR started_at <= clock_timestamp() - make_interval(secs => ${LEASE_SECONDS}))
    ORDER BY id`;
}

/** Match operator-supplied official Logs rows to this account and attempt without storing API keys. */
export async function reconcileFortytwo(account: string, entries: Array<{ id: number; requestId: string; cost: string }>) {
  const conflicts: number[] = [];
  for (const { id, requestId, cost } of entries) {
    if (!Number.isSafeInteger(id) || id < 1 || !/^[\w.-]{1,160}$/.test(requestId) || !/^\d{1,20}(?:\.\d{1,6})?$/.test(cost)) {
      conflicts.push(id);
      continue;
    }
    const matched = await transaction(async tx => {
      const [row] = await tx<{ request_id: string | null; cost: string | null }[]>`
        SELECT request_id, cost FROM receipt_attempts WHERE id = ${id} AND service = 'fortytwo' AND origin = 'live'
          AND usage->>'fortytwo_account' = ${account} AND usage->>'fortytwo_state' IN ('policy_zero','unverified','transport_loss','dispatched','audited','charged')
          AND (status <> 'pending' OR started_at <= clock_timestamp() - make_interval(secs => ${LEASE_SECONDS})) FOR UPDATE`;
      if (!row || (row.request_id && row.request_id !== requestId) || (row.cost && !isZero(row.cost) && isZero(cost))) return false;
      const [duplicate] = await tx`SELECT id FROM receipt_attempts WHERE service = 'fortytwo' AND origin = 'live' AND id <> ${id}
        AND request_id = ${requestId} AND usage->>'fortytwo_account' = ${account} LIMIT 1`;
      if (duplicate) return false;
      await annotateReceiptAttempt(tx, id, { fortytwo_state: isZero(cost) ? "audited" : "charged", fortytwo_cost_source: "account_logs" }, { requestId, cost });
      if (!isZero(cost)) await set(tx, setting(account, "billing"), { reason: "account Logs confirmed a nonzero cost", attemptId: id });
      return true;
    });
    if (!matched) conflicts.push(id);
  }
  if (conflicts.length) throw new Error(`Account Logs row conflicts with Fortytwo attempts: ${conflicts.join(", ")}`);
}

export async function fortytwoOverview() {
  const account = fortytwoAccount();
  if (!account) return null;
  const { now, exact } = await modelQuotaClock(sql);
  const [used, billing, price, cooldown, pending] = await Promise.all([
    usageWindow(sql, account, exact), billingBlock(sql, account), get<Price>(sql, setting(account, "pricing")),
    cooldowns(sql, account, now.getTime()),
    sql<{ count: number }[]>`SELECT count(*)::int AS count FROM receipt_attempts WHERE service = 'fortytwo' AND origin = 'live'
      AND usage->>'fortytwo_account' = ${account} AND cost IS NULL AND usage->>'fortytwo_state' IN ('policy_zero','unverified','transport_loss','dispatched')`,
  ]);
  let caps;
  let blocked = fortytwoBlockReason();
  try { caps = limits(); } catch { blocked ??= "invalid quota configuration"; }
  const { minuteReset: _minuteReset, ...usedSummary } = used;
  return { model: FORTYTWO_MODEL, blocked, billing, priceVerifiedAt: price ? new Date(price.verifiedAt).toISOString() : null,
    priceCurrent: Boolean(price && now.getTime() >= price.verifiedAt && now.getTime() - price.verifiedAt < PRICE_TTL),
    pendingBilling: pending[0]!.count, used: usedSummary, limits: caps ?? null,
    remaining: caps ? quota(metric => Math.max(0, caps.hard[metric] - used[metric])) : null,
    concurrency: cooldown.cap, cooldowns: cooldown.active.map(({ value }) => ({ reason: value.reason, until: new Date(value.until).toISOString() })),
  };
}
