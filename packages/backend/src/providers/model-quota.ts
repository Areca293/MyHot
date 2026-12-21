import { z } from "zod";
import { sql, type Db } from "../db.ts";
import { MANAGED_MODELS, managedRouting, type ManagedModel } from "./model-config.ts";
import { BudgetExceededError } from "./receipts.ts";

type Limits = { rpm: number; tpm: number; rpd: number; tpd: number; softRpm: number; softTpm: number; softRpd: number };
type Window = { rpm: number; tpm: number; rpd: number; tpd: number; estimated: number; minuteReset: Date | null; dayReset: Date | null };

const defaults: Record<string, readonly [number, number, number, number, number, number, number]> = {
  GEMINI_FLASH_LITE_LIMITS: [15, 250_000, 500, 0, 12, 200_000, 400],
  GEMINI_SMALL_LIMITS: [15, 250_000, 500, 0, 12, 200_000, 400],
  GEMINI_FLASH_LIMITS: [3, 250_000, 6, 0, 2, 200_000, 4],
  GROQ_ROUTINE_LIMITS: [30, 8000, 1000, 200_000, 30, 8000, 1000],
  GROQ_ADVANCED_LIMITS: [30, 8000, 1000, 200_000, 30, 8000, 1000],
  OPENROUTER_LIMITS: [20, 0, 1000, 0, 18, 0, 990],
  OPENROUTER_PAID_LIMITS: [20, 0, 5000, 0, 18, 0, 4500],
};

const cap = z.number().int().nonnegative().optional();
const LimitsOverride = z.strictObject({ rpm: cap, tpm: cap, rpd: cap, tpd: cap, softRpm: cap, softTpm: cap, softRpd: cap });

function readLimits(name: string): Limits {
  const [rpm, tpm, rpd, tpd, softRpm, softTpm, softRpd] = defaults[name] ?? [0, 0, 0, 0, 0, 0, 0];
  const value = process.env[name]?.trim();
  let override: z.infer<typeof LimitsOverride> = {};
  if (value) {
    try { override = LimitsOverride.parse(JSON.parse(value)); }
    catch { throw new Error(`${name} must be a JSON object with non-negative integer quota limits`); }
  }
  const hard = { rpm: override.rpm ?? rpm, tpm: override.tpm ?? tpm, rpd: override.rpd ?? rpd, tpd: override.tpd ?? tpd };
  if ((name === "OPENROUTER_LIMITS" || name === "OPENROUTER_PAID_LIMITS")
    && (!hard.rpm || !hard.rpd || !overrideSoft(override.softRpm) || !overrideSoft(override.softRpd))) {
    throw new Error("OpenRouter request limits must be positive");
  }
  if (name === "OPENROUTER_LIMITS") {
    hard.rpm = Math.min(hard.rpm, rpm);
    hard.rpd = Math.min(hard.rpd, rpd);
  }
  const soft = (key: "softRpm" | "softTpm" | "softRpd", limit: number, fallback: number) => {
    const requested = override[key] ?? fallback;
    return limit ? Math.min(requested, limit) : override[key] ?? 0;
  };
  return { ...hard, softRpm: soft("softRpm", hard.rpm, softRpm), softTpm: soft("softTpm", hard.tpm, softTpm), softRpd: soft("softRpd", hard.rpd, softRpd) };
}

export function readModelQuotaLimits(name: string): Limits {
  return readLimits(name);
}

const overrideSoft = (value: number | undefined) => value === undefined || value > 0;
const sharedEnv = (model: ManagedModel) => ({
  fortytwo: "FORTYTWO_LIMITS", gemini: "GEMINI_PROJECT_LIMITS", groq: "GROQ_ORG_LIMITS",
  openrouter: "OPENROUTER_LIMITS", openrouter_paid: "OPENROUTER_PAID_LIMITS",
})[model.service];
const coolKey = (model: ManagedModel, shared = false) => `model.quota.${model.service}${shared ? "" : ":" + encodeURIComponent(model.model)}`;

function windows(model: ManagedModel, now: Date | string) {
  // Keep the text parameter as text through the driver to preserve PostgreSQL microseconds.
  const timestamp = sql`${typeof now === "string" ? now : now.toISOString()}::text::timestamptz`;
  const minute = sql`${timestamp} - interval '1 minute'`;
  const zone = model.service === "gemini" ? "America/Los_Angeles" : "UTC";
  const day = sql`date_trunc('day', ${timestamp} AT TIME ZONE ${zone})`;
  return {
    timestamp, minute,
    day: model.service !== "groq" ? sql`${day} AT TIME ZONE ${zone}` : sql`${timestamp} - interval '24 hours'`,
    dayReset: sql`(${day} + interval '1 day') AT TIME ZONE ${zone}`,
  };
}

async function windowUsage(db: Db, model: ManagedModel, now: Date | string) {
  const { timestamp, minute, day, dayReset } = windows(model, now);
  const input = sql`coalesce((usage->>'prompt_tokens')::bigint, (usage->>'estimated_prompt_tokens')::bigint, 0)`;
  const tokens = model.service === "gemini" ? input
    : sql`${input} + coalesce((usage->>'completion_tokens')::bigint, (usage->>'estimated_completion_tokens')::bigint, 0)`;
  // Include known legacy GPT-OSS attempts when upgrading an existing deployment.
  const legacy = model.service === "groq" ? sql`OR (service = 'llm' AND model IN ('openai/gpt-oss-120b', 'openai/gpt-oss-20b'))` : sql``;
  const totals = (filter: ReturnType<typeof sql>) => sql`
    SELECT count(*) FILTER (WHERE started_at > ${minute})::int AS rpm,
           coalesce(sum(tokens) FILTER (WHERE started_at > ${minute}), 0)::float8 AS tpm,
           count(*) FILTER (WHERE started_at >= ${day})::int AS rpd,
           coalesce(sum(tokens) FILTER (WHERE started_at >= ${day}), 0)::float8 AS tpd,
           count(*) FILTER (WHERE estimated)::int AS estimated,
           min(started_at) FILTER (WHERE started_at > ${minute}) + interval '1 minute' AS "minuteReset",
           ${model.service !== "groq" ? dayReset : sql`min(started_at) + interval '24 hours'`} AS "dayReset"
    FROM attempts ${filter}`;
  const [used, shared] = await db<Window[]>`
    WITH attempts AS MATERIALIZED (
      SELECT model, started_at, CASE WHEN status <> 'failed' THEN ${tokens} END AS tokens,
        status <> 'failed' AND usage->>'prompt_tokens' IS NULL AS estimated
      FROM receipt_attempts
      WHERE origin = 'live' AND (service = ${model.service} ${legacy})
        AND (error IS NULL OR error NOT LIKE 'connect failed:%')
        AND NOT coalesce(service = 'openrouter' AND status = 'failed' AND usage#>>'{openrouter,status}' = 'rejected' AND error LIKE 'openrouter HTTP 400:%', false)
        AND NOT coalesce(service = 'gemini' AND status = 'failed' AND error LIKE 'gemini HTTP 503:%', false)
        AND usage#>>'{openrouter_paid,status}' IS DISTINCT FROM 'unsent'
        AND started_at >= least(${day}, ${minute}) AND started_at <= ${timestamp}
    )
    ${totals(sql`WHERE model = ${model.model}`)} UNION ALL ${totals(sql``)}`;
  return [used!, shared!] as const;
}

function modelLimits(model: ManagedModel): Limits[] {
  // If two roles point to the same API model, both sets of caps apply to one budget.
  return Object.values(MANAGED_MODELS)
    .filter(candidate => candidate.service === model.service && candidate.model === model.model)
    .map(candidate => readLimits(candidate.limitsEnv));
}

type Reservation = { estimated_prompt_tokens: number; estimated_completion_tokens: number };

export class ModelCapacityError extends Error {}

export const MODEL_RECHECK_SECONDS = 5 * 60;

/** A job can reconsider its eligible routes while each provider keeps its own cooldown. */
export function modelRetrySeconds(error: BudgetExceededError): number {
  return managedRouting() && (error.service === "gemini" || error.service === "groq" || error.service === "openrouter" || error.service === "openrouter_paid" || error.service === "fortytwo" || error.service === "cloudflare" || error.service === "ai")
    ? Math.min(error.retryAfterSeconds, MODEL_RECHECK_SECONDS) : error.retryAfterSeconds;
}

/** Use the receipt ledger's clock and preserve its precision through PostgreSQL comparisons. */
export async function modelQuotaClock(db: Db) {
  const [clock] = await db<{ now: Date; exact: string }[]>`SELECT now, now::text AS exact FROM (SELECT clock_timestamp() AS now) clock`;
  return clock!;
}

/** Called under the receipt transaction's provider lock, immediately before inserting the attempt. */
export async function reserveModelQuota(tx: Db, model: ManagedModel, usage: Reservation, priority: boolean): Promise<void> {
  const { now, exact } = await modelQuotaClock(tx);
  const [paused] = await tx<{ until: number; shared: boolean }[]>`
    SELECT max((value->>'until')::bigint)::float8 AS until,
           coalesce(bool_or(key = ${coolKey(model, true)} AND (value->>'until')::bigint > ${now.getTime()}), false) AS shared
    FROM settings
    WHERE key IN (${coolKey(model)}, ${coolKey(model, true)})
      AND (${model.service !== "openrouter"} OR value->>'reason' = 'provider configuration')`;
  if (paused?.until > now.getTime()) {
    throw deferred(model, paused.shared ? "provider cooldown" : "model cooldown", new Date(paused.until), now);
  }
  const tokens = usage.estimated_prompt_tokens + (model.service === "groq" ? usage.estimated_completion_tokens : 0);
  const sharedScope = { label: "shared", shared: true, limits: [readLimits(sharedEnv(model))] };
  const scopes = model.service === "openrouter" || model.service === "openrouter_paid" ? [sharedScope]
    : [{ label: "model", shared: false, limits: modelLimits(model) }, sharedScope];
  const usageByScope = await windowUsage(tx, model, exact);
  for (const { label, shared, limits } of scopes) {
    if (shared && !limits.some(limit => Object.values(limit).some(Boolean))) continue;
    const used = usageByScope[shared ? 1 : 0];
    for (const { rpm, tpm, rpd, tpd, softRpm, softTpm, softRpd } of limits) {
      if ((tpm && tokens > tpm) || (tpd && tokens > tpd)) throw new ModelCapacityError(`${model.service} input exceeds ${label} token quota per request`);
      if ((rpd && used.rpd >= rpd) || (tpd && used.tpd + tokens > tpd)) throw deferred(model, `${label} daily hard quota`, used.dayReset, now);
      if (model.service === "openrouter" && !priority && softRpd && used.rpd >= softRpd) {
        throw deferred(model, `${label} daily soft quota`, used.dayReset, now);
      }
      if ((rpm && used.rpm >= rpm) || (tpm && used.tpm + tokens > tpm)) throw deferred(model, `${label} minute hard quota`, used.minuteReset, now);
      if (priority) continue;
      if (model.service !== "openrouter" && softRpd && used.rpd >= softRpd) throw deferred(model, `${label} daily soft quota`, used.dayReset, now);
      // A single valid input over the soft TPM can use the hard headroom in an empty window.
      if ((softRpm && used.rpm >= softRpm) || (softTpm && used.tpm > 0 && used.tpm + tokens > softTpm)) {
        throw deferred(model, `${label} minute soft quota`, used.minuteReset, now);
      }
    }
  }
}

function deferred(model: ManagedModel, reason: string, until: Date | null, now: Date): BudgetExceededError {
  return new BudgetExceededError(model.service, reason, Math.max(1, Math.ceil(((until?.getTime() ?? now.getTime() + 60_000) - now.getTime()) / 1000)));
}

export async function modelCooldown(model: ManagedModel, reason: string, delayMs: number, shared = false, daily = false): Promise<BudgetExceededError> {
  const now = new Date();
  const [row] = await sql<{ until: Date }[]>`
    SELECT greatest(${new Date(now.getTime() + delayMs)}::timestamptz,
      ${daily && model.service !== "groq" ? windows(model, now).dayReset : sql`'-infinity'::timestamptz`}) AS until`;
  const until = row!.until;
  // Take the same lock as quota admission. An older response must never shorten an existing stop.
  await sql.begin(async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${"budget:" + model.service}))`;
    await tx`
      INSERT INTO settings (key, value, updated_by) VALUES (${coolKey(model, shared)}, ${tx.json({ until: until.getTime(), reason })}, 'model.quota')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
      WHERE (settings.value->>'until')::bigint < (EXCLUDED.value->>'until')::bigint`;
  });
  return deferred(model, reason, until, now);
}

/** Includes framing and schema; UTF-8 bytes give extra headroom for CJK and unusual text. */
export function estimateModelInput(wire: string): number {
  return Math.ceil(Buffer.byteLength(wire) / 2) + 32;
}

export async function modelQuotaOverview(at?: Date, db: Db = sql, providers?: readonly ManagedModel["service"][]) {
  const { now, exact } = at ? { now: at, exact: at.toISOString() } : await modelQuotaClock(db);
  return Promise.all(Object.entries(MANAGED_MODELS)
    .filter(([, model]) => providers ? providers.includes(model.service) : model.service !== "fortytwo").map(async ([role, model]) => {
    const [[used, shared], cooldown] = await Promise.all([
      windowUsage(db, model, exact),
      db<{ key: string; value: { until: number; reason: string } }[]>`SELECT key, value FROM settings
        WHERE key IN (${coolKey(model)}, ${coolKey(model, true)}) AND (value->>'until')::bigint > ${now.getTime()}
          AND (${model.service !== "openrouter"} OR value->>'reason' = 'provider configuration')`,
    ]);
    const limits = readLimits(model.limitsEnv);
    const sharedLimits = readLimits(sharedEnv(model));
    const remaining = (c: Limits, u: Window) => Object.fromEntries((["rpm", "tpm", "rpd", "tpd"] as const)
      .map(key => [key, c[key] ? Math.max(0, c[key] - u[key]) : null]));
    return {
      role, provider: model.service, model: model.model, used, limits,
      remaining: model.service === "openrouter" || model.service === "openrouter_paid" ? remaining(sharedLimits, shared) : remaining(limits, used),
      shared: { used: shared, limits: sharedLimits, remaining: remaining(sharedLimits, shared) },
      cooldown: cooldown.map(row => row.value),
    };
  }));
}

/** Planning hint only. Admission still reserves under the provider lock against fresh usage. */
export async function modelBatchHeadroom(model: ManagedModel): Promise<number> {
  // The Fortytwo wire reserves UTF-8 bytes. The batch planner uses the shared half-byte heuristic.
  // Keep the batch intact when the primary is saturated so a fallback can process it.
  if (model.service === "fortytwo") return Math.floor(model.inputLimit / 2);
  const limits = modelLimits(model);
  const shared = readLimits(sharedEnv(model));
  const now = new Date();
  const [used, sharedUsed] = await windowUsage(sql, model, now);
  const minuteCaps = (limit: Limits) => Math.min(limit.tpm || Infinity, limit.softTpm || Infinity);
  return Math.min(model.inputLimit,
    ...limits.map(limit => minuteCaps(limit) - used.tpm),
    sharedUsed ? minuteCaps(shared) - sharedUsed.tpm : Infinity);
}
